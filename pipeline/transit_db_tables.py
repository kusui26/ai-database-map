"""まちごとの「来る路線の数」を、DB の表の形にそろえる（2026-12-31・PR-2 DB と API）。

`build_transit.py`・`backtest_transit.py`・`transit_official.py` の出力（`data/derived/transit/`）を読み、migration `20261231200000_transit.sql` の
8 つの表と同じ列の並びにする。DB には触らない（入れるのは `load_transit.py`）。

DB での言い方：この作品の DB の town は町丁目なので、まち（市区町村）は `muni_code`。路線の名前は `name`（出力では `line`）。

- 路線の番号 `line_no` は、`id` の順に 1 から振る（DB の中だけのもの）
- 来る路線は、セルごとに配列 1 つにまとめる：路線ごとに {路線の番号, 月〜金の本数の合計, 土曜, 日曜}。本数の分からない路線は −1。読むのは DB の関数 `transit_arrivals`
- 停留所の名前と位置は、どの表にも入れない（ODPT の基本ライセンス）
"""

from __future__ import annotations

import json
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

import numpy as np
import pandas as pd

from build_transit import STOPS_USED, USED
from transit_match import NATIONAL, RAIL_BUS, TIMETABLE
from transit_rules import CLASSES, OFFICIAL_LIST_AS_OF, PEOPLE_YEARS

#: 平日の日数（本数は 1 日の平均で書いてあるので、これを掛けると整数になる）と、本数の分からない印。
WEEKDAYS = 5
UNKNOWN = -1
#: smallint に入る数の上限（路線の番号・本数）。
SMALLINT_MAX = np.iinfo(np.int16).max
#: 人の和の、許す差（出力が 0.001 人までに丸めてあるため：0.0005 × 行の数より大きく取る）。
PEOPLE_TOLERANCE = 0.05

_ONE = tuple(f"{name}_{year}" for year in PEOPLE_YEARS for name in ("one", "one75"))
#: DB の表 → 列（migration と同じ並び）。`transit_edition.loaded_at` は DB が入れる。
COLUMNS: dict[str, tuple[str, ...]] = {
    "transit_edition": ("id", "taken_on", "official_list_on", "meta", "history"),
    "transit_municipalities": (
        "muni_code", "people", "people75", *CLASSES, "booked_only", "served", *_ONE, "one_flood", "one_timed", "lines", "timed_lines", "one_weekday",
        "one_no_saturday", "one_no_sunday", "zero", "few_stops",
    ),
    "transit_lines": (
        "line_no", "id", "operator", "name", "source", "bundled", "checked_on", "stops", "weekday", "saturday", "sunday", "days", "first", "last", "along", "far", "towns",
        *(f"only_{year}" for year in PEOPLE_YEARS), *(f"only75_{year}" for year in PEOPLE_YEARS),
    ),
    "transit_districts": (
        "muni_code", "district", "line_no", *(f"people_{year}" for year in PEOPLE_YEARS), *(f"people75_{year}" for year in PEOPLE_YEARS), "flood", "km2", "cells",
        "weekday", "saturday", "sunday", "row", "col",
    ),
    "transit_cells": ("row", "col", "lines", "line_no", "booked", "kind", "muni_code", "district", "arrivals"),
    "transit_sources": (
        "key", "source", "operator", "name", "license", "license_url", "credit_url", "page", "valid_from", "valid_to", "fetched_at", "booked_only", "basis", "stops", "lines",
    ),
    "transit_closed_stations": ("grp", "station_name"),
    "transit_official_list": (
        "muni_code", "gap_areas", "gap_running", "gap_preparing", "gap_considering", "gap_people_k", "gap_km2", "watch_areas", "watch_people_k", "watch_km2", "planned",
    ),
}
#: 出力の空の文字は、DB では空（null）にする。
BLANK = ""

Tables = Mapping[str, pd.DataFrame]


@dataclass(frozen=True)
class Outputs:
    """`data/derived/transit/` の、DB に入れるもとになる出力。"""

    meta: str
    history: str
    towns: pd.DataFrame
    lines: pd.DataFrame
    districts: pd.DataFrame
    cells: pd.DataFrame
    pairs: pd.DataFrame
    empties: pd.DataFrame
    empty_pairs: pd.DataFrame
    feeds: pd.DataFrame
    closed: pd.DataFrame
    official: pd.DataFrame


def read_outputs(folder: Path) -> Outputs:
    """出力を読む。文字の欄（コード・日付・時刻）は文字のまま。空なのは、何も書いていない欄だけ（「NA」という名前の路線があっても消えない）。"""
    text = {"town": str, "muni_code": str, "id": str, "line": str, "grp": str, "checked_on": str, "first": str, "last": str, "planned": "boolean"}
    csv = {name: pd.read_csv(folder / f"{name}.csv", dtype=text, keep_default_na=False, na_values=[BLANK]) for name in ("towns", "lines", "districts", "closed_stations", "official_list")}
    feeds = pd.read_csv(folder / "feeds.csv", dtype=str, keep_default_na=False)
    parquet = {name: pd.read_parquet(folder / f"{name}.parquet") for name in ("cells", "cell_lines", "empty_cells", "empty_cell_lines")}
    return Outputs(
        (folder / "meta.json").read_text(encoding="utf-8"), (folder / "backtest.json").read_text(encoding="utf-8"), csv["towns"], csv["lines"], csv["districts"],
        parquet["cells"], parquet["cell_lines"], parquet["empty_cells"], parquet["empty_cell_lines"], feeds, csv["closed_stations"], csv["official_list"],
    )


# --- 表ごと ------------------------------------------------------------------------------------------


def blank_to_null(values: pd.Series) -> pd.Series:
    return values.astype(object).where(values.notna() & (values != BLANK), None)


def one_line(text: str) -> str:
    """JSON を 1 行にする（読めなければ落ちる）。"""
    return json.dumps(json.loads(text), ensure_ascii=False, separators=(",", ":"))


def edition(out: Outputs) -> pd.DataFrame:
    """版の 1 行。時刻表を取った日は、`meta.json` の `snapshot`（20261227）から。昔との比べが別の日の時刻表のものなら止まる。"""
    snapshot = json.loads(out.meta)["snapshot"]
    if json.loads(out.history)["snapshot"] != snapshot:
        raise ValueError(f"昔との比べ（backtest.json）が、いまの時刻表（{snapshot}）のものではない（backtest_transit.py を流し直す）")
    taken_on = datetime.strptime(snapshot, "%Y%m%d").date()
    row = (1, taken_on.isoformat(), OFFICIAL_LIST_AS_OF.isoformat(), one_line(out.meta), one_line(out.history))
    return pd.DataFrame([row], columns=list(COLUMNS["transit_edition"]))


def municipalities(towns: pd.DataFrame) -> pd.DataFrame:
    return towns.rename(columns={"town": "muni_code"}).assign(zero=blank_to_null(towns["zero"]))[list(COLUMNS["transit_municipalities"])]


def line_numbers(lines: pd.DataFrame) -> pd.Series:
    """路線の id → DB の中だけの番号（id の順に 1 から）。"""
    ids = sorted(lines["id"])
    if len(set(ids)) != len(ids) or len(ids) > SMALLINT_MAX:
        raise ValueError(f"路線の id が重なっているか、番号が smallint に入らない（{len(ids):,} 路線）")
    return pd.Series(np.arange(1, len(ids) + 1), index=ids)


def line_rows(lines: pd.DataFrame, numbers: pd.Series) -> pd.DataFrame:
    table = lines.rename(columns={"line": "name"})
    table = table.assign(line_no=table["id"].map(numbers), name=table["name"].str.strip(), days=table["days"].astype("Int64"),
                         **{column: blank_to_null(table[column]) for column in ("checked_on", "first", "last")})
    return table.sort_values("line_no", ignore_index=True)[list(COLUMNS["transit_lines"])]


def district_rows(districts: pd.DataFrame, numbers: pd.Series) -> pd.DataFrame:
    table = districts.rename(columns={"town": "muni_code"}).assign(line_no=districts["line"].map(numbers))
    return table.sort_values(["muni_code", "district", "line_no"], ignore_index=True)[list(COLUMNS["transit_districts"])]


def whole_trips(pairs: pd.DataFrame) -> pd.DataFrame:
    """セル × 路線の本数を整数にする：月〜金の合計・土曜・日曜（分からなければ `UNKNOWN`）。整数にならなければ止まる。"""
    raw = pd.DataFrame({"weekdays": pairs["weekday"] * WEEKDAYS, "saturday": pairs["saturday"], "sunday": pairs["sunday"]})
    whole = raw.round()
    if ((raw - whole).abs() > 1e-6).any().any() or whole.max().max() > SMALLINT_MAX or whole.min().min() < 0:
        raise ValueError("本数が、smallint に入る 0 以上の整数にならない")
    if raw.isna().any(axis=1).ne(raw.isna().all(axis=1)).any():
        raise ValueError("平日・土曜・日曜の一部だけが分からない路線がある")
    return whole.fillna(UNKNOWN).astype(np.int64)


def arrivals(pairs: pd.DataFrame, numbers: pd.Series) -> pd.Series:
    """（行・列）→ 来る路線の配列（PostgreSQL の書き方 `{{番号,月〜金,土曜,日曜},…}`・路線の番号の順）。"""
    table = whole_trips(pairs).assign(row=pairs["row"].to_numpy(), col=pairs["col"].to_numpy(), line_no=pairs["line"].map(numbers).to_numpy())
    table = table.sort_values(["row", "col", "line_no"], kind="stable")
    items = "{" + table["line_no"].astype(str) + "," + table["weekdays"].astype(str) + "," + table["saturday"].astype(str) + "," + table["sunday"].astype(str) + "}"
    return "{" + items.groupby([table["row"], table["col"]], sort=False).agg(",".join) + "}"


def cell_rows(out: Outputs, numbers: pd.Series) -> pd.DataFrame:
    """人の住むセルと、人の住んでいないセル。まち → 行 → 列の順（まちのセルが続けて並ぶ）。住んでいないセルは最後。"""
    homes = out.cells.rename(columns={"town": "muni_code"})
    table = pd.concat([homes, out.empties.assign(muni_code=None, district=None)], ignore_index=True)
    coming = pd.concat([arrivals(out.pairs, numbers), arrivals(out.empty_pairs, numbers)])
    if coming.index.has_duplicates:
        raise ValueError("人の住むセルと、住んでいないセルの両方にあるセルがある")
    places = pd.MultiIndex.from_frame(table[["row", "col"]])
    table = table.assign(line_no=table["line"].map(numbers).astype("Int64"), arrivals=blank_to_null(coming.reindex(places).reset_index(drop=True)))
    return table.sort_values(["muni_code", "row", "col"], na_position="last", ignore_index=True)[list(COLUMNS["transit_cells"])]


def source_rows(feeds: pd.DataFrame) -> pd.DataFrame:
    """使った時刻表だけ。"""
    used = feeds[feeds["used"].isin([USED, STOPS_USED])].reset_index(drop=True)
    table = used.assign(booked_only=used["used"] == STOPS_USED, **{column: blank_to_null(used[column]) for column in ("credit_url", "valid_from", "valid_to", "basis")})
    return table.sort_values("key", ignore_index=True)[list(COLUMNS["transit_sources"])]


def official_rows(official: pd.DataFrame) -> pd.DataFrame:
    counts = {column: "Int64" for column in COLUMNS["transit_official_list"][1:-1]}
    return official.astype(counts)[list(COLUMNS["transit_official_list"])]


def tables_of(out: Outputs) -> dict[str, pd.DataFrame]:
    """DB の表 → 入れる行（列は `COLUMNS` の並び）。入れる順（参照される表が先）。"""
    numbers = line_numbers(out.lines)
    return {
        "transit_edition": edition(out), "transit_municipalities": municipalities(out.towns), "transit_lines": line_rows(out.lines, numbers),
        "transit_districts": district_rows(out.districts, numbers), "transit_cells": cell_rows(out, numbers), "transit_sources": source_rows(out.feeds),
        "transit_closed_stations": out.closed[list(COLUMNS["transit_closed_stations"])], "transit_official_list": official_rows(out.official),
    }


# --- 入れる前の確かめ -----------------------------------------------------------------------------------


def _missing(values: Iterable[object], known: Iterable[object]) -> list[object]:
    return sorted(set(values) - set(known), key=str)[:3]


def link_problems(tables: Tables) -> list[str]:
    """表どうしのつながり（セルの表には外部キーを置いていないので、ここで見る）。"""
    cells, districts, lines = tables["transit_cells"], tables["transit_districts"], tables["transit_lines"]
    munis = tables["transit_municipalities"]["muni_code"]
    checks = {
        "セルのまちが、まちの表に無い": _missing(cells["muni_code"].dropna(), munis),
        "セルの無いまちがある": _missing(munis, cells["muni_code"].dropna()),
        "地区のまちが、まちの表に無い": _missing(districts["muni_code"], munis),
        "地区の路線が、路線の表に無い": _missing(districts["line_no"].fillna(0), lines["line_no"]),
        "1 路線だけのセルの路線が、路線の表に無い": _missing(cells.loc[cells["kind"] == "one", "line_no"].fillna(0), lines["line_no"]),
        "知らない分け方": _missing(cells["kind"], CLASSES),
        "知らない出どころ": _missing(lines["source"], (TIMETABLE, NATIONAL, RAIL_BUS)),
    }
    twice = [name for name, keys in (("transit_cells", ["row", "col"]), ("transit_districts", ["muni_code", "district", "line_no"]), ("transit_sources", ["key"]))
             if tables[name].duplicated(keys).any()]
    return [f"{name}: {found}" for name, found in checks.items() if found] + [f"同じ行が 2 つある: {name}" for name in twice]


def total_problems(tables: Tables) -> list[str]:
    """人の合計：地区の和 ＝ まち・路線の和 ＝ まちの和 ＝ 全国の値。"""
    munis, meta = tables["transit_municipalities"].set_index("muni_code"), json.loads(tables["transit_edition"]["meta"].iloc[0])["national"]
    by_muni = tables["transit_districts"].groupby("muni_code")[[f"people_{year}" for year in PEOPLE_YEARS]].sum().reindex(munis.index, fill_value=0.0)
    found = []
    for year in PEOPLE_YEARS:
        if (by_muni[f"people_{year}"] - munis[f"one_{year}"]).abs().max() > PEOPLE_TOLERANCE:
            found.append(f"{year} 年：地区の和がまちと違う")
        if abs(munis[f"one_{year}"].sum() - meta["oneByYear"][str(year)]) > 1 or abs(tables["transit_lines"][f"only_{year}"].sum() - munis[f"one_{year}"].sum()) > len(munis) * PEOPLE_TOLERANCE:
            found.append(f"{year} 年：まちの和が、全国か路線の和と違う")
    if len(munis) != meta["towns"] or abs(munis["people"].sum() - meta["people"]) > 1:
        found.append("まちの数か人口が、全国の値と違う")
    return found


def problems_of(tables: Tables) -> list[str]:
    """入れる前に、表の中と表どうしのつじつまを見る。空なら入れてよい。"""
    wrong = [f"{name} の列が決まりと違う" for name, columns in COLUMNS.items() if list(tables[name].columns) != list(columns)]
    return wrong or [*link_problems(tables), *total_problems(tables)]

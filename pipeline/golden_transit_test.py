"""バスが 1 路線だけの場所の表と関数の黄金テスト（2026-12-31・PR-2 DB と API・migration `20261231200000_transit.sql`）。

`load_transit.py` が入れた表を、DB の関数（アプリが読むもの）で読み、**数えた結果のファイル（`data/derived/transit/`）から pandas で
別に作った答え**と比べる。配列 `transit_cells.arrivals` の並び（路線の番号・月〜金の合計・土曜・日曜・−1）を知っているのは投入と関数だけなので、
2 つが同じ約束で読み書きしていることも、ここで分かる。

1. 守り：8 つの表は RLS が有効で anon は SELECT だけ・関数は SECURITY INVOKER・anon と authenticated が実行できる・
   停留所の名前と位置を思わせる列が無い（公共交通オープンデータ基本ライセンス）
2. 全国と一覧：版の 1 行 ＝ meta.json・backtest.json。まちの一覧 ＝ 1,891 まちの名前と人。使った時刻表の一覧 ＝ feeds.csv
3. まち：見本（いつも見る 7 つ・くじで 40・人の多いまち・0 人のまち・セルの多いまち）で、値の全部・来る路線・地区 × 路線・色分けのセル・国の一覧表の行
4. 路線：見本（くじで 60・沿線の長いもの・土日だけ・まとめた名前・列車の代わりのバス）で、値・沿線のセル・まち・地区
5. 場所：くじで選んだ 400 か所（人の住むセル・住んでいないセル・表に無い所）と、駅から遠い 4 か所で、分け方・来る路線と本数・近い駅・人の住む近いセル
6. 入力：範囲の外・空・NaN は 22023 のエラー。知らないコードと番号は null
7. 速さ：anon と同じ上限（3 秒）で、どの関数も 1 秒以内（温めたあとは 200 ミリ秒以内）
8. `--rest`（本番）：REST（anon）からも同じ答え・anon は書き込めない

    python3 pipeline/golden_transit_test.py --dsn "host=127.0.0.1 port=5546 user=postgres dbname=trial"   # 手元の DB
    python3 pipeline/golden_transit_test.py --rest                                                      # 本番（投入のあと）
"""

from __future__ import annotations

import argparse
import json
import math
import random
import re
import sys
import time
import urllib.error
import urllib.request
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import pandas as pd
import psycopg

sys.path.insert(0, str(Path(__file__).resolve().parent))
from load_mesh_cells import connect  # noqa: E402
from transit_db_tables import COLUMNS, Outputs, read_outputs  # noqa: E402
from transit_rules import DERIVED_DIR, OUT_DIR, ROOT, STATION_DATASET_CSV  # noqa: E402

AREA_UNITS_CSV = DERIVED_DIR / "area_units.csv"
SEED = 20261231
#: いつも見るまち（`validate_transit.py` と同じ）と、くじで選ぶ数。
ALWAYS: tuple[str, ...] = ("39209", "10202", "23209", "37202", "24201", "14109", "19211")
RANDOM_TOWNS, RANDOM_LINES, RANDOM_POINTS = 40, 60, 400
#: 駅から遠い、人の住むセル（天草市・対馬市・石狩市浜益・土佐町）。経度と緯度を同じ長さとみて近い順に駅を取ると、ここで近い 3 駅を取り違える。
FAR_FROM_STATIONS: tuple[tuple[int, int], ...] = ((15536, 9599), (16585, 9425), (20915, 13243), (16176, 10727))
#: 1 度あたりのセルの数と、地球の半径（m・平均）。
ROWS_PER_DEG, COLS_PER_DEG, LON_ORIGIN, EARTH_M = 480, 320, 100, 6_371_008.8
KEY_STRIDE = 100_000
#: 人の住む近いセルを探す範囲（行・列）。
HOME_REACH = 40
#: 駅までの距離の許し：DB は回転楕円体、ここは球（0.6% まで違う）。
DISTANCE_TOLERANCE = 0.006
#: 速さ（ミリ秒）：温めたあとと、1 回目。
FAST_MS, FIRST_MS, STATEMENT_TIMEOUT = 200.0, 1000.0, "3s"
#: 停留所の名前や位置を思わせる列（どの表にも無いこと）。
STOP_COLUMN = re.compile(r"stop_(id|name|lat|lon)|^(lat|lon|x|y|geom)$|times")
FUNCTIONS: tuple[str, ...] = (
    "transit_arrivals(smallint[])", "transit_overview()", "transit_municipality_list()", "transit_municipality(text)", "transit_line(text)",
    "transit_point(double precision, double precision)", "transit_source_list()",
)
Check = tuple[bool, str, str]


@dataclass(frozen=True)
class Truth:
    """ファイルから別に作った答えのもと。`pairs`＝全部のセル × 来る路線（人の住むセルも、住んでいないセルも・セルの鍵の順）、`rows_of_line`＝路線 → その行。"""

    out: Outputs
    cells: pd.DataFrame
    pairs: pd.DataFrame
    rows_of_line: dict[str, np.ndarray]
    lines: pd.DataFrame
    areas: pd.DataFrame
    stations: pd.DataFrame


def read_truth() -> Truth:
    out = read_outputs(OUT_DIR)
    cells = pd.concat([out.cells, out.empties], ignore_index=True)
    pairs = pd.concat([out.pairs, out.empty_pairs], ignore_index=True)
    keyed = [table.assign(key=table["row"].astype(np.int64) * KEY_STRIDE + table["col"]) for table in (cells, pairs)]
    areas = pd.read_csv(AREA_UNITS_CSV, dtype=str)
    stations = pd.read_csv(STATION_DATASET_CSV, usecols=["grp", "lon", "lat"])
    ordered = keyed[1].sort_values("key", kind="stable", ignore_index=True)
    return Truth(out, keyed[0].set_index("key"), ordered, ordered.groupby("line").indices, out.lines.set_index("id"), areas[areas["kind"].isin(["municipality", "ward", "city"])].set_index("code"),
                 stations[~stations["grp"].isin(out.closed["grp"])].reset_index(drop=True))


def pairs_at(truth: Truth, keys: np.ndarray) -> pd.DataFrame:
    """セルに来る路線の行（`keys` は昇順でなくてよい）。"""
    every = truth.pairs["key"].to_numpy()
    starts, ends = np.searchsorted(every, keys, side="left"), np.searchsorted(every, keys, side="right")
    return truth.pairs.iloc[np.concatenate([np.arange(a, b) for a, b in zip(starts, ends, strict=True)]) if len(keys) else []]


def call(cur: psycopg.Cursor, function: str, *args: object) -> object:
    cur.execute(f"select public.{function}({', '.join(['%s'] * len(args))})", args)
    return cur.fetchone()[0]


def same(a: object, b: object) -> bool:
    """値が同じ（空どうし・数は 1e-9 まで）。"""
    if a is None or (isinstance(a, float) and math.isnan(a)):
        return b is None or (isinstance(b, float) and math.isnan(b))
    if isinstance(a, bool | str) or isinstance(b, bool | str):
        return a == b
    return b is not None and math.isclose(float(a), float(b), rel_tol=1e-9, abs_tol=1e-9)


def differences(found: dict[str, object], expected: dict[str, object]) -> list[str]:
    return [f"{name}: {found.get(name)!r} ≠ {value!r}" for name, value in expected.items() if not same(value, found.get(name))]


def descending(values: Sequence[float | None]) -> bool:
    """大きい順（空は最後）。"""
    order = [-math.inf if value is None else value for value in values]
    return order == sorted(order, reverse=True)


def plain(value: object) -> object:
    """pandas の値 → JSON の値（空は None）。"""
    if value is None or value is pd.NA or (isinstance(value, float) and math.isnan(value)):
        return None
    return value.item() if isinstance(value, np.generic) else value


# --- 1. 守り ----------------------------------------------------------------------------------------------


def guard_checks(cur: psycopg.Cursor) -> list[Check]:
    checks: list[Check] = []
    for table in COLUMNS:
        cur.execute("select c.relrowsecurity from pg_class c where c.oid = %s::regclass", (f"public.{table}",))
        (rls,) = cur.fetchone()
        cur.execute("select grantee, array_agg(privilege_type::text) from information_schema.table_privileges where table_schema = 'public' and table_name = %s and grantee in ('anon', 'authenticated') group by 1", (table,))
        granted = dict(cur.fetchall())
        cur.execute("select column_name from information_schema.columns where table_schema = 'public' and table_name = %s", (table,))
        exposed = [name for (name,) in cur.fetchall() if STOP_COLUMN.search(name)]
        only_read = granted == {"anon": ["SELECT"], "authenticated": ["SELECT"]}
        checks.append((bool(rls) and only_read and not exposed, f"{table}：RLS が有効・anon は SELECT だけ・停留所の列が無い", "" if only_read else f"{granted}"))
    for function in FUNCTIONS:
        cur.execute("select p.prosecdef, p.provolatile, has_function_privilege('anon', p.oid, 'execute') and has_function_privilege('authenticated', p.oid, 'execute'), "
                    "coalesce(array_to_string(p.proconfig, ' '), '') from pg_proc p where p.oid = %s::regprocedure", (f"public.{function}",))
        definer, volatile, runs, config = cur.fetchone()
        inlined = function.startswith("transit_arrivals")
        ok = not definer and runs and (volatile == "i" and config == "" if inlined else volatile == "s" and 'search_path=""' in config)
        checks.append((ok, f"{function}：SECURITY INVOKER・anon が実行できる・{'展開される（SET が無い）' if inlined else 'search_path は空'}", f"{definer} {volatile} {runs} {config}"))
    return checks


# --- 2. 全国と一覧 ------------------------------------------------------------------------------------------


def list_checks(cur: psycopg.Cursor, truth: Truth) -> list[Check]:
    overview, towns, sources = call(cur, "transit_overview"), call(cur, "transit_municipality_list"), call(cur, "transit_source_list")
    meta, history = json.loads(truth.out.meta), json.loads(truth.out.history)
    taken_on = f"{meta['snapshot'][:4]}-{meta['snapshot'][4:6]}-{meta['snapshot'][6:]}"
    listed = truth.out.towns.assign(name=truth.areas["name"].reindex(truth.out.towns["town"]).to_numpy(), label=truth.areas["label"].reindex(truth.out.towns["town"]).to_numpy())
    wrong = [row.town for row, found in zip(listed.sort_values("town").itertuples(), towns, strict=True)
             if (found["muni_code"], found["name"], found["label"]) != (row.town, row.name, row.label) or not same(found["people"], row.people) or not same(found["one"], row.one)]
    used = truth.out.feeds[truth.out.feeds["used"].str.startswith("使う")]
    names = sorted(zip(used["operator"], used["name"], used["license"], used["page"], strict=True))
    return [
        (overview["meta"] == meta and overview["history"] == history and overview["taken_on"] == taken_on and same(overview["served"], truth.out.towns["served"].sum())
         and overview["timetabled_operators"] == truth.lines.loc[truth.lines["source"] == "timetable", "operator"].nunique(),
         "全国：meta.json・backtest.json・取った日・歩ける人の和・時刻表のある事業者の数と同じ", f"{overview['taken_on']} {overview['served']:,.0f} {overview['timetabled_operators']}"),
        (len(towns) == len(listed) and not wrong, f"まちの一覧：{len(listed):,} まちの名前・人口・1 路線だけの人", f"{wrong[:3]}"),
        (sorted((item["operator"], item["name"], item["license"], item["page"]) for item in sources) == names, f"使った時刻表の一覧：{len(names)} 件", f"{len(sources)}"),
    ]


# --- 3. まち ------------------------------------------------------------------------------------------------


def town_sample(truth: Truth) -> list[str]:
    towns = truth.out.towns
    special = [*towns.nlargest(3, "one")["town"], *towns.nlargest(2, "lines")["town"], *towns[towns["zero"] == "served"]["town"].head(2), *towns[towns["zero"] == "other"]["town"].head(3),
               *towns[towns["few_stops"]]["town"].head(2), truth.out.cells["town"].value_counts().index[0]]
    rest = sorted(set(towns["town"]) - set(ALWAYS) - set(special))
    return [*dict.fromkeys([*ALWAYS, *special]), *random.Random(SEED).sample(rest, RANDOM_TOWNS)]


def expected_town(truth: Truth, code: str) -> dict[str, object]:
    """まちの値（towns.csv の列と、名前）。"""
    row = truth.out.towns.set_index("town").loc[code]
    area = truth.areas.loc[code]
    values = {name: plain(value) for name, value in row.items()}
    return {**values, "muni_code": code, "name": area["name"], "label": area["label"], "prefecture": area["prefecture"]}


def expected_lines(truth: Truth, code: str) -> dict[str, float]:
    """平日に来る路線 → このまちの、1 路線だけの場所の人。"""
    pairs = pairs_at(truth, truth.cells.index[truth.cells["town"] == code].to_numpy())
    coming = set(pairs.loc[pairs["weekday"].isna() | (pairs["weekday"] > 0), "line"])
    people = truth.out.districts[truth.out.districts["town"] == code].groupby("line")["people_2025"].sum()
    return {line: float(people.get(line, 0.0)) for line in coming}


def official_of(truth: Truth, code: str) -> dict[str, object]:
    area = truth.areas.loc[code]
    listed = area["parent_key"].split(":")[1] if area["kind"] == "ward" else code
    row = truth.out.official.set_index("muni_code").loc[listed]
    return {"muni_code": listed, "name": truth.areas.loc[listed, "name"], **{name: plain(value) for name, value in row.items()}}


def town_problems(truth: Truth, code: str, found: dict[str, object]) -> list[str]:
    expected = expected_town(truth, code)
    problems = differences(found, {name: value for name, value in expected.items() if name != "lines"})
    lines = expected_lines(truth, code)
    got = {line["id"]: line["one_people"] for line in found["lines"]}
    if set(got) != set(lines) or any(not math.isclose(got[line], lines[line], abs_tol=1e-6) for line in lines):
        problems.append(f"来る路線が違う（{len(got)}・正しくは {len(lines)}）")
    if len(lines) != expected["lines"]:
        problems.append("来る路線の数が towns.csv と違う")
    if not descending([line["one_people"] for line in found["lines"]]):
        problems.append("路線が、1 路線だけの人の多い順に並んでいない")
    for line in found["lines"]:
        truth_line = truth.lines.loc[line["id"]]
        problems += differences(line, {"operator": truth_line["operator"], "name": truth_line["line"].strip(), "source": truth_line["source"], "weekday": plain(truth_line["weekday"]), "sunday": plain(truth_line["sunday"]),
                                       "days": plain(truth_line["days"]), "checked_on": plain(truth_line["checked_on"]), "bundled": bool(truth_line["bundled"])})
    return problems + place_problems(truth, code, found)


DISTRICT_VALUES: tuple[str, ...] = ("people_2025", "people75_2025", "people_2050", "people75_2050", "flood", "km2", "cells", "weekday", "saturday", "sunday", "row", "col")


def district_rows(table: pd.DataFrame, keys: Sequence[str]) -> dict[tuple[str, ...], dict[str, object]]:
    return {tuple(row[key] for key in keys): {name: plain(row[name]) for name in DISTRICT_VALUES} for _, row in table.iterrows()}


def district_problems(found: Sequence[dict[str, object]], expected: dict[tuple[str, ...], dict[str, object]], keys: Sequence[str]) -> list[str]:
    got = {tuple(str(row[key]) for key in keys): row for row in found}
    if set(got) != set(expected) or len(got) != len(found):
        return [f"地区の行が違う（{len(found)}・正しくは {len(expected)}）"]
    return [problem for key, row in expected.items() for problem in differences(got[key], row)][:3]


def place_problems(truth: Truth, code: str, found: dict[str, object]) -> list[str]:
    """地区・色分けのセル・国の一覧表の行。"""
    table = truth.out.districts[truth.out.districts["town"] == code]
    problems = district_problems(found["districts"], district_rows(table, ("district", "line")), ("district", "line_id"))
    cells = truth.cells[truth.cells["town"] == code]
    kinds = {kind: sorted(part.index) for kind, part in cells.groupby("kind")}
    if {kind: list(keys) for kind, keys in found["cells"].items()} != kinds:
        problems.append("色分けのセルが違う")
    if not descending([row["people_2025"] for row in found["districts"]]):
        problems.append("地区が人の多い順に並んでいない")
    return problems + differences(found["official"] or {}, official_of(truth, code))


def town_checks(cur: psycopg.Cursor, truth: Truth) -> list[Check]:
    wrong: list[str] = []
    towns = town_sample(truth)
    for code in towns:
        found = call(cur, "transit_municipality", code)
        problems = town_problems(truth, code, found) if found is not None else ["見つからない"]
        wrong += [f"{code} {problem}" for problem in problems]
    return [(not wrong, f"まち {len(towns)}：値・来る路線・地区 × 路線・セル・国の一覧表の行が、ファイルから作った答えと同じ", f"違い {len(wrong)} {wrong[:3]}")]


# --- 4. 路線 ------------------------------------------------------------------------------------------------


def line_sample(truth: Truth) -> list[str]:
    lines = truth.lines
    special = [*lines.nlargest(3, "along").index, *lines.nlargest(3, "only_2025").index, *lines[lines["weekday"] == 0].index[:3], *lines[lines["bundled"]].index[:3], *lines[lines["source"] == "rail_bus"].index[:2],
               *lines[(lines["along"] == 0) & (lines["weekday"] != 0)].index[:2]]
    return [*dict.fromkeys(special), *random.Random(SEED).sample(sorted(set(lines.index) - set(special)), RANDOM_LINES)]


def line_problems(truth: Truth, line: str, found: dict[str, object]) -> list[str]:
    row = truth.lines.loc[line]
    values = {name: plain(value) for name, value in row.items() if name not in ("key", "line")}
    problems = differences(found, {**values, "id": line, "name": row["line"].strip()})
    pairs = truth.pairs.iloc[truth.rows_of_line.get(line, [])]
    along = truth.cells.loc[pairs.loc[pairs["weekday"].isna() | (pairs["weekday"] > 0), "key"]]
    homes = along[along["town"].notna()]
    kinds = {kind: sorted(part.index) for kind, part in homes.groupby("kind")}
    if found["cells"] != kinds or found["empty_cells"] != sorted(along.index[along["town"].isna()]):
        problems.append("沿線のセルが違う")
    towns = homes["town"].value_counts().to_dict()
    if {item["muni_code"]: item["cells"] for item in found["municipalities"]} != towns or row["towns"] != len(towns):
        problems.append("沿線のまちが違う")
    table = truth.out.districts[truth.out.districts["line"] == line]
    people = table.groupby("town")["people_2025"].sum().to_dict()
    if any(not math.isclose(item["one_people"], people.get(item["muni_code"], 0.0), abs_tol=1e-6) for item in found["municipalities"]):
        problems.append("まちごとの人が違う")
    return problems + district_problems(found["districts"], district_rows(table, ("town", "district")), ("muni_code", "district"))


def line_checks(cur: psycopg.Cursor, truth: Truth) -> list[Check]:
    wrong: list[str] = []
    lines = line_sample(truth)
    for line in lines:
        found = call(cur, "transit_line", line)
        wrong += [f"{line} {problem}" for problem in (line_problems(truth, line, found) if found is not None else ["見つからない"])]
    return [(not wrong, f"路線 {len(lines)}：値・沿線のセルとまち・地区が、ファイルから作った答えと同じ", f"違い {len(wrong)} {wrong[:3]}")]


# --- 5. 場所 ------------------------------------------------------------------------------------------------


def point_sample(truth: Truth) -> list[tuple[int, int, float, float]]:
    """（行・列・経度・緯度）：人の住むセル（駅から遠い所も）・住んでいないセル・表に無いセルから。セルの中のどこかを押す。"""
    chance = random.Random(SEED)
    homes, empties = truth.cells[truth.cells["town"].notna()], truth.cells[truth.cells["town"].isna()]
    picked = [*homes.iloc[chance.sample(range(len(homes)), RANDOM_POINTS // 2)][["row", "col"]].itertuples(index=False), *empties.iloc[chance.sample(range(len(empties)), RANDOM_POINTS // 4)][["row", "col"]].itertuples(index=False), *FAR_FROM_STATIONS]
    near = homes.iloc[chance.sample(range(len(homes)), RANDOM_POINTS)][["row", "col"]].to_numpy()
    moved = [(int(row) + chance.randint(-30, 30), int(col) + chance.randint(-30, 30)) for row, col in near]
    absent = [(row, col) for row, col in moved if row * KEY_STRIDE + col not in truth.cells.index][:RANDOM_POINTS // 4]
    return [(int(row), int(col), LON_ORIGIN + (int(col) + chance.uniform(0.01, 0.99)) / COLS_PER_DEG, (int(row) + chance.uniform(0.01, 0.99)) / ROWS_PER_DEG) for row, col in [*picked, *absent]]


def haversine_m(lon: float, lat: float, lons: np.ndarray, lats: np.ndarray) -> np.ndarray:
    a, b = np.radians(lat), np.radians(lats)
    half = np.sin((b - a) / 2) ** 2 + np.cos(a) * np.cos(b) * np.sin(np.radians(lons - lon) / 2) ** 2
    return 2 * EARTH_M * np.arcsin(np.sqrt(half))


def nearest_home(truth: Truth, homes: np.ndarray, row: int, col: int, lat: float) -> tuple[int, int] | None:
    """いちばん近い、人の住むセル（`HOME_REACH` 行・列の中・経度は緯度に合わせて縮める）。"""
    near = homes[(np.abs(homes[:, 0] - row) <= HOME_REACH) & (np.abs(homes[:, 1] - col) <= HOME_REACH)]
    if len(near) == 0:
        return None
    gap = (near[:, 0] - row) ** 2 + ((near[:, 1] - col) * 1.5 * math.cos(math.radians(lat))) ** 2
    best = near[np.lexsort((near[:, 1], near[:, 0], gap))[0]]
    return int(best[0]), int(best[1])


def point_problems(truth: Truth, homes: np.ndarray, point: tuple[int, int, float, float], found: dict[str, object]) -> list[str]:
    row, col, lon, lat = point
    key = row * KEY_STRIDE + col
    cell = truth.cells.loc[key] if key in truth.cells.index else None
    expected = None if cell is None else {"kind": cell["kind"], "lines": int(cell["lines"]), "booked": bool(cell["booked"]), "inhabited": not pd.isna(cell["town"])}
    problems = [] if (found["row"], found["col"], found["cell"]) == (row, col, expected) else [f"分け方 {found['cell']} ≠ {expected}"]
    pairs = {item.line: (plain(item.weekday), plain(item.saturday), plain(item.sunday)) for item in pairs_at(truth, np.array([key])).itertuples()}
    got = {line["id"]: (line["weekday"], line["saturday"], line["sunday"]) for line in found["lines"]}
    if set(got) != set(pairs) or any(not same(a, b) for line in pairs for a, b in zip(pairs[line], got[line], strict=True)):
        problems.append("来る路線か本数が違う")
    if not descending([line["weekday"] for line in found["lines"]]):
        problems.append("路線が、平日の本数の多い順に並んでいない")
    away = haversine_m(lon, lat, truth.stations["lon"].to_numpy(), truth.stations["lat"].to_numpy())
    nearest = np.sort(away)[:3]
    if any(abs(station["dist_m"] / wanted - 1) > DISTANCE_TOLERANCE for station, wanted in zip(found["stations"], nearest, strict=True)):
        problems.append("近い駅が違う")
    home = found["nearest_home"]
    if (None if home is None else (home["row"], home["col"])) != nearest_home(truth, homes, row, col, lat):
        problems.append("人の住む近いセルが違う")
    return problems


def point_checks(cur: psycopg.Cursor, truth: Truth) -> list[Check]:
    homes = truth.out.cells[["row", "col"]].to_numpy(dtype=np.int64)
    points, wrong = point_sample(truth), []
    for point in points:
        found = call(cur, "transit_point", point[2], point[3])
        wrong += [f"{point[:2]} {problem}" for problem in point_problems(truth, homes, point, found)]
    return [(not wrong, f"場所 {len(points)}：分け方・来る路線と本数・近い駅・人の住む近いセルが、ファイルから作った答えと同じ", f"違い {len(wrong)} {wrong[:3]}")]


# --- 6・7. 入力と速さ ----------------------------------------------------------------------------------------


def error_code(cur: psycopg.Cursor, lon: float | None, lat: float | None) -> str | None:
    cur.execute("savepoint here")
    try:
        cur.execute("select public.transit_point(%s, %s)", (lon, lat))
        return None
    except psycopg.Error as error:
        return error.sqlstate
    finally:
        cur.execute("rollback to savepoint here")


def input_checks(cur: psycopg.Cursor) -> list[Check]:
    bad = ((121.999, 35.0), (154.001, 35.0), (139.0, 19.999), (139.0, 46.001), (None, 35.0), (139.0, None), (float("nan"), 35.0), (139.0, float("inf")))
    codes = [error_code(cur, *point) for point in bad]
    edges = [error_code(cur, *point) for point in ((122.0, 20.0), (154.0, 46.0))]
    unknown = [call(cur, "transit_municipality", "99999"), call(cur, "transit_municipality", "14100"), call(cur, "transit_municipality", None), call(cur, "transit_line", "0000000000"), call(cur, "transit_line", "")]
    return [
        (codes == ["22023"] * len(bad) and edges == [None, None], "場所：日本の範囲の外・空・NaN・無限大は 22023、範囲の端は通る", f"{codes} {edges}"),
        (unknown == [None] * len(unknown), "知らないコード（政令指定都市の市のコードもふくむ）と番号は null", f"{[item is None for item in unknown]}"),
    ]


def timed_ms(cur: psycopg.Cursor, function: str, args: Sequence[object]) -> float:
    started = time.perf_counter()
    call(cur, function, *args)
    return (time.perf_counter() - started) * 1000


def speed_checks(cur: psycopg.Cursor, truth: Truth) -> list[Check]:
    """いちばん重いまちと路線で。往復の時間を引く。"""
    towns = truth.out.towns
    heavy: dict[str, tuple[str, Sequence[object]]] = {
        "セルのいちばん多いまち": ("transit_municipality", (truth.out.cells["town"].value_counts().index[0],)), "路線のいちばん多いまち": ("transit_municipality", (towns.nlargest(1, "lines")["town"].iloc[0],)),
        "地区のいちばん多いまち": ("transit_municipality", (truth.out.districts["town"].value_counts().index[0],)), "沿線のいちばん長い路線": ("transit_line", (truth.pairs["line"].value_counts().index[0],)),
        "路線のいちばん多い場所": ("transit_point", (lambda cell: (LON_ORIGIN + (cell["col"] + 0.5) / COLS_PER_DEG, (cell["row"] + 0.5) / ROWS_PER_DEG))(truth.cells.loc[truth.cells["lines"].idxmax()])),
        "まちの一覧": ("transit_municipality_list", ()), "使った時刻表の一覧": ("transit_source_list", ()),
    }
    cur.execute(f"set local statement_timeout = '{STATEMENT_TIMEOUT}'")
    trip = min(timed_ms(cur, "transit_overview", ()) for _ in range(5))
    results = {name: [timed_ms(cur, function, args) - trip for _ in range(4)] for name, (function, args) in heavy.items()}
    slow = {name: [round(value) for value in values] for name, values in results.items() if values[0] > FIRST_MS or sorted(values[1:])[1] > FAST_MS}
    cur.execute("set local statement_timeout = 0")
    longest = max(sorted(values[1:])[1] for values in results.values())
    return [(not slow, f"速さ：1 回目は {FIRST_MS:.0f} ミリ秒以内・温めたあとは {FAST_MS:.0f} ミリ秒以内（{len(heavy)} とおり・往復 {trip:.0f} ミリ秒を引く）", f"いちばん長いもの {longest:.0f} ミリ秒 {slow or ''}")]


# --- 8. REST ------------------------------------------------------------------------------------------------


def env_value(name: str) -> str:
    found = re.search(rf"^{name}=(.*)$", (ROOT / ".env").read_text(encoding="utf-8"), re.M)
    if found is None:
        raise SystemExit(f".env に {name} がありません")
    return found.group(1).strip()


def rest(path: str, body: object) -> tuple[int, object]:
    """PostgREST を anon で呼ぶ（URL と鍵は出さない）。"""
    key = env_value("SUPABASE_ANON_KEY")
    request = urllib.request.Request(f"{env_value('SUPABASE_URL')}/rest/v1/{path}", method="POST", data=json.dumps(body).encode(),
                                     headers={"apikey": key, "Authorization": f"Bearer {key}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            return response.status, json.load(response)
    except urllib.error.HTTPError as error:
        return error.code, None


def rest_checks(cur: psycopg.Cursor) -> list[Check]:
    calls = {"transit_municipality": {"in_muni_code": "39209"}, "transit_line": {"in_id": "c3f2b3be20"}, "transit_point": {"in_lon": 132.95, "in_lat": 32.78}, "transit_overview": {}, "transit_municipality_list": {}, "transit_source_list": {}}
    over = {name: rest(f"rpc/{name}", body) for name, body in calls.items()}
    wrong = [name for name, (status, answer) in over.items() if status != 200 or answer != call(cur, name, *calls[name].values())]
    bad, _ = rest("rpc/transit_point", {"in_lon": 100, "in_lat": 35})
    writes = [rest(table, {})[0] for table in COLUMNS]
    return [
        (not wrong, f"REST（anon）からも同じ答え（{len(calls)} つの関数）", f"{wrong}"),
        (bad == 400, "REST：範囲の外は 400", f"HTTP {bad}"),
        (all(status in (401, 403) for status in writes), "REST：anon は書き込めない", f"HTTP {sorted(set(writes))}"),
    ]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--dsn", help="既定は .env の SUPABASE_DB_URL（本番）")
    parser.add_argument("--rest", action="store_true", help="REST（anon）も確かめる（本番だけ）")
    args = parser.parse_args()
    truth, failed = read_truth(), 0
    with connect(args.dsn) as conn:
        conn.read_only = True
        with conn.cursor() as cur:
            cur.execute("set local statement_timeout = 0")
            parts: list[Callable[[], list[Check]]] = [
                lambda: guard_checks(cur), lambda: speed_checks(cur, truth), lambda: list_checks(cur, truth), lambda: town_checks(cur, truth), lambda: line_checks(cur, truth),
                lambda: point_checks(cur, truth), lambda: input_checks(cur), *([lambda: rest_checks(cur)] if args.rest else []),
            ]
            for ok, name, detail in (check for part in parts for check in part()):
                failed += 0 if ok else 1
                print(f"{'PASS' if ok else 'FAIL'}  {name}（{detail}）")
    print(f"\n{'全 PASS' if failed == 0 else f'{failed} 件 FAIL'}")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())

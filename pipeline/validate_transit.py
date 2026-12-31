"""まちごとの「来る路線の数」の表（PR-1 データ）を、作ったスクリプトとは別の数え方で確かめる（2026-12-27・全 PASS で exit 0）。

1. 記録と許諾：使った時刻表は、許諾の一覧にあるものだけ・出典がそろう・zip が記録どおり（sha256）・出力に ODPT の鍵が入っていない・ほとんどの
   時刻表を、同じ期間（`WINDOW`）で数えている（取り直しが遅れると、季節の違う本数が混ざる）
2. 出してはいけないもの：DB に入れる表に、停留所の名前や場所が無い（ODPT の基本ライセンス）
3. 合計：5 つの分け方の和＝人口・地区の和＝まち＝路線の和＝全国（`meta.json`）・年ごと・75 歳以上・路線の番号の重なり・国のデータの行が、使ったか
   使わなかったわけのどれか 1 つに入っている
4. 分け方の数え直し：見本のまちで、いま列車の来る駅と停留所（時刻表・国のデータ・列車の代わりのバス）までの距離を**経度緯度から**（球面の式で）計り直し、
   来る路線と 5 つの分け方を比べる。人の住んでいないセルと、表に無いセル（「見つからない」と答える所）も、くじで選んで計り直す
5. 本数の数え直し：見本のフィードを csv モジュールで読み直し、停留所 × 路線ごとの便の数と比べる
6. 国の調査：駅まで 1km 以上で、バス停まで 500m 未満の人の割合が、住宅・土地統計調査（2023 年）の世帯の割合 42% と近い
7. 前に作った結果との比べ（`--before`）：人が大きく動いたまちを並べる（落とさない。わけを見るため）

    python3 pipeline/validate_transit.py                          # data/derived/transit/（約 2 分）
    python3 pipeline/validate_transit.py --out DIR --before DIR
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import random
import re
import sys
import zipfile
from collections import Counter, defaultdict
from datetime import date, timedelta
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bus_national import read_stops_2022  # noqa: E402
from fetch_transit_feeds import OK, odpt_token  # noqa: E402
from mesh_cells_common import GRID_250  # noqa: E402
from mesh_grid import CELLS_PER_DEG_LAT, CELLS_PER_DEG_LON, PRIMARY_LON_ORIGIN_DEG  # noqa: E402
from transit_rules import (  # noqa: E402
    ALLOWED_LICENSES,
    BUS_ROUTE_TYPES,
    LINE_STATIONS_CSV,
    NATIONAL_STOPS_2022_ZIP,
    ODPT_TOKEN_PARAM,
    OUT_DIR,
    PEOPLE_YEARS,
    RAIL_CHANGES_CSV,
    RAW_DIR,
    STATION_DATASET_CSV,
    STATION_WALK_M,
    STOP_WALK_M,
    WINDOW,
    people_column,
)

EARTH_M = 6_371_008.8
#: 遠く離れた所の同じ番号の路線に付く番号（`transit_match.apart`）。
SPLIT_MARK = re.compile(r"＃\d+$")
#: DB に入れる表。ほかの出力（`stops_internal.parquet` など）は手元だけに置く。
PUBLIC_TABLES: tuple[str, ...] = (
    "towns.csv", "districts.csv", "lines.csv", "cells.parquet", "cell_lines.parquet", "empty_cells.parquet", "empty_cell_lines.parquet", "closed_stations.csv", "official_list.csv", "feeds.csv", "meta.json",
)
STOP_COLUMNS = re.compile(r"^(?:stop|stop_id|stop_name|lat|lon|x|y)$")
CLASSES = ("rail", "many", "booked", "one", "none")
#: 人の合計の、許す差（書き出すときの丸め：0.001 人 × 行の数）。
TOLERANCE = 1.0
#: 距離の境目の、許す差。広さを正しく写す図法（正積図法）の平面は、向きによって長さが違う（本州で 0.8% まで・沖縄本島で 1.2%・先島諸島で 1.8%）。
MARGIN = 0.02
#: 数え直す見本：いつも見るまち（土佐清水市・高崎市・碧南市・丸亀市・津市・横浜市港北区・笛吹市）と、くじで選ぶまちの数。
ALWAYS: tuple[str, ...] = ("39209", "10202", "23209", "37202", "24201", "14109", "19211")
RANDOM_TOWNS, RANDOM_FEEDS, SEED = 40, 25, 20261227
#: 人の住んでいないセルと、表に無いセルから、くじで選ぶ数と、表に無いセルを探す範囲（行・列）。
RANDOM_EMPTY, BESIDE = 4000, 12
#: 住宅・土地統計調査（2023 年）：駅まで 1km 以上・バス停まで 500m 未満の世帯の割合（%）と、許す差。
SURVEY_PERCENT, SURVEY_MARGIN = 42.0, 4.0
#: 片道の本数が、上下の合計の半分に届かない停留所の割合の上限。数え直せるフィードの全部では 0.05%（2026-12-27）。見本に当たるフィードで変わる。
BELOW_HALF_SHARE = 0.01
#: 同じ期間で数えた時刻表の割合の下限。
WINDOW_SHARE = 0.9
#: 駅の乗り降りの表（会社ごと・年ごと）。
STATION_YEARS_CSV = STATION_DATASET_CSV.with_name("station_operator_detail.csv")
#: 前の結果と比べて並べる、まちの人の動き。
MOVED_PEOPLE, MOVED_SHOWN = 2000, 20


class Report:
    def __init__(self) -> None:
        self.failed = 0

    def add(self, ok: bool, name: str, detail: str = "") -> None:
        self.failed += 0 if ok else 1
        print(f"{'PASS' if ok else 'FAIL'}  {name}{'  ' + detail if detail else ''}")


# --- 1・2. 記録と許諾・出してはいけないもの ----------------------------------------------------------------------


def check_records(report: Report, out: Path, folder: Path) -> None:
    manifest = {row["key"]: row for row in json.loads((folder / "manifest.json").read_text(encoding="utf-8"))["feeds"]}
    feeds = pd.read_csv(out / "feeds.csv", keep_default_na=False)
    used = feeds[feeds["used"].str.startswith("使う")]
    allowed = {item.name for item in ALLOWED_LICENSES.values()}
    report.add(set(used["license"]) <= allowed and set(feeds["key"]) == set(manifest), "使った時刻表の許諾", f"{len(used)} フィード・{used['license'].value_counts().to_dict()}")
    report.add(bool((used["operator"] != "").all()) and bool(((used["page"] != "") | (used["url"] != "")).all()), "使った時刻表の、事業者と出典")
    wrong = [key for key in used["key"] if hashlib.sha256((folder / "feeds" / f"{key}.zip").read_bytes()).hexdigest() != manifest[key]["sha256"]]
    report.add(not wrong and all(manifest[key]["status"] == OK for key in used["key"]), "zip が記録どおり", "、".join(wrong[:5]))
    basis = used.loc[used["basis"] != "", "basis"].value_counts(normalize=True)
    report.add(basis.get("window", 0.0) >= WINDOW_SHARE, "ほとんどの時刻表を同じ期間で数えた", f"{100 * basis.get('window', 0.0):.0f}%")


def check_secrets(report: Report, out: Path, folder: Path) -> None:
    """鍵そのものと、鍵の入った URL が、記録と出力のどこにも無い（値は出さない）。"""
    token, slot = odpt_token(), re.compile(rf"{re.escape(ODPT_TOKEN_PARAM)}=[^\s\"&\[]")
    paths = [folder / "manifest.json", *folder.glob("registry/*.json"), *(path for path in out.iterdir() if path.suffix in (".csv", ".json"))]
    leaked = [path.name for path in paths if token in (text := path.read_text(encoding="utf-8")) or slot.search(text)]
    report.add(not leaked, "ODPT の鍵が出ていない", f"{len(paths)} ファイル" if not leaked else "、".join(leaked))


def columns_of(path: Path) -> list[str]:
    if path.suffix == ".json":
        return []
    return list(pd.read_parquet(path).columns) if path.suffix == ".parquet" else list(pd.read_csv(path, nrows=0).columns)


def check_public(report: Report, out: Path) -> None:
    found = {name: [column for column in columns_of(out / name) if STOP_COLUMNS.match(column)] for name in PUBLIC_TABLES}
    report.add(not any(found.values()), "DB に入れる表に、停留所の名前と場所が無い", str({name: columns for name, columns in found.items() if columns} or ""))


# --- 3. 合計 ------------------------------------------------------------------------------------------------


def close(a: float, b: float, tolerance: float = TOLERANCE) -> bool:
    return abs(float(a) - float(b)) <= tolerance


def with_people(out: Path) -> pd.DataFrame:
    people = [people_column(year) for year in PEOPLE_YEARS]
    mesh = pd.read_parquet(GRID_250.parquet, columns=["row", "col", *people]).fillna(0.0).astype({column: float for column in people})
    return pd.read_parquet(out / "cells.parquet").merge(mesh, on=["row", "col"], validate="one_to_one")


def check_people(report: Report, out: Path, cells: pd.DataFrame) -> None:
    """まち・セル・全国の、人の合計。"""
    towns, meta = pd.read_csv(out / "towns.csv", dtype={"town": str}), json.loads((out / "meta.json").read_text(encoding="utf-8"))["national"]
    base = people_column(PEOPLE_YEARS[0])
    report.add(close(towns["people"].sum(), cells[base].sum(), 10) and close(meta["people"], cells[base].sum()), "まちの人の和＝全国の人口", f"{meta['people']:,} 人")
    report.add(bool(np.allclose(towns[list(CLASSES)].sum(axis=1), towns["people"], atol=0.01)), "5 つの分け方の和＝まちの人口", f"{len(towns):,} まち")
    for kind in CLASSES:
        report.add(close(towns[kind].sum(), cells.loc[cells["kind"] == kind, base].sum(), 10) and close(meta["byKind"][kind], towns[kind].sum(), 10), f"まちの和＝セルの和＝全国: {kind}", f"{meta['byKind'][kind]:,} 人")
    report.add(all(close(meta["oneByYear"][str(year)], cells.loc[cells["kind"] == "one", people_column(year)].sum()) for year in PEOPLE_YEARS), "全国の年ごとの人")
    report.add(bool((towns[[f"one75_{year}" for year in PEOPLE_YEARS]].to_numpy() <= towns[[f"one_{year}" for year in PEOPLE_YEARS]].to_numpy() + 0.01).all()), "75 歳以上 ≦ 全部の人")
    report.add(bool((towns["served"] <= towns["people"] + 0.01).all() and (towns["one_flood"] <= towns["one"] + 0.01).all() and (towns["one_timed"] <= towns["one"] + 0.01).all()), "内訳 ≦ 全体")


def check_lines(report: Report, out: Path) -> None:
    """地区・路線の表の合計と、路線の番号のつながり。"""
    towns, lines = pd.read_csv(out / "towns.csv", dtype={"town": str}), pd.read_csv(out / "lines.csv")
    districts, meta = pd.read_csv(out / "districts.csv", dtype={"town": str}), json.loads((out / "meta.json").read_text(encoding="utf-8"))["national"]
    by_town = districts.groupby("town")[[f"people_{year}" for year in PEOPLE_YEARS]].sum().reindex(towns["town"], fill_value=0.0)
    report.add(all(np.allclose(by_town[f"people_{year}"], towns[f"one_{year}"], atol=0.05) for year in PEOPLE_YEARS), "地区の和＝まち（2025〜2050 年）", f"{len(districts):,} 行")
    report.add(all(close(lines[f"only_{year}"].sum(), towns[f"one_{year}"].sum(), 30) for year in PEOPLE_YEARS), "路線の和＝まち（2025〜2050 年）", f"{len(lines):,} 路線")
    report.add(lines["id"].is_unique and lines["key"].is_unique and bool(lines["id"].str.fullmatch(r"[0-9a-f]{10}").all()), "路線の番号が重ならない")
    report.add(set(districts["line"]) <= set(lines["id"]), "地区の表の路線が、路線の表にある")
    checked = lines["checked_on"].notna()
    report.add(not (checked & (lines["source"] == "timetable")).any() and close(lines.loc[checked, f"only_{PEOPLE_YEARS[0]}"].sum(), meta["oneChecked"], 30),
               "確かめた日は、時刻表の無い路線にだけ付く。人の和＝全国", f"{int(checked.sum()):,} 路線・{meta['oneChecked']:,} 人")
    national = pd.read_parquet(out / "national_lines.parquet", columns=["stop", "reason", "key"])
    used = national["reason"] == ""
    report.add(bool((national["key"].notna() == used).all()) and set(national.loc[used, "key"]) <= set(lines["key"]), "国のデータの行は、使ったか、わけのどれか",
               f"{len(national):,} 行・使った {int(used.sum()):,}")


# --- 4. 分け方の数え直し ----------------------------------------------------------------------------------------


def haversine_m(lon: float, lat: float, lons: np.ndarray, lats: np.ndarray) -> np.ndarray:
    a, b = np.radians(lat), np.radians(lats)
    half = np.sin((b - a) / 2) ** 2 + np.cos(a) * np.cos(b) * np.sin(np.radians(lons - lon) / 2) ** 2
    return 2 * EARTH_M * np.arcsin(np.sqrt(half))


def within_box(lon: float, lat: float, lons: np.ndarray, lats: np.ndarray, radius_m: float) -> np.ndarray:
    """球面の式を当てる前に、四角で絞った候補の番号。"""
    reach = radius_m * 1.05 / 111_000
    return np.flatnonzero((np.abs(lats - lat) <= reach) & (np.abs(lons - lon) <= reach / np.cos(np.radians(lat))))


def running_stations() -> pd.DataFrame:
    """いま列車の来る駅の経度緯度（`transit_stations.py` とは別に書いた）。"""
    stations = pd.read_csv(STATION_DATASET_CSV, usecols=["grp", "station_name", "operators", "lon", "lat"])
    years = pd.read_csv(STATION_YEARS_CSV)
    latest = max(column for column in years.columns if column.startswith("present_"))
    alive = set(pd.read_csv(LINE_STATIONS_CSV)["grp"]) | set(years.loc[years[latest].astype(str) == "True", "grp"])
    status = {(row.operator, name): row.status for row in pd.read_csv(RAIL_CHANGES_CSV).itertuples() for name in row.stations.split("・")}
    now = [next((status[(company, name)] for company in companies.split("・") if (company, name) in status), "opened" if grp in alive else "closed")
           for grp, name, companies in zip(stations["grp"], stations["station_name"], stations["operators"], strict=True)]
    return stations.assign(now=now)


def line_stops(out: Path, stations: pd.DataFrame) -> pd.DataFrame:
    """停留所 × 路線の経度緯度と、路線の鍵：時刻表・国のデータの使った行・列車の代わりのバス。"""
    rows = pd.read_parquet(out / "stops_internal.parquet")
    rows = rows[rows["route_type"].isin(BUS_ROUTE_TYPES) & ~rows["booked"] & ~rows["long_haul"]]
    national = pd.read_parquet(out / "national_lines.parquet", columns=["stop", "reason", "key"]).query("reason == ''")
    places = read_stops_2022(NATIONAL_STOPS_2022_ZIP)[["lon", "lat"]].iloc[national["stop"]]
    buses = [(row.operator, name, f"{row.operator}｜{row.line}") for row in pd.read_csv(RAIL_CHANGES_CSV).itertuples() if row.bus == 1 for name in row.stations.split("・")]
    replaced = stations.assign(operator=stations["operators"].str.split("・")).explode("operator").merge(
        pd.DataFrame(buses, columns=["operator", "station_name", "key"]), on=["operator", "station_name"])
    return pd.concat([
        rows[["lon", "lat", "key"]], places.assign(key=national["key"].to_numpy()), replaced[["lon", "lat", "key"]],
    ], ignore_index=True).assign(key=lambda table: table["key"].str.replace(SPLIT_MARK, "", regex=True))


def sample_towns(cells: pd.DataFrame) -> list[str]:
    rest = sorted(set(cells["town"]) - set(ALWAYS))
    return [*ALWAYS, *random.Random(SEED).sample(rest, RANDOM_TOWNS)]


def lon_lat(cells: pd.DataFrame) -> pd.DataFrame:
    """セルの中心の経度緯度（行と列の番号から。平面の座標は使わない）。"""
    return cells.assign(lat=(cells["row"] + 0.5) / CELLS_PER_DEG_LAT, lon=PRIMARY_LON_ORIGIN_DEG + (cells["col"] + 0.5) / CELLS_PER_DEG_LON)


def recount_places(cells: pd.DataFrame, stops: pd.DataFrame, stations: pd.DataFrame) -> tuple[list[str], int]:
    """見本のセルごとに、駅の近さと、500m 以内に来る路線を計り直す。違いの一覧と、見たセルの数。境目ちょうど（±MARGIN）は見ない。"""
    lons, lats, keys = stops["lon"].to_numpy(), stops["lat"].to_numpy(), stops["key"].to_numpy()
    station_lons, station_lats = stations["lon"].to_numpy(), stations["lat"].to_numpy()
    wrong: list[str] = []
    for cell in cells.itertuples():
        near = within_box(cell.lon, cell.lat, station_lons, station_lats, STATION_WALK_M)
        station_m = haversine_m(cell.lon, cell.lat, station_lons[near], station_lats[near]).min(initial=np.inf)
        if abs(station_m / STATION_WALK_M - 1) > MARGIN and (station_m <= STATION_WALK_M) != (cell.kind == "rail"):
            wrong.append(f"駅 {cell.town} {station_m:.0f}m {cell.kind}")
        around = within_box(cell.lon, cell.lat, lons, lats, STOP_WALK_M)
        stop_m = haversine_m(cell.lon, cell.lat, lons[around], lats[around])
        sure, maybe = set(keys[around[stop_m <= STOP_WALK_M * (1 - MARGIN)]]), set(keys[around[stop_m <= STOP_WALK_M * (1 + MARGIN)]])
        if not sure <= cell.found <= maybe:
            wrong.append(f"路線 {cell.town} 足りない {sorted(sure - cell.found)[:2]} 余る {sorted(cell.found - maybe)[:2]}")
    return wrong, len(cells)


def found_lines(pairs: pd.DataFrame, sample: pd.DataFrame, lines: pd.DataFrame) -> list[set[str]]:
    """見本のセルごとに、表に書いてある来る路線（鍵。遠く離れた所の番号は取る）。"""
    named = pairs.merge(sample[["row", "col"]], on=["row", "col"]).join(lines, on="line")
    found = named.assign(key=named["key"].str.replace(SPLIT_MARK, "", regex=True)).groupby(["row", "col"])["key"].agg(set)
    return [found.get((row, col), set()) for row, col in zip(sample["row"], sample["col"], strict=True)]


def beside_cells(places: pd.DataFrame, chance: random.Random) -> pd.DataFrame:
    """`places`（表にあるセルの全部）のそばの、どちらの表にも無いセル。"""
    known = set(zip(places["row"], places["col"], strict=True))
    near = places.iloc[chance.sample(range(len(places)), 3 * RANDOM_EMPTY)]
    moved = [(int(row) + chance.randint(-BESIDE, BESIDE), int(col) + chance.randint(-BESIDE, BESIDE)) for row, col in zip(near["row"], near["col"], strict=True)]
    return pd.DataFrame(sorted(set(moved) - known), columns=["row", "col"]).sample(RANDOM_EMPTY, random_state=SEED, ignore_index=True)


def check_empty_cells(report: Report, out: Path, cells: pd.DataFrame) -> None:
    """人の住んでいないセルと、表に無いセルの、駅の近さと来る路線を計り直す。"""
    empties, lines = pd.read_parquet(out / "empty_cells.parquet"), pd.read_csv(out / "lines.csv", usecols=["id", "key"]).set_index("id")
    places = pd.concat([cells[["row", "col"]], empties[["row", "col"]]], ignore_index=True)
    report.add(not places.duplicated().any(), "人の住むセルと、住んでいないセルが重ならない", f"{len(cells):,}・{len(empties):,}")
    chosen = lon_lat(empties.sample(RANDOM_EMPTY, random_state=SEED, ignore_index=True)).assign(town="住んでいない所")
    chosen["found"] = found_lines(pd.read_parquet(out / "empty_cell_lines.parquet"), chosen, lines)
    absent = lon_lat(beside_cells(places, random.Random(SEED))).assign(town="表に無い所", kind="none")
    absent["found"] = [set() for _ in range(len(absent))]
    stations = running_stations()
    wrong, seen = recount_places(pd.concat([chosen, absent], ignore_index=True), line_stops(out, stations), stations[stations["now"] == "opened"])
    report.add(not wrong, "人の住んでいないセルと、表に無いセルの、駅の近さと来る路線（球面の距離で）", f"{seen:,} セル" + (f"・違い {len(wrong)}: {wrong[:3]}" if wrong else ""))


def expected_kind(cells: pd.DataFrame) -> pd.Series:
    """来る路線の数（`lines`）・駅の近さ・予約制から決まる分け方。"""
    kinds = np.select([cells["kind"] == "rail", cells["lines"] >= 2, (cells["lines"] == 1) & ~cells["booked"], cells["booked"]], ["rail", "many", "one", "booked"], "none")
    return pd.Series(kinds, index=cells.index)


def check_places(report: Report, out: Path, cells: pd.DataFrame) -> None:
    towns = sample_towns(cells)
    sample = lon_lat(cells[cells["town"].isin(towns)]).reset_index(drop=True)
    lines = pd.read_csv(out / "lines.csv", usecols=["id", "key", "bundled"]).set_index("id")
    every = pd.read_parquet(out / "cell_lines.parquet")
    pairs = every.merge(sample[["row", "col"]], on=["row", "col"]).join(lines, on="line")
    sample["found"] = found_lines(every, sample, lines)
    stations = running_stations()
    wrong, seen = recount_places(sample, line_stops(out, stations), stations[stations["now"] == "opened"])
    report.add(not wrong, "見本のまちの、駅の近さと来る路線（球面の距離で）", f"{len(towns)} まち・{seen:,} セル" + (f"・違い {len(wrong)}: {wrong[:3]}" if wrong else ""))
    on_weekdays = pairs[pairs["weekday"].isna() | (pairs["weekday"] > 0)]
    count = on_weekdays.groupby(["row", "col"]).agg(lines=("line", "nunique"), bundled=("bundled", "any"))
    counted = sample[["row", "col", "lines"]].merge(count, on=["row", "col"], how="left", suffixes=("", "_again")).fillna({"lines_again": 0, "bundled": False})
    again = np.where(counted["bundled"].astype(bool), np.maximum(counted["lines_again"], 2), counted["lines_again"])
    report.add(bool((again == counted["lines"]).all()), "見本のまちの、来る路線の数", f"違い {int((again != counted['lines']).sum())}")
    report.add(bool((expected_kind(cells) == cells["kind"]).all()), "全国のセルの分け方が、路線の数・駅・予約制から決まるとおり", f"{len(cells):,} セル")


# --- 5. 本数の数え直し --------------------------------------------------------------------------------------------


def read_csv(archive: zipfile.ZipFile, name: str) -> list[dict[str, str]]:
    member = next((entry for entry in archive.namelist() if entry.split("/")[-1] == name), None)
    if member is None:
        return []
    text = archive.read(member).decode("utf-8-sig")
    return [{(key or "").strip(): (value or "").strip() for key, value in row.items() if key is not None} for row in csv.DictReader(io.StringIO(text))]


def services_on(day: date, weekly: list[dict[str, str]], exceptions: dict[str, dict[str, str]]) -> set[str]:
    text, name = f"{day:%Y%m%d}", day.strftime("%A").lower()
    running = {row["service_id"] for row in weekly if row[name] == "1" and row["start_date"] <= text <= row["end_date"]}
    changed = exceptions.get(text, {})
    return (running | {service for service, kind in changed.items() if kind == "1"}) - {service for service, kind in changed.items() if kind == "2"}


def common_week(trips: list[dict[str, str]], weekly: list[dict[str, str]], exceptions: dict[str, dict[str, str]]) -> tuple[frozenset[str], ...]:
    """月〜金に走る `service_id`。期間と、曜日の表の期間の両方に入る週のうち、いちばん多く繰り返す形（同じ回数なら便の多い形）。"""
    size = Counter(trip["service_id"] for trip in trips)
    first, last = (pick(day for row in weekly if len(day := row[name]) == 8) for pick, name in ((min, "start_date"), (max, "end_date")))
    days = [WINDOW[0] + timedelta(k) for k in range((WINDOW[1] - WINDOW[0]).days - 3)]
    mondays = [day for day in days if day.weekday() == 0 and first <= f"{day:%Y%m%d}" and f"{day + timedelta(4):%Y%m%d}" <= last]
    weeks = [tuple(frozenset(services_on(monday + timedelta(k), weekly, exceptions)).intersection(size) for k in range(5)) for monday in mondays]
    times = Counter(weeks)
    return max(weeks, key=lambda week: (times[week], sum(size[service] for day in week for service in day)), default=(frozenset(),) * 5)


def boarding(calls: list[dict[str, str]]) -> dict[str, set[tuple[str, str]]]:
    """便 → 乗れる（停留所, 時刻）。便の終点と降車専用を除く。"""
    last: dict[str, int] = defaultdict(int)
    for call in calls:
        last[call["trip_id"]] = max(last[call["trip_id"]], int(call["stop_sequence"]))
    leaves: dict[str, set[tuple[str, str]]] = defaultdict(set)
    for call in calls:
        if int(call["stop_sequence"]) < last[call["trip_id"]] and call.get("pickup_type", "") != "1":
            leaves[call["trip_id"]].add((call["stop_id"], call.get("departure_time", "")))
    return leaves


def departures(path: Path) -> dict[str, float]:
    """停留所ごとの、平日 1 日あたりの便の数（上りと下りの合計・全部の路線）。1 つの路線に、停留所も時刻も同じ便が 2 つ載っていれば 1 本と数える。"""
    with zipfile.ZipFile(path) as archive:
        weekly, trips, calls = (read_csv(archive, f"{name}.txt") for name in ("calendar", "trips", "stop_times"))
        exceptions: dict[str, dict[str, str]] = defaultdict(dict)
        for row in read_csv(archive, "calendar_dates.txt"):
            exceptions[row["date"]][row["service_id"]] = row["exception_type"]
    week, leaves = common_week(trips, weekly, exceptions), boarding(calls)
    runs: dict[tuple[str, frozenset[tuple[str, str]]], set[int]] = defaultdict(set)
    for trip in trips:
        runs[trip["route_id"], frozenset(leaves[trip["trip_id"]])] |= {k for k, services in enumerate(week) if trip["service_id"] in services}
    total: dict[str, float] = defaultdict(float)
    for (_, called), working in runs.items():
        for stop in {stop for stop, _ in called}:
            total[stop] += len(working) / 5
    return total


def check_trips(report: Report, out: Path, folder: Path) -> None:
    """数え直した便の数（上り＋下り）は、片道の本数の合計以上で、2 倍以下。上りと下りで停留所が分かれていれば、ぴったり同じ。

    2 倍を超えるのは、便の向きが 3 つ以上に分かれる停留所と、ほとんど同じ便が 2 度載っている停留所（冬の便と夏の便など。作る側は 1 本と数える）
    だけなので、`BELOW_HALF_SHARE` まで許す。
    """
    feeds = pd.read_csv(out / "feeds.csv", keep_default_na=False)
    able = feeds[(feeds["used"] == "使う") & (feeds["basis"] == "window")]["key"].tolist()
    rows = pd.read_parquet(out / "stops_internal.parquet")
    simple = [key for key in able if is_simple(folder / "feeds" / f"{key}.zip")]
    more, less, exact, seen = [], [], 0, 0
    for key in random.Random(SEED).sample(simple, RANDOM_FEEDS):
        total = departures(folder / "feeds" / f"{key}.zip")
        for stop, one_way in rows[rows["feed"] == key].groupby("stop_id")["weekday"].sum().items():
            seen, exact = seen + 1, exact + close(one_way, total[stop], 0.01)
            shown = f"{key} {stop}: 片道 {one_way:.1f}・上下 {total[stop]:.1f}"
            more += [shown] if one_way > total[stop] + 0.01 else []
            less += [shown] if total[stop] > 2 * one_way + 0.01 else []
    report.add(not more and len(less) <= BELOW_HALF_SHARE * seen, "見本のフィードの便の数（csv で読み直し）",
               f"{RANDOM_FEEDS} フィード・{seen:,} 停留所・うち上下の合計とぴったり同じ {exact:,}・半分に届かない {len(less)}" + (f"・違い {more[:3]}" if more else ""))


def is_simple(path: Path) -> bool:
    """数え直しやすいフィードか：曜日の表に行があり、「10 分おき」の書き方と、予約の要る便が無い。"""
    with zipfile.ZipFile(path) as archive:
        names = {entry.split("/")[-1] for entry in archive.namelist()}
        if "frequencies.txt" in names or not {"stop_times.txt", "trips.txt"} <= names or not read_csv(archive, "calendar.txt"):
            return False
        return not any(row.get("pickup_type") == "2" or row.get("pickup_booking_rule_id") for row in read_csv(archive, "stop_times.txt"))


# --- 6・7. 国の調査・前の結果との比べ ------------------------------------------------------------------------------------


def check_survey(report: Report, cells: pd.DataFrame) -> None:
    people = cells[people_column(PEOPLE_YEARS[0])]
    percent = 100 * people[(cells["kind"] != "rail") & (cells["lines"] > 0)].sum() / people.sum()
    report.add(abs(percent - SURVEY_PERCENT) <= SURVEY_MARGIN, "駅まで 1km 以上・バス停まで 500m 未満の割合が、国の調査と近い", f"{percent:.1f}%（国の調査の世帯は {SURVEY_PERCENT:.0f}%）")


def show_moves(before: Path, after: Path) -> None:
    old, new = (pd.read_csv(folder / "towns.csv", dtype={"town": str}).set_index("town")["one"] for folder in (before, after))
    moved = new.sub(old, fill_value=0.0)
    large = moved[moved.abs() >= MOVED_PEOPLE].sort_values(key=lambda values: -values.abs())
    print(f"\n前の結果との比べ：全国 {old.sum():,.0f} → {new.sum():,.0f} 人・{MOVED_PEOPLE:,} 人以上動いたまち {len(large)}")
    for town, people in large.head(MOVED_SHOWN).items():
        print(f"  {town}  {old.get(town, 0):,.0f} → {new.get(town, 0):,.0f}（{people:+,.0f}）")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", type=Path, default=OUT_DIR, help="build_transit.py の出力の場所")
    parser.add_argument("--before", type=Path, default=None, help="比べる、前の出力の場所")
    args = parser.parse_args()
    folder = RAW_DIR / json.loads((args.out / "meta.json").read_text(encoding="utf-8"))["snapshot"]
    report, cells = Report(), with_people(args.out)
    check_records(report, args.out, folder)
    check_secrets(report, args.out, folder)
    check_public(report, args.out)
    check_people(report, args.out, cells)
    check_lines(report, args.out)
    check_places(report, args.out, cells)
    check_empty_cells(report, args.out, cells)
    check_trips(report, args.out, folder)
    check_survey(report, cells)
    if args.before is not None:
        show_moves(args.before, args.out)
    print(f"\n{'全 PASS' if report.failed == 0 else f'{report.failed} 件 FAIL'}")
    return 1 if report.failed else 0


if __name__ == "__main__":
    raise SystemExit(main())

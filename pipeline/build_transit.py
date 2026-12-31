"""まちごとに「来る路線の数」と人を数える（2026-12-27・PR-1 データ）。決まりは `transit_rules.py`、データの説明は `docs/transit_data.md`。

1. 数える（`gtfs_counts.py`）：取った時刻表（`fetch_transit_feeds.py`）を 1 つずつ、停留所 × 路線の本数にする
2. 外す：1 年より前に終わったもの・2 つの置き場で重なるもの・高速バス
3. 合わせる（`transit_national.py`・`transit_match.py`）：時刻表の無い路線を国のバス停データから足し、列車の代わりのバスも足す
4. 分ける（`transit_cells.py`）：250m のセルごとに、歩いて行ける路線を数えて 5 つに分ける。駅は、いま列車の来る駅だけ（`transit_stations.py`）
5. まとめる（`transit_tables.py`）：まち・地区 × 路線・路線の表

    python3 pipeline/build_transit.py                       # いちばん新しい日の時刻表で（約 2 分。4 年前の時刻表も要る：--only past）
    python3 pipeline/build_transit.py --snapshot 20261227   # 日を選ぶ

出力（`data/derived/transit/`・gitignore）。**DB に入れるのは、`meta.json` まで**（`load_transit.py`）：

- `towns.csv`：まち（市区町村・区）ごとの人（5 つの分け方・75 歳以上・2050 年まで）・路線の数・交通カバー率のもと
- `districts.csv`：1 路線だけの場所の、地区 × 路線ごとの人・洪水の想定区域の人・面積・平日と土日の本数
- `lines.csv`：路線ごとの本数・始発と終発・沿線の人・その路線しか来ない場所の人・時刻表の無い路線を確かめた日（`checked_on`）
- `cells.parquet`：人のいるセルごとの分け方／`cell_lines.parquet`：セル × 来る路線
- `empty_cells.parquet`・`empty_cell_lines.parquet`：人の住んでいないセルのうち、歩いて行ける公共交通のある所の、同じもの（人は数えない。
  地図のどこを押しても、来る路線を答えるため）
- `closed_stations.csv`：駅の一覧のうち、いま列車の来ない駅（「いちばん近い駅」に選ばない）
- `feeds.csv`：使った時刻表と許諾・出典（画面の `/data` に出す）／`meta.json`：全国の値と、数えた条件
- `stops_internal.parquet`：停留所 × 路線の本数。**外に出さない**（ODPT の基本ライセンスは、元のデータの大部分を復元できる形での公開を禁じている）
- `national_lines.parquet`：国のバス停データの停留所 × 路線を、使ったか・使わなかったわけ（`validate_transit.py` が読む）
- `audit_links.csv`：名前では時刻表と結べないのに、停留所がよく重なる会社（`decided` が空のものは、人が見て `transit_operator_links.csv` に書く）
- `audit_lines.csv`：会社の時刻表に無いので「無くなった」とみなし、まだ調べていない路線（走っているものがあれば `transit_lines_checked.csv` に書く）

このあと `python3 pipeline/validate_transit.py` で確かめる。
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from collections.abc import Callable, Iterable
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass, replace
from datetime import date, datetime, timedelta, timezone
from itertools import repeat
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from area_mesh import to_albers  # noqa: E402
from bus_national import read_stops_2010, read_stops_2022  # noqa: E402
from fetch_transit_feeds import NOT_TAKEN, OK, read_manifest, snapshots  # noqa: E402
from gtfs_counts import count_feed  # noqa: E402
from gtfs_tables import STOPS_ONLY, FeedError, open_archive, read_table  # noqa: E402
from transit_cells import cell_lines, classify, load_cells, reached_empty_cells  # noqa: E402
from transit_links import Overlap, read_links  # noqa: E402
from transit_match import JAPAN_LAT, Network, build_network, repeated_feeds, timetable_companies  # noqa: E402
from transit_names import company_key  # noqa: E402
from transit_national import Timetable, decide, read_checked, unlisted_lines  # noqa: E402
from transit_places import with_districts  # noqa: E402
from transit_rules import (  # noqa: E402
    ALLOWED_LICENSES,
    BUS_ROUTE_TYPES,
    CHECKED_LINES_CSV,
    CLASSES,
    MOVED_FEEDS,
    NATIONAL_STOPS_2010_DIR,
    NATIONAL_STOPS_2022_ZIP,
    OPERATOR_LINKS_CSV,
    OUT_DIR,
    PAST_DIR,
    PAST_WINDOW,
    PEOPLE_YEARS,
    RAW_DIR,
    ROOT,
    STALE_AFTER_DAYS,
    TRIP_STEPS,
    WINDOW,
)
from transit_sources import FLEX, SOURCE_ORDER  # noqa: E402
from transit_stations import stations_now, without_trains  # noqa: E402
from transit_tables import (  # noqa: E402
    ELDERLY,
    ONE_PERSON,
    PEOPLE,
    district_table,
    few_stops_towns,
    line_output,
    rounded,
    town_table,
    weighted_median,
    with_trips,
)

JST = timezone(timedelta(hours=9))
#: 並べて数えるフィードの数（メモリ 8GB の Mac で余裕のある数）。
WORKERS = 4
#: 使ったフィードの扱い（`feeds.csv` の `used`）と、列。
USED, STOPS_USED = "使う", "使う（乗り場だけ）"
FEED_COLUMNS: tuple[str, ...] = (
    "key", "source", "used", "operator", "name", "license", "license_url", "redistribute", "credit_url", "page", "url", "valid_from", "valid_to", "version",
    "fetched_at", "basis", "note",
)
#: 「1 路線だけの場所に住む人が、これ以上いるまち」の数を出す境目。
TOWN_STEPS: tuple[int, ...] = (100, 1000)


@dataclass(frozen=True)
class Counted:
    """数えたあとのフィード 1 つ。`rows` は停留所 × 路線（数えられなければ None）、`problem` は使わない理由。"""

    key: str
    rows: pd.DataFrame | None
    basis: str = ""
    span: tuple[date, date] | None = None
    problem: str = ""


# --- 1. 数える --------------------------------------------------------------------------------------


def count_one(path: Path, window: tuple[date, date]) -> Counted:
    """zip 1 つを数える（別の処理で動く）。"""
    try:
        counts = count_feed(path, window)
    except FeedError as error:
        return Counted(path.stem, None, problem=str(error))
    return Counted(path.stem, counts.rows, counts.days.basis, counts.span)


def count_all(folder: Path, keys: list[str], window: tuple[date, date] = WINDOW) -> list[Counted]:
    paths = [folder / "feeds" / f"{key}.zip" for key in keys]
    with ProcessPoolExecutor(WORKERS) as pool:
        return list(pool.map(count_one, paths, repeat(window), chunksize=4))


def booking_points(folder: Path, keys: list[str]) -> np.ndarray:
    """予約制の交通（GTFS-Flex）の乗り場。1 つも無ければ、空の表。"""
    parts = [pd.DataFrame(columns=["stop_lat", "stop_lon"], dtype=float)]
    for key in keys:
        with open_archive(folder / "feeds" / f"{key}.zip", STOPS_ONLY) as archive:
            stops = read_table(archive, "stops.txt", ["stop_lat", "stop_lon"])
        if stops is not None:
            parts.append(stops.apply(pd.to_numeric, errors="coerce").dropna())
    table = pd.concat(parts, ignore_index=True)
    return np.column_stack(to_albers(table["stop_lon"].to_numpy(), table["stop_lat"].to_numpy()))


# --- 2. 外す ------------------------------------------------------------------------------------------


def without_stale(counted: list[Counted], taken_on: date) -> list[Counted]:
    """有効期間が、取った日より 1 年より前に終わったフィードは使わない。"""
    limit = taken_on - timedelta(STALE_AFTER_DAYS)
    return [
        replace(item, rows=None, problem=f"有効期間が {item.span[1]} に終わっている") if item.span is not None and item.span[1] < limit else item
        for item in counted
    ]


def stop_lines(counted: list[Counted]) -> pd.DataFrame:
    """使うフィードの停留所 × 路線を 1 つの表に（正積図法の座標と、比べる形の事業者名を足す）。"""
    rows = pd.concat([item.rows.assign(feed=item.key) for item in counted if item.rows is not None], ignore_index=True)
    rows = rows[rows["lat"].between(*JAPAN_LAT) & rows["lon"].notna()].reset_index(drop=True)
    x, y = to_albers(rows["lon"].to_numpy(), rows["lat"].to_numpy())
    return rows.assign(x=x, y=y, operator=rows["agency"].map(company_key))


def past_rows() -> tuple[pd.DataFrame, dict[str, str]]:
    """4 年前の時刻表の停留所 × 路線（いまと同じ数え方）と、フィード → 出している組織。"""
    folder = PAST_DIR / f"{PAST_WINDOW[0]:%Y%m%d}"
    publishers = {row["key"]: row["operator"] for row in read_manifest(folder) if row["status"] == OK}
    return stop_lines(count_all(folder, list(publishers), PAST_WINDOW)), publishers


def still_published(past: pd.DataFrame, feeds: Iterable[str]) -> pd.DataFrame:
    """昔の時刻表のうち、いまも同じフィードが出ているもの。いまの版に無い停留所は、無くなったと言える（路線がほかへ移っただけのフィードを除く）。"""
    return past[past["feed"].isin(set(feeds) - set(MOVED_FEEDS))]


def source_order(taken: Iterable[dict[str, str]]) -> list[str]:
    """重なったときに先に使う順：置き場の順 → 新しい順（はじまりの日）→ 鍵の順。"""
    newest = sorted(sorted(taken, key=lambda row: row["key"]), key=lambda row: row["valid_from"], reverse=True)
    return [row["key"] for row in sorted(newest, key=lambda row: SOURCE_ORDER.index(row["key"].split("__")[0]))]


# --- 5. まとめる ----------------------------------------------------------------------------------------


def used_as(row: dict[str, str], results: dict[str, Counted], repeated: dict[str, str]) -> str:
    """使ったか（`USED`・`STOPS_USED`）、使わなかったわけ。"""
    if row["status"] != OK:
        return row["status"]
    if row["key"] in repeated:
        return f"同じ中身: {repeated[row['key']]}"
    return STOPS_USED if row["source"] == FLEX else results[row["key"]].problem or USED


def feed_table(manifest: list[dict[str, str]], counted: list[Counted], repeated: dict[str, str], rows: pd.DataFrame) -> pd.DataFrame:
    """使った時刻表の一覧（許諾・出典・使わなかったわけ）。`redistribute` が False のものは、停留所の一覧を元に戻せる形で出してはいけない。"""
    results = {item.key: item for item in counted}
    licenses = {item.name: item for item in ALLOWED_LICENSES.values()}
    table = pd.DataFrame(manifest).assign(used=[used_as(row, results, repeated) for row in manifest])
    known = [licenses.get(name) for name in table["license"]]
    table = table.assign(basis=[results[key].basis if key in results else "" for key in table["key"]],
                         license_url=[item.url if item else "" for item in known], redistribute=[bool(item and item.redistribute) for item in known])
    sizes = rows.groupby("feed").agg(stops=("stop_id", "nunique"), lines=("line_id", "nunique"))
    return table[list(FEED_COLUMNS)].merge(sizes, left_on="key", right_index=True, how="left").fillna({"stops": 0, "lines": 0}).astype({"stops": int, "lines": int})


def share(part: float, whole: float) -> float:
    return round(part / whole, 4) if whole else 0.0


def people_in(cells: pd.DataFrame, chosen: pd.Series, column: str = PEOPLE) -> float:
    return float(cells.loc[chosen, column].sum())


def trips_summary(one: pd.DataFrame) -> dict[str, object]:
    """1 路線だけの場所の本数（時刻表のある所）：まん中の人の平日の本数・1 日 5 本以下・土曜や日曜に 1 本も来ない人の割合。"""
    timed = one[one["timed"]]
    known = timed[timed["saturday"].notna() & timed["sunday"].notna()]
    none = {day: known[day] == 0 for day in ("saturday", "sunday")}
    total = float(known[PEOPLE].sum())
    return {
        "oneTimed": round(float(timed[PEOPLE].sum())), "oneWeekdayMedian": round(weighted_median(timed["weekday"], timed[PEOPLE]), 1),
        "oneUpTo5": share(people_in(timed, timed["weekday"] <= TRIP_STEPS[0]), float(timed[PEOPLE].sum())),
        "oneNoSaturday": share(people_in(known, none["saturday"]), total), "oneNoSunday": share(people_in(known, none["sunday"]), total),
        "oneNoWeekend": share(people_in(known, none["saturday"] & none["sunday"]), total),
    }


def national_summary(cells: pd.DataFrame, towns: pd.DataFrame, network: Network) -> dict[str, object]:
    """全国の値（画面の「まとめ」に出す数字）。"""
    one, people = cells[cells["kind"] == "one"], float(cells[PEOPLE].sum())
    return {
        "people": round(people), "byKind": {kind: round(people_in(cells, cells["kind"] == kind)) for kind in CLASSES},
        "oneShare": share(float(one[PEOPLE].sum()), people), "one75": round(float(one[ELDERLY].sum())),
        "oneByYear": {str(year): round(float(towns[f"one_{year}"].sum())) for year in PEOPLE_YEARS},
        "one75ByYear": {str(year): round(float(towns[f"one75_{year}"].sum())) for year in PEOPLE_YEARS},
        "oneFlood": round(float((one[PEOPLE] * one["flood"]).sum())), **trips_summary(one),
        "oneChecked": round(people_in(one, network.lines["checked_on"].to_numpy()[one["only"]] != "")),
        "towns": len(towns), "townsWithOne": int((towns["one"] >= ONE_PERSON).sum()),
        **{f"townsOver{people}": int((towns["one"] >= people).sum()) for people in TOWN_STEPS},
        "zeroTowns": {kind: int((towns["zero"] == kind).sum()) for kind in ("served", "other")}, "fewStopsTowns": int(towns["few_stops"].sum()),
        "lines": counts_of(network.lines["source"]),
    }


def counts_of(values: pd.Series) -> dict[str, int]:
    return {str(key): int(value) for key, value in values.value_counts().items()}


def meta(folder: Path, feeds: pd.DataFrame, rows: pd.DataFrame, decided: pd.DataFrame, summary: dict[str, object]) -> dict[str, object]:
    """数えた条件と、使ったデータの大きさ。`basis` は、代表の週を期間の中（window）・前（past）・後（future）のどこから選んだか。"""
    used = feeds[feeds["used"].isin([USED, STOPS_USED])]
    return {
        "builtAt": datetime.now(JST).isoformat(timespec="seconds"), "snapshot": folder.name, "window": [day.isoformat() for day in WINDOW],
        "feeds": {"used": len(used), "bySource": counts_of(used["source"]), "byLicense": counts_of(used["license"]), "basis": counts_of(used.loc[used["used"] == USED, "basis"])},
        "operators": int(rows.loc[rows["route_type"].isin(BUS_ROUTE_TYPES), "operator"].nunique()),
        "timetableStops": int(rows.drop_duplicates(["feed", "stop_id"]).shape[0]), "nationalRows": counts_of(decided["reason"].replace("", "使う")),
        "national": summary,
    }


# --- 実行 ----------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Timetables:
    """時刻表の数えた結果。`manifest`＝取った記録の全部、`taken`＝取れたもの、`every`＝使えるフィードの停留所 × 路線、`rows`＝そこから重なるフィード
    （`repeated`）を外したもの。"""

    manifest: list[dict[str, str]]
    taken: list[dict[str, str]]
    counted: list[Counted]
    every: pd.DataFrame
    rows: pd.DataFrame
    repeated: dict[str, str]


def stopwatch() -> Callable[[str], None]:
    """はじめからの秒を付けて、進み具合を出す。"""
    started = time.time()
    return lambda text: print(f"[{time.time() - started:4.0f}s] {text}", flush=True)


def taken_feeds(manifest: list[dict[str, str]], allow_missing: bool) -> list[dict[str, str]]:
    """取れたフィードの記録。取れなかったものがあれば止まる（黙って国のデータに替わり、値がずれるため）。"""
    missing = [row["key"] for row in manifest if row["status"].startswith(NOT_TAKEN)]
    if missing and not allow_missing:
        raise SystemExit(f"取れなかった時刻表が {len(missing)} ある（{'、'.join(missing[:5])}…）。取り直すか、--allow-missing を付ける")
    return [row for row in manifest if row["status"] == OK]


def read_timetables(folder: Path, allow_missing: bool = False) -> Timetables:
    """取ったフィードを数え、期限の切れたものと、重なるものを外す。"""
    manifest = read_manifest(folder)
    taken = taken_feeds(manifest, allow_missing)
    timetables = [row for row in taken if row["source"] != FLEX]
    counted = without_stale(count_all(folder, [row["key"] for row in timetables]), datetime.strptime(folder.name, "%Y%m%d").date())
    every = stop_lines(counted)
    repeated = repeated_feeds(every, source_order(timetables))
    return Timetables(manifest, taken, counted, every, every[~every["feed"].isin(repeated)].reset_index(drop=True), repeated)


def make_network(folder: Path, times: Timetables, national: pd.DataFrame, rail_buses: pd.DataFrame) -> tuple[Network, pd.DataFrame, Overlap]:
    """時刻表・国のデータ・列車の代わりのバス・予約制の乗り場を合わせる。国のデータの行ごとの判断（`key` は使った行の路線）も返す。"""
    past, publishers = past_rows()
    before = timetable_companies(still_published(past, times.every["feed"]), publishers)
    table = Timetable(times.rows, timetable_companies(times.rows, {row["key"]: row["operator"] for row in times.taken}), before)
    decided, overlap = decide(national, table, read_links(OPERATOR_LINKS_CSV), read_checked(CHECKED_LINES_CSV))
    network = build_network(times.rows, decided, rail_buses)
    flex = booking_points(folder, [row["key"] for row in times.taken if row["source"] == FLEX])
    return replace(network, booked=np.vstack([network.booked, flex])), decided.assign(key=network.national_keys), overlap


@dataclass(frozen=True)
class Built:
    """作った表の全部。"""

    cells: pd.DataFrame
    pairs: pd.DataFrame
    empties: pd.DataFrame
    empty_pairs: pd.DataFrame
    closed: pd.DataFrame
    network: Network
    towns: pd.DataFrame
    feeds: pd.DataFrame
    rows: pd.DataFrame
    decided: pd.DataFrame
    overlap: Overlap
    result: dict[str, object]


def build(folder: Path, allow_missing: bool = False) -> Built:
    """取った日のフォルダ → 表の全部。"""
    say = stopwatch()
    times = read_timetables(folder, allow_missing)
    say(f"時刻表 {times.rows['feed'].nunique()} フィード・{len(times.rows):,} 行（重なり {len(times.repeated)}・使えない {sum(item.rows is None for item in times.counted)}）")
    national, (stations, rail_buses) = read_stops_2022(NATIONAL_STOPS_2022_ZIP), stations_now()
    network, decided, overlap = make_network(folder, times, national, rail_buses)
    say(f"路線 {len(network.lines):,}（{counts_of(network.lines['source'])}）・国のデータの行 {counts_of(decided['reason'].replace('', '使う'))}")
    cells = load_cells(stations)
    pairs = cell_lines(cells, network.points)
    cells = with_districts(with_trips(classify(cells, network, pairs), network, pairs))
    towns = town_table(cells, network, pairs)
    towns = towns.assign(few_stops=few_stops_towns(cells, towns["town"], read_stops_2010(NATIONAL_STOPS_2010_DIR), national, times.rows))
    empties, empty_pairs = reached_empty_cells(cells, stations[["x", "y"]].to_numpy(dtype=float), network)
    say(f"セル {len(cells):,}（ほかに、人の住んでいない所 {len(empties):,}）・まち {len(towns):,}")
    feeds = feed_table(times.manifest, times.counted, times.repeated, times.every)
    result = meta(folder, feeds, times.rows, decided, national_summary(cells, towns, network))
    return Built(cells, pairs, empties, empty_pairs, without_trains(stations), network, towns, feeds, times.rows.assign(key=network.timetable_keys), decided, overlap, result)


def only_line(cells: pd.DataFrame, codes: np.ndarray) -> np.ndarray:
    """1 路線だけのセルの、路線の番号（ほかのセルは空）。"""
    return np.where(cells["only"] >= 0, codes[cells["only"].to_numpy().clip(min=0)], "")


def named_pairs(cells: pd.DataFrame, pairs: pd.DataFrame, codes: np.ndarray) -> pd.DataFrame:
    """セル × 路線：セルの行・列、路線の番号、本数。"""
    place = {name: cells[name].to_numpy()[pairs["cell"]] for name in ("row", "col")}
    return pairs.assign(**place, line=codes[pairs["line_no"]])[["row", "col", "line", "weekday", "saturday", "sunday"]]


def write_cells(out: Path, built: Built) -> None:
    """人のいるセルと、人の住んでいないセルの表（`line` は、1 路線だけのときの路線の番号）と、それぞれのセル × 路線。"""
    codes = built.network.lines["code"].to_numpy()
    kept = ["row", "col", "town", "district", "kind", "lines", "booked", "weekday", "saturday", "sunday", "line"]
    built.cells.assign(line=only_line(built.cells, codes))[kept].to_parquet(out / "cells.parquet", index=False)
    named_pairs(built.cells, built.pairs, codes).to_parquet(out / "cell_lines.parquet", index=False)
    built.empties.assign(line=only_line(built.empties, codes))[["row", "col", "kind", "lines", "booked", "line"]].to_parquet(out / "empty_cells.parquet", index=False)
    named_pairs(built.empties, built.empty_pairs, codes).to_parquet(out / "empty_cell_lines.parquet", index=False)


def write(out: Path, built: Built) -> None:
    """全部そろってから書き出す（途中で崩れたら、前の結果を残す）。"""
    out.mkdir(parents=True, exist_ok=True)
    write_cells(out, built)
    rounded(built.towns).to_csv(out / "towns.csv", index=False)
    rounded(district_table(built.cells, built.network)).to_csv(out / "districts.csv", index=False)
    rounded(line_output(built.cells, built.network, built.pairs)).to_csv(out / "lines.csv", index=False)
    built.closed.to_csv(out / "closed_stations.csv", index=False)
    built.feeds.to_csv(out / "feeds.csv", index=False)
    built.overlap.audit.to_csv(out / "audit_links.csv", index=False)
    unlisted_lines(built.decided).to_csv(out / "audit_lines.csv", index=False)
    built.decided.to_parquet(out / "national_lines.parquet", index=False)
    built.rows.to_parquet(out / "stops_internal.parquet", index=False)
    (out / "meta.json").write_text(json.dumps(built.result, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--snapshot", default=None, help="使う日（既定は取ってあるうち、いちばん新しい日）")
    parser.add_argument("--out", type=Path, default=OUT_DIR, help="書き出す場所（既定は data/derived/transit/）")
    parser.add_argument("--allow-missing", action="store_true", help="取れなかった時刻表があっても作る（その会社は国のデータで数える）")
    args = parser.parse_args()
    taken = snapshots()
    if not taken and args.snapshot is None:
        raise SystemExit(f"{RAW_DIR.relative_to(ROOT)} に時刻表がありません（先に python3 pipeline/fetch_transit_feeds.py）")
    built = build(RAW_DIR / args.snapshot if args.snapshot else taken[-1], args.allow_missing)
    write(args.out, built)
    print(json.dumps(built.result["national"], ensure_ascii=False, indent=1))
    print(f"書き出した → {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

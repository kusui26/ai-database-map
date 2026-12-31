"""時刻表と国のバス停データを 1 つの「停留所 × 路線」の表にする（2026-12-27・PR-1 データ）。

1. **同じ時刻表を 2 度数えない**：2 つの置き場（ODPT と GTFS データリポジトリ）に同じ中身を載せている事業者がある。
   停留所と路線が、先に入れたフィードにすべて入っていれば外す。同じ事業者でも、別の路線を別々に載せているものは両方使う。市町村のフィードと運行する
   会社のフィードの両方に載っている路線は、1 つにまとめる（`transit_links.listed_twice`）
2. **時刻表の無い路線を、国のデータから足す**：どの行を使うかは `transit_national.py` が決める。国のデータの中で 2 つの名前で載っている路線は
   1 つにまとめる（`transit_links.py`）
3. **列車の代わりのバス**を足す：長く止まっている区間の駅（`transit_stations.py`）
4. **遠く離れた所の、同じ番号の路線を分ける**：1 つの会社の「21」が、別のまちに 1 本ずつあることがある
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass

import numpy as np
import pandas as pd
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree

from transit_links import listed_twice, merged_lines
from transit_names import company_keys, is_bundle, joined_names, line_code
from transit_national import BOOKED, USED
from transit_rules import APART_M, AREA_NAMED_LINES, BUS_ROUTE_TYPES, FERRY_ROUTE_TYPE, OPERATOR_ALIASES

#: 日本の緯度の範囲（座標が 0 度などの停留所を外す）。
JAPAN_LAT = (20.0, 46.0)
#: 同じフィードとみなす条件：停留所のこの割合以上が、先に入れた同じ事業者の停留所からこの距離以内にあり、路線がすべて入っている。
SAME_FEED_STOP_SHARE = 0.95
SAME_FEED_STOP_M = 100.0
#: 路線の出どころ：時刻表・国のバス停データ・列車の代わりのバス（本数が分かるのは時刻表だけ）。
TIMETABLE, NATIONAL, RAIL_BUS = "timetable", "national", "rail_bus"
#: 離れた所の同じ番号の路線を分けるとき、停留所をまとめて見る升目の大きさ（m）。
BLOCK_M = 1000.0

#: 停留所 × 路線の表（時刻表と国のデータを合わせたもの）の列。本数は、国のデータでは空。
POINT_COLUMNS: tuple[str, ...] = ("x", "y", "line_no", "weekday", "saturday", "sunday")


@dataclass(frozen=True)
class Network:
    """数えるもとになる点。`points`＝定時のバス（停留所 × 路線）、`lines`＝路線、`booked`＝予約制の乗り場、`ports`＝船の港、
    `timetable_keys`・`national_keys`＝時刻表の定時のバスの行と、国のデータの使った行（`transit_national.decide` の行）→ 路線の鍵。"""

    points: pd.DataFrame
    lines: pd.DataFrame
    booked: np.ndarray
    ports: np.ndarray
    timetable_keys: pd.Series
    national_keys: pd.Series


def xy_of(table: pd.DataFrame) -> np.ndarray:
    return table[["x", "y"]].to_numpy(dtype=float)


# --- 1. 同じフィード -------------------------------------------------------------------------------


def repeated_feeds(rows: pd.DataFrame, order: Sequence[str]) -> dict[str, str]:
    """先に入れたフィードと中身が同じフィード → その相手。`order` は使いたい順。"""
    by_feed = {feed: part for feed, part in rows.groupby("feed", sort=False)}
    kept: dict[tuple[str, ...], list[str]] = {}
    repeated: dict[str, str] = {}
    for feed in (name for name in order if name in by_feed):
        part = by_feed[feed]
        operators = tuple(sorted(set(part["operator"])))
        others = [other for operator in operators for other in kept.get((operator,), [])]
        match = same_feed(part, {other: by_feed[other] for other in dict.fromkeys(others)})
        if match is not None:
            repeated[feed] = match
            continue
        for operator in operators:
            kept.setdefault((operator,), []).append(feed)
    return repeated


def same_feed(part: pd.DataFrame, others: Mapping[str, pd.DataFrame]) -> str | None:
    """中身がすべて入っている相手のフィード。1 つで足りなければ、同じ事業者のフィードを合わせて見る（相手は、いちばん重なるもの）。"""
    if not others:
        return None
    together = pd.concat(list(others.values()), ignore_index=True)
    lines = set(zip(together["operator"], together["line_id"], strict=True))
    if not set(zip(part["operator"], part["line_id"], strict=True)) <= lines:
        return None
    stops = xy_of(part.drop_duplicates("stop_id"))
    if (cKDTree(xy_of(together)).query(stops)[0] <= SAME_FEED_STOP_M).mean() < SAME_FEED_STOP_SHARE:
        return None
    return max(others, key=lambda other: float((cKDTree(xy_of(others[other])).query(stops)[0] <= SAME_FEED_STOP_M).mean()))


# --- 2〜4. 停留所 × 路線の表 ---------------------------------------------------------------------------


def timetable_companies(rows: pd.DataFrame, publishers: Mapping[str, str]) -> dict[str, np.ndarray]:
    """時刻表の会社名（比べる形）→ その停留所。事業者名のほか、フィードを出している組織の名前でも引けるようにする（市のバスの運行会社など）。"""
    stops = rows.drop_duplicates(["feed", "stop_id", "agency"])
    names = [
        {OPERATOR_ALIASES.get(name, name) for name in (*company_keys(agency), *company_keys(publishers.get(feed, "")))}
        for agency, feed in zip(stops["agency"], stops["feed"], strict=True)
    ]
    table = stops[["x", "y"]].assign(name=[sorted(group) for group in names]).explode("name").dropna().drop_duplicates()
    return {name: xy_of(part) for name, part in table.groupby("name")}


def timetable_points(rows: pd.DataFrame) -> pd.DataFrame:
    """時刻表の、定時のバスの停留所 × 路線。土日だけ走る路線も入る（`weekday` が 0）。"""
    bus = rows[rows["route_type"].isin(BUS_ROUTE_TYPES) & ~rows["booked"] & ~rows["long_haul"]]
    twice = listed_twice(bus)
    keys = ["｜".join(twice.get(pair, pair)) for pair in zip(bus["operator"], bus["line_id"], strict=True)]
    return bus.assign(source=TIMETABLE, key=keys, bundled=False, checked_on="")


def national_points(decided: pd.DataFrame) -> pd.DataFrame:
    """国のデータの、使うと決めた停留所 × 路線（`transit_national.decide`）。2 つの名前で載っている路線は 1 つにまとめる。"""
    used = decided[decided["reason"] == USED]
    pairs = merged_lines(used)
    area = [AREA_NAMED_LINES.match(f"{owner}｜{line}") is not None for owner, line in pairs]
    bundled = {line: is_bundle(line) for _, line in pairs}
    keyed = used.assign(source=NATIONAL, operator=used["owner"], key=[f"{owner}｜{line}（国）" for owner, line in pairs],
                        bundled=[bundled[line] or named for (_, line), named in zip(pairs, area, strict=True)])
    return keyed.assign(line=keyed["key"].map(shown_names(keyed)))


def shown_names(points: pd.DataFrame) -> dict[str, str]:
    """路線の鍵 → 表に出す名前。1 つにまとめた路線は、停留所の多い順に名前を並べる。"""
    sizes = points.groupby(["key", "line"], sort=False).size().reset_index(name="rows").sort_values("rows", ascending=False, kind="stable")
    return sizes.groupby("key", sort=False)["line"].agg(joined_names).to_dict()


def far_groups(blocks: pd.DataFrame) -> np.ndarray:
    """1 つの路線の升目（bx・by・feed）を、`APART_M` より離れた集まりに分ける。同じフィードの中は、離れていても 1 つ（便がつながっている）。"""
    near = cKDTree(blocks[["bx", "by"]].to_numpy(dtype=float) * BLOCK_M).query_pairs(APART_M, output_type="ndarray")
    first = blocks.reset_index(drop=True).groupby("feed")["bx"].transform(lambda part: part.index[0])
    linked = np.column_stack([first.dropna().index, first.dropna().to_numpy(dtype=np.int64)])
    edges = np.vstack([near, linked]).T
    return connected_components(coo_matrix((np.ones(edges.shape[1]), edges), shape=(len(blocks), len(blocks))), directed=False)[1]


def apart(points: pd.DataFrame) -> pd.Series:
    """路線の鍵。遠く離れた集まりに分かれる路線は、大きい集まり（同じなら南西）から順に、2 つ目より後ろの鍵に番号を付ける。"""
    blocks = points[["key", "feed"]].assign(bx=(points["x"] // BLOCK_M), by=(points["y"] // BLOCK_M))
    grouped = blocks.groupby("key")[["bx", "by"]]
    spread = (grouped.max() - grouped.min()).max(axis=1) * BLOCK_M
    keys = points["key"].copy()
    for key, part in blocks[blocks["key"].isin(spread.index[spread > APART_M])].groupby("key"):
        small = part.drop_duplicates()
        group = part.merge(small.assign(group=far_groups(small)), on=["key", "feed", "bx", "by"], how="left").set_index(part.index)
        order = group.groupby("group").agg(rows=("bx", "size"), bx=("bx", "min"), by=("by", "min")).sort_values(["rows", "bx", "by"], ascending=[False, True, True])
        number = pd.Series(range(1, len(order) + 1), index=order.index)
        keys[part.index] = [key if n == 1 else f"{key}＃{n}" for n in group["group"].map(number)]
    return keys


def line_table(points: pd.DataFrame) -> pd.DataFrame:
    """路線ごとに 1 行：鍵・事業者・路線名（いちばん多く出る書き方）・出どころ・まとめた名前か・平日の本数（停留所でいちばん多い値）・時刻表の無い
    路線がいまも走っていると確かめた日（確かめていなければ空）。"""
    grouped = points.groupby("line_no")
    names = points.groupby(["line_no", "operator", "line"], sort=False).size().reset_index(name="rows")
    names = names.sort_values("rows", ascending=False, kind="stable").drop_duplicates("line_no").set_index("line_no")
    table = pd.DataFrame({
        "key": grouped["key"].first(), "operator": names["operator"], "line": names["line"], "source": grouped["source"].first(),
        "stops": grouped.size(), "weekday": grouped["weekday"].max(), "saturday": grouped["saturday"].max(), "sunday": grouped["sunday"].max(),
        "days": grouped["days"].max(), "bundled": grouped["bundled"].any(), "checked_on": grouped["checked_on"].max().fillna(""),
    })
    timed = points.dropna(subset=["first"]).groupby("line_no")
    codes = [line_code(key) for key in table["key"]]
    if len(set(codes)) != len(codes):
        raise ValueError("路線の番号が重なった（LINE_CODE_BYTES を増やす）")
    return table.assign(first=timed["first"].min(), last=timed["last"].max(), code=codes)


def build_network(rows: pd.DataFrame, decided: pd.DataFrame, rail_buses: pd.DataFrame) -> Network:
    """時刻表の行（重なりを外したもの）・国の停留所 × 路線（使わないわけを付けたもの）・列車の代わりのバスの乗り場 → 数えるもとになる点。"""
    timetable, national = timetable_points(rows), national_points(decided)
    points = pd.concat([timetable, national, rail_buses.assign(source=RAIL_BUS, bundled=False, feed=RAIL_BUS)], ignore_index=True)
    points["key"] = apart(points)
    ends = len(timetable), len(timetable) + len(national)
    timed, used = (pd.Series(points["key"].to_numpy()[part], index=table.index, dtype=object)
                   for part, table in ((slice(ends[0]), timetable), (slice(*ends), national)))
    points["line_no"] = pd.factorize(points["key"])[0]
    same_place = ["feed", "stop_id", "line_no", "x", "y"]
    summed = points.groupby(same_place, dropna=False, as_index=False, sort=False)[["weekday", "saturday", "sunday"]].sum(min_count=1)
    national_booked = xy_of(decided[decided["reason"] == BOOKED].drop_duplicates(["x", "y"]))
    booked = np.vstack([xy_of(rows[rows["booked"] & ~rows["long_haul"] & (rows["weekday"] > 0)]), national_booked])
    ports = xy_of(rows[rows["route_type"] == FERRY_ROUTE_TYPE])
    return Network(summed[list(POINT_COLUMNS)], line_table(points), booked, ports, timed, used)

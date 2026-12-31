"""フィード 1 つを、停留所 × 路線ごとの本数にする（2026-12-27・PR-1 データ）。

出すのは、ふつうの平日 1 日の本数（**片道**・月〜金の平均）と、ふつうの土曜・日曜の本数、始発と終発、走る平日の数、予約制かどうか。

**片道の数え方**：上りと下りを 1 つの停留所 ID で持つフィードがあり（国内のフィードの停留所の 4 分の 1）、そのまま足すと 2 倍に出る。
`direction_id` は空だったり、上りも下りも同じ番号だったりするので使わない。便の止まる順番の**全体**で見分ける——片方がこれから止まる停留所に、
もう片方がもう止まっていれば逆向き。隣の停留所だけでは決めない：団地の中を一方通行で回る路線では、駅へ行く便も駅から来た便も、同じ乗り場から
同じ次の停留所へ出る。多いほうの向きの本数を、その停留所の片道とする。同じ便が同じ停留所に 2 度止まっても、1 回と数える。

**名前の違う同じ路線**：右回りと左回り・上りと下り・深夜便に、別の路線名を付ける事業者がある。止まる停留所がほとんど同じ路線は、
本数を数える前に 1 つにまとめる（`merge_variants`）。まとめたあとで片道の本数を数えるので、右回りと左回りは足さない（起点を除く）。

**降車専用と終点は数えない**：そこからは乗れない。

**予約の要る便は、定時の本数に入れない**：1 つの路線に、予約の要る便と要らない便が混ざっていることがある。要らない便だけを定時の本数とし、
要る便が半分を超える停留所には、別に「予約制」の行（`booked`）を作る。
"""

from __future__ import annotations

import zipfile
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import date
from functools import cached_property
from math import ceil
from pathlib import Path

import numpy as np
import pandas as pd

from area_mesh import to_albers
from gtfs_days import WEEKDAYS, TypicalDays, pick_days
from gtfs_tables import Calendar, FeedError, open_archive, read_table
from transit_links import same_stops
from transit_names import PARENT_PREFIX, joined_names, line_label, parent_label, squash
from transit_rules import (
    BOOKED_FEEDS,
    BOOKED_PICKUP_TYPE,
    BOOKED_SHARE,
    BOOKED_WORDS,
    BROAD_PARENTS,
    DIRECTION_ENDING,
    LINE_PARTS,
    LONG_HAUL_GAP_M,
    LONG_HAUL_WORDS,
    LONG_LEG_M,
    LONG_LEG_SHARE,
    NO_PICKUP_TYPE,
    SAME_STOPS_SHARE,
    BookedFeed,
)

#: 便の重み（月〜金・土・日）の列。
SLOTS: tuple[str, ...] = ("d0", "d1", "d2", "d3", "d4", "d5", "d6")
TIME_DIGITS, MINUTE_DIGITS = 8, 5
#: 前後の停留所どうしの 2 倍と、これより遠くへ飛んで戻る停留所は、座標の誤りとみる（市内のバスの停留所が 1 つだけ、31km 先にあるフィードがある）。
STRAY_MARGIN_M = 1000.0
#: 1 便も走らないフィードで、予約制の割合を出すための、便の集まりの重み。
MIN_WEIGHT = 1e-9
SECONDS = (3600, 60, 1)

#: 1 行＝停留所 × 路線。`weekday`・`saturday`・`sunday` は片道の本数、`days` は走る平日の数（0〜5）、`times` は発車の時刻の全部（「07:05 08:10」）、
#: `long_haul` は高速バスなど。
ROW_COLUMNS: tuple[str, ...] = (
    "stop_id", "stop_name", "lat", "lon", "agency", "line_id", "line", "route_type",
    "weekday", "saturday", "sunday", "days", "first", "last", "times", "booked", "long_haul",
)


@dataclass(frozen=True)
class FeedCounts:
    """フィード 1 つの本数と、数えた日。"""

    rows: pd.DataFrame
    days: TypicalDays
    span: tuple[date, date]
    trips: int


# --- 路線（route → line） --------------------------------------------------------------------


def parent_ids(archive: zipfile.ZipFile) -> dict[str, str]:
    """route_id → 親路線 ID（GTFS-JP の `jp_parent_route_id`。`routes.txt` か `routes_jp.txt` に書く事業者がある）。

    「○○方面」は、行き先の向きで別々の路線をまとめたもの（バス停の案内のため）なので、親路線とみない。
    """
    found: dict[str, str] = {}
    for name in ("routes.txt", "routes_jp.txt"):
        table = read_table(archive, name, ["route_id", "jp_parent_route_id"])
        if table is not None:
            pairs = zip(table["route_id"], table["jp_parent_route_id"], strict=True)
            found |= {route: parent for route, parent in pairs if parent and not parent.endswith(DIRECTION_ENDING)}
    return found


def agency_names(archive: zipfile.ZipFile) -> tuple[dict[str, str], str]:
    """agency_id → 事業者名と、agency_id の無い路線に使う名前（いちばん上の事業者）。"""
    table = read_table(archive, "agency.txt", ["agency_id", "agency_name"])
    if table is None or table.empty:
        return {}, ""
    return dict(zip(table["agency_id"], table["agency_name"], strict=True)), str(table["agency_name"].iloc[0])


def line_names(archive: zipfile.ZipFile, routes: pd.DataFrame) -> list[str]:
    """路線の名前。名前の欄が空の路線は、便の行き先を並べて名前にする（「奥羽山荘／大曲バスターミナル」）。"""
    names = [line_label(long, short) for long, short in zip(routes["route_long_name"], routes["route_short_name"], strict=True)]
    if all(names):
        return names
    trips = read_table(archive, "trips.txt", ["route_id", "trip_headsign"])
    bound = {route: joined_names(sorted(set(part) - {""})) for route, part in trips.groupby("route_id")["trip_headsign"]} if trips is not None else {}
    return [name or bound.get(route, "") or route for name, route in zip(names, routes["route_id"], strict=True)]


def line_part(feed: str, name: str) -> str:
    """路線名のうち、1 つの路線を表す所（`LINE_PARTS`）。書き分けていないフィードと、形の合わない名前は、全部。"""
    found = LINE_PARTS[feed].search(name) if feed in LINE_PARTS else None
    return found.group(1).strip() if found else name


def line_id_of(feed: str, parent: str, name: str) -> str:
    """路線の鍵：親路線があればそれ、無ければ路線名。別々の路線をまとめた親路線（`BROAD_PARENTS`）には、路線名の中の、1 つの路線を表す所を足す。"""
    if not parent:
        return squash(name)
    part = BROAD_PARENTS[feed, parent].search(name) if (feed, parent) in BROAD_PARENTS else None
    return f"{PARENT_PREFIX}{parent}・{part.group(1)}" if part else f"{PARENT_PREFIX}{parent}"


def read_lines(archive: zipfile.ZipFile, feed: str) -> pd.DataFrame:
    """route_id → 事業者・路線（親路線か、路線名でまとめたもの）・表に出す名前・種別。"""
    columns = ["route_id", "agency_id", "route_short_name", "route_long_name", "route_type"]
    routes = read_table(archive, "routes.txt", columns)
    if routes is None:
        raise FeedError("表が無い: routes.txt")
    routes = routes.drop_duplicates("route_id")
    names, fallback = agency_names(archive)
    parents, label = parent_ids(archive), [line_part(feed, name) for name in line_names(archive, routes)]
    parent = [parents.get(route, "") for route in routes["route_id"]]
    return pd.DataFrame({
        "route_id": routes["route_id"],
        "agency": [names.get(agency, fallback) for agency in routes["agency_id"]],
        "line_id": [line_id_of(feed, own, name) for own, name in zip(parent, label, strict=True)],
        "line": label,
        "route_type": routes["route_type"],
    })


# --- 便（どの日に何本） ------------------------------------------------------------------------


def seconds_of(text: str) -> int:
    """「7:05:00」→ 秒。"""
    return sum(int(part) * unit for part, unit in zip(text.split(":"), SECONDS, strict=False))


def departures_by_trip(archive: zipfile.ZipFile) -> dict[str, int]:
    """`frequencies.txt`（「10 分おき」の書き方）の便 → 発車の回数。書いていない便は 1 回。"""
    table = read_table(archive, "frequencies.txt", ["trip_id", "start_time", "end_time", "headway_secs"])
    if table is None:
        return {}
    table = table[table["headway_secs"].str.fullmatch(r"[1-9]\d*")]
    counts = [
        max(1, ceil((seconds_of(end) - seconds_of(start)) / int(headway)))
        for start, end, headway in zip(table["start_time"], table["end_time"], table["headway_secs"], strict=True)
    ]
    return pd.Series(counts, index=table["trip_id"], dtype=int).groupby(level=0).sum().to_dict()


def read_trips(archive: zipfile.ZipFile) -> pd.DataFrame:
    """便（trip_id・route_id・service_id・発車の回数・「10 分おき」で書いてあるか）。"""
    trips = read_table(archive, "trips.txt", ["trip_id", "route_id", "service_id"])
    if trips is None or trips.empty:
        raise FeedError("表が無い: trips.txt")
    repeats = departures_by_trip(archive)
    trips = trips.drop_duplicates("trip_id")
    return trips.assign(repeat=trips["trip_id"].map(repeats).fillna(1).astype(int), template=trips["trip_id"].isin(repeats.keys()))


def with_slots(trips: pd.DataFrame, calendar: Calendar, days: TypicalDays) -> pd.DataFrame:
    """便ごとに、7 つの日（月〜金・土・日）のそれぞれに何回走るか。どの日にも走らない便は外す。

    1 便も走らないフィード（冬は運休・週末の観光バスだけ・廃止のあとも配っている）は、全部の便を 0 回として残す。「時刻表が無い」
    のではなく「走っていない」と分かっているので、国のデータの路線で埋めないため（`transit_match.py`）。
    """
    active = [calendar.active(day) if day is not None else frozenset() for day in days.slots]
    slots = {slot: trips["service_id"].isin(services) * trips["repeat"] for slot, services in zip(SLOTS, active, strict=True)}
    table = trips.assign(**slots)
    running = table[list(SLOTS)].sum(axis=1) > 0
    return table[running] if running.any() else table


# --- 停車（どの停留所を、どの順に） ----------------------------------------------------------------


def read_stops(archive: zipfile.ZipFile) -> pd.DataFrame:
    """停留所。`station` は、上りと下りの乗り場をまとめて同じ場所とみる鍵（名前か、名前が無ければ親の駅）。

    親の駅を先に見ると、上りと下りの乗り場に別々の親を付けているフィードで、行きと帰りが別の路線になる。
    """
    stops = read_table(archive, "stops.txt", ["stop_id", "stop_name", "stop_lat", "stop_lon", "parent_station"])
    if stops is None:
        raise FeedError("表が無い: stops.txt")
    stops = stops.drop_duplicates("stop_id")
    name = stops["stop_name"].map(squash)
    return pd.DataFrame({
        "stop_id": stops["stop_id"],
        "stop_name": stops["stop_name"].str.strip(),
        "lat": pd.to_numeric(stops["stop_lat"], errors="coerce"),
        "lon": pd.to_numeric(stops["stop_lon"], errors="coerce"),
        "station": np.where(name != "", name, np.where(stops["parent_station"] != "", stops["parent_station"], stops["stop_id"])),
    })


def with_groups(archive: zipfile.ZipFile, calls: pd.DataFrame) -> pd.DataFrame:
    """予約制の交通（GTFS-Flex）で、停留所の代わりに乗り場の集まり（`location_group_id`）が書いてある停車を、乗り場 1 つずつに広げる。"""
    groups = read_table(archive, "location_group_stops.txt", ["location_group_id", "stop_id"])
    if groups is None:
        return calls
    grouped = calls["location_group_id"] != ""
    wide = calls[grouped].drop(columns="stop_id").merge(groups, on="location_group_id")
    return pd.concat([calls[~grouped], wide.assign(pickup_type=BOOKED_PICKUP_TYPE)], ignore_index=True)


def read_calls(archive: zipfile.ZipFile, trips: pd.DataFrame, stops: pd.DataFrame) -> pd.DataFrame:
    """走る便の停車を、便ごとに止まる順で。`boards` はそこから乗れるか（終点と降車専用は乗れない）。"""
    columns = ["trip_id", "stop_id", "stop_sequence", "departure_time", "pickup_type", "pickup_booking_rule_id", "location_group_id"]
    calls = read_table(archive, "stop_times.txt", columns)
    if calls is None:
        raise FeedError("表が無い: stop_times.txt")
    calls = with_groups(archive, calls[calls["trip_id"].isin(trips["trip_id"])])
    calls = calls.assign(order=pd.to_numeric(calls["stop_sequence"], errors="coerce")).sort_values(["trip_id", "order"], kind="stable")
    calls = calls.merge(stops[["stop_id", "station"]], on="stop_id", how="inner")
    last = calls["trip_id"] != calls["trip_id"].shift(-1)
    return calls.assign(
        boards=~last & (calls["pickup_type"] != NO_PICKUP_TYPE),
        booked=(calls["pickup_type"] == BOOKED_PICKUP_TYPE) | (calls["pickup_booking_rule_id"] != ""),
        departs=calls["departure_time"].str.zfill(TIME_DIGITS),
    )


# --- 向き（片道の本数） --------------------------------------------------------------------------


@dataclass(frozen=True)
class Visit:
    """ある停留所を通る、止まり方の同じ便の集まり。止まり方の番号・便の止まる停留所の列と、その何番目か・7 つの日の本数・予約が要るか。"""

    pattern: int
    stations: Sequence[str]
    place: int
    trips: np.ndarray
    booked: bool = False

    @cached_property
    def before(self) -> frozenset[str]:
        """もう止まった停留所。"""
        return frozenset(self.stations[: self.place])

    @cached_property
    def after(self) -> frozenset[str]:
        """これから止まる停留所。"""
        return frozenset(self.stations[self.place + 1:])


def runs_opposite(one: Visit, other: Visit) -> bool:
    """逆向きの便か：片方がこれから止まる停留所に、もう片方がもう止まっている数が、そろっている数より多い。

    循環線の起点から出る右回りと左回りは、逆向きとみない（起点から乗れる便は両方。途中の停留所では、先と手前が入れ替わるので分かれる）。
    """
    same = len(one.after & other.after) + len(one.before & other.before)
    return len(one.after & other.before) + len(one.before & other.after) > same


def same_way(ordered: Iterable[Visit]) -> list[Visit]:
    """はじめの便と同じ向きの集まり：たがいに逆向きでない便を、並びの順に足していく。"""
    group: list[Visit] = []
    for visit in ordered:
        if not any(runs_opposite(visit, member) for member in group):
            group.append(visit)
    return group


def total_trips(group: Iterable[Visit]) -> np.ndarray:
    """集まりの本数。同じ便が 2 度止まっても 1 回と数える。"""
    return np.sum(list({visit.pattern: visit.trips for visit in group}.values()), axis=0)


def one_way(visits: Sequence[Visit]) -> np.ndarray:
    """その停留所の、多いほうの向きの本数（7 つの日ごと）。向きは、平日の便がいちばん多い集まりと、その逆向きの中でいちばん多い集まりから作る。"""
    ordered = sorted(visits, key=lambda visit: -float(visit.trips[:WEEKDAYS].sum()))
    back = next((visit for visit in ordered if runs_opposite(visit, ordered[0])), None)
    there = total_trips(same_way(ordered))
    if back is None:
        return there
    return np.maximum(there, total_trips(same_way([back, *(visit for visit in ordered if visit is not back)])))


def patterns(calls: pd.DataFrame) -> pd.Series:
    """便 → 止まり方の番号。同じ停留所に同じ順で止まり、乗れる所と予約の要る所も同じ便は、同じ番号になる。"""
    marks = calls["stop_id"] + np.select([~calls["boards"], calls["booked"]], ["-", "?"], "+")
    joined = marks.groupby(calls["trip_id"], sort=False).agg("\n".join)
    return pd.Series(pd.factorize(joined)[0], index=joined.index)


def visits_by_stop(calls: pd.DataFrame, trips: pd.DataFrame) -> dict[tuple[str, int], list[Visit]]:
    """（停留所, 路線の番号）→ そこを通る便の集まり。止まり方の同じ便は 1 つにまとめる。"""
    pattern = patterns(calls)
    grouped = trips.assign(pattern=trips["trip_id"].map(pattern)).dropna(subset=["pattern"])
    weights = grouped.groupby(["line_no", "pattern"])[list(SLOTS)].sum()
    sample = grouped.drop_duplicates("pattern").set_index("trip_id")["pattern"]
    shapes = {
        sample[trip]: (part["stop_id"].tolist(), part["station"].tolist(), part["boards"].tolist(), part["booked"].tolist())
        for trip, part in calls[calls["trip_id"].isin(sample.index)].groupby("trip_id", sort=False)
    }
    found: dict[tuple[str, int], list[Visit]] = {}
    for (line_no, number), trips_by_day in zip(weights.index, weights.to_numpy(dtype=float), strict=True):
        stop_ids, stations, boards, booked = shapes[number]
        for place, stop_id in enumerate(stop_ids):
            if boards[place]:
                found.setdefault((stop_id, int(line_no)), []).append(Visit(int(number), stations, place, trips_by_day, booked[place]))
    return found


# --- 高速バスの手がかり ---------------------------------------------------------------------------


def legs_m(xy: np.ndarray) -> np.ndarray:
    """止まる順に並べた停留所の、隣どうしの距離（m）。1 つだけ遠くに飛ぶ停留所は、座標の誤りとみて飛ばす。"""
    known = xy[np.isfinite(xy).all(axis=1)]
    if len(known) > 2:
        around = np.hypot(*(known[2:] - known[:-2]).T)
        before, after = np.hypot(*(known[1:-1] - known[:-2]).T), np.hypot(*(known[2:] - known[1:-1]).T)
        stray = np.minimum(before, after) > 2 * around + STRAY_MARGIN_M
        known = np.delete(known, np.flatnonzero(stray) + 1, axis=0)
    return np.hypot(*np.diff(known, axis=0).T) if len(known) > 1 else np.zeros(0)


def is_long_haul(legs: np.ndarray) -> bool:
    """高速バスのような形か：長い区間があり、道のりの半分以上が長い区間。"""
    return bool(len(legs)) and legs.max() >= LONG_HAUL_GAP_M and legs[legs >= LONG_LEG_M].sum() >= LONG_LEG_SHARE * legs.sum()


def long_haul_lines(calls: pd.DataFrame, trips: pd.DataFrame, stops: pd.DataFrame) -> set[int]:
    """高速バスのような形の路線の番号（いちばん多く止まる便で見る）。"""
    size = calls.groupby("trip_id").size().rename("size")
    longest = trips.merge(size, left_on="trip_id", right_index=True).sort_values("size", ascending=False, kind="stable").drop_duplicates("line_no")
    x, y = to_albers(stops["lon"].to_numpy(), stops["lat"].to_numpy())
    placed = calls[calls["trip_id"].isin(longest["trip_id"])].merge(pd.DataFrame({"stop_id": stops["stop_id"], "x": x, "y": y}), on="stop_id")
    placed = placed.sort_values(["trip_id", "order"], kind="stable")
    far = {trip for trip, part in placed.groupby("trip_id", sort=False) if is_long_haul(legs_m(part[["x", "y"]].to_numpy()))}
    return set(longest.loc[longest["trip_id"].isin(far), "line_no"])


# --- 1 フィードをまとめる ---------------------------------------------------------------------------


def number_lines(running: pd.DataFrame) -> tuple[pd.DataFrame, pd.DataFrame]:
    """便に路線の番号（`line_no`）を付ける。路線は 事業者 × 路線 × 種別。表に出す名前は、いちばん便の多い route の名前。"""
    keys = ["agency", "line_id", "route_type"]
    trips = running.assign(line_no=running.groupby(keys, sort=False).ngroup(), total=running[list(SLOTS)].sum(axis=1))
    names = trips.groupby(["line_no", *keys, "line"], sort=False)["total"].sum().reset_index()
    best = names.sort_values("total", ascending=False, kind="stable").drop_duplicates("line_no").set_index("line_no")
    best["line"] = [parent_label(line_id, line) for line_id, line in zip(best["line_id"], best["line"], strict=True)]
    return trips, best[[*keys, "line"]]


def stands_alone(lines: pd.DataFrame) -> pd.Series:
    """ほかの路線とまとめない路線：予約制・高速バスと名前で分かるもの。"""
    name = lines["line"].map(squash)
    return name.str.contains(BOOKED_WORDS) | name.str.contains(LONG_HAUL_WORDS)


def merge_variants(trips: pd.DataFrame, lines: pd.DataFrame, calls: pd.DataFrame) -> tuple[pd.DataFrame, pd.DataFrame]:
    """名前は違うが、止まる停留所がほとんど同じ路線（右回りと左回りなど）を 1 つの番号にまとめる。名前は並べて書く。"""
    line_of = calls["trip_id"].map(trips.set_index("trip_id")["line_no"])
    stations = calls["station"].groupby(line_of).agg(frozenset)
    head = {number: number for number in lines.index}
    for _, part in lines[~stands_alone(lines) & lines.index.isin(stations.index)].groupby(["agency", "route_type"]):
        numbers = {line_id: number for number, line_id in part["line_id"].items()}
        head |= {numbers[line]: numbers[other] for line, other in same_stops({line: stations[number] for line, number in numbers.items()}).items()}
    heads = lines.index.map(head)
    names = lines.sort_values("line_id").groupby(lambda number: head[number])["line"].agg(joined_names)
    return trips.assign(line_no=trips["line_no"].map(head)), lines[lines.index == heads].assign(line=names)


def without_doubles(trips: pd.DataFrame, calls: pd.DataFrame) -> pd.DataFrame:
    """同じ路線の、停留所の 9 割以上を同じ時刻に出る便は、1 本と数える：停留所の少ないほうの便から、もう片方も走る日を除く。

    同じ便を 2 度載せているフィードと、その日の港や季節で行き先の変わる便を、別々に載せているフィードがある。「10 分おき」で書いた便の時刻は
    ひな形なので、比べない。
    """
    own = trips.loc[~trips["template"], ["trip_id", "line_no"]]
    leaves = calls.loc[calls["boards"] & (calls["departure_time"] != ""), ["trip_id", "stop_id", "departs"]].merge(own, on="trip_id")
    place, size = ["line_no", "stop_id", "departs"], leaves.groupby("trip_id").size()
    same = leaves[leaves.duplicated(place, keep=False)]
    pairs = same.merge(same, on=place, suffixes=("", "_other")).groupby(["trip_id", "trip_id_other"]).size().rename("hits").reset_index()
    ours, theirs = pairs["trip_id"].map(size), pairs["trip_id_other"].map(size)
    shorter = (ours < theirs) | ((ours == theirs) & (pairs["trip_id"] > pairs["trip_id_other"]))
    pairs = pairs[shorter & (pairs["hits"] >= SAME_STOPS_SHARE * ours)]
    slots = trips.set_index("trip_id")[list(SLOTS)]
    taken = slots.loc[pairs["trip_id_other"]].set_axis(pairs["trip_id"]).groupby(level=0).max().reindex(slots.index, fill_value=0)
    return trips.assign(**slots.where(taken == 0, 0).reset_index(drop=True).set_axis(trips.index).to_dict("series"))


def split_booked(visits: Sequence[Visit], booked_line: bool) -> dict[bool, list[Visit]]:
    """予約の要らない便（False）と、要る便（True。半分を超えるときだけ）。路線の名前で予約制と分かれば、全部を要る便とみなす。"""
    booked = [visit for visit in visits if visit.booked or booked_line]
    regular = [visit for visit in visits if not (visit.booked or booked_line)]
    counts = np.array([max(float(visit.trips.sum()), MIN_WEIGHT) for visit in visits])
    share = sum(count for count, visit in zip(counts, visits, strict=True) if visit.booked or booked_line) / counts.sum()
    return {False: regular, True: booked if share > BOOKED_SHARE else []}


def daily_rows(visits: Mapping[tuple[str, int], Sequence[Visit]], booked_lines: frozenset[int], days: TypicalDays) -> pd.DataFrame:
    """停留所 × 路線ごとの、平日・土曜・日曜の片道の本数と、走る平日の数。土曜（日曜）が期間に無ければ「分からない」（NaN）。"""
    records = []
    for (stop_id, line_no), every in visits.items():
        for booked, group in split_booked(every, line_no in booked_lines).items():
            if group:
                trips, runs = one_way(group), np.stack([visit.trips for visit in group]).sum(axis=0)
                working = int((runs[:WEEKDAYS] > 0).sum())
                records.append((stop_id, line_no, booked, trips[:WEEKDAYS].mean(), trips[WEEKDAYS], trips[WEEKDAYS + 1], working))
    table = pd.DataFrame(records, columns=["stop_id", "line_no", "booked", "weekday", "saturday", "sunday", "days"])
    unknown = {"saturday": days.saturday is None, "sunday": days.sunday is None}
    return table.assign(**{column: np.nan for column, missing in unknown.items() if missing})


def times_of(departs: pd.Series) -> str:
    """発車の時刻を、早い順に並べて 1 つの文字列に（分まで）。"""
    return " ".join(sorted({time[:MINUTE_DIGITS] for time in departs}))


def departures(calls: pd.DataFrame, trips: pd.DataFrame, booked_lines: frozenset[int]) -> pd.DataFrame:
    """停留所 × 路線 × 予約が要るかごとの、始発・終発と、発車の時刻の全部（平日に走る便。平日に走らなければ全部の便）。"""
    weekday = trips[list(SLOTS[:WEEKDAYS])].sum(axis=1) > 0
    known = calls[calls["boards"] & (calls["departure_time"] != "")]
    known = known.merge(trips.assign(on_weekday=weekday)[["trip_id", "line_no", "on_weekday"]], on="trip_id")
    known["booked"] |= known["line_no"].isin(booked_lines)
    keys = ["stop_id", "line_no", "booked"]
    columns = {"first": "min", "last": "max", "times": times_of}
    every, working = (part.groupby(keys)["departs"].agg(**columns) for part in (known, known[known["on_weekday"]]))
    return working.reindex(every.index).fillna(every)


def booked_line_numbers(lines: pd.DataFrame, known: BookedFeed | None) -> frozenset[int]:
    """予約制の路線の番号：名前で分かるものと、予約の印の無い予約制のフィード（`known`）の、予約の要らない路線を除いた全部。"""
    named = lines["line"].str.contains(BOOKED_WORDS)
    if known is not None:
        named |= True if known.fixed is None else ~lines["line"].str.contains(known.fixed)
    return frozenset(lines.index[named])


def line_rows(running: pd.DataFrame, stops: pd.DataFrame, calls: pd.DataFrame, days: TypicalDays, known: BookedFeed | None) -> pd.DataFrame:
    """走る便と停車 → 停留所 × 路線の行（`ROW_COLUMNS`）。`known` は、予約の印の無い予約制のフィードなら、その決まり。"""
    trips, lines = merge_variants(*number_lines(running), calls)
    booked_lines = booked_line_numbers(lines, known)
    rows = daily_rows(visits_by_stop(calls, without_doubles(trips, calls)), booked_lines, days)
    if rows.empty:
        raise FeedError("乗れる停留所が無い")
    rows = rows.merge(departures(calls, trips, booked_lines), left_on=["stop_id", "line_no", "booked"], right_index=True, how="left")
    rows = rows.merge(lines, left_on="line_no", right_index=True).merge(stops.drop(columns="station"), on="stop_id")
    far = rows["line_no"].isin(long_haul_lines(calls, trips, stops)) | rows["line"].map(squash).str.contains(LONG_HAUL_WORDS)
    return rows.assign(long_haul=far)[list(ROW_COLUMNS)].reset_index(drop=True)


def count_feed(path: Path, window: tuple[date, date]) -> FeedCounts:
    """zip 1 つ → 停留所 × 路線ごとの本数。数えられないフィードは `FeedError`（理由つき）。"""
    with open_archive(path) as archive:
        calendar, trips = Calendar.read(archive), read_trips(archive)
        days = pick_days(calendar, trips.groupby("service_id")["repeat"].sum().to_dict(), window)
        running = with_slots(trips, calendar, days).merge(read_lines(archive, path.stem), on="route_id", how="inner")
        if running.empty:
            raise FeedError("路線の分かる便が無い")
        stops = read_stops(archive)
        calls = read_calls(archive, running, stops)
    span = calendar.span()
    assert span is not None  # pick_days が確かめている
    return FeedCounts(line_rows(running, stops, calls, days, BOOKED_FEEDS.get(path.stem)), days, span, len(running))

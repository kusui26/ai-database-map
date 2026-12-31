"""国のバス停データ（停留所 × 路線）を、1 行ずつ「使う・使わない」に分ける（2026-12-27・PR-1 データ）。

国のデータは 2022 年度のもの。いまの時刻表がある路線は時刻表から数えるので、国のデータからは外す。外したわけ（`reason`）は行ごとに残し、
`national_lines.parquet` に書き出す（`validate_transit.py` が、この表から数え直す）。

決めるのは**路線（会社 × 路線名）ごと**。上から順に見る（「調べた」は、公式の案内などで 1 つずつ確かめた表 `transit_lines_checked.csv`）：

1. **時刻表にある**：同じ会社の時刻表に、似た名前で停留所の重なる路線がある。時刻表でその路線が来ない停留所には、いまは来ない
2. **調べて、無くなっていたか、平日に走らない**（gone。廃止・予約制のほか、土日や春から秋だけの路線も。一部の停留所だけに残っている路線は、残りの停留所も）
3. **別の会社や名前で載っている**（`transit_links.py` が、時刻表から探す。機械で見つからないものと、国のデータに 2 つの名前である路線の片方は、
   調べた表に listed と書く）
4. 調べて、走っているが会社の時刻表に入っていなければ（unpublished）、**使う**。市のバスを任された会社の時刻表には、そのバスが入っていないことがある
   （川越市のシャトルバスなど）
5. **時刻表にある**：停留所の半分以上から 300m 以内に、同じ会社の時刻表の停留所がある
6. 調べて、走っていれば（running）、**使う**
7. **無くなった**：4 年前の時刻表にはあって、いまの版に無い
8. **会社の時刻表に無い**：停留所の半分以上を時刻表で公開している会社なので、残りの路線は無くなったとみる。人の多い順に 235 路線を調べたところ、
   7 割は、廃止か予約制になったか、別の名前で時刻表にあった（走っていたものは unpublished）。一部の地区の路線だけを公開していると分かっている会社には当てない
9. どれでもなければ、時刻表が公開されていないだけとみて、**使う**

使う路線のうち調べたものには、調べた日（`checked_on`）を付け、会社や路線の名前が変わっていれば、いまの名前にする。いくつかに分かれた路線は、
停留所ごとに、いま来る路線の数だけ行を作る。日の無いものは、2022 年度のあとに無くなっていても分からない。

共同運行の路線は、会社ごとに 1 路線と数える（時刻表の側と同じ）。
"""

from __future__ import annotations

import csv
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, replace
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.sparse.csgraph import minimum_spanning_tree
from scipy.spatial import cKDTree
from scipy.spatial.distance import cdist

from gtfs_counts import is_long_haul
from transit_links import LINE, Link, Overlap, call_table, find_overlap, linked_by_hand, named_lines, shared_stops, timetable_calls
from transit_names import is_public, runners, same_company, stop_key, without_branch
from transit_rules import (
    BOOKED_WORDS,
    BUS_ROUTE_TYPES,
    EXPRESS_STOPS,
    EXPRESS_WORDS,
    LINE_COVERED_SHARE,
    LONG_HAUL_GAP_M,
    LONG_HAUL_WORDS,
    MOSTLY_PUBLISHED_SHARE,
    NATIONAL_BOOKED_KIND,
    PARTLY_PUBLISHED,
    SAME_COMPANY_STOP_M,
)

#: 行を使わないわけ（`reason`）。使う行は空。
USED = ""
BOOKED, LONG_HAUL = "予約制", "高速バスなど"
PUBLISHED = "時刻表にある"
OTHER_NAME = "別の会社や名前で載っている"
STOPPED = "4 年前の時刻表にあり、いま無い"
CHECKED = "調べて、無くなっていたか、平日に走らない"
NOT_LISTED = "会社の時刻表に無い"
#: 調べた結果（`transit_lines_checked.csv` の `verdict`）：無くなっていたか、平日に走らない・別の会社や名前で載っている（時刻表か、国のデータの
#: 別の路線）・いまも走っている・いまも走っているが、会社の時刻表に入っていない。
GONE, LISTED, RUNNING, UNPUBLISHED = "gone", "listed", "running", "unpublished"


@dataclass(frozen=True)
class Timetable:
    """比べる相手の時刻表。`rows`＝停留所 × 路線、`companies`＝会社の名前（比べる形）→ 停留所の場所、`before`＝同じものの 4 年前の版。"""

    rows: pd.DataFrame
    companies: Mapping[str, np.ndarray]
    before: Mapping[str, np.ndarray]


@dataclass(frozen=True)
class Now:
    """調べた路線の、いまの姿：路線名と会社（変わっていなければ空）・いまも来る停留所（全部に来るなら空）。"""

    line: str = ""
    owner: str = ""
    stops: frozenset[str] = frozenset()


@dataclass(frozen=True)
class Finding:
    """調べた路線 1 つの、結果（`GONE` など）・調べた日・いまの姿（いくつかの路線に分かれていれば、その数だけ）。"""

    verdict: str
    checked_on: str
    now: tuple[Now, ...] = (Now(),)


#: 調べていない路線。
UNKNOWN = Finding("", "")
#: 調べた路線の全部：（会社, 路線名）→ 結果。
Findings = Mapping[tuple[str, str], Finding]


def express_lines(rows: pd.DataFrame) -> set[tuple[str, str]]:
    """高速バスや空港の直行バスのような形の（会社, 路線名）：停留所が少ないか、名前がそれらしく、最短でつないだ線の半分以上が長い区間。"""
    places = rows[["owner", "line", "x", "y"]].drop_duplicates()
    grouped = places.groupby(LINE)
    width = (grouped[["x", "y"]].max() - grouped[["x", "y"]].min()).max(axis=1)
    likely = (grouped.size() <= EXPRESS_STOPS) | width.index.get_level_values("line").str.contains(EXPRESS_WORDS)
    few = width.index[likely & (width >= LONG_HAUL_GAP_M / 2)]
    chosen = places.set_index(LINE).loc[few].groupby(LINE)
    return {line for line, part in chosen if is_long_haul(minimum_spanning_tree(cdist(part[["x", "y"]], part[["x", "y"]])).data)}


def national_rows(stops: pd.DataFrame) -> pd.DataFrame:
    """国の停留所 × 会社 × 路線に 1 行。`stop` は停留所の行の番号、`line` は枝番を取った路線名。"""
    table = stops[["x", "y", "name", "operator", "lines", "kinds"]].assign(stop=np.arange(len(stops))).explode(["lines", "kinds"])
    table = table.dropna(subset=["lines"])
    table = table.assign(owner=table["operator"].map({name: runners(name) for name in table["operator"].unique()})).explode("owner", ignore_index=True)
    line = table["lines"].map({name: without_branch(name) for name in table["lines"].unique()})
    rows = table.drop(columns=["lines", "kinds"]).assign(
        line=line, public=table["owner"].map({name: is_public(name) for name in table["owner"].unique()}).astype(bool),
        booked=(table["kinds"] == NATIONAL_BOOKED_KIND) | line.str.contains(BOOKED_WORDS), long_haul=line.str.contains(LONG_HAUL_WORDS),
    )
    rows = rows.drop_duplicates(["stop", *LINE, "booked"], ignore_index=True)
    return rows.assign(long_haul=rows["long_haul"] | in_lines(rows, express_lines(rows)))


def has_stop_nearby(rows: pd.DataFrame, companies: Mapping[str, np.ndarray], links: Mapping[str, Iterable[str]]) -> np.ndarray:
    """行ごとに：同じ会社の時刻表の停留所が 300m 以内にあるか。`links` は、名前は違うが同じ会社。"""
    near = pd.Series(False, index=rows.index)
    for owner, part in rows.groupby("owner"):
        linked = set(links.get(str(owner), ()))
        same = [xy for name, xy in companies.items() if name in linked or same_company(str(owner), name)]
        if same:
            near[part.index] = cKDTree(np.vstack(same)).query(part[["x", "y"]].to_numpy(dtype=float))[0] <= SAME_COMPANY_STOP_M
    return near.to_numpy()


def share_by(rows: pd.DataFrame, hit: np.ndarray, keys: list[str]) -> np.ndarray:
    """行ごとに：同じ `keys`（路線、または会社）の停留所のうち、`hit` のものの割合。"""
    each = rows[["stop", *keys]].assign(hit=hit).drop_duplicates(["stop", *keys])
    return rows[keys].merge(each.groupby(keys)["hit"].mean().rename("share"), left_on=keys, right_index=True, how="left")["share"].to_numpy()


def read_checked(path: Path) -> dict[tuple[str, str], Finding]:
    """`transit_lines_checked.csv` を読む。`now` は、いまの路線名（会社も変わっていれば「会社｜路線名」）、`stops` は、一部の停留所だけに残っている
    路線の、いまも来る停留所（「／」で並べる。名前に「・」の入る停留所があるため）。いくつかの路線に分かれたものは、分かれた先ごとに 1 行。"""
    with path.open(encoding="utf-8", newline="") as handle:
        rows = list(csv.DictReader(handle))
    wrong = [row["line"] for row in rows if row["verdict"] not in (GONE, LISTED, RUNNING, UNPUBLISHED) or not row["basis"] or not row["checked_on"]]
    if wrong:
        raise ValueError(f"{path.name}: 結果・確かめた所・日のどれかが無い行: {wrong[:5]}")
    lines: dict[tuple[str, str], list[dict[str, str]]] = {}
    for row in rows:
        lines.setdefault((row["company"], without_branch(row["line"])), []).append(row)
    twice = [line for line, parts in lines.items() if len(parts) > 1 and not is_split(parts)]
    if twice:
        raise ValueError(f"{path.name}: 同じ路線の行が 2 つある: {twice[:5]}")
    return {line: Finding(parts[0]["verdict"], parts[0]["checked_on"], tuple(now_of(row) for row in parts)) for line, parts in lines.items()}


def now_of(row: Mapping[str, str]) -> Now:
    """調べた表の 1 行 → いまの姿。"""
    owner, _, line = row["now"].rpartition("｜")
    return Now(line, owner, frozenset(stop_key(name) for name in row["stops"].split("／") if name))


def is_split(parts: Sequence[Mapping[str, str]]) -> bool:
    """同じ路線のいくつもの行が、分かれた先か：どれも、いまの名前（たがいに違う）と停留所が書いてあり、使う路線で、調べた日が同じ。"""
    names = {row["now"] for row in parts}
    same = len({(row["verdict"], row["checked_on"]) for row in parts}) == 1
    return same and len(names - {""}) == len(parts) and all(row["stops"] and row["verdict"] in (RUNNING, UNPUBLISHED) for row in parts)


def lines_with(checked: Findings, verdict: str) -> set[tuple[str, str]]:
    """結果が `verdict` の（会社, 路線名）。"""
    return {line for line, finding in checked.items() if finding.verdict == verdict}


def in_lines(rows: pd.DataFrame, lines: Iterable[tuple[str, str]]) -> np.ndarray:
    """行ごとに：（会社, 路線名）が `lines` にあるか。"""
    wanted = set(lines)
    return np.fromiter((pair in wanted for pair in zip(rows["owner"], rows["line"], strict=True)), dtype=bool, count=len(rows))


def left_behind(calls: pd.DataFrame, checked: Findings) -> np.ndarray:
    """行ごとに：一部の停留所だけに残っている路線の、もう来ない停留所か。`calls` の `stop_name` は、比べる形の名前。"""
    left = {line: frozenset().union(*(now.stops for now in finding.now)) for line, finding in checked.items() if finding.now[0].stops}
    return np.fromiter((stop not in left.get((owner, line), (stop,)) for owner, line, stop in zip(calls["owner"], calls["line"], calls["stop_name"], strict=True)),
                       dtype=bool, count=len(calls))


def reasons_of(
    calls: pd.DataFrame, table: Timetable, overlap: Overlap, named: frozenset[int], checked: Findings,
) -> np.ndarray:
    """定時の路線の行ごとの、使わないわけ（上から順に、はじめに当てはまるもの）。"""
    near, had = (has_stop_nearby(calls, companies, overlap.companies) for companies in (table.companies, table.before))
    cases = [
        (calls["number"].isin(named).to_numpy(), PUBLISHED), (in_lines(calls, lines_with(checked, GONE)) | left_behind(calls, checked), CHECKED),
        (in_lines(calls, overlap.lines | lines_with(checked, LISTED)), OTHER_NAME), (in_lines(calls, lines_with(checked, UNPUBLISHED)), USED),
        (share_by(calls, near, LINE) >= LINE_COVERED_SHARE, PUBLISHED), (in_lines(calls, lines_with(checked, RUNNING)), USED),
        ((share_by(calls, had, LINE) >= LINE_COVERED_SHARE) | (had & ~near), STOPPED),
        ((share_by(calls, near, ["owner"]) >= MOSTLY_PUBLISHED_SHARE) & ~calls["owner"].isin(PARTLY_PUBLISHED).to_numpy(), NOT_LISTED),
    ]
    return np.select([hit for hit, _ in cases], [reason for _, reason in cases], USED)


def decide(
    stops: pd.DataFrame, table: Timetable, links: Sequence[Link], checked: Findings,
) -> tuple[pd.DataFrame, Overlap]:
    """国の停留所 × 路線の表に、使わないわけ（`reason`。使う行は空）と、使う路線を調べた日（`checked_on`。調べていなければ空）を付ける。

    名前が変わった路線は、いまの名前にする（2 つの路線が 1 つにまとまっていれば、1 路線になる。いくつかに分かれていれば、行が増える）。
    """
    rows = national_rows(stops)
    regular = ~(rows["booked"] | rows["long_haul"])
    calls, others = call_table(rows[regular]), timetable_calls(table.rows[table.rows["route_type"].isin(BUS_ROUTE_TYPES)])
    pairs, by_hand = shared_stops(calls, others), linked_by_hand(links)
    known = named_lines(calls, others, pairs, by_hand)
    covered = share_by(calls, has_stop_nearby(calls, table.companies, by_hand), LINE) >= LINE_COVERED_SHARE
    overlap = find_overlap(calls, others, pairs, known | set(calls.loc[covered, "number"]), links)
    reasons = reasons_of(calls, table, overlap, named_lines(calls, others, pairs, overlap.companies), checked)
    reason = pd.Series(np.where(rows["booked"], BOOKED, LONG_HAUL), index=rows.index)
    reason[calls.index] = reasons
    decided = with_findings(rows.assign(reason=reason), checked)
    return decided, replace(overlap, audit=still_used(overlap.audit, decided))


def with_findings(rows: pd.DataFrame, checked: Findings) -> pd.DataFrame:
    """使う路線に、調べた日を付け、会社と路線の名前を、いまのものにする。いくつかに分かれた路線の停留所は、いま来る路線の数だけ行にする。"""
    pairs = zip(rows["reason"] == USED, rows["owner"], rows["line"], strict=True)
    found = [checked.get((owner, line), UNKNOWN) if used else UNKNOWN for used, owner, line in pairs]
    here = [[now for now in finding.now if not now.stops or stop_key(name) in now.stops] for finding, name in zip(found, rows["name"], strict=True)]
    table = rows.assign(checked_on=[finding.checked_on for finding in found], now=here).explode("now", ignore_index=True)
    owners = [now.owner or owner for now, owner in zip(table["now"], table["owner"], strict=True)]
    public = {name: is_public(name) for name in set(owners)}
    lines = [now.line or line for now, line in zip(table["now"], table["line"], strict=True)]
    return table.drop(columns="now").assign(line=lines, owner=owners, public=[public[name] for name in owners])


def still_used(audit: pd.DataFrame, decided: pd.DataFrame) -> pd.DataFrame:
    """人が見る会社の一覧から、判断が無くても困らない会社（国のデータの路線を、もう 1 つも使っていない）を落とす。"""
    used = decided.loc[decided["reason"] == USED, "owner"].unique()
    return audit[(audit["decided"] != "") | audit["company"].isin(used)].reset_index(drop=True)


def unlisted_lines(decided: pd.DataFrame) -> pd.DataFrame:
    """会社の時刻表に無いので「無くなった」とみなし、まだ調べていない路線。停留所の多い順。走っているものがあれば `transit_lines_checked.csv` に書く。"""
    left = decided[decided["reason"] == NOT_LISTED]
    table = left.groupby(LINE).agg(stops=("stop", "nunique"), example=("name", "first")).reset_index()
    return table.sort_values(["stops", *LINE], ascending=[False, True, True], ignore_index=True)

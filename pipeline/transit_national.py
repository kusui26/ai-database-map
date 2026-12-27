"""国のバス停データ（停留所 × 路線）を、1 行ずつ「使う・使わない」に分ける（2026-12-27・PR-1 データ）。

国のデータは 2022 年度のもの。いまの時刻表がある路線は時刻表から数えるので、国のデータからは外す。外したわけ（`reason`）は行ごとに残し、
`national_lines.parquet` に書き出す（`validate_transit.py` が、この表から数え直す）。

決めるのは**路線（会社 × 路線名）ごと**。上から順に見る（「調べた」は、公式の案内などで 1 つずつ確かめた表 `transit_lines_checked.csv`）：

1. **時刻表にある**：同じ会社の時刻表に、似た名前で停留所の重なる路線がある。時刻表でその路線が来ない停留所には、いまは来ない
2. **調べて、無くなっていた**（gone）
3. **違う会社の名前で時刻表にある**（`transit_links.py`）
4. 調べて、走っているが会社の時刻表に入っていなければ（unpublished）、**使う**。市のバスを任された会社の時刻表には、そのバスが入っていないことがある
   （川越市のシャトルバスなど）
5. **時刻表にある**：停留所の半分以上から 300m 以内に、同じ会社の時刻表の停留所がある
6. 調べて、走っていれば（running）、**使う**
7. **無くなった**：4 年前の時刻表にはあって、いまの版に無い
8. **会社の時刻表に無い**：停留所の半分以上を時刻表で公開している会社なので、残りの路線は無くなったとみる。人の多い順に 173 路線を調べたところ、
   7 割は、廃止か予約制になったか、別の名前で時刻表にあった（走っていたものは unpublished）。一部の地区の路線だけを公開していると分かっている会社には当てない
9. どれでもなければ、時刻表が公開されていないだけとみて、**使う**

使う路線のうち調べたものには、調べた日（`checked_on`）を付け、会社や路線の名前が変わっていれば、いまの名前にする。日の無いものは、2022 年度の
あとに無くなっていても分からない。

共同運行の路線は、会社ごとに 1 路線と数える（時刻表の側と同じ）。
"""

from __future__ import annotations

import csv
from collections import Counter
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
from transit_names import is_public, runners, same_company, without_branch
from transit_rules import (
    BUS_ROUTE_TYPES,
    EXPRESS_STOPS,
    EXPRESS_WORDS,
    LINE_COVERED_SHARE,
    LONG_HAUL_GAP_M,
    LONG_HAUL_WORDS,
    MOSTLY_PUBLISHED_SHARE,
    NATIONAL_BOOKED_KIND,
    NATIONAL_BOOKED_WORDS,
    PARTLY_PUBLISHED,
    SAME_COMPANY_STOP_M,
)

#: 行を使わないわけ（`reason`）。使う行は空。
USED = ""
BOOKED, LONG_HAUL = "予約制", "高速バスなど"
PUBLISHED = "時刻表にある"
OTHER_NAME = "違う会社の名前で時刻表にある"
STOPPED = "4 年前の時刻表にあり、いま無い"
CHECKED = "調べて、無くなっていた"
NOT_LISTED = "会社の時刻表に無い"
#: 調べた結果（`transit_lines_checked.csv` の `verdict`）：無くなっていた・いまも走っている・いまも走っているが、会社の時刻表に入っていない。
GONE, RUNNING, UNPUBLISHED = "gone", "running", "unpublished"


@dataclass(frozen=True)
class Timetable:
    """比べる相手の時刻表。`rows`＝停留所 × 路線、`companies`＝会社の名前（比べる形）→ 停留所の場所、`before`＝同じものの 4 年前の版。"""

    rows: pd.DataFrame
    companies: Mapping[str, np.ndarray]
    before: Mapping[str, np.ndarray]


@dataclass(frozen=True)
class Finding:
    """調べた路線 1 つの、結果（`GONE`・`RUNNING`・`UNPUBLISHED`）・調べた日・いまの路線名と会社（変わっていなければ空）。"""

    verdict: str
    checked_on: str
    line: str = ""
    owner: str = ""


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
        booked=(table["kinds"] == NATIONAL_BOOKED_KIND) | line.str.contains(NATIONAL_BOOKED_WORDS), long_haul=line.str.contains(LONG_HAUL_WORDS),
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
    """`transit_lines_checked.csv` を読む。`now` は、いまの路線名（会社も変わっていれば「会社｜路線名」）。同じ路線の行が 2 つあるか、確かめた所か日が無ければ止まる。"""
    with path.open(encoding="utf-8", newline="") as handle:
        rows = list(csv.DictReader(handle))
    wrong = [row["line"] for row in rows if row["verdict"] not in (GONE, RUNNING, UNPUBLISHED) or not row["basis"] or not row["checked_on"]]
    if wrong:
        raise ValueError(f"{path.name}: 結果・確かめた所・日のどれかが無い行: {wrong[:5]}")
    pairs = [(row["company"], without_branch(row["line"])) for row in rows]
    if len(set(pairs)) != len(pairs):
        raise ValueError(f"{path.name}: 同じ路線の行が 2 つある: {[pair for pair, count in Counter(pairs).items() if count > 1][:5]}")
    now = [row["now"].rpartition("｜") for row in rows]
    return {pair: Finding(row["verdict"], row["checked_on"], line, owner) for pair, row, (owner, _, line) in zip(pairs, rows, now, strict=True)}


def lines_with(checked: Findings, verdict: str) -> set[tuple[str, str]]:
    """結果が `verdict` の（会社, 路線名）。"""
    return {line for line, finding in checked.items() if finding.verdict == verdict}


def in_lines(rows: pd.DataFrame, lines: Iterable[tuple[str, str]]) -> np.ndarray:
    """行ごとに：（会社, 路線名）が `lines` にあるか。"""
    wanted = set(lines)
    return np.fromiter((pair in wanted for pair in zip(rows["owner"], rows["line"], strict=True)), dtype=bool, count=len(rows))


def reasons_of(
    calls: pd.DataFrame, table: Timetable, overlap: Overlap, named: frozenset[int], checked: Findings,
) -> np.ndarray:
    """定時の路線の行ごとの、使わないわけ（上から順に、はじめに当てはまるもの）。"""
    near, had = (has_stop_nearby(calls, companies, overlap.companies) for companies in (table.companies, table.before))
    cases = [
        (calls["number"].isin(named).to_numpy(), PUBLISHED), (in_lines(calls, lines_with(checked, GONE)), CHECKED),
        (in_lines(calls, overlap.lines), OTHER_NAME), (in_lines(calls, lines_with(checked, UNPUBLISHED)), USED),
        (share_by(calls, near, LINE) >= LINE_COVERED_SHARE, PUBLISHED), (in_lines(calls, lines_with(checked, RUNNING)), USED),
        ((share_by(calls, had, LINE) >= LINE_COVERED_SHARE) | (had & ~near), STOPPED),
        ((share_by(calls, near, ["owner"]) >= MOSTLY_PUBLISHED_SHARE) & ~calls["owner"].isin(PARTLY_PUBLISHED).to_numpy(), NOT_LISTED),
    ]
    return np.select([hit for hit, _ in cases], [reason for _, reason in cases], USED)


def decide(
    stops: pd.DataFrame, table: Timetable, links: Sequence[Link], checked: Findings,
) -> tuple[pd.DataFrame, Overlap]:
    """国の停留所 × 路線の表に、使わないわけ（`reason`。使う行は空）と、使う路線を調べた日（`checked_on`。調べていなければ空）を付ける。

    名前が変わった路線は、いまの名前にする（2 つの路線が 1 つにまとまっていれば、1 路線になる）。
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
    """使う路線に、調べた日を付け、会社と路線の名前を、いまのものにする。"""
    pairs = zip(rows["reason"] == USED, rows["owner"], rows["line"], strict=True)
    found = [checked.get((owner, line), UNKNOWN) if used else UNKNOWN for used, owner, line in pairs]
    owners = [finding.owner or owner for finding, owner in zip(found, rows["owner"], strict=True)]
    public = {name: is_public(name) for name in set(owners)}
    return rows.assign(checked_on=[finding.checked_on for finding in found], line=[finding.line or line for finding, line in zip(found, rows["line"], strict=True)],
                       owner=owners, public=[public[name] for name in owners])


def still_used(audit: pd.DataFrame, decided: pd.DataFrame) -> pd.DataFrame:
    """人が見る会社の一覧から、判断が無くても困らない会社（国のデータの路線を、もう 1 つも使っていない）を落とす。"""
    used = decided.loc[decided["reason"] == USED, "owner"].unique()
    return audit[(audit["decided"] != "") | audit["company"].isin(used)].reset_index(drop=True)


def unlisted_lines(decided: pd.DataFrame) -> pd.DataFrame:
    """会社の時刻表に無いので「無くなった」とみなし、まだ調べていない路線。停留所の多い順。走っているものがあれば `transit_lines_checked.csv` に書く。"""
    left = decided[decided["reason"] == NOT_LISTED]
    table = left.groupby(LINE).agg(stops=("stop", "nunique"), example=("name", "first")).reset_index()
    return table.sort_values(["stops", *LINE], ascending=[False, True, True], ignore_index=True)

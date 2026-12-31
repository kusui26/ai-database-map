"""2 つの名前で載っている、同じバスを見つける（2026-12-27・PR-1 データ）。

同じバスが、2 つの名前で載っていることがある。そのまま数えると、1 つのバスが 2 路線になり、「1 路線だけ」の人が減る：

- **1 つの会社の中**：右回りと左回り・上りと下り・深夜便に、別の路線名が付いている（「みどりコース」と「あおコース」）
- **市町村のバス**：お金を出す市町村の名前と、運行を任された会社の名前（丸亀市のコミュニティバスは、琴参バスの時刻表に入っている）
- **会社の名前**が変わった・分かれた（「京王バス」と「京王電鉄バス」、「大分交通」と「大交北部バス」）
- 会社がやめた路線を、市町村が引き継いだ（国のデータは 2022 年度なので、前の会社の名前で残っている）

名前では分からないので、**止まる停留所**で見る。数字の決まりは `transit_rules.py`：

1. **1 つの会社の中**：2 つの路線の停留所が、ほとんど同じか、名前の違いが向き・区間・経由・時期だけ（「（広島駅発）」「深夜」）で、短いほうの停留所の
   7 割以上が長いほうに入る（`same_stops`。時刻表では `gtfs_counts.py` が使う）。国の路線と時刻表では、名前が似ていて停留所が重なる（`named_lines`）
2. **市町村と会社の、同じ路線**：国の路線の停留所の半分以上に、似た名前の路線が止まる。名前が似ていなければ、停留所の 7 割以上が同じで、相手の
   路線の停留所の半分以上を占める
3. **違う名前の、同じ会社**：会社の停留所 × 路線の半分以上が、時刻表の路線と重なる。残りの路線にも「同じ会社」の決まり（`transit_national.py`）を使う
4. **2 つのフィードに載っている同じバス**（時刻表どうし）：市町村のフィードと、運行する会社のフィードの両方にある。同じ停留所を同じ時刻に出るので
   分かる（`listed_twice`）
5. 機械で決めきれないものは、案内で確かめて `transit_operator_links.csv` に書く：same＝同じ会社／moved＝路線の一部をその会社へ移した（似た名前の
   路線だけを、同じ路線とみる）／different＝別のバス（2 も 3 も当てない）

**会社どうしは、名前と停留所が同じでも別の路線と数える**（共同運行。片方がやめても、もう片方は残る）。移したと分かっている組（moved）だけ、同じとみる。
"""

from __future__ import annotations

import csv
from collections import Counter
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from itertools import combinations
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree

from transit_names import is_bundle, is_public, is_return, line_base, line_key, same_company, similar_lines, stop_key
from transit_rules import (
    ALIKE_SHARE,
    FEW_SAME_STOPS,
    OTHER_SHARE,
    PARTNER_SHARE,
    SAME_COMPANY_SHARE,
    SAME_COMPANY_STOP_M,
    SAME_STOPS_SHARE,
    SAME_TRIPS_SHARE,
    STOPS_SHARE,
)

SAME, MOVED, DIFFERENT = "same", "moved", "different"
#: 一覧に出す会社の、停留所の数の下限と、時刻表と重なる停留所の割合の下限。出す相手と路線の数。
AUDIT_MIN_STOPS, AUDIT_MIN_NEAR = 5, 0.6
SHOW_OPERATORS, SHOW_LINES = 3, 4
#: 停留所 × 路線の表（`call_table`）で、1 つの路線を決める列。
LINE = ["owner", "line"]


@dataclass(frozen=True)
class Link:
    """手で決めた 1 組。`operators` は時刻表の事業者（比べる形）。"""

    company: str
    operators: tuple[str, ...]
    verdict: str
    basis: str


@dataclass(frozen=True)
class Overlap:
    """違う名前の同じバス。

    `lines`＝時刻表の路線と同じとみなした、国の（会社, 路線名）。`companies`＝会社ごと同じとみなした会社 → 時刻表の事業者。`audit`＝人が見る一覧。
    """

    lines: frozenset[tuple[str, str]]
    companies: dict[str, tuple[str, ...]]
    audit: pd.DataFrame


def read_links(path: Path) -> list[Link]:
    """`transit_operator_links.csv` → 組。相手がいくつもあるときは「・」で並べて書く。"""
    with path.open(encoding="utf-8", newline="") as handle:
        rows = list(csv.DictReader(handle))
    links = [Link(row["company"], tuple(part for part in row["operators"].split("・") if part), row["verdict"], row["basis"]) for row in rows]
    wrong = [link.company for link in links if link.verdict not in (SAME, MOVED, DIFFERENT) or (link.verdict == DIFFERENT) == bool(link.operators)]
    if wrong:
        raise ValueError(f"{path.name}: 判断と相手が合わない行: {wrong[:5]}")
    return links


def linked_by_hand(links: Iterable[Link], verdict: str = SAME) -> dict[str, tuple[str, ...]]:
    """人が「同じ」（`verdict` で変えられる）と決めた会社 → 時刻表の事業者。"""
    return {link.company: link.operators for link in links if link.verdict == verdict}


# --- 1 つの会社の中 -----------------------------------------------------------------------------------


def common_share(a: frozenset[str], b: frozenset[str]) -> float:
    """2 つの路線の停留所の重なり：多いほうの路線の停留所のうち、もう片方にもある割合。"""
    return len(a & b) / max(len(a), len(b), 1)


def is_variant(line: str, stops: frozenset[str], head: str, head_stops: frozenset[str]) -> bool:
    """同じ路線の、向きや区間の違いか：止まる停留所がほとんど同じか、向き・区間・経由・時期の書き方だけが違う名前で、短いほうの停留所の多くが長いほうに入る。"""
    if common_share(stops, head_stops) >= SAME_STOPS_SHARE:
        return True
    if len(stops & head_stops) < STOPS_SHARE * max(min(len(stops), len(head_stops)), 1):
        return False
    return line_base(line) == line_base(head) or is_return(line, head)


def joined(count: int, pairs: Sequence[tuple[int, int]]) -> list[int]:
    """0〜count-1 を、組でつながるもの（A と B、B と C が組なら A・B・C）に分けた、集まりの番号。"""
    edges = np.array(pairs, dtype=np.int64).reshape(-1, 2)
    graph = coo_matrix((np.ones(len(edges)), (edges[:, 0], edges[:, 1])), shape=(count, count))
    return connected_components(graph, directed=False)[1].tolist()


def same_stops(stops_of: Mapping[str, frozenset[str]]) -> dict[str, str]:
    """1 つの会社の路線名 → 同じ路線の代表（名前の順でいちばん前。時刻表を取り直しても変わりにくい）。"""
    names = sorted(stops_of)
    pairs = [(a, b) for a, b in combinations(range(len(names)), 2) if is_variant(names[a], stops_of[names[a]], names[b], stops_of[names[b]])]
    head: dict[int, str] = {}
    return {name: head.setdefault(group, name) for name, group in zip(names, joined(len(names), pairs), strict=True)}


# --- 停留所どうしの突き合わせ -------------------------------------------------------------------------------


def call_table(table: pd.DataFrame) -> pd.DataFrame:
    """停留所 × 路線（x・y・name・owner・line・public）を、比べる形に：停留所の名前・路線の番号・路線の停留所の数を足す（行の並びはそのまま）。"""
    names = {name: stop_key(name) for name in table["name"].unique()}
    numbered = table.assign(stop_name=table["name"].map(names), public=table["public"].astype(bool), number=table.groupby(LINE, sort=False).ngroup())
    return numbered.assign(size=numbered.groupby("number")["stop_name"].transform("nunique"))


def timetable_calls(rows: pd.DataFrame) -> pd.DataFrame:
    """時刻表の停留所 × 路線。`label` は路線の名前。"""
    public = {name: is_public(name) for name in rows["agency"].unique()}
    return call_table(pd.DataFrame({
        "x": rows["x"], "y": rows["y"], "name": rows["stop_name"], "owner": rows["operator"], "line": rows["line_id"], "label": rows["line"],
        "public": rows["agency"].map(public),
    }))


def shared_stops(calls: pd.DataFrame, others: pd.DataFrame) -> pd.DataFrame:
    """同じ名前で 300m 以内にある停留所の組：`call`・`other`（それぞれ、上から何行目か）。"""
    found = cKDTree(others[["x", "y"]].to_numpy(dtype=float)).query_ball_point(calls[["x", "y"]].to_numpy(dtype=float), SAME_COMPANY_STOP_M, workers=-1)
    pairs = pd.DataFrame({"call": np.repeat(np.arange(len(found)), [len(rows) for rows in found]),
                          "other": np.fromiter((row for rows in found for row in rows), dtype=np.int64)})
    same = calls["stop_name"].to_numpy()[pairs["call"]] == others["stop_name"].to_numpy()[pairs["other"]]
    return pairs[same].reset_index(drop=True)


def matches(calls: pd.DataFrame, others: pd.DataFrame, pairs: pd.DataFrame) -> pd.DataFrame:
    """路線どうしの重なり（`number`・`other` の組ごと）：`hits`＝同じ停留所の数、`share`＝自分の停留所のうち、`back`＝相手の停留所のうち、
    `alike`＝名前が似ているか、`same_name`＝同じ名前か、`public`＝片方が市町村などか、`owner`＝相手の会社。"""
    names = pd.DataFrame({"number": calls["number"].to_numpy()[pairs["call"]], "other": others["number"].to_numpy()[pairs["other"]],
                          "stop_name": calls["stop_name"].to_numpy()[pairs["call"]]}).drop_duplicates()
    hits = names.groupby(["number", "other"]).size().rename("hits").reset_index()
    ours, theirs = calls.drop_duplicates("number").set_index("number"), others.drop_duplicates("number").set_index("number")
    our_name = hits["number"].map(ours["line"].map(line_key))
    their_name = hits["other"].map(theirs.get("label", theirs["line"]).map(line_key))
    public = hits["number"].map(ours["public"]).to_numpy(dtype=bool) | hits["other"].map(theirs["public"]).to_numpy(dtype=bool)
    return hits.assign(
        share=hits["hits"] / hits["number"].map(ours["size"]), back=hits["hits"] / hits["other"].map(theirs["size"]),
        alike=np.array([similar_lines(a, b) for a, b in zip(our_name, their_name, strict=True)], dtype=bool),
        same_name=((our_name == their_name) & (our_name != "")).to_numpy(dtype=bool), public=public, owner=hits["other"].map(theirs["owner"]),
    )


def overlapping(table: pd.DataFrame) -> pd.Series:
    """停留所がよく重なる組か（会社どうしもふくむ）。"""
    return (table["alike"] & (table["share"] >= ALIKE_SHARE)) | ((table["share"] >= STOPS_SHARE) & (table["back"] >= OTHER_SHARE))


def same_line(table: pd.DataFrame) -> pd.Series:
    """同じ路線とみなす組か。片方が市町村などのときだけ（会社どうしは、共同運行とみて別に数える）。"""
    return overlapping(table) & table["public"]


def best(table: pd.DataFrame) -> pd.DataFrame:
    """路線ごとに、いちばん多く重なる相手。"""
    return table.sort_values(["hits", "back"], ascending=False, kind="stable").drop_duplicates("number").set_index("number")


# --- 国の路線と時刻表 ----------------------------------------------------------------------------------------


def company_pairs(calls: pd.DataFrame, others: pd.DataFrame, pairs: pd.DataFrame, links: Mapping[str, Iterable[str]]) -> np.ndarray:
    """停留所の組が、同じ会社どうしか（名前で分かるものと、`links` で結んだもの）。"""
    ours, theirs = calls["owner"].to_numpy()[pairs["call"]], others["owner"].to_numpy()[pairs["other"]]
    known = {(a, b): same_company(a, b) or b in links.get(a, ()) for a, b in set(zip(ours, theirs, strict=True))}
    return np.fromiter((known[pair] for pair in zip(ours, theirs, strict=True)), dtype=bool, count=len(pairs))


def named_lines(calls: pd.DataFrame, others: pd.DataFrame, pairs: pd.DataFrame, links: Mapping[str, Iterable[str]]) -> frozenset[int]:
    """同じ会社の時刻表に、似た名前で停留所の重なる路線がある、国の路線の番号。短くなった・経路が変わった路線もふくむ（いまの停留所は時刻表で分かる）。"""
    table = matches(calls, others, pairs[company_pairs(calls, others, pairs, links)])
    changed = (table["back"] >= OTHER_SHARE) & (table["hits"] >= FEW_SAME_STOPS)
    return frozenset(table.loc[table["alike"] & (table["same_name"] | changed | (table["share"] >= ALIKE_SHARE)), "number"])


def same_companies(calls: pd.DataFrame, table: pd.DataFrame) -> dict[str, tuple[str, ...]]:
    """会社ごと同じとみなす会社 → 時刻表の事業者。市町村は、路線ごとに別の会社へ任せるので、ここでは見ない。"""
    found = best(table[overlapping(table)])
    companies = calls[~calls["public"]]
    partner = companies["number"].map(found["owner"])
    share = partner.notna().groupby(companies["owner"]).mean()
    each = companies.assign(partner=partner)[companies["owner"].isin(share.index[share >= SAME_COMPANY_SHARE])].dropna(subset=["partner"])
    parts = each.groupby("owner")["partner"].value_counts(normalize=True)
    chosen = parts[parts >= PARTNER_SHARE].reset_index()
    return {str(owner): tuple(sorted(part["partner"])) for owner, part in chosen.groupby("owner")}


def moved_lines(calls: pd.DataFrame, table: pd.DataFrame, links: Sequence[Link]) -> pd.Series:
    """人が「路線の一部を移した」と決めた会社の、相手の時刻表に似た名前で載っている組か。"""
    moved = linked_by_hand(links, MOVED)
    owner = table["number"].map(calls.drop_duplicates("number").set_index("number")["owner"])
    pairs = [b in moved.get(a, ()) for a, b in zip(owner, table["owner"], strict=True)]
    return table["alike"] & overlapping(table) & np.array(pairs, dtype=bool)


def find_overlap(calls: pd.DataFrame, others: pd.DataFrame, pairs: pd.DataFrame, known: Iterable[int], links: Sequence[Link]) -> Overlap:
    """国の路線（`calls`）のうち、同じ会社の時刻表に無いもの（`known` のほか）について、同じ路線・同じ会社を、違う会社の時刻表の中から探す。"""
    left = ~calls["number"].isin(set(known))
    pairs = pairs[left.to_numpy()[pairs["call"]]]
    pairs = pairs[~company_pairs(calls, others, pairs, {})]
    apart = {link.company for link in links if link.verdict == DIFFERENT}
    table = matches(calls, others, pairs)
    table = table[~table["number"].isin(calls.loc[calls["owner"].isin(apart), "number"])]
    same = frozenset(table.loc[same_line(table) | moved_lines(calls, table, links), "number"])
    companies = same_companies(calls[left], table) | linked_by_hand(links)
    names = calls[calls["number"].isin(same)].drop_duplicates("number")
    audit = audit_table(calls, others, pairs, left & calls["number"].isin(same), left, companies, {link.company: link.verdict for link in links})
    return Overlap(frozenset(zip(names["owner"], names["line"], strict=True)), companies, audit)


def audit_table(
    calls: pd.DataFrame, others: pd.DataFrame, pairs: pd.DataFrame, same: pd.Series, left: pd.Series, companies: Mapping[str, tuple[str, ...]],
    by_hand: Mapping[str, str],
) -> pd.DataFrame:
    """会社ごとの、停留所の数・時刻表と重なる停留所の割合（`near`）・同じ路線の割合（`same_share`）・重なる事業者・路線名の例・判断。

    停留所がよく重なるのに、同じ路線が 1 つも見つからない会社は、判断が空になる（人が見る）。
    """
    near = pd.DataFrame({"owner": calls["owner"].to_numpy()[pairs["call"]], "stop": calls["stop"].to_numpy()[pairs["call"]],
                         "operator": others["owner"].to_numpy()[pairs["other"]]}).drop_duplicates()
    grouped = calls.assign(same=same)[left].groupby("owner")
    table = pd.DataFrame({
        "stops": grouped["stop"].nunique(), "near": near.groupby("owner")["stop"].nunique(), "same_share": grouped["same"].mean(),
        "operators": near.groupby("owner")["operator"].agg(lambda names: "・".join(name for name, _ in Counter(names).most_common(SHOW_OPERATORS))),
        "lines": grouped["line"].agg(lambda names: "｜".join(name for name, _ in Counter(names).most_common(SHOW_LINES))),
    }).fillna({"near": 0, "operators": ""})
    return with_verdicts(table, companies, by_hand)


def with_verdicts(table: pd.DataFrame, companies: Mapping[str, tuple[str, ...]], by_hand: Mapping[str, str]) -> pd.DataFrame:
    """一覧に判断（会社ごと・路線ごと・人の判断・空）を付け、見なくてよい会社を落とす。"""
    decided = {**{company: "会社ごと" for company in companies}, **by_hand}
    verdicts = [decided.get(str(owner), "路線ごと" if share > 0 else "") for owner, share in zip(table.index, table["same_share"], strict=True)]
    table = table.assign(near=(table["near"] / table["stops"]).round(2), same_share=table["same_share"].round(2), decided=verdicts)
    shown = ((table["stops"] >= AUDIT_MIN_STOPS) & (table["near"] >= AUDIT_MIN_NEAR)) | (table["decided"] != "")
    return table[shown].rename_axis("company").reset_index().sort_values(["decided", "stops"], ascending=[True, False], ignore_index=True)


# --- 国の路線どうし --------------------------------------------------------------------------------------------


def same_in_company(points: pd.DataFrame) -> dict[tuple[str, str], tuple[str, str]]:
    """（会社, 路線名）→ 止まる停留所がほとんど同じ、同じ会社の路線。"""
    stops_of = points.assign(stop_name=points["name"].map(stop_key)).groupby(LINE)["stop_name"].agg(frozenset)
    return {(str(owner), line): (str(owner), head) for owner, part in stops_of.groupby(level=0) for line, head in same_stops(part.droplevel(0).to_dict()).items()}


def head_order(line: pd.Series) -> tuple[bool, int, str, str]:
    """まとめる先を選ぶ順（大きいほうを残す）：会社の路線があれば会社のほう、無ければ停留所の多いほう。"""
    return (not line["public"], int(line["size"]), str(line["owner"]), str(line["line"]))


def same_in_public(points: pd.DataFrame) -> dict[tuple[str, str], tuple[str, str]]:
    """市町村と会社（または 2 つの市町村）の両方の名前で載っている路線 → まとめる先の（会社, 路線名）。

    まとめる先は、会社の路線があれば会社のほう、市町村どうしなら停留所の多いほう。
    """
    others = call_table(points)
    calls = others[others["public"]]
    pairs = shared_stops(calls, others)
    different = calls["owner"].to_numpy()[pairs["call"]] != others["owner"].to_numpy()[pairs["other"]]
    table = matches(calls, others, pairs[different])
    lines = others.drop_duplicates("number").set_index("number")
    rank = {number: head_order(line) for number, line in lines.iterrows()}
    upward = table[np.array([rank[b] > rank[a] for a, b in zip(table["number"], table["other"], strict=True)], dtype=bool)]
    target = best(upward[same_line(upward)])["other"].to_dict()
    names = {number: (row.owner, row.line) for number, row in zip(lines.index, lines.itertuples(index=False), strict=True)}
    return {names[number]: names[end_of(target, number)] for number in target}


def end_of(target: Mapping[int, int], number: int) -> int:
    """まとめる先をたどった、いちばん先。先へ行くほど `rank` が大きいので、輪にはならない。"""
    while number in target:
        number = target[number]
    return number


def merged_lines(points: pd.DataFrame) -> list[tuple[str, str]]:
    """停留所 × 路線（x・y・name・owner・line・public）の行ごとに、2 つの名前で載っている路線を 1 つにまとめた（会社, 路線名）。

    いくつもの路線をまとめた名前（「8・51・58」）は、どの路線ともまとめない。
    """
    single = points[~points["line"].map({line: is_bundle(line) for line in points["line"].unique()}).to_numpy(dtype=bool)]
    inside = same_in_company(single)
    across = same_in_public(single.assign(line=[inside[pair][1] for pair in zip(single["owner"], single["line"], strict=True)]))
    pairs = [inside.get(pair, pair) for pair in zip(points["owner"], points["line"], strict=True)]
    return [across.get(pair, pair) for pair in pairs]


# --- 時刻表どうし ----------------------------------------------------------------------------------------------


def pairs_of_feeds(calls: pd.DataFrame) -> set[tuple[int, int]]:
    """停留所を分け合う、違うフィードの路線の組（番号の小さい順）。会社どうしの組は、共同運行とみて外す。"""
    pairs = shared_stops(calls, calls)
    ours, theirs = ({name: calls[name].to_numpy()[pairs[side]] for name in ("feed", "number", "owner", "public")} for side in ("call", "other"))
    kept = (ours["feed"] != theirs["feed"]) & (ours["number"] < theirs["number"])
    kept &= ours["public"] | theirs["public"] | (ours["owner"] == theirs["owner"])
    return set(zip(ours["number"][kept].tolist(), theirs["number"][kept].tolist(), strict=True))


def is_same_bus(ours: frozenset[tuple[str, str]], theirs: frozenset[tuple[str, str]]) -> bool:
    """同じバスか：短いほうの停留所の半分以上を分け合い、両方が止まる停留所での発車（停留所と時刻）が、少ないほうの半分以上そろう。

    路線の全部の発車で割ると、片方だけが先まで走る路線を見落とす。分け合う停留所が少ない組は、ターミナルでたまたま同じ時刻に出るものがある。
    """
    stops = [{stop for stop, _ in leaves} for leaves in (ours, theirs)]
    same, both = ours & theirs, stops[0] & stops[1]
    if len({stop for stop, _ in same}) < FEW_SAME_STOPS or len(both) < OTHER_SHARE * min(map(len, stops)):
        return False
    return len(same) >= SAME_TRIPS_SHARE * min(sum(stop in both for stop, _ in leaves) for leaves in (ours, theirs))


def listed_twice(rows: pd.DataFrame) -> dict[tuple[str, str], tuple[str, str]]:
    """2 つのフィードに載っている同じバスの（会社, 路線）→ まとめる先（会社の路線があれば会社のほう、無ければ停留所の多いほう）。"""
    calls = timetable_calls(rows).assign(feed=rows["feed"], times=rows["times"].fillna(""))
    pairs = pairs_of_feeds(calls)
    chosen = calls[calls["number"].isin({number for pair in pairs for number in pair})]
    leaves = {number: frozenset((stop, time) for stop, times in zip(part["stop_name"], part["times"], strict=True) for time in times.split())
              for number, part in chosen.groupby("number")}
    lines = calls.drop_duplicates("number").set_index("number").sort_index()
    lines = lines.assign(group=joined(len(lines), [pair for pair in sorted(pairs) if is_same_bus(leaves[pair[0]], leaves[pair[1]])]))
    heads = {group: max(head_order(line) for _, line in part.iterrows())[-2:] for group, part in lines[lines["group"].duplicated(keep=False)].groupby("group")}
    return {(line.owner, line.line): heads[line.group] for line in lines.itertuples() if line.group in heads}

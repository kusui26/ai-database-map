"""区のつなぎ方の後半：余った人と余った面を、近くどうしで合わせる（2026-12-23・261222 PR-1・計画書 §4.3 の段 4〜5・付録 E）。

前半（`block_match.py`）のあとに残るもの：

- **余った人**：番号の無い町（値の年にだけある番号の区を、町ごとに集めたもの）・町でまとめたが、人の多すぎる町
- **余った面**：人のいた消えた区・町でまとめたが、人の少なすぎる町・番号は同じでも、人が大きく減った区

区画整理や住居表示では、同じ人が、すぐ近くの新しい番号へ移る。そこで範囲（市区町村）ごとに、余った人と余った面を
**近い順に**合わせる。遠い所や、本当に人が増えた・減った所どうしは合わせない。相手の無い町（段 5）は、今ある丁目・町の中か、その町の場所へ置く。

どこまで離れた相手と合わせるかは、町の場所がどれだけはっきりしているかで変える：丁目や字の点があれば 500m（元の区なら、すぐ近くにある）、町名までの
手がかりなら 1.5km。同じ点になる町どうしは区別がつかないので、1 つにまとめて合わせる。
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from enum import Enum
from typing import NamedTuple

import numpy as np
import pandas as pd
from scipy.spatial import cKDTree

from block_cells import M_PER_DEG_LAT, M_PER_DEG_LON
from block_match import POOL_GROUP, REST_GROUP, STAGE_LEFTOVER, Sides, starts_with
from block_places import BY_POINT, BY_SAME_NAME, BY_STREET, CENTER, Points, locate
from block_renamed import TABLE_GROUP
from block_rules import (
    BALANCED_GAP,
    BALANCED_RATIO,
    CLAIM_SHARE,
    CROWDED_PER_HECTARE,
    EMPTY_NEARBY_M,
    LARGE_MISMATCH_GAP,
    LARGE_MISMATCH_RATIO,
    LOCATED_NEARBY_M,
    MISMATCH_GAP,
    MISMATCH_RATIO,
    NEARBY_M,
    NEXT_DOOR_M,
)

STAGE_NEARBY = "近くどうしで合わせた"
STAGE_INTO_TOWN = "今ある丁目・町の中へ"
STAGE_SPOT = "新しい町の、その場所へ"
STAGE_UNKNOWN = "場所のわからない人"
#: まとまりの頭の言葉（面のある組は near。面の無い町は、置く先）。
NEAR_GROUP = "near:"
INTO_CHOME = "into-chome:"
INTO_NAME = "into-name:"
INTO_TOWN = "into-town:"
SPOT = "spot:"
INTO_AREA = "into-area:"
#: 近い順に合わせる回数の上限（合わせて人数が変わると、合う相手も変わる）。
MERGE_ROUNDS = 4
#: 点の多い町は、100m のます目で間引く（いちばん近い距離は、ます目の大きさしか変わらない）。
MANY_POINTS = 60
THIN_GRID_M = 100.0
MAX_POINTS = 400


class Kind(Enum):
    """合わせる相手を探すものの種類。"""

    TOWN = "番号の無い町"
    POOL = "町でまとめたが、人数の合わない町"
    VANISHED = "人のいた消えた区"
    CHANGED = "番号は同じでも、人が大きく変わった区"


@dataclass
class Node:
    """合わせる相手を探す 1 つ。people は値の年の人、faces は面の年の人、points は入っている区の点（m）。"""

    kind: Kind
    key: str
    people: float
    faces: float
    points: np.ndarray
    brand_new: bool = False  # 面の年に、同じ名前の無い町
    located: bool = False  # 丁目や字の点があり、場所がはっきりしている町
    claimed: bool = False  # 消えた区を引き取った

    @property
    def has_faces(self) -> bool:
        """面がある（番号の無い町は、消えた区を引き取るまで面が無い）。"""
        return self.kind is not Kind.TOWN or self.claimed


# --- 組 ---------------------------------------------------------------------------


class Clusters:
    """合わせた組（素集合）。組ごとに、2 つの年の人と性質を足し合わせる。"""

    def __init__(self, nodes: list[Node]) -> None:
        self._parent = list(range(len(nodes)))
        self.people = [node.people for node in nodes]
        self.faces = [node.faces for node in nodes]
        #: 番号の同じ区だけからなる（番号でつながらなかった人や面を含まない）。
        self.numbered = [node.kind is Kind.CHANGED for node in nodes]
        #: 番号でつながらなかった人を含む（本当に増えただけの区ではない）。
        self.arrivals = [node.kind is Kind.POOL or (node.kind is Kind.TOWN and node.people > 0) for node in nodes]
        #: 場所のはっきりした新しい町を含む。
        self.located = [node.located for node in nodes]

    def find(self, at: int) -> int:
        while self._parent[at] != at:
            self._parent[at] = self._parent[self._parent[at]]
            at = self._parent[at]
        return at

    def merge(self, into: int, other: int) -> None:
        self._parent[other] = into
        self.people[into] += self.people[other]
        self.faces[into] += self.faces[other]
        self.numbered[into] = self.numbered[into] and self.numbered[other]
        self.arrivals[into] = self.arrivals[into] or self.arrivals[other]
        self.located[into] = self.located[into] or self.located[other]

    def surplus(self, root: int) -> float:
        """余った人（負なら、余った面）。"""
        return self.people[root] - self.faces[root]

    def reach_m(self, root: int) -> float:
        """余った人の組が、相手の面を探す距離：番号の同じ区が増えただけなら、すぐ隣。場所のはっきりした新しい町がいれば 500m。ほかは 1.5km。"""
        if not self.arrivals[root]:
            return NEXT_DOOR_M
        return LOCATED_NEARBY_M if self.located[root] else NEARBY_M

    def mismatched(self, root: int) -> bool:
        """人数が合っていない（50 人以上で 1.25 倍超か、300 人以上で 1.1 倍超。番号の同じ区だけなら前者だけ）。"""
        low, high = sorted((self.people[root], self.faces[root]))
        gap = high - low
        large = gap >= LARGE_MISMATCH_GAP and high > LARGE_MISMATCH_RATIO * low
        return (gap >= MISMATCH_GAP and high > MISMATCH_RATIO * low) or (large and not self.numbered[root])


class Pair(NamedTuple):
    """近い 2 つ（添字）と、いちばん近い点どうしの距離。"""

    a: int
    b: int
    distance_m: float


def near_pairs(nodes: list[Node]) -> list[Pair]:
    """1.5km 以内の 2 つの組を、近い順に。"""
    if len(nodes) < 2:
        return []
    points = np.vstack([node.points for node in nodes])
    owner = np.repeat(np.arange(len(nodes)), [len(node.points) for node in nodes])
    close = cKDTree(points).query_pairs(NEARBY_M, output_type="ndarray")
    close = close[owner[close[:, 0]] != owner[close[:, 1]]]
    distance = np.hypot(*(points[close[:, 0]] - points[close[:, 1]]).T)
    ends = np.sort(owner[close], axis=1)
    pairs = pd.DataFrame({"a": ends[:, 0], "b": ends[:, 1], "distance_m": distance}).groupby(["a", "b"])["distance_m"].min()
    return [Pair(int(a), int(b), float(d)) for (a, b), d in pairs.sort_values(kind="stable").items()]


# --- 近い順に合わせる ----------------------------------------------------------------------


def _fits(clusters: Clusters, one: int, other: int, distance_m: float) -> bool:
    """余った人の組と余った面の組で、どちらも人数が合っておらず、相手を探す距離の中にある。

    番号の同じ区が増えただけ（本当の増加）なら、番号でつながらなかった面としか合わせない。
    """
    if clusters.surplus(one) * clusters.surplus(other) >= 0 or not (clusters.mismatched(one) and clusters.mismatched(other)):
        return False
    crowded, vacant = (one, other) if clusters.surplus(one) > 0 else (other, one)
    return distance_m <= clusters.reach_m(crowded) and (clusters.arrivals[crowded] or not clusters.numbered[vacant])


def merge_opposites(clusters: Clusters, pairs: list[Pair]) -> None:
    """余りの向きが逆の組どうしを、近い順に合わせる。合わせると人数が変わるので、変わらなくなるまで繰り返す。"""
    for _ in range(MERGE_ROUNDS):
        moved = False
        for pair in pairs:
            one, other = clusters.find(pair.a), clusters.find(pair.b)
            if one != other and _fits(clusters, one, other, pair.distance_m):
                clusters.merge(one, other)
                moved = True
        if not moved:
            return


def _roots_with_faces(clusters: Clusters, nodes: list[Node]) -> set[int]:
    """面のある組。"""
    return {clusters.find(at) for at, node in enumerate(nodes) if node.has_faces}


# --- 範囲 1 つの中の、余った人と余った面 ---------------------------------------------------------


def _thin(points: np.ndarray) -> np.ndarray:
    """点の多い町を、100m のます目ごとに 1 点へ間引く。"""
    if len(points) <= MANY_POINTS:
        return points
    first = np.unique(np.floor(points / THIN_GRID_M).astype(np.int64), axis=0, return_index=True)[1]
    return points[np.sort(first)][:MAX_POINTS]


def _town_nodes(towns: pd.DataFrame, known: Mapping[str, np.ndarray], scale: np.ndarray) -> list[Node]:
    """番号の無い町。面の年に同じ名前があれば、その区の全部の点を場所とする。"""
    return [
        Node(Kind.TOWN, row.key, float(row.people), 0.0,
             _thin(known.get(row.key, np.array([[row.lon, row.lat]])) * scale), brand_new=row.how != BY_SAME_NAME, located=row.located)
        for row in towns.itertuples()
    ]


def _group_nodes(kind: Kind, groups: pd.DataFrame, points: Mapping[str, np.ndarray], scale: np.ndarray) -> list[Node]:
    """もうつながっているが、人数の合わないまとまり。"""
    return [Node(kind, row.Index, float(row.people), float(row.faces), _thin(points[row.Index] * scale)) for row in groups.itertuples()]


def _nearest(nodes: list[Node], candidates: list[int], points: np.ndarray, limit_m: float) -> tuple[np.ndarray, np.ndarray]:
    """点ごとの、いちばん近い候補の番号と距離（`limit_m` の中に無ければ -1 と無限大）。"""
    if not candidates or len(points) == 0:
        return np.full(len(points), -1), np.full(len(points), np.inf)
    owner = np.repeat(candidates, [len(nodes[at].points) for at in candidates])
    distance, hit = cKDTree(np.vstack([nodes[at].points for at in candidates])).query(points, distance_upper_bound=limit_m)
    found = np.isfinite(distance)
    return np.where(found, owner[np.where(found, hit, 0)], -1), distance


def _nearest_crowded(nodes: list[Node], points: np.ndarray, inhabited: np.ndarray) -> np.ndarray:
    """消えた区ごとの、いちばん近い、人の余った町の番号（無ければ -1）。

    人のいた区は、場所のはっきりした町なら 500m・ほかの町なら 1.5km まで。人のいない区は、500m までの新しい町だけ（今ある町の新しい区は、
    その町の中に置く）。
    """
    crowded = [at for at, node in enumerate(nodes) if node.people > node.faces]
    located, located_m = _nearest(nodes, [at for at in crowded if nodes[at].located], points, LOCATED_NEARBY_M)
    others, others_m = _nearest(nodes, [at for at in crowded if not nodes[at].located], points, NEARBY_M)
    new, _ = _nearest(nodes, [at for at in crowded if nodes[at].brand_new], points, EMPTY_NEARBY_M)
    return np.where(inhabited, np.where(located_m <= others_m, located, others), new)


def _is_weak_claim(node: Node, claimed: float) -> bool:
    """今ある町に寄った消えた区の人が、余った人の半分に足りない（町の中に新しい区ができただけで、消えた区とは関係が無い）。"""
    return not node.brand_new and node.kind is Kind.TOWN and claimed < CLAIM_SHARE * node.people and node.people - claimed >= MISMATCH_GAP


def claim_vanished(nodes: list[Node], people: np.ndarray, points: np.ndarray) -> np.ndarray:
    """消えた区を、いちばん近い、人の余った町に引き取らせる（区ごとの、引き取る町の番号。無ければ -1）。町の面と点も増やす。"""
    owner = _nearest_crowded(nodes, points, people > 0)
    for at in np.unique(owner[owner >= 0]):
        mine = owner == at
        if _is_weak_claim(nodes[at], float(people[mine].sum())):
            owner[mine] = -1
            continue
        nodes[at].faces += float(people[mine].sum())
        nodes[at].points = _thin(np.vstack([nodes[at].points, points[mine]]))
        nodes[at].claimed = True
    return owner


def _vanished_nodes(vanished: pd.DataFrame, owner: np.ndarray, points: np.ndarray, first: int) -> list[Node]:
    """どの町にも寄らなかった、人のいた消えた区を、丁目（町名）ごとに集める。`owner` に、その番号（`first` から）を書き込む。"""
    left = np.flatnonzero((owner == -1) & (vanished["people"].to_numpy() > 0))
    label = vanished["town_key"].fillna("name:" + vanished["area"] + "|" + vanished["name"]).to_numpy()[left]
    nodes = []
    for at, key in enumerate(np.unique(label.astype(str)), start=first):
        rows = left[label == key]
        owner[rows] = at
        nodes.append(Node(Kind.VANISHED, key, 0.0, float(vanished["people"].to_numpy()[rows].sum()), _thin(points[rows])))
    return nodes


class Leftovers(NamedTuple):
    """範囲 1 つの中の、余った人と余った面。"""

    towns: pd.DataFrame  # 番号の無い町（key・people・lon・lat・how・located）
    vanished: pd.DataFrame  # 消えた区
    pooled: pd.DataFrame  # 町でまとめたが、人数の合わないまとまり（people・faces）
    changed: pd.DataFrame  # 番号は同じでも、人が大きく変わった区（people・faces）


class Links(NamedTuple):
    """合わせた結果。"""

    towns: dict[str, str]  # 町の鍵 → まとまり（面のある組に入った町だけ）
    groups: dict[str, str]  # 前のまとまり → 合わせたまとまり
    vanished: dict[int, str]  # 消えた区の行 → まとまり


def _links(area: str, nodes: list[Node], clusters: Clusters, rows: Iterable[tuple[int, int]]) -> Links:
    """組を、まとまりの名前にする。相手の無かったまとまり（消えた区も引き取っていない）は、前のまま。"""
    roots = [clusters.find(at) for at in range(len(nodes))]
    size = np.bincount(roots, minlength=len(nodes))
    with_faces = _roots_with_faces(clusters, nodes)
    name = [f"{NEAR_GROUP}{area}/{root}" for root in roots]
    return Links(
        {node.key: name[at] for at, node in enumerate(nodes) if node.kind is Kind.TOWN and roots[at] in with_faces},
        {node.key: name[at] for at, node in enumerate(nodes) if node.kind in (Kind.POOL, Kind.CHANGED) and (size[roots[at]] > 1 or node.claimed)},
        {row: name[at] for row, at in rows if at >= 0},
    )


def _same_spot(towns: pd.DataFrame) -> pd.Series:
    """町の鍵 → いっしょに合わせる代表の町の鍵。場所の手がかりが町名までで、同じ点になる町どうしは、区別がつかないので 1 つにする。

    別々に合わせると、同じ距離の相手を名前の順で取り合うだけになる（平塚市の大神一・二・五丁目、阿南市の字）。
    """
    own_place = towns["how"].isin([BY_SAME_NAME, BY_POINT, BY_STREET])
    first = towns.groupby(["lon", "lat", own_place])["key"].transform("first")
    return towns["key"].where(own_place, first).set_axis(towns["key"])


def _merged_towns(towns: pd.DataFrame, spot: pd.Series) -> pd.DataFrame:
    """代表の町だけの表（人は、いっしょに合わせる町の和）。"""
    people = towns.set_index("key")["people"].groupby(spot).sum()
    merged = towns[towns["key"].isin(people.index)]
    return merged.assign(people=people.reindex(merged["key"]).to_numpy())


def link_area(area: str, left: Leftovers, points: Mapping[str, np.ndarray]) -> Links:
    """範囲 1 つの中で、余った人と余った面を近い順に合わせる。`points` は、町とまとまりの鍵 → 入っている区の点（度）。"""
    placed = left.towns[left.towns["lon"].notna()]
    spot = _same_spot(placed)
    towns = _merged_towns(placed, spot)
    latitudes = np.concatenate([towns["lat"], left.vanished["lat"], *(points[key][:, 1] for key in left.pooled.index)])
    if len(latitudes) == 0:
        return Links({}, {}, {})
    scale = np.array([np.cos(np.radians(latitudes.mean())) * M_PER_DEG_LON, M_PER_DEG_LAT])
    nodes = _town_nodes(towns, points, scale) + _group_nodes(Kind.POOL, left.pooled, points, scale)
    vanished_points = left.vanished[CENTER].to_numpy() * scale
    owner = claim_vanished(nodes, left.vanished["people"].to_numpy(), vanished_points)
    nodes += _vanished_nodes(left.vanished, owner, vanished_points, len(nodes))
    nodes += _group_nodes(Kind.CHANGED, left.changed, points, scale)
    clusters, pairs = Clusters(nodes), near_pairs(nodes)
    merge_opposites(clusters, pairs)
    links = _links(area, nodes, clusters, zip(left.vanished.index.tolist(), owner.tolist(), strict=True))
    return links._replace(towns={town: links.towns[first] for town, first in spot.items() if first in links.towns})


# --- 全国 --------------------------------------------------------------------------


def _open_towns(counts: pd.DataFrame) -> pd.DataFrame:
    """番号でつながらなかった人を、町（範囲・名前）ごとに集める。"""
    rest = counts[counts["group"].isna()]
    towns = rest.groupby(["area", "name"]).agg(
        people=("people", "sum"), town=("town", "first"), town_key=("town_key", "first")).reset_index()
    return towns.assign(key=towns["area"] + "|" + towns["name"])


def _uneven_groups(sides: Sides) -> tuple[pd.DataFrame, pd.DataFrame]:
    """人数の合わないまとまり（町でまとめた所・番号の同じ区など）。列は people・faces・area。

    調べた表でつないだまとまりは入れない（人数の差は本当の増減なので、近くの区と合わせない）。
    """
    placed = sides.faces[sides.faces["group"].notna() & sides.faces["lon"].notna()]
    groups = placed.groupby("group").agg(faces=("people", "sum"), area=("area", "first"))
    groups["people"] = sides.counts.groupby("group")["people"].sum().reindex(groups.index).fillna(0.0)
    high, low = groups[["people", "faces"]].max(axis=1), groups[["people", "faces"]].min(axis=1)
    pooled = groups.index.str.startswith(POOL_GROUP)
    off = ((high - low >= MISMATCH_GAP) & (high > MISMATCH_RATIO * low)) | ((high - low >= LARGE_MISMATCH_GAP) & (high > LARGE_MISMATCH_RATIO * low))
    changed = (high - low >= BALANCED_GAP) & (high > BALANCED_RATIO * low)
    tabled = groups.index.str.startswith(TABLE_GROUP)
    return groups[pooled & off], groups[~pooled & ~tabled & changed]


def _points_by(blocks: pd.DataFrame, keys: pd.Series) -> dict[str, np.ndarray]:
    """鍵ごとの、区の点（度）。"""
    placed = blocks[blocks["lon"].notna()]
    return {str(key): rows[CENTER].to_numpy() for key, rows in placed.groupby(keys.loc[placed.index])}


def _node_points(sides: Sides, towns: pd.DataFrame, pooled: pd.DataFrame, changed: pd.DataFrame) -> dict[str, np.ndarray]:
    """町とまとまりの鍵 → 区の点。町でまとめた所は全部の区の点、番号の同じ区は中心の 1 点。"""
    faces = sides.faces
    names = faces["area"] + "|" + faces["name"]
    known = names.isin(towns["key"][towns["how"] == BY_SAME_NAME])
    centers = faces[faces["group"].isin(changed.index)].groupby("group")[CENTER].mean()
    return {
        **_points_by(faces[known], names[known]),
        **_points_by(faces[faces["group"].isin(pooled.index)], faces["group"]),
        **{str(key): center[np.newaxis, :] for key, center in zip(centers.index, centers.to_numpy(), strict=True)},
    }


def _link_areas(sides: Sides, towns: pd.DataFrame) -> Links:
    """範囲ごとに合わせて、結果を 1 つにまとめる。"""
    vanished = sides.faces[sides.faces["group"].isna() & sides.faces["lon"].notna()]
    pooled, changed = _uneven_groups(sides)
    points = _node_points(sides, towns, pooled, changed)
    found = Links({}, {}, {})
    for area in sorted({*towns["area"], *vanished["area"], *pooled["area"]}):
        left = Leftovers(*(table[table["area"] == area] for table in (towns, vanished, pooled, changed)))
        for whole, part in zip(found, link_area(area, left, points), strict=True):
            whole.update(part)
    return found


def _without_faces(sides: Sides) -> pd.Series:
    """まとまりの決まっていない人と、面を外した区とだけつながった人（水面調査区の、船に住む人）。"""
    drawn = sides.faces["group"][sides.faces["lon"].notna()]
    return ~sides.counts["group"].isin(set(drawn.dropna()))


def _roomy_chome(retired: pd.DataFrame, rest: pd.DataFrame) -> set[str]:
    """新しい番号の区の人を、同じ丁目の消えた区へ置ける丁目（人数の釣り合うものは、段 3 でもうつながっている。残るのは大きく増えた所）。

    番号が消えるのは、区が分け直されたとき。空き地だった区が宅地になって分けられると、消えた区と新しい番号の区は同じ場所にある
    （東海市加木屋町の社山：0 人の 7ha → 16 区・916 人）。
    """
    people = rest.groupby("town_key")["people"].sum()
    room = retired.groupby("town_key")["hectares"].sum().reindex(people.index) * CROWDED_PER_HECTARE
    return set(people.index[(people > 0) & (people <= room)])


def _into_retired(sides: Sides, towns: pd.DataFrame) -> None:
    """面の相手の無い人のうち、場所のはっきりしない町の人を、同じ丁目の消えて、だれも来ていない区へ置く。"""
    faces, counts = sides
    located = (counts["area"] + "|" + counts["name"]).isin(set(towns["key"][towns["located"]]))
    rest = counts[_without_faces(sides) & ~located & counts["town_key"].notna()]
    retired = faces[faces["group"].isna() & faces["lon"].notna() & faces["town_key"].notna()]
    roomy = _roomy_chome(retired, rest)
    for side, rows in ((faces, retired), (counts, rest)):
        chosen = rows.index[rows["town_key"].isin(roomy)]
        side.loc[chosen, "group"] = REST_GROUP + side.loc[chosen, "town_key"]
    counts.loc[rest.index[rest["town_key"].isin(roomy)], "stage"] = STAGE_LEFTOVER


def _place_the_rest(sides: Sides, towns: pd.DataFrame) -> None:
    """段 5：まだ面の相手の無い人の置き先。

    場所のはっきりした町（丁目・字の点がある）はその場所へ。同じ番号の丁目が面の年にもあればその中へ、番号は違っても同じ名前の町（町名＋字）が
    あればその中へ、（点の無い町で）同じ町名の町があればその中へ、場所がわかればその場所へ。どれも無ければ、範囲（市区町村）の全体へ。
    """
    drawn = sides.faces[sides.faces["lon"].notna()]
    rest = sides.counts[_without_faces(sides)]
    same_name, same_town = rest["area"] + "|" + rest["name"], rest["area"] + "|" + rest["town"]
    town = towns.set_index("key").reindex(same_name).set_axis(rest.index)
    choices = [
        (town["located"].eq(True), SPOT + same_name, STAGE_SPOT),
        (rest["town_key"].isin(set(drawn["town_key"].dropna())), INTO_CHOME + rest["town_key"], STAGE_INTO_TOWN),
        ((rest["name"] != "") & same_name.isin(set(drawn["area"] + "|" + drawn["name"])), INTO_NAME + same_name, STAGE_INTO_TOWN),
        (town["lon"].isna(), INTO_AREA + rest["area"], STAGE_UNKNOWN),
        (~town["how"].isin([BY_POINT, BY_STREET]) & (rest["town"] != "") & same_town.isin(set(drawn["area"] + "|" + drawn["town"])), INTO_TOWN + same_town, STAGE_INTO_TOWN),
        (pd.Series(True, index=rest.index), SPOT + same_name, STAGE_SPOT),
    ]
    conditions = [condition for condition, _, _ in choices]
    sides.counts.loc[rest.index, "group"] = np.select(conditions, [group for _, group, _ in choices], default="")
    sides.counts.loc[rest.index, "stage"] = np.select(conditions, [stage for _, _, stage in choices], default="")


def _write_links(sides: Sides, links: Links, open_counts: pd.Index) -> None:
    """合わせた結果を 2 つの表に書き込む。だれも来なかった消えた区は、まとまりを空に戻す。"""
    faces, counts = sides
    counts.loc[open_counts, "group"] = (counts["area"] + "|" + counts["name"]).loc[open_counts].map(links.towns)
    faces.loc[list(links.vanished), "group"] = pd.Series(links.vanished, dtype=object)
    for side in sides:
        merged = side["group"].map(links.groups)
        side["group"] = side["group"].where(merged.isna(), merged)
    counts.loc[starts_with(counts["group"], NEAR_GROUP), "stage"] = STAGE_NEARBY
    arrived = counts.groupby("group")["people"].sum()
    empty = starts_with(faces["group"], NEAR_GROUP) & ~faces["group"].isin(arrived.index[arrived > 0])
    faces.loc[empty, "group"] = np.nan


def link_nearby(sides: Sides, points: Points) -> pd.DataFrame:
    """段 4〜5。group・stage の空いている所を埋め、番号の無い町の表（場所と手がかり・まとまり）を返す。

    `points` は位置参照情報の点。人の来ない消えた区は、group が空のまま残る。
    """
    towns = locate(_open_towns(sides.counts), sides, points)
    open_counts = sides.counts.index[sides.counts["group"].isna()]
    _write_links(sides, _link_areas(sides, towns), open_counts)
    _into_retired(sides, towns)
    _place_the_rest(sides, towns)
    placed = sides.counts.loc[open_counts].groupby(["area", "name"])["group"].first()
    return towns.assign(group=placed.reindex(pd.MultiIndex.from_frame(towns[["area", "name"]])).to_numpy())

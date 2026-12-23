"""値の年の人を、250m のセルへ配る（2026-12-23・261222 PR-1・計画書 §4.4）。

まとまりごとに、値の年の人数を、そのまとまりの面の年のかけらの人数の比で配る。

- **増えた分は、前から人のいた所には置かない**：面の年の 1.2 倍を超えて増えた分が 100 人以上あれば、その分は面積で配る
  （新しい住宅は、空いていた所に建つ）。配る先は、面の年に人のいたセルとその隣だけ（広い大字の山林や海の側へ薄く散らさない）
- **人のいなかった面**（区画整理の新しい街区など）：100 人以上なら面積で、少なければいちばん広く重なる 1 つのセルへ
- **面の無い町**（`block_nearby.py` の段 5）：今ある丁目・町の中へ同じ決まりで、場所だけわかる町はその周り 250m のセルへ、
  場所のわからない人（場所のわからない町・水面の区）は範囲（市区町村）の人の分布で

配った結果は「まとまり × セル」の人数で持つ。セルの人口も、駅の値がどの区から来たかも、この 1 つの表から出る。
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pandas as pd

from block_cells import M_PER_DEG_LAT, M_PER_DEG_LON, centers, keys_of, with_neighbors
from block_faces import CutFaces
from block_match import BLOCK_GROUP, Sides
from block_nearby import INTO_AREA, INTO_CHOME, INTO_NAME, INTO_TOWN, SPOT
from block_rules import GROWTH_LIMIT, INHABITED_PEOPLE, SPOT_RADIUS_M, SPREAD_PEOPLE
from mesh_grid import CELLS_PER_DEG_LAT, CELLS_PER_DEG_LON, PRIMARY_LON_ORIGIN_DEG

#: 値の年に人の来なかった面（消えて、近くに相手も無い区）のまとまりの頭。人は 0 で、面の年の人数だけを記録に残す。
NOBODY = "nobody:"
#: まとまりの人数と、配った人数の差の許し（人・浮動小数の足し算の誤差だけ）。
LOST_TOLERANCE = 1e-6
#: 場所の周りのセルを探す窓（行と列の数）。
SPOT_WINDOW = 2


class AllocationError(RuntimeError):
    """配った人数が、まとまりの人数と合わない（人が消えた・増えた）。"""


@dataclass(frozen=True)
class Allocation:
    """まとまり × セルの人数。行 i は、まとまり `groups.index[group[i]]` の人のうち、セル `cells[cell[i]]` に置いた `people[i]` 人。

    `before` は同じ所の面の年の人数。`groups` の列は people（値の年）・before（面の年）・pooled（区ごとにつながらなかった）。
    """

    groups: pd.DataFrame
    cells: np.ndarray
    group: np.ndarray
    cell: np.ndarray
    people: np.ndarray
    before: np.ndarray

    def cell_people(self, only_pooled: bool = False) -> np.ndarray:
        """セルごとの人数（`cells` の並び）。`only_pooled` なら、まとめて割り振った人だけ。"""
        weight = np.where(self.groups["pooled"].to_numpy()[self.group], self.people, 0.0) if only_pooled else self.people
        return np.bincount(self.cell, weights=weight, minlength=len(self.cells))


# --- まとまりの面へ -----------------------------------------------------------------------


def _shares(weight: np.ndarray, group: np.ndarray, size: int) -> np.ndarray:
    """まとまりの中の、重みの割合（重みの和が 0 のまとまりは 0）。"""
    total = np.bincount(group, weights=weight, minlength=size)[group]
    return np.divide(weight, total, out=np.zeros(len(weight)), where=total > 0)


def _near_people(cells: np.ndarray, people: np.ndarray) -> np.ndarray:
    """面の年に人のいたセルと、その周り 8 つのセル（真偽）。"""
    return np.isin(cells, with_neighbors(cells[people > INHABITED_PEOPLE]))


def _spread_area(area: np.ndarray, near: np.ndarray, group: np.ndarray, inhabited: np.ndarray) -> np.ndarray:
    """面積で配るときの重み：人のいたまとまりは、人のいたセルの近くの面積だけ（近くに面が無ければ全部）。"""
    size = len(inhabited)
    close = np.where(near, area, 0.0)
    use_close = inhabited & (np.bincount(group, weights=close, minlength=size) > 0)
    return np.where(use_close[group], close, area)


def _only_widest(cell: np.ndarray, area: np.ndarray, group: np.ndarray) -> np.ndarray:
    """まとまりごとに、いちばん広く重なる 1 つのセルのかけらだけを残した面積。"""
    table = pd.DataFrame({"group": group, "cell": cell, "area": area})
    by_cell = table.groupby(["group", "cell"])["area"].sum()
    widest = by_cell.groupby("group").idxmax()
    chosen = pd.MultiIndex.from_frame(table[["group", "cell"]]).isin(widest)
    return np.where(chosen, area, 0.0)


def people_per_piece(people: np.ndarray, before: np.ndarray, area: np.ndarray, near: np.ndarray, cell: np.ndarray, group: np.ndarray) -> np.ndarray:
    """まとまりの人数を、かけらへ。`people` はまとまりごと、ほかはかけらごと（`before`＝面の年の人数・`near`＝人のいたセルの近く）。"""
    size = len(people)
    was = np.bincount(group, weights=before, minlength=size)
    inhabited = was > INHABITED_PEOPLE
    growth = np.where(inhabited, np.maximum(people - GROWTH_LIMIT * was, 0.0), people)
    growth = np.where(inhabited & (growth < SPREAD_PEOPLE), 0.0, growth)
    small = (growth > 0) & (growth < SPREAD_PEOPLE)
    weight = _spread_area(area, near, group, inhabited)
    few = small[group]
    if few.any():
        weight[few] = _only_widest(cell[few], area[few], group[few])
    return _shares(before, group, size) * (people - growth)[group] + _shares(weight, group, size) * growth[group]


# --- 面の無い町 -------------------------------------------------------------------------


def _pieces_inside(face_key: pd.Series, cut: CutFaces, wanted: pd.Index) -> tuple[np.ndarray, np.ndarray]:
    """鍵（丁目・町・範囲）ごとの全部のかけら：かけらの番号と、`wanted` の番号。"""
    of_face = pd.Series(np.arange(len(wanted)), index=wanted).reindex(face_key).fillna(-1).to_numpy().astype(np.int64)
    group = of_face[cut.face]
    pieces = np.flatnonzero(group >= 0)
    return pieces, group[pieces]


def _into_existing(people: np.ndarray, before: np.ndarray, area: np.ndarray, near: np.ndarray, cell: np.ndarray, group: np.ndarray) -> np.ndarray:
    """今ある丁目・町の中へ：100 人以上なら人のいたセルの近くへ面積で、少なければ面の年の人の分布で（人がいなければ 1 つのセル）。"""
    size = len(people)
    inhabited = np.bincount(group, weights=before, minlength=size) > INHABITED_PEOPLE
    by_area = _shares(_spread_area(area, near, group, np.ones(size, dtype=bool)), group, size)
    by_people = np.where(inhabited[group], _shares(before, group, size), _shares(_only_widest(cell, area, group), group, size))
    return np.where((people >= SPREAD_PEOPLE)[group], by_area, by_people) * people[group]


def _over_area(people: np.ndarray, before: np.ndarray, area: np.ndarray, near: np.ndarray, cell: np.ndarray, group: np.ndarray) -> np.ndarray:
    """場所のわからない人：範囲の全体へ、面の年の人の分布で（人のいない範囲なら面積で）。"""
    inhabited = np.bincount(group, weights=before, minlength=len(people)) > INHABITED_PEOPLE
    return _shares(np.where(inhabited[group], before, area), group, len(people)) * people[group]


def _spot_cells(lon: float, lat: float, cells: np.ndarray) -> np.ndarray:
    """点から 250m までのセル（`cells` の番号）。1 つも無ければ、いちばん近いセル。"""
    row, col = int(lat * CELLS_PER_DEG_LAT), int((lon - PRIMARY_LON_ORIGIN_DEG) * CELLS_PER_DEG_LON)
    steps = np.arange(-SPOT_WINDOW, SPOT_WINDOW + 1)
    around = np.isin(cells, keys_of(row + np.repeat(steps, len(steps)), col + np.tile(steps, len(steps)))).nonzero()[0]
    candidates = around if len(around) > 0 else np.arange(len(cells))
    cell_lon, cell_lat = centers(cells[candidates])
    away = np.hypot((cell_lon - lon) * np.cos(np.radians(lat)) * M_PER_DEG_LON, (cell_lat - lat) * M_PER_DEG_LAT)
    inside = candidates[away <= SPOT_RADIUS_M]
    return inside if len(inside) > 0 else candidates[[int(away.argmin())]]


# --- まとめ ---------------------------------------------------------------------------


class _Rows:
    """配った結果をためる（まとまり・セル・人数・面の年の人数）。"""

    def __init__(self) -> None:
        self._parts: list[tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]] = []

    def add(self, group: np.ndarray, cell: np.ndarray, people: np.ndarray, before: np.ndarray | None = None) -> None:
        self._parts.append((np.asarray(group), np.asarray(cell), people, np.zeros(len(people)) if before is None else before))

    def merged(self, cells: int) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
        """同じまとまり・同じセルの行を足して 1 つにする。"""
        group, cell, people, before = (np.concatenate(column) for column in zip(*self._parts, strict=True))
        key, row = np.unique(group.astype(np.int64) * cells + cell, return_inverse=True)
        return ((key // cells).astype(np.int32), (key % cells).astype(np.int32),
                np.bincount(row, weights=people), np.bincount(row, weights=before))


def _group_table(counts: pd.DataFrame, face_groups: pd.Series) -> pd.DataFrame:
    """全部のまとまり（面だけのもの・人だけのものも）の、値の年の人数。"""
    people = counts.groupby("group")["people"].sum()
    names = people.index.union(pd.Index(face_groups.unique()))
    return pd.DataFrame({"people": people.reindex(names).fillna(0.0), "pooled": ~names.str.startswith(BLOCK_GROUP)}, index=names)


def _add_faces(rows: _Rows, cut: CutFaces, near: np.ndarray, face_group: np.ndarray, people: np.ndarray) -> None:
    """面のあるまとまり。"""
    group = face_group[cut.face]
    rows.add(group, cut.cell, people_per_piece(people, cut.people, cut.area, near[cut.cell], cut.cell, group), cut.people)


def _add_into(rows: _Rows, cut: CutFaces, near: np.ndarray, groups: pd.DataFrame, prefix: str, face_key: pd.Series) -> None:
    """今ある丁目・町の中、または範囲の全体へ置く町。"""
    chosen = np.flatnonzero(groups.index.str.startswith(prefix))
    if len(chosen) == 0:
        return
    pieces, at = _pieces_inside(face_key, cut, groups.index[chosen].str.removeprefix(prefix))
    people, cell, before, area = groups["people"].to_numpy()[chosen], cut.cell[pieces], cut.people[pieces], cut.area[pieces]
    place = _over_area if prefix == INTO_AREA else _into_existing
    rows.add(chosen[at], cell, place(people, before, area, near[cell], cell, at))


def _add_spots(rows: _Rows, cells: np.ndarray, groups: pd.DataFrame, towns: pd.DataFrame) -> None:
    """場所だけわかる町：その周りのセルへ等しく。"""
    places = towns.set_index("key")
    for at in np.flatnonzero(groups.index.str.startswith(SPOT)):
        place = places.loc[groups.index[at].removeprefix(SPOT)]
        inside = _spot_cells(float(place["lon"]), float(place["lat"]), cells)
        rows.add(np.full(len(inside), at), inside, np.full(len(inside), groups["people"].iloc[at] / len(inside)))


def _check_nobody_lost(groups: pd.DataFrame, placed: np.ndarray) -> None:
    gap = np.abs(placed - groups["people"].to_numpy())
    wrong = np.flatnonzero(gap > LOST_TOLERANCE * np.maximum(groups["people"].to_numpy(), 1.0))
    if len(wrong) > 0:
        worst = wrong[gap[wrong].argsort()[::-1][:5]]
        raise AllocationError(f"配った人数が合わないまとまり {len(wrong)}：{[(groups.index[at], round(float(gap[at]), 3)) for at in worst]}")


def allocate(cut: CutFaces, sides: Sides, towns: pd.DataFrame) -> Allocation:
    """つないだ結果（group の入った 2 つの表と、番号の無い町の表）から、セルへ配る。人が 1 人でも消えたら止める。"""
    faces = sides.faces.set_index("code").loc[cut.faces["code"]]
    names = faces["group"].fillna(NOBODY + faces["area"] + "|" + faces["name"])
    groups = _group_table(sides.counts, names)
    face_group = groups.index.get_indexer(names)
    near = _near_people(cut.cells, np.bincount(cut.cell, weights=cut.people, minlength=len(cut.cells)))
    rows = _Rows()
    _add_faces(rows, cut, near, face_group, groups["people"].to_numpy())
    whole = {INTO_CHOME: faces["town_key"], INTO_NAME: faces["area"] + "|" + faces["name"], INTO_TOWN: faces["area"] + "|" + faces["town"], INTO_AREA: faces["area"]}
    for prefix, key in whole.items():
        _add_into(rows, cut, near, groups, prefix, key)
    _add_spots(rows, cut.cells, groups, towns)
    group, cell, people, before = rows.merged(len(cut.cells))
    _check_nobody_lost(groups, np.bincount(group, weights=people, minlength=len(groups)))
    return Allocation(groups.assign(before=np.bincount(group, weights=before, minlength=len(groups))), cut.cells, group, cell, people, before)

"""区のつなぎ方と配り方をつないで、値の年のセルと駅の人口を作る手順（2026-12-23・261222 PR-1）。

`build_pop_2025.py`（2025 年の値を作る）と `backtest_pop_2025.py`（5 年前で同じことをして、本物と比べる）が、**同じ手順**を使う。
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pandas as pd

import station_radii as sr
from block_allocate import Allocation, allocate
from block_cells import codes_of_keys, keys_of_codes
from block_faces import CutFaces, block_points
from block_match import Doubted, Sides, link_within_towns
from block_nearby import link_nearby
from block_places import Points
from block_renamed import link_by_table
from block_rules import INHABITED_PEOPLE, POOLED_SHARE
from block_tables import read_blocks, with_keys


@dataclass(frozen=True)
class Estimate:
    """つないで配った結果。`sides` はまとまり（group）と段（stage）の入った 2 つの表、`towns` は番号の無い町の表。"""

    sides: Sides
    towns: pd.DataFrame
    doubted: Doubted
    allocation: Allocation


@dataclass(frozen=True)
class StationPeople:
    """駅 × 半径の人口（整数）と、参考値の印（まとめて割り振った人が 1 割を超える・D-10）。

    `largest_drop` は、整数にする前の値が、半径を広げて減った人数の最大（計算の誤差だけのはず。作るときの検査で見る）。
    """

    people: np.ndarray
    pooled: np.ndarray
    largest_drop: float


def mesh_people(year: int) -> pd.Series:
    """国勢調査の 250m のメッシュの人口（セルの鍵 → 人数）。駅の値を作ったのと同じセル。"""
    cells = sr.census_cells(year)
    return pd.Series(cells["pop"].to_numpy(), index=keys_of_codes(cells["code"]))


def face_blocks(cut: CutFaces, year: int) -> pd.DataFrame:
    """面の年の区（つなぐための列と、面の点 lon・lat・広さ hectares。面を外した区は空）。"""
    return with_keys(read_blocks(year)).join(block_points(cut.faces), on="code")


def estimate(cut: CutFaces, faces: pd.DataFrame, counts: pd.DataFrame, points: Points, renamed: pd.DataFrame) -> Estimate:
    """面の年の区（`faces`）に値の年の区（`counts`）の人を置いて、セルへ配る。渡した表は変えない。

    `points` は位置参照情報の点（`block_places.py`）、`renamed` は人が調べた新しい町の表（`block_renamed.py`）。
    区は番号の順に並べてから始める：同じ距離の相手がいくつもあるときは先の行が勝つので、原典の行の並びに結果が左右されないようにする。
    """
    sides = Sides(*(side.sort_values("code", ignore_index=True) for side in (faces, counts)))
    doubted = link_within_towns(sides)
    link_by_table(sides, renamed)
    towns = link_nearby(sides, points)
    return Estimate(sides, towns, doubted, allocate(cut, sides, towns))


def station_people(allocation: Allocation, stations: sr.Stations, label: str) -> StationPeople:
    """セルの人口 → 駅 × 半径。今の駅の値と同じ按分（`station_radii.py`）で足し、整数にする。"""
    people, pooled = allocation.cell_people(), allocation.cell_people(only_pooled=True)
    used = people > 0
    geometry = sr.mesh_geometry(pd.Series(codes_of_keys(allocation.cells[used])))
    floats = sr.apportion(geometry, {"people": people[used], "pooled": pooled[used]}, stations, label=label)
    flagged = (floats["people"] > INHABITED_PEOPLE) & (floats["pooled"] > POOLED_SHARE * floats["people"])
    drop = float(-np.diff(floats["people"], axis=1).min(initial=0.0))
    return StationPeople(np.rint(sr.monotone(floats["people"])).astype(np.int64), flagged, drop)

"""250m のセルごとに、歩いて行ける公共交通を数えて 5 つに分ける（2026-12-27・PR-1 データ）。決まりは `transit_rules.py` の先頭。

- 距離は、セルの中心からの直線（正積図法の平面）。国の手順書と同じ
- 人は、国土数値情報 250m メッシュ別将来推計人口（R6）。2025 年も 2050 年も同じ推計なので、増え方・減り方をそのまま比べられる
- 市区町村は、セルの中心のある市区町村（`age_muni.py` と同じ控え）。区を持つ市は区ごと
"""

from __future__ import annotations

from collections.abc import Iterator, Sequence

import numpy as np
import pandas as pd
from scipy.spatial import cKDTree

from age_rules import CELL_N03_CACHE
from block_cells import M_PER_DEG_LAT, M_PER_DEG_LON, codes_of_keys, keys_of
from block_cells import centers as key_centers
from mesh_cells_common import GRID_250
from mesh_grid import CELLS_PER_DEG_LAT, CELLS_PER_DEG_LON
from transit_match import Network
from transit_rules import (
    BASE_YEAR,
    BOOKED_WALK_M,
    CLASSES,
    DERIVED_DIR,
    FERRY_WALK_M,
    PEOPLE_YEARS,
    STATION_WALK_M,
    STOP_WALK_M,
    elderly_column,
    people_column,
)

HAZARD_CSV = DERIVED_DIR / "hazard_mesh.csv"
#: 洪水（想定最大規模）の想定区域が、セルの何割にかかるか。
FLOOD_COLUMN = "flood_l2_cov"
#: 1 度に近さを調べるセルの数（メモリを使いすぎない大きさ）。
CHUNK = 100_000


# --- セル ----------------------------------------------------------------------------------------


def cell_area_m2(keys: np.ndarray) -> np.ndarray:
    """セルの広さ（北へ行くほど狭い。北緯 35 度で約 0.066 km2）。"""
    _, lat = key_centers(keys)
    return (M_PER_DEG_LAT / CELLS_PER_DEG_LAT) * (M_PER_DEG_LON * np.cos(np.radians(lat)) / CELLS_PER_DEG_LON)


def centers(cells: pd.DataFrame) -> np.ndarray:
    return cells[["cx", "cy"]].to_numpy(dtype=float)


def with_people(places: pd.DataFrame, people: str) -> pd.DataFrame:
    """セルの表（行・列）に、人の列 `people` を足す。"""
    mesh = pd.read_parquet(GRID_250.parquet, columns=["row", "col", people])
    return places.merge(mesh.assign(**{people: mesh[people].fillna(0.0).astype(float)}), on=["row", "col"], how="left")


def read_cells(people: Sequence[str], stations: pd.DataFrame) -> pd.DataFrame:
    """`people` のはじめの列の人がいるセル：行・列・重心・人・市区町村・いちばん近い駅（`stations` の x・y）までの距離。"""
    cells = pd.read_parquet(GRID_250.parquet, columns=["row", "col", "cx", "cy", *people])
    cells[list(people)] = cells[list(people)].fillna(0.0).astype(float)
    cells = cells[cells[people[0]] > 0].reset_index(drop=True)
    codes = codes_of_keys(keys_of(cells["row"].to_numpy(), cells["col"].to_numpy()))
    towns = pd.read_parquet(CELL_N03_CACHE, columns=["code", "n03"]).set_index("code")["n03"]
    cells = cells.assign(town=towns.reindex(codes).to_numpy(), station_m=cKDTree(stations[["x", "y"]].to_numpy(dtype=float)).query(centers(cells))[0])
    if cells["town"].isna().any():
        raise ValueError(f"市区町村の分からないセルが {int(cells['town'].isna().sum())} ある")
    return cells


def load_cells(stations: pd.DataFrame) -> pd.DataFrame:
    """2025 年に人のいるセル：`read_cells` の列（人は年ごと・75 歳以上も）と、広さ・洪水の想定区域の割合。"""
    years = sorted(PEOPLE_YEARS, key=lambda year: year != BASE_YEAR)
    cells = read_cells([people_column(year) for year in years] + [elderly_column(year) for year in years], stations)
    keys = keys_of(cells["row"].to_numpy(), cells["col"].to_numpy())
    flood = pd.read_csv(HAZARD_CSV, usecols=["mesh_code", FLOOD_COLUMN]).set_index("mesh_code")[FLOOD_COLUMN]
    return cells.assign(area_m2=cell_area_m2(keys), flood=flood.reindex(codes_of_keys(keys).astype(np.int64)).fillna(0.0).to_numpy())


# --- 近くの路線 -------------------------------------------------------------------------------------


def nearby(centres: np.ndarray, points: np.ndarray, radius_m: float) -> Iterator[tuple[np.ndarray, np.ndarray]]:
    """（セルの番号, 点の番号）の組を、セル `CHUNK` 個ずつ。"""
    tree = cKDTree(points)
    for start in range(0, len(centres), CHUNK):
        found = tree.query_ball_point(centres[start:start + CHUNK], radius_m, workers=-1, return_sorted=False)
        sizes = np.fromiter((len(group) for group in found), dtype=np.int64, count=len(found))
        if sizes.sum():
            yield np.repeat(np.arange(start, start + len(found)), sizes), np.concatenate([group for group in found if group]).astype(np.int64)


def cell_lines(cells: pd.DataFrame, points: pd.DataFrame) -> pd.DataFrame:
    """セル × 路線（500m 以内に来る定時のバス）：その路線の、近くの停留所でいちばん多い平日・土曜・日曜の本数。`points` は停留所 × 路線。"""
    line_no = points["line_no"].to_numpy()
    counts = points[["weekday", "saturday", "sunday"]].to_numpy(dtype=float)
    parts = []
    for cell, point in nearby(centers(cells), points[["x", "y"]].to_numpy(dtype=float), STOP_WALK_M):
        table = pd.DataFrame(counts[point], columns=["weekday", "saturday", "sunday"]).assign(cell=cell, line_no=line_no[point])
        parts.append(table.groupby(["cell", "line_no"], sort=False).max().reset_index())
    return pd.concat(parts, ignore_index=True)


def on_weekdays(pairs: pd.DataFrame) -> pd.Series:
    """平日に来る組。国のデータには本数が無いので、来るとみなす。"""
    return pairs["weekday"].isna() | (pairs["weekday"] > 0)


def classify(cells: pd.DataFrame, network: Network, pairs: pd.DataFrame) -> pd.DataFrame:
    """セルごとの、来る路線の数（`lines`・まとめた名前は 2 と数える）・1 つだけのときの路線（`only`・無ければ −1）・分け方（`kind`）。"""
    regular = pairs[on_weekdays(pairs)]
    count = np.bincount(regular["cell"], minlength=len(cells))
    bundled = network.lines["bundled"].to_numpy()[regular["line_no"]]
    has_bundle = np.zeros(len(cells), dtype=bool)
    has_bundle[regular["cell"].to_numpy()[bundled]] = True
    count = np.where(has_bundle, np.maximum(count, 2), count)
    single = np.full(len(cells), -1, dtype=np.int64)
    single[regular["cell"].to_numpy()] = regular["line_no"].to_numpy()
    rail = cells["station_m"].to_numpy() <= STATION_WALK_M
    booked = within(cells, network.booked, BOOKED_WALK_M) | within(cells, network.ports, FERRY_WALK_M)
    kinds = [rail, count >= 2, (count == 1) & ~booked, booked]
    kind = np.select(kinds, list(CLASSES[:4]), CLASSES[4])
    return cells.assign(lines=count, kind=kind, only=np.where(kind == "one", single, -1), booked=booked)


def within(cells: pd.DataFrame, points: np.ndarray, radius_m: float) -> np.ndarray:
    """セルの中心から `radius_m` 以内に、点が 1 つでもあるか。"""
    if len(points) == 0:
        return np.zeros(len(cells), dtype=bool)
    return cKDTree(points).query(centers(cells))[0] <= radius_m

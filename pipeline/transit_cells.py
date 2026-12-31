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
from area_mesh import from_albers, to_albers
from block_cells import KEY_STRIDE, M_PER_DEG_LAT, M_PER_DEG_LON, codes_of_keys, keys_of, rows_cols
from block_cells import centers as key_centers
from mesh_cells_common import GRID_250
from mesh_grid import CELLS_PER_DEG_LAT, CELLS_PER_DEG_LON, PRIMARY_LON_ORIGIN_DEG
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
#: 点のまわりのセルを拾うときの、1 セルの辺の長さ（m）。日本でいちばん短い辺（約 231m）より短く取り、漏れを無くす。
SHORTEST_SIDE_M = 225.0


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


def nearest_m(cells: pd.DataFrame, points: np.ndarray) -> np.ndarray:
    """セルの重心から、いちばん近い点までの距離（m）。"""
    return cKDTree(points).query(centers(cells))[0]


def read_cells(people: Sequence[str], stations: pd.DataFrame) -> pd.DataFrame:
    """`people` のはじめの列の人がいるセル：行・列・重心・人・市区町村・いちばん近い駅（`stations` の x・y）までの距離。"""
    cells = pd.read_parquet(GRID_250.parquet, columns=["row", "col", "cx", "cy", *people])
    cells[list(people)] = cells[list(people)].fillna(0.0).astype(float)
    cells = cells[cells[people[0]] > 0].reset_index(drop=True)
    codes = codes_of_keys(keys_of(cells["row"].to_numpy(), cells["col"].to_numpy()))
    towns = pd.read_parquet(CELL_N03_CACHE, columns=["code", "n03"]).set_index("code")["n03"]
    cells = cells.assign(town=towns.reindex(codes).to_numpy(), station_m=nearest_m(cells, stations[["x", "y"]].to_numpy(dtype=float)))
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
    kinds = [rail, count >= 2, booked, count == 1]
    kind = np.select(kinds, list(CLASSES[:4]), CLASSES[4])
    return cells.assign(lines=count, kind=kind, only=np.where(kind == "one", single, -1), booked=booked)


def within(cells: pd.DataFrame, points: np.ndarray, radius_m: float) -> np.ndarray:
    """セルの中心から `radius_m` 以内に、点が 1 つでもあるか。"""
    if len(points) == 0:
        return np.zeros(len(cells), dtype=bool)
    return nearest_m(cells, points) <= radius_m


# --- 人の住んでいないセル ------------------------------------------------------------------------------


def keys_around(points: np.ndarray, radius_m: float) -> np.ndarray:
    """重心が点（正積図法）から `radius_m` 以内にありうるセルの鍵（多めに拾う・重なりを除いて昇順）。"""
    lon, lat = from_albers(points[:, 0], points[:, 1])
    here = np.unique(keys_of(np.floor(lat * CELLS_PER_DEG_LAT), np.floor((lon - PRIMARY_LON_ORIGIN_DEG) * CELLS_PER_DEG_LON)))
    reach = int(np.ceil(radius_m / SHORTEST_SIDE_M))
    steps = range(-reach, reach + 1)
    return np.unique(np.concatenate([here + row * KEY_STRIDE + col for row in steps for col in steps]))


def corner_means(keys: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """セルの重心（正積図法・4 隅を投影した平均）。人のいるセルの `cx`・`cy`（`GRID_250`）と同じ式。"""
    rows, cols = rows_cols(keys)
    corners = [to_albers(PRIMARY_LON_ORIGIN_DEG + (cols + east) / CELLS_PER_DEG_LON, (rows + north) / CELLS_PER_DEG_LAT) for east in (0, 1) for north in (0, 1)]
    return np.mean([x for x, _ in corners], axis=0), np.mean([y for _, y in corners], axis=0)


def empty_cells(cells: pd.DataFrame, stations: np.ndarray, network: Network) -> pd.DataFrame:
    """人の住んでいないセルのうち、駅・停留所・予約制の乗り場・船の港のどれかが近くにありうる所：行・列・重心・いちばん近い駅までの距離。"""
    stops = network.points[["x", "y"]].drop_duplicates().to_numpy(dtype=float)
    places = ((stations, STATION_WALK_M), (stops, STOP_WALK_M), (network.booked, BOOKED_WALK_M), (network.ports, FERRY_WALK_M))
    around = np.concatenate([keys_around(points, radius_m) for points, radius_m in places if len(points)])
    keys = np.setdiff1d(around, keys_of(cells["row"].to_numpy(), cells["col"].to_numpy()))
    (rows, cols), (cx, cy) = rows_cols(keys), corner_means(keys)
    table = pd.DataFrame({"row": rows.astype(np.int16), "col": cols.astype(np.int16), "cx": cx, "cy": cy})
    return table.assign(station_m=nearest_m(table, stations))


def reached_empty_cells(cells: pd.DataFrame, stations: np.ndarray, network: Network) -> tuple[pd.DataFrame, pd.DataFrame]:
    """人の住んでいないセルのうち、歩いて行ける公共交通のある所の分け方と、セル × 路線。**人は数えない。** 地図のどこを押しても、来る路線を
    答えるためのもの（ここにも `cells` にも無いセルは、「見つからない」所）。平日に来ない路線だけの所も残す。"""
    every = empty_cells(cells, stations, network)
    pairs = cell_lines(every, network.points)
    kinds = classify(every, network, pairs)
    reached = (kinds["kind"] != CLASSES[-1]).to_numpy()
    reached[pairs["cell"].to_numpy()] = True
    number = np.cumsum(reached) - 1
    return kinds[reached].reset_index(drop=True), pairs.assign(cell=number[pairs["cell"].to_numpy()])

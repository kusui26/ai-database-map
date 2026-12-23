"""区の面を 250m のセルで切り、かけらごとの人数を決める（2026-12-23・261222 PR-1・計画書 §4.2）。

1. 面の年（2020 年）の区の境界を市区町村ごとに読み、セルと重ねて**かけら**にする（全国で約 1,272 万個）。水面調査区は外す
2. かけらの人数を、**区の人数とセルの人数（国のメッシュ）の両方に合うように**決める（反復比例）。初めの値は、区の人数を面積で割ったもの。
   区が 1 つのセルに収まれば全員がそのセルに入り、セルをまたぐ区は、セルの人数に合うように分かれる（統計局が建物で分ける所の代わり）

**全国を一度に解く**。都道府県ごとに解くと、県境のセルにいる隣の県の人が数えられず、県境の駅が大きくずれる。

面積は度の 2 乗のまま使う（1 つのまとまりの中の割合にしか使わないので、緯度による伸び縮みは効かない）。
"""

from __future__ import annotations

from collections.abc import Iterable
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass, replace
from pathlib import Path

import numpy as np
import pandas as pd
import pyogrio
import shapely

from block_cells import M_PER_DEG_LAT, M_PER_DEG_LON, keys_of
from block_rules import CACHE_DIR, FACE_MUNICIPALITIES, FACE_YEAR, FACES_DIR, FIT_ROUNDS, ROOT, WATER_HCODE
from mesh_grid import CELLS_PER_DEG_LAT, CELLS_PER_DEG_LON, PRIMARY_LON_ORIGIN_DEG

#: 境界を読む処理の数（1 つで 0.3〜0.5GB 使う。メモリ 8GB の Mac で余裕のある数）。
WORKERS = 4
#: 一度に重なりを測る、面とセルの組の数（大きな面の多い市でメモリを使いすぎない）。
OVERLAP_CHUNK = 400_000
#: 境界から読む列：区の番号（9 桁）・調査区・面の種類・人口・図形の中心の点。
FACE_FIELDS: tuple[str, ...] = ("K_AREA", "S_AREA", "HCODE", "JINKO", "X_CODE", "Y_CODE")
#: 番号の無い面（調査区の無い離れ島など・全国に 87 枚。人はいない）。
UNNUMBERED = "000000000"
SQUARE_M_PER_HECTARE = 10_000.0
FACES_CACHE = CACHE_DIR / f"faces_{FACE_YEAR}.parquet"
PIECES_CACHE = CACHE_DIR / f"pieces_{FACE_YEAR}.parquet"


@dataclass(frozen=True)
class CutFaces:
    """セルで切った面。かけら i は、`faces` の `face[i]` 行目の面のうち、セル `cells[cell[i]]` にかかる部分。

    `faces` の列：code（区の番号）・unit（人数を持つ単位の番号）・people（人数）・lon・lat（図形の中心）・area（面積）。
    1 つの区が調査区ごとに分かれているので、人数を持つ単位は「区 × 調査区」。離れた面（`KIGO_E` が E1・E2 …）は同じ単位になり、
    人数は代表の面（E1）だけに入っている。
    """

    faces: pd.DataFrame
    face: np.ndarray
    cell: np.ndarray
    area: np.ndarray
    cells: np.ndarray
    people: np.ndarray


# --- 面とセルの重なり -------------------------------------------------------------------


def _candidates(geometry: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """面ごとに、外枠にかかるセルを全部並べる（面の番号・行・列）。"""
    west, south, east, north = shapely.bounds(geometry).T
    first_row, last_row = (np.floor(edge * CELLS_PER_DEG_LAT).astype(np.int64) for edge in (south, north))
    first_col, last_col = (np.floor((edge - PRIMARY_LON_ORIGIN_DEG) * CELLS_PER_DEG_LON).astype(np.int64) for edge in (west, east))
    width = last_col - first_col + 1
    count = (last_row - first_row + 1) * width
    face = np.repeat(np.arange(len(geometry)), count)
    within = np.arange(count.sum()) - np.repeat(np.cumsum(count) - count, count)
    return face, first_row[face] + within // width[face], first_col[face] + within % width[face]


def _cell_boxes(rows: np.ndarray, cols: np.ndarray) -> np.ndarray:
    west, south = PRIMARY_LON_ORIGIN_DEG + cols / CELLS_PER_DEG_LON, rows / CELLS_PER_DEG_LAT
    east, north = PRIMARY_LON_ORIGIN_DEG + (cols + 1) / CELLS_PER_DEG_LON, (rows + 1) / CELLS_PER_DEG_LAT
    return shapely.box(west, south, east, north)


def cut_by_cells(geometry: np.ndarray) -> pd.DataFrame:
    """面をセルで切る。返り値はかけら（face・key・area）で、重なりの無い組は外す。外枠が 1 つのセルに収まる面は、面積のまま。"""
    face, rows, cols = _candidates(geometry)
    alone = np.bincount(face, minlength=len(geometry))[face] == 1
    area = np.zeros(len(face))
    area[alone] = shapely.area(geometry[face[alone]])
    shared = np.flatnonzero(~alone)
    shapely.prepare(geometry)
    for start in range(0, len(shared), OVERLAP_CHUNK):
        part = shared[start:start + OVERLAP_CHUNK]
        area[part] = shapely.area(shapely.intersection(geometry[face[part]], _cell_boxes(rows[part], cols[part])))
    keep = area > 0
    return pd.DataFrame({"face": face[keep], "key": keys_of(rows[keep], cols[keep]), "area": area[keep]})


# --- 境界の読み方 -----------------------------------------------------------------------


def valid_geometry(geometry: Iterable[object]) -> np.ndarray:
    """形の壊れた面（自分の線と交わるなど）を直す。"""
    shapes = np.asarray(geometry, dtype=object)
    broken = ~shapely.is_valid(shapes)
    shapes[broken] = shapely.make_valid(shapes[broken])
    return shapes


def read_municipality(path: Path) -> tuple[pd.DataFrame, pd.DataFrame]:
    """市区町村 1 つの境界 → 面（code・district・people・lon・lat・area）と、かけら（face・key・area）。水面と番号の無い面は外す。"""
    table = pyogrio.read_dataframe(f"zip://{path}", columns=list(FACE_FIELDS))
    table = table.assign(number=table["K_AREA"].astype(str).str.strip(), people=pd.to_numeric(table["JINKO"], errors="coerce").fillna(0))
    numbered = table["number"] != UNNUMBERED
    if table["people"][~numbered].sum() > 0:
        raise SystemExit(f"{path.name}: 番号の無い面に人がいる")
    on_land = pd.to_numeric(table["HCODE"], errors="coerce") != WATER_HCODE
    table = table[numbered & on_land & table.geometry.notna()].reset_index(drop=True)
    geometry = valid_geometry(table.geometry.to_numpy())
    faces = pd.DataFrame({
        "code": path.stem + table["number"], "district": table["S_AREA"].astype(str).str.strip(), "people": table["people"].astype("int64"),
        "lon": table["X_CODE"], "lat": table["Y_CODE"], "area": shapely.area(geometry),
    })
    return faces, cut_by_cells(geometry)


def join_parts(parts: Iterable[tuple[pd.DataFrame, pd.DataFrame]]) -> tuple[pd.DataFrame, pd.DataFrame]:
    """市区町村ごとの面とかけらを 1 つに（かけらの面の番号は、全国の通し番号に直す）。"""
    all_faces, all_pieces, offset = [], [], 0
    for faces, pieces in parts:
        all_faces.append(faces)
        all_pieces.append(pieces.assign(face=(pieces["face"] + offset).astype("int32")))
        offset += len(faces)
    faces = pd.concat(all_faces, ignore_index=True)
    unit = pd.factorize(faces["code"] + "/" + faces["district"])[0]
    return faces.drop(columns="district").assign(unit=unit), pd.concat(all_pieces, ignore_index=True)


def face_paths() -> list[Path]:
    """取得済みの境界（市区町村の番号の順）。数が決まりと違えば止める（全国を一度に解くので、1 つも欠けてはいけない）。"""
    paths = sorted(FACES_DIR.glob("*.zip"))
    if len(paths) != FACE_MUNICIPALITIES:
        raise SystemExit(f"{FACES_DIR.relative_to(ROOT)} の境界が {len(paths)} 個（{FACE_MUNICIPALITIES} 個のはず）。"
                         "先に python3 pipeline/fetch_census_blocks.py を実行してください")
    return paths


def _read_all() -> tuple[pd.DataFrame, pd.DataFrame]:
    """全国の面とかけら。読んだ控えが境界より新しければ、控えを読む。"""
    paths = face_paths()
    newest = max(path.stat().st_mtime for path in paths)
    if all(cache.exists() and cache.stat().st_mtime >= newest for cache in (FACES_CACHE, PIECES_CACHE)):
        return pd.read_parquet(FACES_CACHE), pd.read_parquet(PIECES_CACHE)
    with ProcessPoolExecutor(WORKERS) as pool:
        faces, pieces = join_parts(pool.map(read_municipality, paths, chunksize=4))
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    faces.to_parquet(FACES_CACHE, index=False)
    pieces.to_parquet(PIECES_CACHE, index=False)
    return faces, pieces


def to_cut_faces(faces: pd.DataFrame, pieces: pd.DataFrame) -> CutFaces:
    """面とかけらの表 → 計算の形（セルは昇順の鍵と添字に分ける）。人数はまだ決めない。"""
    cells, cell = np.unique(pieces["key"].to_numpy(), return_inverse=True)
    return CutFaces(faces, pieces["face"].to_numpy(), cell.astype(np.int32), pieces["area"].to_numpy(), cells, np.zeros(len(pieces)))


def read_cut_faces() -> CutFaces:
    """面の年（2020 年）の、全国の切った面（人数はまだ決めない）。"""
    return to_cut_faces(*_read_all())


def block_points(faces: pd.DataFrame) -> pd.DataFrame:
    """区の番号 → 代表の点（lon・lat）と広さ（hectares）。面がいくつかに分かれた区は、いちばん広い面の図形の中心と、広さの和。"""
    largest = faces.sort_values("area", ascending=False, kind="stable").drop_duplicates("code").set_index("code")
    square_m = M_PER_DEG_LON * np.cos(np.radians(largest["lat"].astype(float))) * M_PER_DEG_LAT
    return largest[["lon", "lat"]].assign(hectares=faces.groupby("code")["area"].sum() * square_m / SQUARE_M_PER_HECTARE)


# --- かけらの人数（反復比例） ----------------------------------------------------------------


def _scale(target: np.ndarray, current: np.ndarray) -> np.ndarray:
    """今の和を目標に合わせる倍率（今の和が 0 なら 0）。"""
    return np.divide(target, current, out=np.zeros(len(target)), where=current > 0)


def fit_people(cut: CutFaces, cell_people: pd.Series, rounds: int = FIT_ROUNDS) -> CutFaces:
    """かけらの人数を、単位（区 × 調査区）の人数とセルの人数の両方に合わせる。`cell_people` は鍵 → 人数。

    最後に合わせるのは単位の側なので、区の人数はそのまま残る（セルの側に、面と国のメッシュのわずかな食い違いが残る）。ただし、かかるセルの
    どれにも国のメッシュの人がいない単位は 0 人になる（全国で 7・526 人。値の年の人は、面積で置かれる）。
    """
    unit = cut.faces["unit"].to_numpy()[cut.face]
    unit_people = np.bincount(cut.faces["unit"], weights=cut.faces["people"])
    unit_area = np.bincount(unit, weights=cut.area, minlength=len(unit_people))
    target_cell = cell_people.reindex(cut.cells).fillna(0.0).to_numpy()
    people = _scale(unit_people, unit_area)[unit] * cut.area
    for _ in range(rounds):
        people = people * _scale(target_cell, np.bincount(cut.cell, weights=people, minlength=len(cut.cells)))[cut.cell]
        people = people * _scale(unit_people, np.bincount(unit, weights=people, minlength=len(unit_people)))[unit]
    return replace(cut, people=people)


def fit_residual(cut: CutFaces, cell_people: pd.Series) -> float:
    """合わせたあとに残ったセルの側の食い違い（全国の人口に対する割合）。"""
    fitted = np.bincount(cut.cell, weights=cut.people, minlength=len(cut.cells))
    target = cell_people.reindex(cut.cells).fillna(0.0).to_numpy()
    return float(np.abs(fitted - target).sum() / cell_people.sum())

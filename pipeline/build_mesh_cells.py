"""地点のまわりを数える（2026-12-08・261208 PR-1）— メッシュのセルの値の表を作る（DB に入れる前の parquet）。

計画書 `docs/261208_PLAN_point_area.md` §4。地点から N m の値は、DB の関数 `point_mesh_values` がこの表のセルを
**駅の値と同じ按分**（`station_radii.py`：正積図法の円・重心が R − H より内側は全量・R ± H の帯は重なりの割合）で足す。
材料は駅の値を作ったのと同じセルの値で、取り直さない：

- 250m：国勢調査 2015・2020 年の人口と年齢 4 区分（年齢不詳を補った値）・補う前の年齢不詳
  （`data/derived/age_cells_census.parquet`・`build_station_age.py` が書く）、2025 年の人口（基本単位区の人口を割り振ったセル・
  `data/derived/pop_cells_2025.parquet`・`build_pop_2025.py` が書く）、R6 の総数 2020〜2070 年（`area_mesh.r6_cells`）と
  年齢 4 区分 2025〜2050 年（`data/derived/age_cells_r6.parquet`）。2025 年にだけ人のいるセル（新しい住宅地など約 4,000）も行にする
- 500m：経済センサス 2012・2016・2021 年の民営の事業所・従業者（`area_mesh.read_econ_mesh`）

位置は格子の行・列（整数）と、正積図法の重心（4 隅を投影した平均・駅の値と同じ `station_radii.mesh_geometry`）。
値は 4 バイトの実数（D-3）。無いセルの値（その年の調査に無いセル）は空（DB では null）。

照合（崩れたら書き出さない）：国勢調査のセルと総数が駅の人口の元（`station_radii.census_cells`）と同じ・年齢の和 ＝ 総数・
R6 の年齢の総数 ＝ 推計の総数・全国計 ＝ 公表値（`area_rules.ANCHORS`）・行と列が経度緯度の角と合う・同じ行と列が無い。

    python3 pipeline/build_mesh_cells.py   # 約 3 分 → data/derived/mesh_cells_250.parquet・mesh_cells_500.parquet・mesh_grids.csv
"""

from __future__ import annotations

import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
import station_radii as sr  # noqa: E402
from age_cells import BAND_COLUMNS  # noqa: E402
from age_rules import BANDS, CENSUS_AGE_CELLS, CENSUS_YEARS, R6_AGE_CELLS  # noqa: E402
from age_rules import PRED_YEARS as AGE_PRED_YEARS  # noqa: E402
from area_mesh import R6_COLUMNS, cell_bounds, r6_cells, read_econ_mesh, read_population_cells  # noqa: E402
from area_rules import AGE_METRIC_PREFIXES, ANCHORS, ECON_YEARS, age_key  # noqa: E402
from block_rules import TARGET_YEAR  # noqa: E402
from mesh_cells_common import (  # noqa: E402
    GRID_250,
    GRID_500,
    GRIDS,
    INTEGER_COLUMNS,
    MESH_GRIDS_CSV,
    MeshGrid,
    table_columns,
    value_columns,
)

#: 年齢の 4 区分の和と総数の差の許し（人・浮動小数の足し算の誤差だけ）。
BAND_SUM_TOLERANCE = 1e-6
#: R6 の年齢の総数と推計の総数（PTN）の差の許し（`build_station_age.R6_TOTAL_TOLERANCE` と同じ）。
R6_TOTAL_TOLERANCE = 1e-9
#: 行・列を経度緯度の角から求めたときの、整数からのずれの許し（格子の単位）。
GRID_INDEX_TOLERANCE = 1e-6
#: 4 バイトの実数で人数を 1 人単位で持てる上限（2^24）。セルの値はこれより小さいこと。
FLOAT32_EXACT_LIMIT = 2**24
#: 1 次・2 次・3 次の区画の中の、格子の数（1 辺）。250m は 1 次に 320・2 次に 40・3 次に 4、500m はその半分。
CELLS_PER_PRIMARY: dict[int, int] = {250: 320, 500: 160}

# --- 格子の位置 -----------------------------------------------------------------


def grid_index(codes: pd.Series, grid: MeshGrid) -> tuple[np.ndarray, np.ndarray]:
    """メッシュコード → 行・列（南端・西端から数えた全国の通し番号・整数の演算だけ）。

    1 次メッシュ（緯度 40 分 × 経度 1 度）の中の行・列は `mesh_grid.cell_of_mesh_code` と同じ割り方
    （2 次 8 × 8・3 次 10 × 10・4 次と 5 次は 2 × 2 で、番号は南西 1・南東 2・北西 3・北東 4）。
    """
    text = codes.astype(str)
    lengths = set(text.str.len())
    if lengths != {grid.code_digits}:
        raise ValueError(f"{grid.cell_m}m のメッシュコードは {grid.code_digits} 桁（受領: {sorted(lengths)} 桁）")
    digit = [text.str[i].astype(np.int64).to_numpy() for i in range(grid.code_digits)]
    side = CELLS_PER_PRIMARY[grid.cell_m]
    secondary, tertiary = side // 8, side // 80
    row = (digit[0] * 10 + digit[1]) * side + digit[4] * secondary + digit[6] * tertiary
    col = (digit[2] * 10 + digit[3]) * side + digit[5] * secondary + digit[7] * tertiary
    halves = digit[8:]  # 4 次（250m は 5 次も）。1 つ下がるごとに格子の数は半分
    for depth, number in enumerate(halves):
        cells = tertiary // 2 ** (depth + 1)
        row = row + ((number - 1) // 2) * cells
        col = col + ((number - 1) % 2) * cells
    return row, col


def grid_index_problems(codes: pd.Series, rows: np.ndarray, cols: np.ndarray, grid: MeshGrid) -> list[str]:
    """行・列が、南西の角の経度緯度（`area_mesh.cell_bounds`・駅の値と同じ読み方）× 1 度あたりの数と合う。"""
    west, south, _, _ = cell_bounds(codes).T
    row_gap = np.abs(south * grid.rows_per_deg - rows)
    col_gap = np.abs((west - 100) * grid.cols_per_deg - cols)
    problems = []
    if max(row_gap.max(), col_gap.max()) > GRID_INDEX_TOLERANCE:
        problems.append(f"{grid.cell_m}m：行・列が角の経度緯度と合わない（最大 {max(row_gap.max(), col_gap.max()):.3g}）")
    limit = np.iinfo(np.int16).max
    if rows.max() > limit or cols.max() > limit or min(rows.min(), cols.min()) < 0:
        problems.append(f"{grid.cell_m}m：行・列が smallint に入らない（{rows.min()}〜{rows.max()}・{cols.min()}〜{cols.max()}）")
    return problems


# --- 値 -----------------------------------------------------------------------


def census_values() -> tuple[pd.DataFrame, list[str]]:
    """国勢調査 2015・2020 年（コード → 人口・年齢 4 区分・補う前の不詳）と、崩れた点。

    セルと総数は、駅の人口の元（`station_radii.census_cells`＝ノートブックと同じ読み方）と 1 人単位で同じであること。
    """
    if not CENSUS_AGE_CELLS.exists():
        raise SystemExit(f"{CENSUS_AGE_CELLS.name} がありません。先に pipeline/build_station_age.py を実行してください")
    cells = pd.read_parquet(CENSUS_AGE_CELLS, columns=["code", "year", "total", "unknown", *BAND_COLUMNS])
    frames, problems = [], []
    for year in CENSUS_YEARS:
        part = cells[cells["year"] == year].set_index("code")
        station_source = sr.census_cells(year).set_index("code")["pop"]
        if not part.index.is_unique or set(part.index) != set(station_source.index):
            problems.append(f"{year} 年：年齢のセルが駅の人口のセルと違う（{len(part):,} 対 {len(station_source):,}）")
        elif (part["total"] != station_source.reindex(part.index)).any():
            problems.append(f"{year} 年：年齢のセルの総数が駅の人口の元と違う")
        band_gap = (part[list(BAND_COLUMNS)].sum(axis=1) - part["total"]).abs().max()
        if band_gap > BAND_SUM_TOLERANCE:
            problems.append(f"{year} 年：年齢の 4 区分の和が総数と {band_gap:.3g} 人ずれる")
        names = {"total": f"pop_{year}", "unknown": f"age_unknown_{year}"}
        names.update({column: age_key(band, year) for band, column in zip(BANDS, BAND_COLUMNS, strict=True)})
        frames.append(part.drop(columns="year").rename(columns=names))
    return pd.concat(frames, axis=1), problems


def population_2025() -> pd.DataFrame:
    """2025 年の人口（コード → 人数・小数）。全国計は、読むときに公表値と照合する。"""
    return read_population_cells(TARGET_YEAR).set_index("code").rename(columns={"pop": f"pop_{TARGET_YEAR}"})


def r6_values() -> tuple[pd.DataFrame, list[str]]:
    """R6（コード → 推計の総数 2020〜2070 年・年齢 4 区分 2025〜2050 年）と、崩れた点。

    総数は駅の推計と同じセル（`area_mesh.r6_cells`・県をまたぐセルは足して 1 つ）。年齢の総数は推計の総数と合うこと。
    """
    if not R6_AGE_CELLS.exists():
        raise SystemExit(f"{R6_AGE_CELLS.name} がありません。先に pipeline/build_station_age.py を実行してください")
    totals = r6_cells().set_index("code")
    ages = pd.read_parquet(R6_AGE_CELLS).set_index("code")
    problems = []
    if set(ages.index) != set(totals.index):
        problems.append(f"R6：年齢のセルが推計のセルと違う（{len(ages):,} 対 {len(totals):,}）")
    aligned = ages.reindex(totals.index)
    for year in AGE_PRED_YEARS:
        gap = (aligned[f"total_{year}"] - totals[f"PTN_{year}"]).abs().max()
        band_gap = (aligned[[f"{column}_{year}" for column in BAND_COLUMNS]].sum(axis=1) - aligned[f"total_{year}"]).abs().max()
        if gap > R6_TOTAL_TOLERANCE or band_gap > BAND_SUM_TOLERANCE:
            problems.append(f"R6 {year} 年：年齢の総数が推計の総数と {gap:.3g}・4 区分の和が {band_gap:.3g} ずれる")
    out = totals[list(R6_COLUMNS)].rename(columns={column: f"pop_pred_2024_{column.removeprefix('PTN_')}" for column in R6_COLUMNS})
    for year in AGE_PRED_YEARS:
        for band, column in zip(BANDS, BAND_COLUMNS, strict=True):
            out[age_key(band, year)] = aligned[f"{column}_{year}"]
    return out, problems


def econ_values() -> pd.DataFrame:
    """経済センサス（コード → 民営の事業所・従業者 2012・2016・2021 年）。読み方は全国計を公表値と照合する。"""
    frames = []
    for year in ECON_YEARS:
        part = read_econ_mesh(year).set_index("code")
        frames.append(part.rename(columns={"estab": f"estab_n_{year}", "emp": f"emp_n_{year}"}))
    return pd.concat(frames, axis=1)


# --- 組み立て -------------------------------------------------------------------


def cell_table(values: pd.DataFrame, grid: MeshGrid) -> tuple[pd.DataFrame, pd.Series, list[str]]:
    """コード → 値の表を、DB の表と同じ列（位置 → 値）にする。行・列の順に並べる。

    戻り値：表・セルごとの「重心から角までの距離の最大」（m・判定の余白 H の元）・崩れた点。
    """
    codes = pd.Series(values.index.astype(str), index=values.index)
    rows, cols = grid_index(codes, grid)
    problems = grid_index_problems(codes, rows, cols, grid)
    geometry = sr.mesh_geometry(codes)
    half_diagonal = np.sqrt(((geometry.rings[:, :4, 0] - geometry.cx[:, None]) ** 2
                             + (geometry.rings[:, :4, 1] - geometry.cy[:, None]) ** 2).max(axis=1))
    table = pd.DataFrame({"cx": geometry.cx, "cy": geometry.cy,
                          "row": rows.astype(np.int16), "col": cols.astype(np.int16)}, index=values.index)
    for column in value_columns(grid):
        table[column] = values[column].to_numpy(dtype=np.float64).astype(np.float32)
    if table.duplicated(["row", "col"]).any():
        problems.append(f"{grid.cell_m}m：同じ行・列のセルが 2 つある")
    order = np.lexsort((table["col"].to_numpy(), table["row"].to_numpy()))
    return table.iloc[order].reset_index(drop=True), pd.Series(half_diagonal, index=values.index), problems


def float32_problems(values: pd.DataFrame, grid: MeshGrid, integer_columns: list[str]) -> list[str]:
    """人数・事業所の数の列（整数の列）が 4 バイトの実数で 1 人単位のまま持てる（整数・2^24 未満）。"""
    problems = []
    for column in integer_columns:
        column_values = values[column].dropna().to_numpy()
        if (column_values != np.round(column_values)).any() or (column_values >= FLOAT32_EXACT_LIMIT).any():
            problems.append(f"{grid.cell_m}m の {column}：整数でない・2^24 以上の値がある")
    return problems


def margin_of(half_diagonal: pd.Series, sources: dict[str, pd.Index]) -> tuple[float, dict[str, float]]:
    """格子の判定の余白 H（全部のセルの「重心から角の最大」× 1.02）と、材料ごとの H（駅の値はそれぞれで計算した）。"""
    per_source = {name: float(half_diagonal.loc[index].max()) * sr.MARGIN_FACTOR for name, index in sources.items()}
    return float(half_diagonal.max()) * sr.MARGIN_FACTOR, per_source


# --- 照合 -----------------------------------------------------------------------


def national_problems(tables: dict[int, pd.DataFrame]) -> tuple[list[str], dict[str, float]]:
    """4 バイトにした値の全国計（8 バイトで足す）が公表値・社人研と合う（`area_rules.ANCHORS` の全国の総数）。

    年齢の区分の固定値（`pop0_14_2020` など）は行政区域の不詳補完値で、セルの年齢（市区町村の割り振り比でセルへ配った値）の
    全国計とは数百人ずれるので比べない（駅の値も同じセルから作る）。推計の 2020 年（基準年）は国勢調査の人口と合うこと。
    """
    sums = {column: float(np.nansum(table[column].to_numpy(dtype=np.float64)))
            for table in tables.values() for column in table.columns if column not in ("cx", "cy", "row", "col")}
    wanted = {key: want for (area, key), want in ANCHORS.items()
              if area == "jp" and key in sums and not key.startswith(AGE_METRIC_PREFIXES)}
    wanted["pop_pred_2024_2020"] = ANCHORS[("jp", "pop_2020")]
    problems = [f"全国計 {key}：{sums[key]:,.3f}（公表値 {want:,}）" for key, want in wanted.items() if round(sums[key]) != want]
    return problems, sums


def write(tables: dict[int, pd.DataFrame], margins: dict[int, float]) -> None:
    for grid in GRIDS:
        if list(tables[grid.cell_m].columns) != table_columns(grid):
            raise SystemExit(f"{grid.table} の列の並びが決まり（mesh_cells_common）と違う")
        tables[grid.cell_m].to_parquet(grid.parquet, index=False)
    pd.DataFrame([
        {"cell_m": grid.cell_m, "rows_per_deg": grid.rows_per_deg, "cols_per_deg": grid.cols_per_deg,
         "margin_m": repr(margins[grid.cell_m])}
        for grid in GRIDS
    ]).to_csv(MESH_GRIDS_CSV, index=False)


def build_grid(grid: MeshGrid, values: pd.DataFrame, sources: dict[str, pd.Index]) -> tuple[pd.DataFrame, float, list[str]]:
    """格子 1 つ：表・判定の余白 H・崩れた点。材料ごとの H も出す（駅の値は材料ごとに H を計算した）。"""
    table, half_diagonal, problems = cell_table(values, grid)
    margin, per_source = margin_of(half_diagonal, sources)
    integer_columns = [column for column in value_columns(grid) if column in INTEGER_COLUMNS]
    problems += float32_problems(values, grid, integer_columns)
    detail = "・".join(f"{name} {each:.6f}" for name, each in per_source.items())
    print(f"{grid.table}：{len(table):,} セル・値 {len(value_columns(grid))} 列・H {margin:.6f} m（材料ごと {detail}）")
    return table, margin, problems


def main() -> int:
    started = time.time()
    census, census_problems = census_values()
    r6, r6_problems = r6_values()
    econ, latest = econ_values(), population_2025()
    residential = census.join(r6, how="outer")
    added = latest.index.difference(residential.index)
    print(f"材料：国勢調査 {len(census):,}・R6 {len(r6):,}・{TARGET_YEAR} 年 {len(latest):,}（ほかの年に無い {len(added):,} セル・"
          f"{latest.loc[added, f'pop_{TARGET_YEAR}'].sum():,.0f} 人）・経済センサス {len(econ):,} セル（{time.time() - started:.0f} 秒）")
    census_sources = {f"国勢調査 {year}": census.index[census[f"pop_{year}"].notna()] for year in CENSUS_YEARS}
    residential_sources = census_sources | {"R6": r6.index, f"{TARGET_YEAR} 年": latest.index}
    econ_sources = {f"経済センサス {year}": econ.index[econ[f"emp_n_{year}"].notna()] for year in ECON_YEARS}
    table_250, margin_250, problems_250 = build_grid(GRID_250, residential.join(latest, how="outer"), residential_sources)
    table_500, margin_500, problems_500 = build_grid(GRID_500, econ, econ_sources)
    tables, margins = {250: table_250, 500: table_500}, {250: margin_250, 500: margin_500}
    national, sums = national_problems(tables)
    for key in ("pop_2015", "pop_2020", "pop_2025", "pop_pred_2024_2020", "pop_pred_2024_2050", "pop0_14_2020", "pop15_64_2020", "emp_n_2021"):
        print(f"  全国計 {key}：{sums[key]:,.3f}")
    problems = [*census_problems, *r6_problems, *problems_250, *problems_500, *national]
    if problems:
        print("\n".join(["照合が崩れた（書き出していない）:", *problems]))
        return 1
    write(tables, margins)
    print(f"OK：{GRID_250.parquet.name}・{GRID_500.parquet.name}・{MESH_GRIDS_CSV.name}（{time.time() - started:.0f} 秒）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

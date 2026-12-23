"""地点のまわりを数える（2026-12-08・261208 PR-1）— メッシュのセルの表の決まり（置き場所・格子・列）。

計画書 `docs/261208_PLAN_point_area.md` §4。`build_mesh_cells.py`（作る）・`load_mesh_cells.py`（入れる）・
`golden_point_mesh_test.py`（確かめる）が読む。DB の表（migration `20261208230000_point_mesh_cells.sql` と、列を足した
`20261223203000_mesh_cells_pop_2025.sql`）の列と**同じ名前・同じ並び**で、ずれると投入が止まる（`load_mesh_cells.py` が DB の列と照合する）。

- 値の列の名前は、エリアの要約の区域の指標の key（`pop_2020`・`pop_pred_2024_2050`・`pop15_64_2020`・`emp_n_2021` …）。
  沿線の値（`area_rules.area_metrics()` の `line` があるもの＝メッシュの按分で作る 52 指標）と同じ集合に、
  補う前の年齢不詳（`age_unknown_<年>`・駅詳細の ⚠ の分子と同じ）を足したもの。あとから足した列は、表のいちばん後ろに付く
- 格子の位置は、行（緯度 0 度から南北に）と列（経度 100 度から東西に）の整数。250m は緯度 1 度に 480 行・経度 1 度に 320 列、
  500m は 240 行・160 列（標準地域メッシュの 5 次・4 次）
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from area_rules import area_metrics

ROOT = Path(__file__).resolve().parents[1]
DERIVED_DIR = ROOT / "data" / "derived"
#: 格子ごとの決まり（セルの大きさ・行と列の数・判定の余白 H）を書き出す CSV。DB の `mesh_grids` に入る。
MESH_GRIDS_CSV = DERIVED_DIR / "mesh_grids.csv"
#: 正積図法（`area_mesh.ALBERS_PROJ`）を登録した SRID（migration と同じ）。
ALBERS_SRID = 990001


@dataclass(frozen=True)
class MeshGrid:
    """格子 1 つ（250m か 500m）。行・列は南端（緯度 0 度）と西端（経度 100 度）から数える。"""

    cell_m: int
    code_digits: int
    rows_per_deg: int
    cols_per_deg: int
    table: str
    parquet: Path


GRID_250 = MeshGrid(250, 10, 480, 320, "mesh_cells_250", DERIVED_DIR / "mesh_cells_250.parquet")
GRID_500 = MeshGrid(500, 9, 240, 160, "mesh_cells_500", DERIVED_DIR / "mesh_cells_500.parquet")
GRIDS: tuple[MeshGrid, ...] = (GRID_250, GRID_500)

#: セルの位置の列（表の先頭・この並び）。重心（正積図法の m）を先に置くのは、8 バイトの列の前に詰め物を出さないため。
POSITION_COLUMNS: tuple[str, ...] = ("cx", "cy", "row", "col")
#: 500m の格子で数える指標（経済センサス）。ほかは 250m。
ECON_BASE_METRICS: frozenset[str] = frozenset({"estab_n", "emp_n"})
#: 補う前の年齢不詳の列（国勢調査の年だけ）。
AGE_UNKNOWN_COLUMNS: tuple[str, ...] = ("age_unknown_2015", "age_unknown_2020")
#: あとから足した 250m の値の列（足した順。DB の `alter table … add column` は、いつも表のいちばん後ろに付く）。
ADDED_COLUMNS: tuple[str, ...] = ("pop_2025",)


def mesh_metric_keys(grid: MeshGrid) -> list[str]:
    """その格子で数える区域の指標の key（`area_metrics()` の並び・沿線と同じメッシュの按分で作る指標）。"""
    on_econ = grid.cell_m == GRID_500.cell_m
    return [
        metric.key for metric in area_metrics()
        if metric.line is not None and (metric.baseMetric in ECON_BASE_METRICS) == on_econ
    ]


#: セルの値が整数の列（国勢調査 2015・2020 年の人口・経済センサスの事業所と従業者）。4 バイトの実数でも値が変わらず、駅の値と 1 人も
#: 違わない。2025 年の人口は、基本単位区の人口を割り振った値なので小数（推計・年齢と同じく、駅の値と ±1 人まで違いうる）。
INTEGER_COLUMNS: tuple[str, ...] = ("pop_2015", "pop_2020", *mesh_metric_keys(GRID_500))


def value_columns(grid: MeshGrid) -> list[str]:
    """表の値の列（この並び）。250m は区域の指標 45・年齢不詳 2・あとから足した 2025 年の人口、500m は事業所・従業者の 6。"""
    keys = mesh_metric_keys(grid)
    if grid.cell_m != GRID_250.cell_m:
        return keys
    return [*(key for key in keys if key not in ADDED_COLUMNS), *AGE_UNKNOWN_COLUMNS, *ADDED_COLUMNS]


def table_columns(grid: MeshGrid) -> list[str]:
    """表の全部の列（位置 → 値の順・DB の列の並びと同じ）。"""
    return [*POSITION_COLUMNS, *value_columns(grid)]

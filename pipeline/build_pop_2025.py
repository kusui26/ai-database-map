"""2025 年の 250m のセルの人口と駅の値を作る（2026-12-23・261222 PR-1・計画書 §4・§9.1）。

国の 2025 年の 250m メッシュはまだ公表されていない。公表済みの、いちばん細かい区域（基本単位区）の 2025 年の人口を、2020 年の区の面と
2020 年のメッシュで割り振る。国のメッシュが出たら置き換える（計画書 §9.2）。

1. 2020 年の区の境界をセルで切り、かけらの人数を国の 2020 年のメッシュに合わせる（`block_faces.py`・はじめは約 2 分半、2 度目からは約 20 秒）
2. 2025 年の区を 2020 年の区につなぐ（`block_match.py`・`block_nearby.py`・約 1 分）
3. セルへ配る（`block_allocate.py`・約 20 秒）
4. 駅 × 半径の値にする（今の駅の値と同じ按分・約 2 分）
5. 検査して書き出す

検査（1 つでも崩れたら書き出さない）：市区町村ごとの区の人数の和 ＝ 公表値（別の表＝人口等基本集計・1 人単位）・配った人数の和 ＝
公表値（つなぐ範囲ごとと、全国のセルの和）・駅の値が半径を広げて減らない・20km に人のいない駅が無い。

    python3 pipeline/fetch_census_blocks.py   # 原典（はじめだけ約 1 時間半）
    python3 pipeline/build_pop_2025.py        # 作る（全国を一度に解く。メモリ 8GB の Mac で約 5 分・2 度目からは約 3 分半）
    python3 pipeline/validate_pop_2025.py     # 別の道で確かめる
    python3 pipeline/backtest_pop_2025.py     # 5 年前で同じことをして、国の本物のメッシュと比べる
    python3 pipeline/trace_pop_2025.py --top 30   # 上位・下位の駅を、区の数字までたどって見る

出力（`data/derived/`・gitignore）：`pop_cells_2025.parquet`（セルの人口）・`station_pop_2025.csv`（駅 × 48 列。PR-2 でカタログに入れる）・
`pop_2025_audit/`（人が見て確かめる一覧）。まとまり × セルの表は `data/census_blocks_raw/cache/` に残す（たどるときに使う）。
"""

from __future__ import annotations

import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
import station_radii as sr  # noqa: E402
from area_common import read_estat  # noqa: E402
from block_allocate import Allocation  # noqa: E402
from block_audit import write_audit  # noqa: E402
from block_cells import codes_of_keys  # noqa: E402
from block_estimate import Estimate, StationPeople, estimate, face_blocks, mesh_people, station_people  # noqa: E402
from block_faces import CutFaces, fit_people, fit_residual, read_cut_faces  # noqa: E402
from block_places import read_points  # noqa: E402
from block_renamed import renamed_towns  # noqa: E402
from block_rules import (  # noqa: E402
    BLOCK_TABLES,
    CELLS_PARQUET,
    DERIVED_DIR,
    FACE_YEAR,
    GROWTH_BASE_YEARS,
    ROOT,
    STATION_POP_CSV,
    TARGET_YEAR,
)
from block_tables import MUNICIPALITY_DIGITS, match_areas, read_blocks, with_keys  # noqa: E402
from build_station_age import growth  # noqa: E402

#: 2025 年の市区町村の人口（人口等基本集計）の表の名前（`fetch_area_stats.py` が取る・区域の値と同じ）。
OFFICIAL_TABLE = "census2025_pop"
#: 配った人数の和と公表値の差の許し（人・浮動小数の足し算の誤差だけ）。
SUM_TOLERANCE = 1e-3


# --- 検査 --------------------------------------------------------------------------


def official_people() -> pd.Series:
    """市区町村 → 2025 年の人口（人口等基本集計・公表値）。"""
    table = read_estat(OFFICIAL_TABLE)
    return pd.Series(table.lookup(table.area_class_id()), dtype=float)


def municipality_problems(blocks: pd.DataFrame, official: pd.Series) -> list[str]:
    """市区町村ごとに、区の人数の和が公表値と 1 人単位で同じ。"""
    people = blocks.groupby(blocks["code"].str[:MUNICIPALITY_DIGITS])["people"].sum()
    off = people[people != official.reindex(people.index)]
    return [f"区の和が公表値と違う市区町村 {len(off)}：{off.head(5).to_dict()}"] if len(off) > 0 else []


def allocation_problems(result: Estimate, official: pd.Series) -> list[str]:
    """配った人数の和が、つなぐ範囲ごと（まとまりは範囲をまたがない）と全国で、公表値と同じ。"""
    allocation, counts = result.allocation, result.sides.counts
    codes = pd.Series(counts["code"].str[:MUNICIPALITY_DIGITS].unique())
    want = official.reindex(codes).groupby(match_areas(codes).to_numpy()).sum()
    area_of_group = counts.drop_duplicates("group").set_index("group")["area"].reindex(allocation.groups.index)
    placed = np.bincount(allocation.group, weights=allocation.people, minlength=len(allocation.groups))
    got = pd.Series(placed).groupby(area_of_group.to_numpy()).sum()
    off = (got.reindex(want.index).fillna(0.0) - want).abs()
    problems = [f"配った和が公表値と違う範囲 {int((off > SUM_TOLERANCE).sum())}：{off.nlargest(3).to_dict()}"] if (off > SUM_TOLERANCE).any() else []
    total = float(allocation.cell_people().sum())
    if abs(total - BLOCK_TABLES[TARGET_YEAR].people) > SUM_TOLERANCE:
        problems.append(f"セルの和 {total:,.3f} が公表値 {BLOCK_TABLES[TARGET_YEAR].people:,} と違う")
    return problems


def station_problems(stations: sr.Stations, values: StationPeople) -> list[str]:
    """駅の値が半径を広げて減らない・20km に人のいない駅が無い。"""
    problems = []
    if values.largest_drop > SUM_TOLERANCE:
        problems.append(f"半径を広げて人口が減る駅がある（{values.largest_drop:.3f} 人）")
    empty = np.flatnonzero(values.people[:, -1] == 0)
    if len(empty) > 0:
        problems.append(f"20km に人のいない駅 {[stations.grps[at] for at in empty[:5]]}")
    return problems


# --- 書き出す表 -----------------------------------------------------------------------


def cell_table(allocation: Allocation) -> pd.DataFrame:
    """セルの人口（code・people・pooled＝まとめて割り振った人）。人のいるセルだけ・コードの順。"""
    people, pooled = allocation.cell_people(), allocation.cell_people(only_pooled=True)
    used = people > 0
    table = pd.DataFrame({"code": codes_of_keys(allocation.cells[used]), "people": people[used], "pooled": pooled[used]})
    return table.sort_values("code", ignore_index=True)


def station_table(stations: sr.Stations, values: StationPeople) -> pd.DataFrame:
    """駅 × 48 列：人口（6 半径）・増減率（もとの年 6 つ × 6 半径。もとが 0 人なら空）・参考値の印（6 半径）。"""
    base = pd.read_csv(sr.STATION_DATASET_CSV, usecols=["grp", *(name for year in GROWTH_BASE_YEARS for name in sr.column_names(f"pop_{year}"))])
    base = base.set_index("grp").loc[list(stations.grps)]
    blocks = [pd.DataFrame(values.people, columns=sr.column_names(f"pop_{TARGET_YEAR}"))]
    for year in GROWTH_BASE_YEARS:
        rates = growth(values.people, base[sr.column_names(f"pop_{year}")].to_numpy())
        blocks.append(pd.DataFrame(rates, columns=sr.column_names(f"pop_gr_{TARGET_YEAR}_{year}")))
    blocks.append(pd.DataFrame(values.pooled.astype(np.int8), columns=sr.column_names(f"pop_pooled_{TARGET_YEAR}")))
    return pd.concat([pd.DataFrame({"grp": stations.grps}), *blocks], axis=1)


# --- 組み立て ------------------------------------------------------------------------


def fitted_faces() -> CutFaces:
    """2020 年の区の面（セルで切って、国の 2020 年のメッシュに人数を合わせたもの）。"""
    mesh = mesh_people(FACE_YEAR)
    cut = fit_people(read_cut_faces(), mesh)
    print(f"  {FACE_YEAR} 年の区の面 {len(cut.faces):,}・かけら {len(cut.face):,}（国のメッシュとの食い違い {fit_residual(cut, mesh) * 100:.2f}%）")
    return cut


def report_stages(result: Estimate) -> None:
    """つなぎ方ごとの、2025 年の人数。"""
    people = result.sides.counts.groupby("stage")["people"].sum().sort_values(ascending=False)
    for stage, count in people.items():
        print(f"  {stage}：{count:,} 人（{count / people.sum() * 100:.2f}%）")
    print(f"  番号の使い回し {len(result.doubted.reused)}・振り直し {len(result.doubted.renumbered)} 丁目")


def main() -> int:
    started = time.time()
    counts = with_keys(read_blocks(TARGET_YEAR))
    official = official_people()
    problems = municipality_problems(counts, official)
    if problems:
        print("\n".join(["原典の照合が崩れた:", *problems]))
        return 1
    cut = fitted_faces()
    result = estimate(cut, face_blocks(cut, FACE_YEAR), counts, read_points(FACE_YEAR, TARGET_YEAR), renamed_towns())
    del cut
    report_stages(result)
    stations = sr.read_stations()
    values = station_people(result.allocation, stations, label=f"{TARGET_YEAR} 年")
    problems = [*allocation_problems(result, official), *station_problems(stations, values)]
    if problems:
        print("\n".join(["検査が崩れた（書き出していない）:", *problems]))
        return 1
    DERIVED_DIR.mkdir(parents=True, exist_ok=True)
    cell_table(result.allocation).to_parquet(CELLS_PARQUET, index=False)
    station_table(stations, values).to_csv(STATION_POP_CSV, index=False)
    write_audit(result)
    print(f"OK {CELLS_PARQUET.relative_to(ROOT)}・{STATION_POP_CSV.relative_to(ROOT)}（{time.time() - started:.0f} 秒）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

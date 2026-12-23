"""駅の 2025 年の人口を、区の数字までたどって見る（2026-12-23・261222 PR-1・計画書 §5.6・§9.1）。

つなぎ方の間違いは、合計にも全国の当たり具合の数字にも出にくい。人口増減率の上位・下位の駅を区までたどるのが、いちばん効いた。
円の中のまとまり（ふつうは 1 つの区）ごとに、面の年（2020 年）と 2025 年の人数を出し、変わり方の大きい順に並べる。

    python3 pipeline/build_pop_2025.py                                    # 先に作る（たどるための表も残る）
    python3 pipeline/trace_pop_2025.py --station 勝どき#0                 # 1 駅（既定は 1km）
    python3 pipeline/trace_pop_2025.py --station 勝どき#0 --radius 500 --groups 20
    python3 pipeline/trace_pop_2025.py --top 30                           # 1km の増減率の上位・下位 30 駅

円との重なりは、駅の値を作った按分（`station_radii.py`）とは別に、セルの矩形と円の重なりを全部測って出す（駅の値の検算にもなる）。
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import shapely

sys.path.insert(0, str(Path(__file__).resolve().parent))
from area_mesh import BUFFER_QUAD_SEGS, cell_polygons, to_albers  # noqa: E402
from block_audit import ALLOCATION_CACHE, GROUPS_CACHE  # noqa: E402
from block_cells import M_PER_DEG_LAT, M_PER_DEG_LON, codes_of_keys, keys_of  # noqa: E402
from block_rules import FACE_YEAR, STATION_POP_CSV, TARGET_YEAR  # noqa: E402
from mesh_grid import CELLS_PER_DEG_LAT, CELLS_PER_DEG_LON, PRIMARY_LON_ORIGIN_DEG  # noqa: E402
from station_radii import RADII_M, RADIUS_NAMES, STATION_DATASET_CSV  # noqa: E402

#: 上位・下位を並べるときに外す、面の年の人口（分母が小さいと率が跳ねる・既存の母数フラグと同じ 50 人）。
MIN_BASE_PEOPLE = 50


class Tracer:
    """まとまり × セルの表を、駅の円で切り出す。"""

    def __init__(self) -> None:
        for path in (ALLOCATION_CACHE, GROUPS_CACHE, STATION_POP_CSV):
            if not path.exists():
                raise SystemExit(f"{path.name} がありません。先に python3 pipeline/build_pop_2025.py を実行してください")
        self._rows = pd.read_parquet(ALLOCATION_CACHE).sort_values("key", kind="stable", ignore_index=True)
        self._groups = pd.read_parquet(GROUPS_CACHE)
        self._keys = self._rows["key"].to_numpy()

    def circle(self, lon: float, lat: float, radius_m: int) -> pd.DataFrame:
        """円の中のまとまりごとの人数（before＝面の年・people＝2025 年）。変わり方の大きい順。"""
        cells = _cells_around(lon, lat, radius_m)
        x, y = to_albers(np.array([lon]), np.array([lat]))
        shapes = cell_polygons(pd.Series(codes_of_keys(cells)))
        weight = shapely.area(shapely.intersection(shapes, shapely.Point(x[0], y[0]).buffer(radius_m, quad_segs=BUFFER_QUAD_SEGS))) / shapely.area(shapes)
        first, last = np.searchsorted(self._keys, cells, side="left"), np.searchsorted(self._keys, cells, side="right")
        rows = self._rows.iloc[np.concatenate([np.arange(a, b) for a, b in zip(first, last, strict=True)])]
        share = np.repeat(weight, last - first)
        inside = pd.DataFrame({"group": rows["group"], "before": rows["before"] * share, "people": rows["people"] * share}).groupby("group").sum()
        inside = inside.join(self._groups[["group", "names_faces", "names_counts", "stage"]].rename(columns={"group": "name"}))
        return inside.assign(change=inside["people"] - inside["before"]).sort_values("change", key=np.abs, ascending=False)


def _cells_around(lon: float, lat: float, radius_m: int) -> np.ndarray:
    """円にかかりうるセルの鍵（円を囲む四角より 1 つ広く）。"""
    rows = int(np.ceil(radius_m / (M_PER_DEG_LAT / CELLS_PER_DEG_LAT))) + 1
    cols = int(np.ceil(radius_m / (M_PER_DEG_LON * np.cos(np.radians(lat)) / CELLS_PER_DEG_LON))) + 1
    row, col = int(lat * CELLS_PER_DEG_LAT), int((lon - PRIMARY_LON_ORIGIN_DEG) * CELLS_PER_DEG_LON)
    grid_rows, grid_cols = np.meshgrid(np.arange(row - rows, row + rows + 1), np.arange(col - cols, col + cols + 1), indexing="ij")
    return keys_of(grid_rows.ravel(), grid_cols.ravel())


def station_rows(radius_m: int) -> pd.DataFrame:
    """駅ごとの、名前・場所・2 つの年の人口・増減率。"""
    name = RADIUS_NAMES[radius_m]
    base = pd.read_csv(STATION_DATASET_CSV, usecols=["grp", "prefecture", "lon", "lat", f"pop_{FACE_YEAR}_{name}"], low_memory=False)
    new = pd.read_csv(STATION_POP_CSV, usecols=["grp", f"pop_{TARGET_YEAR}_{name}", f"pop_gr_{TARGET_YEAR}_{FACE_YEAR}_{name}"])
    return base.merge(new, on="grp", validate="one_to_one").set_axis(["grp", "prefecture", "lon", "lat", "before", "people", "rate"], axis=1)


def _name(row: pd.Series) -> str:
    """まとまりの名前（町名が変わっていれば「前 → 後」）と、段。"""
    old, new = (text if isinstance(text, str) else "（なし）" for text in (row["names_faces"], row["names_counts"]))
    stage = row["stage"] if isinstance(row["stage"], str) else "だれも来ない"
    return f"{old if old == new else f'{old} → {new}'}〔{stage}〕"


def show(tracer: Tracer, station: pd.Series, radius_m: int, groups: int) -> None:
    inside = tracer.circle(station["lon"], station["lat"], radius_m)
    print(f"\n{station['grp']}（{station['prefecture']}・{RADIUS_NAMES[radius_m]}）{station['before']:,} → {station['people']:,} 人（{station['rate']:+.1f}%）"
          f"  たどった和 {inside['before'].sum():,.0f} → {inside['people'].sum():,.0f}")
    for _, row in inside.head(groups).iterrows():
        print(f"    {row['change']:+8,.0f}  {row['before']:7,.0f} → {row['people']:7,.0f}  {_name(row)}  {row['name']}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--station", help="駅（grp。例 勝どき#0。カンマで区切っていくつでも）")
    parser.add_argument("--top", type=int, default=0, help="増減率の上位・下位を、この数ずつ")
    parser.add_argument("--radius", type=int, choices=RADII_M, default=1000)
    parser.add_argument("--groups", type=int, default=6, help="1 駅に並べるまとまりの数")
    args = parser.parse_args()
    if not args.station and args.top <= 0:
        parser.error("--station か --top が要ります")
    table = station_rows(args.radius)
    chosen = [table[table["grp"].isin(args.station.split(","))]] if args.station else []
    if args.top > 0:
        ranked = table[table["before"] >= MIN_BASE_PEOPLE].sort_values("rate", ascending=False, kind="stable")
        chosen += [ranked.head(args.top), ranked.tail(args.top)[::-1]]
    tracer = Tracer()
    for part in chosen:
        for _, station in part.iterrows():
            show(tracer, station, args.radius, args.groups)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

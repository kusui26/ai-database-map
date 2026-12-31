"""4 年前（2023 年 1〜2 月）の時刻表といまの時刻表で、同じ場所に来る平日の本数を比べる（2026-12-27・PR-1 データ）。

- 昔の時刻表は、GTFS データリポジトリに残っている過去の版（`fetch_transit_feeds.py --only past`）。数え方は、いまの時刻表と同じ（`gtfs_counts.py`）
- 本数は、500m 以内に来る路線の合計（路線の名前が変わっても比べられる）
- **昔もいまも、近くの停留所に来る会社の時刻表が全部そろう場所だけ**で比べる。時刻表の無い会社があると、「減った」のか「分からない」のか決まらない。
  昔の時刻表が、いまは 1 つも出ていない市町村は、バスをやめたのか、公開をやめたのか分からないので外す
- 予約制に替わった路線は、「定時のバスが無くなった」に入る
"""

from __future__ import annotations

from collections.abc import Mapping

import numpy as np
import pandas as pd
from scipy.spatial import cKDTree

from transit_cells import cell_lines, centers
from transit_match import timetable_points, xy_of
from transit_national import BOOKED, LONG_HAUL, USED, has_stop_nearby
from transit_rules import STATION_WALK_M, STOP_WALK_M


def weekday_trips(cells: pd.DataFrame, rows: pd.DataFrame) -> np.ndarray:
    """セルごとの、500m 以内に来る定時のバスの平日の本数（片道・路線ごとの本数の合計）。"""
    points = timetable_points(rows)
    pairs = cell_lines(cells, points.assign(line_no=pd.factorize(points["key"])[0]))
    return np.bincount(pairs["cell"], weights=pairs["weekday"], minlength=len(cells))


def compared_places(cells: pd.DataFrame, before: pd.DataFrame, after: pd.DataFrame, unclear: np.ndarray) -> pd.DataFrame:
    """駅が遠く、昔の時刻表でバスが来ていて、近くに `unclear`（時刻表のそろわない停留所）が無いセル：昔といまの平日の本数。"""
    far = cells[cells["station_m"] > STATION_WALK_M].reset_index(drop=True)
    table = far.assign(before=weekday_trips(far, before), after=weekday_trips(far, after))
    clear = cKDTree(unclear).query(centers(far))[0] > STOP_WALK_M
    return table[(table["before"] > 0) & clear].reset_index(drop=True)


def unclear_stops(decided: pd.DataFrame, before: Mapping[str, np.ndarray]) -> np.ndarray:
    """時刻表のそろわない停留所の場所：いま、時刻表が無くて国のデータで数えている路線（`decided` は `national_lines.parquet`）があるか、昔の時刻表
    （会社 → 停留所）が近くに無い会社の来る、国の停留所。予約制と高速バスは見ない。"""
    regular = decided[~decided["reason"].isin([BOOKED, LONG_HAUL])]
    unclear = (regular["reason"] == USED).to_numpy() | ~has_stop_nearby(regular, before, {})
    return xy_of(regular[unclear].drop_duplicates(["x", "y"]))

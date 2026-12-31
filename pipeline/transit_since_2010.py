"""2010 年といまで、「駅は遠く、バスは 1 路線だけ」の場所に、土日もバスが来るかを比べる（2026-12-27・PR-1 データ）。

- **それぞれの年に**、同じ決まりで 1 路線だけの場所を選ぶ。いまの場所を昔へさかのぼって見ると、昔は 2 路線あった場所が混ざる
- 2010 年の側は、国土数値情報のバス停（P11・2010 年度）とバスルート（N07・2011 年度。中身は 2010 年 7 月ごろの本数）。駅は、そのあと廃止された駅もふくむ
- **本数は比べない**：2010 年の本数は、枝分かれした路線の合計で多めに出る。「1 本でも来るか、0 本か」だけを比べる
- 時刻表が公開されているまちと、同じまちどうしで比べる
"""

from __future__ import annotations

import numpy as np
import pandas as pd

from transit_cells import centers, nearby
from transit_links import merged_lines
from transit_match import xy_of
from transit_names import company_key, is_bundle, is_public, runners, squash, without_branch
from transit_rules import CITY_BUSES_2010, NATIONAL_BOOKED_KIND, PAST_EXCLUDED_WORDS, PAST_MAX_KM, STATION_WALK_M, STOP_WALK_M

DAYS: list[str] = ["weekday", "saturday", "sunday"]


def trips_by_line(routes: pd.DataFrame) -> pd.DataFrame:
    """会社の欄 × 路線名ごとの、1 日の本数。枝分かれごとに分かれて載っているので足す（本数も名前も同じ行は、線が分かれているだけなので 1 回）。"""
    table = routes.rename(columns={"holiday": "sunday"}).dropna(subset=DAYS)
    table = table[table["km"] <= PAST_MAX_KM]
    named = table.assign(field=table["operator"].map(company_key), full_line=table["line"].map(squash))
    return named.drop_duplicates(["field", "full_line", *DAYS]).groupby(["field", "full_line"])[DAYS].sum()


def points_2010(stops: pd.DataFrame, routes: pd.DataFrame) -> pd.DataFrame:
    """2010 年度の停留所 × 会社 × 路線（x・y・line_no・まとめた名前か）に、路線ごとの本数を付ける。路線の数え方は、いまの国のデータと同じ。"""
    full = stops["line"].map(squash)
    kept = stops[(stops["kind"] != NATIONAL_BOOKED_KIND) & ~full.str.contains(PAST_EXCLUDED_WORDS)]
    named = kept.assign(field=kept["operator"].map(company_key), full_line=full[kept.index], line=kept["line"].map(without_branch),
                        owner=kept["operator"].map({name: runners(name) for name in kept["operator"].unique()}))
    named = named.join(trips_by_line(routes), on=["field", "full_line"]).explode("owner", ignore_index=True)
    named["public"] = named["owner"].map({name: is_public(name, CITY_BUSES_2010) for name in named["owner"].unique()}).astype(bool)
    named["bundled"] = named["line"].map({line: is_bundle(line) for line in named["line"].unique()}).astype(bool)
    return named.assign(line_no=pd.factorize(pd.Series(merged_lines(named), index=named.index))[0])


def one_line_places(cells: pd.DataFrame, points: pd.DataFrame) -> pd.DataFrame:
    """駅が遠く、500m 以内に来るのが 1 路線だけで、その路線の本数がすべて分かり、平日に走るセル：平日・土曜・日曜の本数。"""
    far = cells[cells["station_m"] > STATION_WALK_M].reset_index(drop=True)
    trips, line_no, bundled = points[DAYS].to_numpy(dtype=float), points["line_no"].to_numpy(), points["bundled"].to_numpy()
    parts = []
    for cell, point in nearby(centers(far), xy_of(points), STOP_WALK_M):
        unclear = np.isnan(trips[point]).any(axis=1) | bundled[point]
        near = pd.DataFrame(trips[point], columns=DAYS).assign(cell=cell, line_no=line_no[point], unclear=unclear)
        grouped = near.groupby("cell")
        parts.append(grouped[DAYS].max().assign(lines=grouped["line_no"].nunique(), unclear=grouped["unclear"].any()))
    found = pd.concat(parts)
    chosen = found[(found["lines"] == 1) & ~found["unclear"] & (found["weekday"] > 0)]
    return far.loc[chosen.index].join(chosen[DAYS]).reset_index(drop=True)

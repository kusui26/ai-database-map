"""セルごとの結果を、まち・地区 × 路線・路線の表にまとめる（2026-12-27・PR-1 データ）。DB に入れるのはこの形（PR-2）。

- **人は、そのまちに住む人だけで数える。** 1 路線だけの場所の人の 3 分の 1 は、いくつかの市区町村にまたがる路線のもの
- **人数は小数のまま足し、丸めるのは出すときに 1 回だけ**（市区町村ごとに丸めてから足すと、合計がずれる）
- 本数は、セルから歩いて行ける停留所でいちばん多い値。地区とまちでは、人で重みを付けたまん中の値
"""

from __future__ import annotations

import numpy as np
import pandas as pd
from scipy.spatial import cKDTree

from transit_cells import on_weekdays
from transit_match import TIMETABLE, Network
from transit_rules import (
    BASE_YEAR,
    CLASSES,
    FEW_STOPS_MAX_SHARE,
    FEW_STOPS_MIN_2010,
    PEOPLE_YEARS,
    ZERO_TOWN_SERVED_SHARE,
    elderly_column,
    people_column,
)

PEOPLE, ELDERLY = people_column(BASE_YEAR), elderly_column(BASE_YEAR)
#: 表に出す人数の小数の桁（足し直しても合計が変わらない細かさ）。
PEOPLE_DIGITS = 3
SQUARE_M_PER_KM2 = 1_000_000.0
#: 四捨五入して 1 人以上になる人数。
ONE_PERSON = 0.5


def weighted_median(values: pd.Series, weights: pd.Series) -> float:
    """人で重みを付けた、まん中の値。値の無い行は数えない。全部無ければ NaN。"""
    known = values.notna() & (weights > 0)
    if not known.any():
        return float("nan")
    order = np.argsort(values[known].to_numpy(), kind="stable")
    ordered, cumulative = values[known].to_numpy()[order], np.cumsum(weights[known].to_numpy()[order])
    return float(ordered[np.searchsorted(cumulative, cumulative[-1] / 2)])


# --- セル ------------------------------------------------------------------------------------------


def with_trips(cells: pd.DataFrame, network: Network, pairs: pd.DataFrame) -> pd.DataFrame:
    """1 路線だけのセルに、その場所の平日・土曜・日曜の本数を足す。時刻表の無い路線は空。

    土曜と日曜は、平日に走らない路線（土日だけの観光バスなど）もふくめて、いちばん多い本数。1 本でも来るかを見るため。
    """
    local = pairs.merge(cells.loc[cells["kind"] == "one", ["only"]], left_on="cell", right_index=True)
    own = local[local["line_no"] == local["only"]].set_index("cell")["weekday"]
    weekend = local.groupby("cell")[["saturday", "sunday"]].max()
    has_timetable = network.lines["source"].eq(TIMETABLE).to_numpy()
    timed = (cells["only"] >= 0).to_numpy() & has_timetable[cells["only"].to_numpy().clip(min=0)]
    table = cells.assign(weekday=own.reindex(cells.index), timed=timed)
    return table.assign(**{day: weekend[day].reindex(cells.index).where(timed) for day in ("saturday", "sunday")})


# --- まち ------------------------------------------------------------------------------------------


def town_table(cells: pd.DataFrame, network: Network, pairs: pd.DataFrame) -> pd.DataFrame:
    """まち（市区町村・区）ごとに 1 行。"""
    by_class = cells.pivot_table(index="town", columns="kind", values=PEOPLE, aggfunc="sum", fill_value=0.0).reindex(columns=list(CLASSES), fill_value=0.0)
    one = cells[cells["kind"] == "one"]
    served = cells[(cells["kind"] == "rail") | (cells["lines"] > 0)]
    booked_only = cells[(cells["kind"] == "booked") & (cells["lines"] == 0)]
    table = pd.DataFrame({
        "people": cells.groupby("town")[PEOPLE].sum(), "people75": cells.groupby("town")[ELDERLY].sum(), **{kind: by_class[kind] for kind in CLASSES},
        "booked_only": booked_only.groupby("town")[PEOPLE].sum(), "served": served.groupby("town")[PEOPLE].sum(),
    })
    for year in PEOPLE_YEARS:
        table[f"one_{year}"] = one.groupby("town")[people_column(year)].sum()
        table[f"one75_{year}"] = one.groupby("town")[elderly_column(year)].sum()
    table["one_flood"] = (one[PEOPLE] * one["flood"]).groupby(one["town"]).sum()
    timed = one[one["timed"]]
    table["one_timed"] = timed.groupby("town")[PEOPLE].sum()
    table = table.fillna(0.0).join(line_counts(cells, network, pairs)).join(trips_by_town(timed))
    return table.assign(zero=[zero_kind(row.one, row.rail + row.many, row.people) for row in table.itertuples()]).rename_axis("town").reset_index()


def line_counts(cells: pd.DataFrame, network: Network, pairs: pd.DataFrame) -> pd.DataFrame:
    """まちの人が歩いて行ける停留所に来る、平日の路線の数（`lines`）と、うち時刻表のあるもの（`timed_lines`）。"""
    regular = pairs[on_weekdays(pairs)]
    each = pd.DataFrame({"town": cells["town"].to_numpy()[regular["cell"]], "line_no": regular["line_no"].to_numpy()}).drop_duplicates()
    each["timed"] = network.lines["source"].eq(TIMETABLE).to_numpy()[each["line_no"]]
    grouped = each.groupby("town")
    counts = pd.DataFrame({"lines": grouped.size(), "timed_lines": grouped["timed"].sum()})
    return counts.reindex(sorted(cells["town"].unique()), fill_value=0).astype(int)


def trips_by_town(timed: pd.DataFrame) -> pd.DataFrame:
    """1 路線だけの場所（時刻表のある所）の、まん中の人の平日の本数と、土曜・日曜に 1 本も来ない人。"""
    grouped = timed.groupby("town")
    return pd.DataFrame({
        "one_weekday": grouped.apply(lambda part: weighted_median(part["weekday"], part[PEOPLE]), include_groups=False),
        "one_no_saturday": timed[timed["saturday"] == 0].groupby("town")[PEOPLE].sum().reindex(grouped.size().index, fill_value=0.0),
        "one_no_sunday": timed[timed["sunday"] == 0].groupby("town")[PEOPLE].sum().reindex(grouped.size().index, fill_value=0.0),
    })


def zero_kind(one: float, near_or_many: float, people: float) -> str:
    """1 路線だけの場所に住む人が 0 人のまちの、わけ。`served`＝ほとんどの人が駅か 2 路線以上のバスまで歩ける（良い知らせ）、
    `other`＝バス停が見つからない場所や、予約制の場所が多いだけ。1 人でもいれば空。"""
    if one >= ONE_PERSON:
        return ""
    return "served" if near_or_many >= ZERO_TOWN_SERVED_SHARE * people else "other"


def few_stops_towns(cells: pd.DataFrame, towns: pd.Series, stops_2010: pd.DataFrame, stops_2022: pd.DataFrame, rows: pd.DataFrame) -> list[bool]:
    """停留所のデータがほとんど無くなったまちか（予約制に替わったのか、データの抜けなのかは分からない）。停留所は、いちばん近いセルのまちのものとする。

    2010 年度のバス停データ（非商用）と比べた結果なので、画面に出すときは、その出典と加工者名も書く。
    """
    nearest = cKDTree(cells[["cx", "cy"]].to_numpy(dtype=float))

    def by_town(points: pd.DataFrame) -> pd.Series:
        places = points[["x", "y"]].drop_duplicates().to_numpy(dtype=float)
        return pd.Series(cells["town"].to_numpy()[nearest.query(places)[1]]).value_counts().reindex(towns, fill_value=0)

    before, now = by_town(stops_2010), by_town(stops_2022) + by_town(rows)
    return ((before >= FEW_STOPS_MIN_2010) & (now <= FEW_STOPS_MAX_SHARE * before)).tolist()


# --- 地区 × 路線 ------------------------------------------------------------------------------------


def district_table(cells: pd.DataFrame, network: Network) -> pd.DataFrame:
    """1 路線だけの場所の、地区 × 路線ごとに 1 行：人（年ごと・75 歳以上も）・洪水の想定区域の人・面積・本数・人がいちばん多いセル（`row`・`col`。
    地図に地区の名前を置く所）。"""
    one = cells[cells["kind"] == "one"]
    one = one.assign(line=network.lines["code"].to_numpy()[one["only"]], flood_people=one[PEOPLE] * one["flood"], km2=one["area_m2"] / SQUARE_M_PER_KM2)
    grouped = one.groupby(["town", "district", "line"], sort=False)
    sums = {f"people_{year}": (people_column(year), "sum") for year in PEOPLE_YEARS} | {f"people75_{year}": (elderly_column(year), "sum") for year in PEOPLE_YEARS}
    table = grouped.agg(**sums, flood=("flood_people", "sum"), km2=("km2", "sum"), cells=("km2", "size"))
    trips = {day: grouped.apply(lambda part, day=day: weighted_median(part[day], part[PEOPLE]), include_groups=False) for day in ("weekday", "saturday", "sunday")}
    fullest = one.loc[grouped[PEOPLE].idxmax()].set_index(["town", "district", "line"])[["row", "col"]]
    table = table.assign(**trips).join(fullest).reset_index()
    return table.sort_values(["town", f"people_{BASE_YEAR}"], ascending=[True, False], kind="stable", ignore_index=True)


# --- 路線 ------------------------------------------------------------------------------------------


def line_people(cells: pd.DataFrame, pairs: pd.DataFrame) -> pd.DataFrame:
    """路線ごとの人：500m 以内に住む人（`along`）・そのうち駅が遠い人（`far`）・その路線しか来ない場所の人（`only`・年ごとも）。"""
    regular = pairs[on_weekdays(pairs)]
    cell = regular["cell"].to_numpy()
    each = pd.DataFrame({"line_no": regular["line_no"].to_numpy(), "along": cells[PEOPLE].to_numpy()[cell], "town": cells["town"].to_numpy()[cell]})
    each["far"] = each["along"].where(cells["kind"].to_numpy()[cell] != "rail", 0.0)
    grouped = each.groupby("line_no")
    one = cells[cells["kind"] == "one"].groupby("only")
    only = {f"only_{year}": one[people_column(year)].sum() for year in PEOPLE_YEARS} | {f"only75_{year}": one[elderly_column(year)].sum() for year in PEOPLE_YEARS}
    return pd.DataFrame({"along": grouped["along"].sum(), "far": grouped["far"].sum(), "towns": grouped["town"].nunique()}).join(pd.DataFrame(only)).fillna(0.0)


def line_output(cells: pd.DataFrame, network: Network, pairs: pd.DataFrame) -> pd.DataFrame:
    """路線ごとに 1 行。だれの家からも歩いて行けない路線（駅前だけの直行便など）も、名前と本数は残す。"""
    people = line_people(cells, pairs).reindex(network.lines.index).fillna(0.0)
    return network.lines.join(people).rename(columns={"code": "id"}).assign(towns=people["towns"].astype(int))


def rounded(table: pd.DataFrame, digits: int = PEOPLE_DIGITS) -> pd.DataFrame:
    """小数の列を、書き出す桁にそろえる。"""
    floats = table.select_dtypes("float").columns
    return table.assign(**{column: table[column].round(digits) for column in floats})

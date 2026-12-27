"""昔と比べて、どうなったかを計算する（2026-12-27・PR-1 データ）。`build_transit.py` のあとに動かす。

1. **2010 年といま**：駅は遠く、バスは 1 路線だけの場所のうち、土曜・日曜に 1 本も来ない所に住む人の割合（`transit_since_2010.py`）
2. **4 年前（2023 年）といま**：4 年前の本数ごとに、本数が減った人と、1 本も来なくなった人の割合（`transit_since_2023.py`）
3. **いま**：1 日 5 本以下の場所に住む人のうち、1 路線だけの場所に住む人の割合

    python3 pipeline/fetch_transit_feeds.py --only past       # はじめに 1 回：4 年前の時刻表（約 6 分）
    python3 pipeline/fetch_transit_feeds.py --only national   # はじめに 1 回：2011 年度のバスルート（約 320MB）
    python3 pipeline/backtest_transit.py                      # 約 1 分。答えは data/derived/transit/backtest.json

割合の幅（95%）は、まちを引き直して出す：同じまちの中の場所は同じ路線を使うので、場所ごとに引き直すと幅が狭く出すぎる。
2010 年度・2011 年度の国のデータは非商用。計算した割合だけを、出典と「AI Database Map が加工」を付けて使う（規約 第 3 条(2)）。
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_transit import past_rows  # noqa: E402
from bus_national import read_routes_2011, read_stops_2010  # noqa: E402
from transit_cells import read_cells, with_people  # noqa: E402
from transit_match import timetable_companies  # noqa: E402
from transit_rules import (  # noqa: E402
    DECREASED_SHARE,
    NATIONAL_ROUTES_2011_ZIP,
    NATIONAL_STOPS_2010_DIR,
    OUT_DIR,
    PEOPLE_2010,
    PEOPLE_2023,
    TRIP_STEPS,
)
from transit_since_2010 import one_line_places, points_2010  # noqa: E402
from transit_since_2023 import compared_places, unclear_stops  # noqa: E402
from transit_stations import all_stations, stations_now  # noqa: E402
from transit_tables import PEOPLE  # noqa: E402

#: まちを引き直す回数と、幅の両端（%）。
DRAWS, RANGE = 1000, (2.5, 97.5)
SEED = 0
#: 土日の見方（この条件にあてはまる場所に住む人の割合を出す）。
WEEKEND_CASES: tuple[str, ...] = ("noSaturday", "noSunday", "noWeekend", "everyDay")


# --- 割合 ------------------------------------------------------------------------------------------------


def town_sums(places: pd.DataFrame, people: str, hit: pd.Series) -> pd.DataFrame:
    """まちごとの人（`people`）と、`hit` にあてはまる人（`hit`）。"""
    weight = places[people]
    return pd.DataFrame({"people": weight.groupby(places["town"]).sum(), "hit": weight.where(hit, 0.0).groupby(places["town"]).sum()})


def percent(sums: pd.DataFrame) -> float:
    """あてはまる人の割合（%）。人がいなければ 0。"""
    people = float(sums["people"].sum())
    return 100 * float(sums["hit"].sum()) / people if people else 0.0


def drawn_range(sums: pd.DataFrame) -> list[float]:
    """まちを引き直したときの、割合の幅（95%）。"""
    values = sums[["hit", "people"]].to_numpy()
    if len(values) == 0:
        return [0.0, 0.0]
    draws = np.random.default_rng(SEED).integers(0, len(values), (DRAWS, len(values)))
    hits, people = values[draws].sum(axis=1).T
    low, high = np.percentile(100 * hits / np.maximum(people, 1.0), RANGE)
    return [round(float(low), 1), round(float(high), 1)]


# --- 1. 2010 年といま ----------------------------------------------------------------------------------------


def weekend_hits(places: pd.DataFrame) -> dict[str, pd.Series]:
    saturday, sunday = places["saturday"] > 0, places["sunday"] > 0
    return {"noSaturday": ~saturday, "noSunday": ~sunday, "noWeekend": ~saturday & ~sunday, "everyDay": saturday & sunday}


def places_now(out: Path) -> pd.DataFrame:
    """いま 1 路線だけの場所のうち、時刻表で土日の本数が分かるもの。"""
    cells = with_people(pd.read_parquet(out / "cells.parquet"), PEOPLE)
    return cells[(cells["kind"] == "one") & cells["saturday"].notna() & cells["sunday"].notna()].reset_index(drop=True)


def weekend_answer(before: pd.DataFrame, after: pd.DataFrame) -> dict[str, float | list[float]]:
    """同じまちどうしの割合。`beforeWeighted` は、まちごとの人をいまにそろえた 2010 年の割合。"""
    weighted = before.assign(hit=before["hit"] / before["people"] * after["people"], people=after["people"])
    return {
        "before": round(percent(before), 1), "beforeWeighted": round(percent(weighted), 1), "after": round(percent(after), 1),
        "beforeRange": drawn_range(before), "beforeWeightedRange": drawn_range(weighted), "afterRange": drawn_range(after),
    }


def since_2010(out: Path) -> dict[str, object]:
    points = points_2010(read_stops_2010(NATIONAL_STOPS_2010_DIR), read_routes_2011(NATIONAL_ROUTES_2011_ZIP))
    before, after = one_line_places(read_cells([PEOPLE_2010], all_stations()), points), places_now(out)
    towns = sorted(set(before["town"]) & set(after["town"]))
    then, now = before[before["town"].isin(towns)], after[after["town"].isin(towns)]
    hits_then, hits_now = weekend_hits(then), weekend_hits(now)
    return {
        "towns": len(towns), "peopleBefore": round(then[PEOPLE_2010].sum()), "peopleAfter": round(now[PEOPLE].sum()),
        "everywhere": {case: {"before": round(percent(town_sums(before, PEOPLE_2010, weekend_hits(before)[case])), 1),
                              "after": round(percent(town_sums(after, PEOPLE, weekend_hits(after)[case])), 1)} for case in WEEKEND_CASES},
        **{case: weekend_answer(town_sums(then, PEOPLE_2010, hits_then[case]), town_sums(now, PEOPLE, hits_now[case])) for case in WEEKEND_CASES},
    }


# --- 2. 4 年前といま ------------------------------------------------------------------------------------------


def by_trips(places: pd.DataFrame) -> dict[str, dict[str, object]]:
    """4 年前の本数ごとに：住む人・本数が減った人の割合・減った人のうち 1 本も来なくなった人の割合。"""
    few, many = TRIP_STEPS
    groups = {f"upTo{few:.0f}": places["before"] <= few, f"upTo{many:.0f}": places["before"].between(few, many, inclusive="right"), f"over{many:.0f}": places["before"] > many}
    decreased = places["after"] < places["before"] * DECREASED_SHARE
    answer = {}
    for name, group in groups.items():
        lost = town_sums(places[group & decreased], PEOPLE_2023, places["after"][group & decreased] <= 0)
        answer[name] = {
            "people": round(places.loc[group, PEOPLE_2023].sum()), "decreased": round(percent(town_sums(places[group], PEOPLE_2023, decreased[group])), 1),
            "decreasedPeople": round(lost["people"].sum()), "lostOfDecreased": round(percent(lost), 1), "lostRange": drawn_range(lost),
        }
    return answer


def since_2023(out: Path) -> dict[str, object]:
    before, publishers = past_rows()
    unclear = unclear_stops(pd.read_parquet(out / "national_lines.parquet"), timetable_companies(before, publishers))
    places = compared_places(read_cells([PEOPLE_2023], stations_now()[0]), before, pd.read_parquet(out / "stops_internal.parquet"), unclear)
    return {"feeds": int(before["feed"].nunique()), "towns": int(places["town"].nunique()), "people": round(places[PEOPLE_2023].sum()), "byTrips": by_trips(places)}


# --- 3. 本数の少ない場所と、1 路線だけの場所 -------------------------------------------------------------------------


def few_trips_now(out: Path) -> dict[str, float]:
    """来る路線の全部に時刻表がある、駅の遠い場所のうち、1 日 5 本以下の場所に住む人と、その中で 1 路線だけの場所に住む人の割合。"""
    cells, pairs = with_people(pd.read_parquet(out / "cells.parquet"), PEOPLE), pd.read_parquet(out / "cell_lines.parquet")
    each = pairs[pairs["weekday"].isna() | (pairs["weekday"] > 0)].groupby(["row", "col"])["weekday"]
    trips = pd.DataFrame({"trips": each.sum(), "timed": each.count() == each.size()}).reset_index()
    known = cells[cells["kind"] != "rail"].merge(trips[trips["timed"]], on=["row", "col"])
    few = known[known["trips"] <= TRIP_STEPS[0]]
    return {"people": round(few[PEOPLE].sum()), "inOneLine": round(100 * few.loc[few["kind"] == "one", PEOPLE].sum() / few[PEOPLE].sum(), 1)}


# --- 実行 ----------------------------------------------------------------------------------------------------


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", type=Path, default=OUT_DIR, help="build_transit.py の出力の場所（答えもここに置く）")
    args = parser.parse_args()
    snapshot = json.loads((args.out / "meta.json").read_text(encoding="utf-8"))["snapshot"]
    answer = {"snapshot": snapshot, "since2010": since_2010(args.out), "since2023": since_2023(args.out), "fewTrips": few_trips_now(args.out)}
    text = json.dumps(answer, ensure_ascii=False, indent=1)
    (args.out / "backtest.json").write_text(text + "\n", encoding="utf-8")
    print(text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

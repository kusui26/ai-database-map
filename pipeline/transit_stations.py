"""いま列車の来る駅と、列車の代わりのバスの乗り場（2026-12-27・PR-1 データ）。

駅の一覧（`station_dataset.csv`）には、廃止された駅も入っている（乗降客数の推移を残すため）。「駅の近く」とみるのは、いま列車の来る駅だけ：

1. 営業中の路線（駅データ.jp 2024 年 4 月・`line_stations.csv`）にあるか、乗降客数の最新の年に人の乗り降りがある駅と、そのあと開いた駅（opened）
2. そこから、`transit_rail_changes.csv` の駅を外す：そのあと廃止された駅（closed）と、取った日に 1 か月以上とまっている・とまる見込みの区間の駅（suspended）

とまっている区間には、たいてい代わりのバスが来る（`bus` が 1）。その駅を、代わりのバス 1 路線の乗り場とみる。本数は分からないので空にする。
時刻表を取り直したら、`transit_rail_changes.csv` も調べ直す（わけと、確かめた所と日を書いてある）。
"""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pandas as pd

from area_mesh import to_albers
from line_common import latest_presence
from transit_rules import LINE_STATIONS_CSV, RAIL_CHANGES_CSV, STATION_DATASET_CSV

CLOSED, SUSPENDED, OPENED = "closed", "suspended", "opened"


def all_stations() -> pd.DataFrame:
    """駅の一覧の全部（廃止された駅もふくむ）：grp・station_name・operators・lon・lat・x・y。"""
    stations = pd.read_csv(STATION_DATASET_CSV, usecols=["grp", "station_name", "operators", "lon", "lat"])
    x, y = to_albers(stations["lon"].to_numpy(), stations["lat"].to_numpy())
    return stations.assign(x=x, y=y)


def read_changes(path: Path) -> pd.DataFrame:
    """`transit_rail_changes.csv` を、駅ごとに 1 行にする（`stations` は「・」で並べて書く）。"""
    table = pd.read_csv(path, dtype={"bus": int}).fillna("")
    wrong = table[~table["status"].isin([CLOSED, SUSPENDED, OPENED]) | ~table["bus"].isin([0, 1]) | (table["basis"] == "") | (table["checked_on"] == "")]
    if len(wrong):
        raise ValueError(f"{path.name}: 書き方の合わない行: {wrong['line'].tolist()[:5]}")
    return table.assign(station_name=table["stations"].str.split("・")).explode("station_name", ignore_index=True)


def changed_stations(stations: pd.DataFrame, changes: pd.DataFrame) -> pd.DataFrame:
    """表の駅を、駅の一覧と名前と会社で結ぶ（駅の一覧の列に line・status・bus・checked_on を足す）。1 つに決まらない駅があれば止まる。"""
    each = stations.assign(operator=stations["operators"].str.split("・")).explode("operator")
    found = changes[["operator", "line", "status", "bus", "checked_on", "station_name"]].merge(each, on=["operator", "station_name"], how="left")
    lost = found[found["grp"].isna() | found.duplicated(["line", "station_name"], keep=False)]
    if len(lost):
        raise ValueError(f"駅の一覧と 1 つに結べない駅: {lost['station_name'].tolist()[:5]}")
    return found


def running(stations: pd.DataFrame, known: set[str], changed: pd.DataFrame) -> pd.DataFrame:
    """いま列車の来る駅。`known`＝営業中の路線にあるか、最新の年に乗り降りのある駅（grp）、`changed`＝そのあと変わった駅。"""
    opened = changed["status"] == OPENED
    kept = (known | set(changed.loc[opened, "grp"])) - set(changed.loc[~opened, "grp"])
    return stations[stations["grp"].isin(kept)].reset_index(drop=True)


def without_trains(now: pd.DataFrame) -> pd.DataFrame:
    """駅の一覧のうち、いま列車の来ない駅（廃止された駅と、長くとまっている区間の駅）：grp・station_name。`now` はいま列車の来る駅。"""
    stations = all_stations()
    return stations.loc[~stations["grp"].isin(now["grp"]), ["grp", "station_name"]].reset_index(drop=True)


def stations_now() -> tuple[pd.DataFrame, pd.DataFrame]:
    """いま列車の来る駅と、代わりのバスの乗り場（停留所 × 路線の表に足す形：x・y・name・operator・line・key・確かめた日・本数は空）。"""
    stations = all_stations()
    changed = changed_stations(stations, read_changes(RAIL_CHANGES_CSV))
    known = set(pd.read_csv(LINE_STATIONS_CSV, usecols=["grp"])["grp"]) | latest_presence()[1]
    buses = changed[changed["bus"] == 1]
    stops = pd.DataFrame({"x": buses["x"], "y": buses["y"], "name": buses["station_name"], "operator": buses["operator"], "line": buses["line"],
                          "key": buses["operator"] + "｜" + buses["line"], "checked_on": buses["checked_on"]}).assign(weekday=np.nan, saturday=np.nan, sunday=np.nan)
    return running(stations, known, changed), stops.reset_index(drop=True)

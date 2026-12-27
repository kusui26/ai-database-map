"""国土数値情報のバスのデータの読み方（2026-12-27・PR-1 データ）。

| 何を | いつの | 使い方 | 許諾 |
|---|---|---|---|
| バス停留所（P11） | 2022 年度 | 停留所ごとの会社名と路線名。時刻表の無い会社の路線は、ここから数える | CC BY 4.0 相当 |
| バス停留所（P11） | 2010 年度 | 2010 年に「1 路線だけ」だった場所を選ぶ（`backtest_transit.py` だけ） | 非商用（計算した結果は出典と加工者名を書けば使える） |
| バスルート（N07） | 2011 年度（中身は 2010 年 7 月ごろ） | 路線ごとの平日・土曜・日祝の本数（同上） | 同上 |

停留所の会社名と路線名は、1 つの停留所に 35 まで入っている（P11-22）。種別は 1 民間・2 公営・3 コミュニティ・4 デマンド・5 そのほか。
"""

from __future__ import annotations

import io
import json
import re
import zipfile
from collections.abc import Mapping
from pathlib import Path

import numpy as np
import pandas as pd

from area_mesh import ALBERS_PROJ, to_albers

#: P11-22 の路線名（`P11_003_01`〜`_35`）と種別（`P11_004_01`〜`_35`）の数。
MAX_LINES_2022 = 35
STOPS_2022 = 278_515
PREFECTURE_IN_NAME = re.compile(r"P11-22_(\d{2})_")
SEPARATOR = re.compile(r"[,，]")
#: 2010 年度の XML（1 停留所＝1 つの BusStop。路線は BusRouteInformation がいくつも）。
POINT_2010 = re.compile(r'<gml:Point gml:id="(n\d+)">\s*<gml:pos>([\d.]+) ([\d.]+)</gml:pos>')
STOP_2010 = re.compile(r"<ksj:BusStop gml:id=.*?</ksj:BusStop>", re.S)
POSITION_2010 = re.compile(r'position xlink:href="#(n\d+)"')
NAME_2010 = re.compile(r"<ksj:busStopName>(.*?)</ksj:busStopName>", re.S)
LINE_2010 = re.compile(
    r"<ksj:BusRouteInformation>\s*<ksj:busType>(\d+)</ksj:busType>\s*"
    r"(?:<ksj:busOperationCompany>(.*?)</ksj:busOperationCompany>)?\s*(?:<ksj:busLineName>(.*?)</ksj:busLineName>)?", re.S)
PREFECTURES = 47
#: N07 の本数の欄で、不明を表す値（999.9）の下限。
UNKNOWN_TRIPS = 999.0
#: N07 の座標（日本測地系 2000。zip に座標系のファイルが入っていない）。
N07_CRS = "EPSG:4612"
#: N07 のシェープファイルの列（平日・土曜・日祝の 1 日の本数）。
N07_COLUMNS: dict[str, str] = {
    "N07_001": "kind", "N07_002": "operator", "N07_003": "line", "N07_004": "weekday", "N07_005": "saturday", "N07_006": "holiday",
}


def with_xy(points: pd.DataFrame) -> pd.DataFrame:
    """経度緯度に、正積図法の座標（`x`・`y`、m）を足す。"""
    x, y = to_albers(points["lon"].to_numpy(dtype=float), points["lat"].to_numpy(dtype=float))
    return points.assign(x=x, y=y)


# --- バス停 2022 年度 -------------------------------------------------------------------------------


def _packed(values: Mapping[str, str | None], prefix: str) -> tuple[str, ...]:
    """`P11_003_01`〜`_35` の値。1 つの欄に、いくつもの路線がコンマでつながって入っていることもある。"""
    fields = (values.get(f"{prefix}_{i:02d}") or "" for i in range(1, MAX_LINES_2022 + 1))
    return tuple(part for field in fields for part in SEPARATOR.split(field) if part)


def _stops_of_prefecture(archive: zipfile.ZipFile, member: str) -> list[tuple[str, float, float, str, str, tuple[str, ...], tuple[str, ...]]]:
    """県の zip（zip の中の zip）の GeoJSON → 停留所。"""
    found = PREFECTURE_IN_NAME.search(member)
    if found is None:
        raise ValueError(f"県の番号が名前に無い: {member}")
    with zipfile.ZipFile(io.BytesIO(archive.read(member))) as inner:
        name = next(entry for entry in inner.namelist() if entry.lower().endswith(".geojson"))
        features = json.loads(inner.read(name).decode("utf-8"))["features"]
    rows = []
    for feature in features:
        values, (lon, lat) = feature["properties"], feature["geometry"]["coordinates"][:2]
        lines, kinds = _packed(values, "P11_003"), _packed(values, "P11_004")
        if len(lines) != len(kinds):
            raise ValueError(f"路線名と種別の数が合わない停留所: {values['P11_001']}（{member}）")
        rows.append((found.group(1), lon, lat, values["P11_001"] or "", values["P11_002"] or "", lines, kinds))
    return rows


def read_stops_2022(path: Path) -> pd.DataFrame:
    """2022 年度のバス停（全国）：pref・lon・lat・name・operator・lines（路線名の列）・kinds（種別の列）・x・y。"""
    with zipfile.ZipFile(path) as archive:
        members = sorted(name for name in archive.namelist() if name.lower().endswith(".zip"))
        if len(members) != PREFECTURES:
            raise ValueError(f"県の zip が {PREFECTURES} 個そろっていない（{len(members)} 個）: {path.name}")
        rows = [row for member in members for row in _stops_of_prefecture(archive, member)]
    stops = pd.DataFrame(rows, columns=["pref", "lon", "lat", "name", "operator", "lines", "kinds"])
    if len(stops) != STOPS_2022:
        raise ValueError(f"停留所が {STOPS_2022:,} でない（{len(stops):,}）: {path.name}")
    return with_xy(stops)


# --- バス停 2010 年度・バスルート 2011 年度 ----------------------------------------------------------------


def _stops_of_xml(text: str) -> list[tuple[float, float, str, str, str, str]]:
    """2010 年度の XML 1 つ → 停留所 × 路線（lon・lat・停留所名・種別・会社・路線名）。"""
    points = {name: (float(lon), float(lat)) for name, lat, lon in POINT_2010.findall(text)}
    rows = []
    for stop in STOP_2010.finditer(text):
        position = POSITION_2010.search(stop.group(0))
        if position is None or position.group(1) not in points:
            continue
        name = NAME_2010.search(stop.group(0))
        rows += [(*points[position.group(1)], name.group(1) if name else "", *line) for line in LINE_2010.findall(stop.group(0))]
    return rows


def read_stops_2010(folder: Path) -> pd.DataFrame:
    """2010 年度のバス停（全国・停留所 × 路線）：lon・lat・name・kind・operator・line・x・y。"""
    paths = sorted(folder.glob("P11-10_*_GML.zip"))
    if len(paths) != PREFECTURES:
        raise ValueError(f"県の zip が {PREFECTURES} 個そろっていない（{len(paths)} 個）: {folder}")
    rows: list[tuple[float, float, str, str, str, str]] = []
    for path in paths:
        with zipfile.ZipFile(path) as archive:
            names = [name for name in archive.namelist() if name.lower().endswith(".xml") and "META" not in name.upper()]
            for name in names:
                rows += _stops_of_xml(archive.read(name).decode("utf-8", "ignore"))
    return with_xy(pd.DataFrame(rows, columns=["lon", "lat", "name", "kind", "operator", "line"]))


def read_routes_2011(path: Path) -> pd.DataFrame:
    """2011 年度のバスルート（路線ごと）：kind・operator・line・weekday・saturday・holiday（1 日の本数。不明は空）・km（長さ）。"""
    import geopandas as gpd  # 読むのは答え合わせだけ（ほかの処理では要らない）

    with zipfile.ZipFile(path) as archive:
        shape = next(name for name in archive.namelist() if name.lower().endswith("-jgd.shp"))
    routes = gpd.read_file(f"zip://{path}!{shape}", encoding="cp932").rename(columns=N07_COLUMNS)
    km = routes.set_crs(N07_CRS, allow_override=True).to_crs(ALBERS_PROJ).length / 1000
    table = pd.DataFrame(routes[list(N07_COLUMNS.values())]).assign(km=km)
    counts = table[["weekday", "saturday", "holiday"]].astype(float)
    table[["weekday", "saturday", "holiday"]] = counts.where(counts < UNKNOWN_TRIPS, np.nan)
    return table

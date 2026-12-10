"""CSV の「最寄駅：名称」→ アプリの駅（grp）（2026-12-10・PR-1 データ・計画書 §3.7）。

CSV の駅名は、同じ名前の駅を括弧で分けている（「大宮(埼玉)」「三ノ宮(JR)」「住吉(JR・六甲ライナー)」）。括弧が駅名の一部の
こともある（「西鉄福岡(天神)」）。アプリの駅名にも括弧の副名がある（「中町（西町北）」）。だから：

1. 名前をそろえる：NFKC・字の揺れ（祗 → 祇）・「6丁目」→「六丁目」
2. 候補を引く：そのままの名前 → 括弧を外した名前（読み替えの表をかける）→ 末尾の「駅」を外した名前。アプリの駅は、そのままの
   名前と、括弧の副名を外した名前の両方で引ける
3. 候補が複数なら：括弧の手がかり（都道府県 → 市区町村 → 会社）→ 取引の都道府県 → 取引の市区町村 → そのままの名前が同じ駅
   （副名を外して当たった駅より先）→ 市区町村の中心に近い駅
4. 守り：結んだ駅が取引の市区町村の中心から 30km より遠ければ結ばない

結果は（名前・都道府県・市区町村コード）の組ごとに 1 つ。決まりは `condo_rules.py`。
"""

from __future__ import annotations

import math
import re
import unicodedata
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

import pandas as pd

from condo_rules import ALIASES, CHAR_VARIANTS, FAR_GUARD_KM, MUNICIPAL_HINTS, OPERATOR_HINTS

KANJI_DIGITS = "〇一二三四五六七八九"
#: 末尾の括弧（「大宮(埼玉)」の「(埼玉)」）。NFKC のあとなので半角の括弧。
TRAILING_PARENTHESES = re.compile(r"^(.+?)\((.+)\)$")
CHOME_DIGITS = re.compile(r"(\d+)丁目")
EARTH_RADIUS_KM = 6371.0088


def kanji_number(value: int) -> str:
    """1〜99 を漢数字に（10 → 十・11 → 十一・20 → 二十）。駅名の丁目の数だけに使う。"""
    if not 1 <= value <= 99:
        raise ValueError(f"丁目の数が 1〜99 ではない: {value}")
    tens, ones = divmod(value, 10)
    tens_text = "" if tens == 0 else ("十" if tens == 1 else f"{KANJI_DIGITS[tens]}十")
    return tens_text + (KANJI_DIGITS[ones] if ones else "")


def normalize(name: str) -> str:
    """駅名をそろえる：NFKC（全角の括弧・英数字を半角へ）・字の揺れ・丁目の数を漢数字へ・前後の空白を外す。"""
    text = unicodedata.normalize("NFKC", name).strip()
    for before, after in CHAR_VARIANTS.items():
        text = text.replace(before, after)
    return CHOME_DIGITS.sub(lambda match: f"{kanji_number(int(match.group(1)))}丁目", text)


def split_hint(name: str) -> tuple[str, str]:
    """「大宮(埼玉)」→（「大宮」,「埼玉」）。括弧が無ければ（名前, 空）。"""
    match = TRAILING_PARENTHESES.match(name)
    return (match.group(1), match.group(2)) if match else (name, "")


def distance_km(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    """大円距離（km）。"""
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    half = math.sin((phi2 - phi1) / 2) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 2 * EARTH_RADIUS_KM * math.asin(math.sqrt(half))


@dataclass(frozen=True)
class Station:
    grp: str
    prefecture: str
    operators: str
    municipality_code: str
    municipality_name: str
    lon: float
    lat: float


@dataclass(frozen=True)
class Match:
    """結びつけの結果。`grp` が None なら結ばない（`method` が理由）。"""

    grp: str | None
    method: str


#: 結ばない理由（`Match.method`）。
NO_STATION = "no-station"
UNKNOWN_NAME = "unknown-name"
AMBIGUOUS = "ambiguous"
FAR = "far"
UNMATCHED_METHODS: tuple[str, ...] = (NO_STATION, UNKNOWN_NAME, AMBIGUOUS, FAR)


class StationIndex:
    """アプリの駅を名前で引く。そのままの名前（`by_full`）と、括弧の副名を外した名前（`by_base`・「中町（西町北）」→「中町」）の
    両方で引け、候補を 1 つにしぼれないときは、そのままの名前が同じ駅を先に選ぶ（「諫早」は JR の諫早を、島原鉄道の
    「諫早（雲仙・島原口）」より先に）。市区町村の中心も持つ。"""

    def __init__(self, stations: list[tuple[Station, str]], centers: dict[str, tuple[float, float]]) -> None:
        """`stations`＝駅と、アプリの駅名（`station_dataset.csv` の `station_name`）。`centers`＝市区町村コード → 中心（経度, 緯度）。"""
        self.by_full: dict[str, list[Station]] = {}
        self.by_base: dict[str, list[Station]] = {}
        for station, app_name in stations:
            full = normalize(app_name)
            base, _ = split_hint(full)
            self.by_full.setdefault(full, []).append(station)
            if base != full:
                self.by_base.setdefault(base, []).append(station)
        self.centers = centers

    @classmethod
    def load(cls, dataset: Path, municipality: Path, towns: Path) -> StationIndex:
        """`station_dataset.csv`（駅）・`station_municipality.csv`（駅の市区町村）・`towns.csv`（市区町村の中心）から作る。"""
        frame = pd.read_csv(dataset, usecols=["grp", "station_name", "prefecture", "operators", "lon", "lat"])
        munis = pd.read_csv(municipality, dtype={"municipality_code": str})
        frame = frame.merge(munis, on="grp", how="left").fillna({"municipality_code": "", "municipality": "", "operators": ""})
        town_frame = pd.read_csv(towns, usecols=["muni_code", "lon", "lat"], dtype={"muni_code": str})
        centers = {code: (float(row.lon), float(row.lat)) for code, row in town_frame.groupby("muni_code")[["lon", "lat"]].mean().iterrows()}
        stations = [
            (Station(row.grp, row.prefecture, row.operators, row.municipality_code, row.municipality, float(row.lon), float(row.lat)), row.station_name)
            for row in frame.itertuples(index=False)
        ]
        return cls(stations, centers)

    def candidates(self, key: str) -> list[Station]:
        """名前 `key` で引ける駅（そのままの名前が同じ駅が先・重なりなし）。"""
        full = self.by_full.get(key, [])
        return full + [station for station in self.by_base.get(key, []) if station not in full]

    def is_full_name(self, station: Station, key: str) -> bool:
        """駅のそのままの名前（副名を含めて）が `key` と同じか。"""
        return station in self.by_full.get(key, [])


def lookup(name: str, index: StationIndex) -> tuple[list[Station], str, str]:
    """そろえた CSV の駅名 → （候補・括弧の手がかり・引いた名前）。そのまま → 括弧を外す（読み替え）→ 末尾の「駅」を外す、の順。"""
    found = index.candidates(name)
    if found:
        return found, "", name
    base, hint = split_hint(name)
    base = ALIASES.get(base, base)
    found = index.candidates(base)
    if not found and base.endswith("駅"):
        base = base[:-1]
        found = index.candidates(base)
    return found, hint, base


def hint_matches(token: str, station: Station) -> bool:
    """手がかり 1 つが駅に当たるか：都道府県の頭 → 市区町村の頭 → 市営 → 会社（略称の表・そのままの文字）。"""
    if station.prefecture.startswith(token) or station.municipality_name.startswith(token):
        return True
    if token in MUNICIPAL_HINTS:
        return any(operator.endswith("市") for operator in station.operators.split("・"))
    return OPERATOR_HINTS.get(token, token) in station.operators


def narrow_by_hint(candidates: list[Station], hint: str) -> list[Station]:
    """手がかり（「JR・六甲ライナー」は 2 つ）のどれかに当たる候補。当たらなければ候補をそのまま返す（手がかりを使わない）。"""
    tokens = [token for token in hint.split("・") if token]
    narrowed = [station for station in candidates if any(hint_matches(token, station) for token in tokens)]
    return narrowed or candidates


def nearest(candidates: list[Station], center: tuple[float, float]) -> Station:
    return min(candidates, key=lambda station: distance_km(station.lon, station.lat, *center))


def narrow(
    candidates: list[Station], hint: str, prefecture: str, municipality_code: str, full_name: Callable[[Station], bool]
) -> tuple[list[Station], str]:
    """候補を 1 つにしぼる段（手がかり → 都道府県 → 市区町村 → そのままの名前が同じ駅）。どの段で決まったかも返す。"""
    if len(candidates) == 1:
        return candidates, "unique"
    steps = (
        ("hint", lambda pool: narrow_by_hint(pool, hint) if hint else pool),
        ("prefecture", lambda pool: [station for station in pool if station.prefecture == prefecture] or pool),
        ("municipality", lambda pool: [station for station in pool if station.municipality_code == municipality_code] or pool),
        ("full-name", lambda pool: [station for station in pool if full_name(station)] or pool),
    )
    pool = candidates
    for method, step in steps:
        pool = step(pool)
        if len(pool) == 1:
            return pool, method
    return pool, AMBIGUOUS


def resolve(raw_name: str, prefecture: str, municipality_code: str, index: StationIndex) -> Match:
    """CSV の 1 組（名前・都道府県・市区町村コード）→ 駅。"""
    name = normalize(raw_name)
    if not name:
        return Match(None, NO_STATION)
    found, hint, key = lookup(name, index)
    if not found:
        return Match(None, UNKNOWN_NAME)
    pool, method = narrow(found, hint, prefecture, municipality_code, lambda station: index.is_full_name(station, key))
    center = index.centers.get(municipality_code)
    if method == AMBIGUOUS:
        if center is None:
            return Match(None, AMBIGUOUS)
        pool, method = [nearest(pool, center)], "nearest"
    station = pool[0]
    if center is not None and distance_km(station.lon, station.lat, *center) > FAR_GUARD_KM:
        return Match(None, FAR)
    return Match(station.grp, method)


def match_table(keys: pd.DataFrame, index: StationIndex) -> pd.DataFrame:
    """（station_name・prefecture・municipality_code）の組ごとの結びつけ。列 `grp`・`method` を足して返す。"""
    unique = keys[["station_name", "prefecture", "municipality_code"]].drop_duplicates().reset_index(drop=True)
    matches = [resolve(*row, index) for row in unique.itertuples(index=False, name=None)]
    return unique.assign(grp=[match.grp for match in matches], method=[match.method for match in matches])

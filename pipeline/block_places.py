"""町の場所の決め方（2026-12-23・261222 PR-1・計画書 付録 E の終わり）。

値の年にだけある番号の町は、境界が無いので、場所を別の手がかりから決める。確かなものから順に当て、最初に見つかったものを使う：

1. 面の年の、同じ名前の区
2. 位置参照情報（国土交通省）の、同じ名前の町丁目の点（「町」の有無だけ違うものも）
3. 位置参照情報（街区レベル）の、同じ名前の点（小字まで書いてある。新しい住宅地の字・番号を付け直した市の字）
4. 同じ番号の丁目
5. 町名が同じで、面の年にだけある区（広い大字の代表の点は、集落から離れていることがあるので、6 より先）
6. 位置参照情報の、町名だけ・丁目を除いた名前の点
7. 丁目を除いた町名が同じ、面の年の区
8. 名前の似た、人の減った町

2 と 3 で決まった丁目・字は、場所が**はっきりしている**（`located`）。4 から後ろは町名までの手がかりで、同じ町名の町がいくつも同じ点になる。

できて間もない町は、これより先に、人が調べた表で面の年の区へ直接つなぐ（`block_renamed.py`）。
"""

from __future__ import annotations

import io
import zipfile
from collections.abc import Callable
from pathlib import Path
from typing import NamedTuple

import numpy as np
import pandas as pd

from block_match import Sides
from block_names import normalize, place_key, shared_length, without_cho, without_chome
from block_rules import CACHE_DIR, SIMILAR_NAME_CHARS, SIMILAR_NAME_LOSS, STREET_POINTS_DIR, TOWN_POINTS_CSV
from block_tables import MUNICIPALITY_DIGITS, match_areas, read_blocks, with_keys

#: 場所の手がかり（町の表の `how`・一覧に出す言葉）。
BY_SAME_NAME = "面の年の同じ名前"
BY_POINT = "位置参照情報の同じ名前"
BY_STREET = "位置参照情報（街区）の同じ名前"
BY_CHOME = "同じ番号の丁目"
BY_VANISHED = "同じ町名の、消えた区"
BY_TOWN_POINT = "位置参照情報の町名"
BY_TOWN = "面の年の同じ町名"
BY_SIMILAR = "名前の似た、人の減った町"

#: 重みつきの中心を取るとき、人のいない区にも足す重み（人のいない区だけの町でも中心が決まる）。
EMPTY_WEIGHT = 0.1
#: 名前の似た町の中心を取るときの、消えた区の重み（人の減った所に、新しい町がある）。
VANISHED_WEIGHT = 10.0
CENTER = ["lon", "lat"]
#: 街区レベルの CSV（zip に 1 つ）の文字の符号と、読む列。
STREET_ENCODING = "cp932"
STREET_COLUMNS = {"大字・丁目名": "town", "小字・通称名": "aza", "経度": "lon", "緯度": "lat"}
STREET_CACHE = CACHE_DIR / "street_points.parquet"
#: 街区レベルの点の無い市区町村の印（`<市区町村>.none`）。
ABSENT_SUFFIX = ".none"


class Points(NamedTuple):
    """位置参照情報の点（鍵「範囲｜町」→ lon・lat）。"""

    towns: pd.DataFrame  # 町丁目の代表の点
    streets: pd.DataFrame  # 街区と地番の点から作った、丁目・字の点（町丁目の点の無い町に使う）


# --- 点 ---------------------------------------------------------------------------


def town_points() -> pd.DataFrame:
    """位置参照情報の町（鍵「範囲｜町」→ lon・lat）。"""
    if not TOWN_POINTS_CSV.exists():
        raise SystemExit(f"{TOWN_POINTS_CSV.name} がありません（fetch_towns.py → build_towns.ts を先に実行してください）")
    towns = pd.read_csv(TOWN_POINTS_CSV, usecols=["muni_code", "name", "lon", "lat"], dtype={"muni_code": str, "name": str})
    return points_table(match_areas(towns["muni_code"]), towns["name"], towns[CENTER])


def points_table(areas: pd.Series, names: pd.Series, places: pd.DataFrame) -> pd.DataFrame:
    """範囲・町名・点 → 鍵ごとの点（同じ鍵が 2 つあれば先のもの）。"""
    table = places.assign(key=areas + "|" + names.map(normalize).map(place_key))
    return table.drop_duplicates("key").set_index("key")[CENTER].astype(float)


def read_street_zip(source: Path | io.BytesIO) -> pd.DataFrame:
    """街区レベルの zip 1 つ → 町と字ごとの点（town・aza・lon・lat・points。点は街区と地番の点の中央）。"""
    with zipfile.ZipFile(source) as archive:
        name = next(name for name in archive.namelist() if name.lower().endswith(".csv"))
        rows = pd.read_csv(io.BytesIO(archive.read(name)), encoding=STREET_ENCODING, encoding_errors="replace", usecols=list(STREET_COLUMNS), dtype=str, keep_default_na=False)
    rows = rows.rename(columns=STREET_COLUMNS).astype({"lon": float, "lat": float})
    return rows.groupby(["town", "aza"], as_index=False).agg(lon=("lon", "median"), lat=("lat", "median"), points=("lon", "size"))


def unlocated_municipalities(faces: pd.DataFrame, counts: pd.DataFrame, towns: pd.DataFrame) -> set[str]:
    """値の年にだけある名前で、町丁目の点も無い町のある市区町村（街区レベルの点が要る所）。"""
    keys = [side["area"] + "|" + side["name"].map(place_key) for side in (faces, counts)]
    known = keys[1].isin(set(keys[0])) | keys[1].isin(towns.index) | (counts["name"] == "")
    return set(counts["code"][~known].str[:MUNICIPALITY_DIGITS])


def _all_street_points() -> pd.DataFrame:
    """取得済みの市区町村の全部（municipality・town・aza・lon・lat・points）。読んだ控えが zip より新しければ、控えを読む。"""
    paths = sorted(STREET_POINTS_DIR.glob("*.zip"))
    if STREET_CACHE.exists() and STREET_CACHE.stat().st_mtime >= max(path.stat().st_mtime for path in paths):
        return pd.read_parquet(STREET_CACHE)
    table = pd.concat([read_street_zip(path).assign(municipality=path.stem) for path in paths], ignore_index=True)
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    table.to_parquet(STREET_CACHE, index=False)
    return table


def street_points(municipalities: set[str]) -> pd.DataFrame:
    """街区レベルの、丁目・字の点（鍵「範囲｜町と字」→ lon・lat）。要る市区町村が 1 つでも取れていなければ止める。"""
    have = {path.stem for path in STREET_POINTS_DIR.glob("*") if path.suffix in (".zip", ABSENT_SUFFIX)}
    if municipalities - have:
        raise SystemExit(f"位置参照情報（街区）が {len(municipalities - have)} 市区町村ぶん足りない。先に python3 pipeline/fetch_census_blocks.py を実行してください")
    if not municipalities:
        return no_points()
    table = _all_street_points()
    table = table[table["municipality"].isin(municipalities)].sort_values("points", ascending=False, kind="stable")
    keys = match_areas(table["municipality"]) + "|" + (table["town"].map(normalize) + table["aza"].map(normalize)).map(place_key)
    return table.assign(key=keys).drop_duplicates("key").set_index("key")[CENTER]


def no_points() -> pd.DataFrame:
    """空の点の表。"""
    return pd.DataFrame({column: pd.Series(dtype=float) for column in CENTER})


def read_points(face_year: int, value_year: int) -> Points:
    """面の年から値の年へつなぐときの、町の点。"""
    towns = town_points()
    faces, counts = (with_keys(read_blocks(year)) for year in (face_year, value_year))
    return Points(towns, street_points(unlocated_municipalities(faces, counts, towns)))


def weighted_centers(blocks: pd.DataFrame, keys: pd.Series, weight: pd.Series | None = None) -> pd.DataFrame:
    """鍵ごとの、人の重みつきの中心（面の無い区は数えない）。"""
    by = blocks["people"] + EMPTY_WEIGHT if weight is None else weight
    sums = pd.DataFrame({"lon": blocks["lon"] * by, "lat": blocks["lat"] * by, "weight": by})[blocks["lon"].notna()]
    sums = sums.groupby(keys).sum()
    return sums[CENTER].div(sums["weight"], axis=0)


# --- 手がかりごとの探し方 ------------------------------------------------------------------


Source = Callable[[pd.DataFrame], pd.DataFrame]


def _look_up(table: pd.DataFrame, keys: pd.Series) -> pd.DataFrame:
    """鍵 → 点（無ければ NaN）。行の番号は町の表のまま。"""
    return table.reindex(keys).set_axis(keys.index)


def _by_key(table: pd.DataFrame, key_of: Callable[[str, str], str]) -> Source:
    """町名（town）と名前（name）から鍵を作り、点の表を引く。"""
    def source(towns: pd.DataFrame) -> pd.DataFrame:
        parts = [key_of(town, name) for town, name in zip(towns["town"], towns["name"], strict=True)]
        return _look_up(table, towns["area"] + "|" + pd.Series(parts, index=towns.index, dtype=object))
    return source


def _bare(name: str) -> str:
    """丁目と、末尾の「町」を外した名前。"""
    return without_chome(place_key(name)).removesuffix("町")


def _without_suffix(points: pd.DataFrame) -> pd.DataFrame:
    """末尾の「町」を外した鍵の点の表。"""
    table = points.set_axis([key.removesuffix("町") for key in points.index])
    return table[~table.index.duplicated()]


def _without_cho(points: pd.DataFrame) -> pd.DataFrame:
    """丁目の前の「町」を外した鍵の点の表。"""
    table = points.set_axis([without_cho(key) for key in points.index])
    return table[~table.index.duplicated()]


def _by_town(faces: pd.DataFrame) -> Source:
    """丁目を除いた町名が同じ、面の年の区の中心（町名そのものか、町名＋字から丁目を除いたもの）。"""
    keys = [faces["area"] + "|" + faces[column].map(place_key).map(without_chome) for column in ("name", "town")]
    centers = weighted_centers(pd.concat([faces, faces], ignore_index=True), pd.concat(keys, ignore_index=True))
    return _by_key(centers, lambda town, name: without_chome(place_key(name)))


# --- 名前の似た町 ------------------------------------------------------------------------


def _similar_town(name: str, lost: pd.Series, known: pd.Index) -> str | None:
    """名前の似た、人の減った町：重なる文字がいちばん長い町（同じ長さなら、人のより減った町）。無ければ、町名の全部が頭にある町。"""
    best = max(((shared_length(name, town), loss, town) for town, loss in lost.items()), default=(0, 0.0, ""))
    if best[0] >= SIMILAR_NAME_CHARS:
        return best[2]
    heads = [(len(without_chome(town)), town) for town in known if without_chome(town) and name.startswith(without_chome(town))]
    return max(heads)[1] if heads else None


def _by_similar_name(sides: Sides) -> Source:
    """名前の似た、人の減った町の中心（消えた区を重く見る）。"""
    def source(towns: pd.DataFrame) -> pd.DataFrame:
        faces, counts = (side[side["area"].isin(towns["area"])] for side in sides)
        faces = faces[faces["lon"].notna()]
        before = faces.groupby(["area", "town"])["people"].sum()
        loss = before - counts.groupby(["area", "town"])["people"].sum().reindex(before.index).fillna(0.0)
        weight = faces["people"] * np.where(faces["group"].isna(), VANISHED_WEIGHT, 1.0) + EMPTY_WEIGHT
        centers = weighted_centers(faces, faces["area"] + "|" + faces["town"], weight)
        found = [_similar_town(without_chome(name), _inside(loss[loss >= SIMILAR_NAME_LOSS], area), _inside(before, area).index)
                 for area, name in zip(towns["area"], towns["name"], strict=True)]
        keys = pd.Series([None if town is None else f"{area}|{town}" for area, town in zip(towns["area"], found, strict=True)],
                         index=towns.index, dtype=object)
        return _look_up(centers, keys)
    return source


def _inside(values: pd.Series, area: str) -> pd.Series:
    """範囲 1 つの中の、町 → 値。"""
    return values[values.index.get_level_values("area") == area].droplevel("area")


# --- まとめ ---------------------------------------------------------------------------


def _sources(sides: Sides, points: Points) -> list[tuple[str, Source]]:
    """手がかりの並び（確かなものから）。"""
    towns, streets = points
    faces = sides.faces
    vanished = faces[faces["group"].isna()]
    names = faces["area"] + "|" + faces["name"].map(place_key)
    chome = weighted_centers(faces, faces["town_key"])
    return [
        (BY_SAME_NAME, _by_key(weighted_centers(faces, names), lambda town, name: place_key(name))),
        (BY_POINT, _by_key(towns, lambda town, name: place_key(name))),
        (BY_POINT, _by_key(_without_cho(towns), lambda town, name: without_cho(place_key(name)))),
        (BY_STREET, _by_key(streets, lambda town, name: place_key(name))),
        (BY_CHOME, lambda towns: _look_up(chome, towns["town_key"])),
        (BY_VANISHED, _by_key(weighted_centers(vanished, vanished["area"] + "|" + vanished["town"].map(place_key)),
                              lambda town, name: place_key(town))),
        (BY_TOWN_POINT, _by_key(_without_suffix(towns), lambda town, name: place_key(town).removesuffix("町"))),
        (BY_TOWN_POINT, _by_key(_without_suffix(towns), lambda town, name: _bare(name))),
        (BY_TOWN, _by_town(faces)),
        (BY_SIMILAR, _by_similar_name(sides)),
    ]


def _is_small(towns: pd.DataFrame) -> pd.Series:
    """丁目か、町名の下の字（点 1 つで場所が決まる大きさ。大字だけの町は、代表の点が集落から離れていることがある）。"""
    return (towns["name"].map(without_chome) != towns["name"]) | (towns["name"].str.len() > towns["town"].str.len())


def locate(towns: pd.DataFrame, sides: Sides, points: Points) -> pd.DataFrame:
    """町の表（area・name・town・town_key）に、場所（lon・lat）・手がかり（how）・場所がはっきりしているか（located）を足す。

    見つからなければ、場所は NaN。
    """
    found = pd.DataFrame({"lon": np.nan, "lat": np.nan, "how": None}, index=towns.index)
    for how, source in _sources(sides, points):
        missing = found.index[found["lon"].isna()]
        if len(missing) == 0:
            break
        place = source(towns.loc[missing])
        hit = place.index[place["lon"].notna()]
        found.loc[hit, CENTER] = place.loc[hit, CENTER]
        found.loc[hit, "how"] = how
    located = found["how"].isin([BY_POINT, BY_STREET]) & _is_small(towns)
    return towns.assign(**{column: found[column] for column in found.columns}, located=located)

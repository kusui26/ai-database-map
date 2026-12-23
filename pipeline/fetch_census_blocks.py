"""区（基本単位区）の人口と境界を e-Stat から、新しい町の場所を国土交通省から取る（2026-12-23・261222 PR-1・計画書 §2.2・§2.3）。

| 何を | どこから | 数・大きさ |
|---|---|---|
| tables：区の人口（小地域集計 第 1 表・2015・2020・2025 年） | e-Stat のファイル（番号は API の getDataCatalog で引く） | CSV 68・47・47 |
| faces：2020 年の区の境界 | 統計 GIS（市区町村ごと） | zip 1,896・約 660MB |
| towns：2015 年の町丁・字の境界（答え合わせだけに使う） | 統計 GIS（都道府県ごと） | zip 47・約 300MB |
| points：街区と地番の点（位置参照情報・街区レベル・2025 年度版。町丁目の点の無い新しい町のある市区町村だけ） | 国土交通省 位置参照情報ダウンロードサービス | zip 約 420・約 50MB |

    python3 pipeline/fetch_census_blocks.py                # 未取得のものだけ取る（はじめは約 1 時間半・途中で止めても続きから）
    python3 pipeline/fetch_census_blocks.py --list         # 取らずに、取る数と取得済みの数だけ見る
    python3 pipeline/fetch_census_blocks.py --only tables  # tables・faces・towns・points のどれかだけ
    python3 pipeline/fetch_census_blocks.py --check        # 取得済みのものも全部読み直して確かめる（約 1 分）

保存先は `data/census_blocks_raw/`（gitignore）。取ったその場で中身を確かめ、崩れていたら保存しない：

- tables：見出し・値の形・市区町村の合計の行 ＝ 区の和（`block_tables.read_block_csv`）
- faces：**2020 年の人口の表の区が全部あり、区ごとの人口が 1 人単位で同じ**
- towns：都道府県の人口の和が、2015 年の人口の表と同じ
- points：町と字の名前と座標の列があり、座標が日本の中。都市計画区域の無い市区町村には無いので、404 なら「無い」と覚えておく（`.none`）

境界とファイルの取得に appId は要らない。getDataCatalog だけが要る（appId と URL は出さない・`estat_api.py`）。
利用規約は政府標準利用規約（第 2.0 版・CC BY 4.0 互換）。出典は「総務省 国勢調査 小地域集計・境界データ（e-Stat）」。
points は位置参照情報利用約款（`fetch_towns.py` と同じ。出典は「位置参照情報 国土交通省」）。
"""

from __future__ import annotations

import argparse
import re
import sys
import tempfile
import time
import zipfile
import zlib
from collections.abc import Callable, Iterable, Mapping
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path

import pandas as pd
import pyogrio
import requests
from pyogrio.errors import DataLayerError, DataSourceError

sys.path.insert(0, str(Path(__file__).resolve().parent))
import estat_api  # noqa: E402  （appId を足して呼び、失敗の理由に URL・appId を出さない）
from age_rules import GIS_DOWNLOAD_URL  # noqa: E402
from block_places import ABSENT_SUFFIX, read_street_zip, town_points, unlocated_municipalities  # noqa: E402
from block_rules import (  # noqa: E402
    BACKTEST_YEAR,
    BLOCK_TABLES,
    BOUNDARY_PARAMS,
    CATALOG_ENDPOINT,
    FACE_MUNICIPALITIES,
    FACE_YEAR,
    FACES_DIR,
    FACES_SURVEY_ID,
    IMPUTED_WORD,
    PREFECTURES,
    RAW_DIR,
    ROOT,
    STATS_CODE,
    STREET_POINTS_DIR,
    STREET_POINTS_URL,
    STREET_POINTS_VERSION,
    TABLE_WORD,
    TABLES_DIR,
    TARGET_YEAR,
    TOWN_FACES_DIR,
    TOWN_FACES_SURVEY_ID,
)
from block_tables import MUNICIPALITY_DIGITS, BlockTableError, read_block_csv, read_blocks, with_keys  # noqa: E402

TIMEOUT_S = 300
RETRIES = 4
#: 再試行の間隔（試行の回数 × この秒数）と、1 つ取るごとの間隔。配信に負担をかけない。
RETRY_WAIT_S = 5.0
REQUEST_INTERVAL_S = 0.5
#: 境界を並べて取る数。
PARALLEL = 2
PROGRESS_EVERY = 100
CATALOG_LIMIT = 100
#: データセットの名前の都道府県（`_01：北海道_`・`_01北海道_`）。
PREFECTURE_IN_NAME = re.compile(r"_(\d{2})[：:]?[^\d_]+_")
FILE_ID_IN_URL = re.compile(r"statInfId=(\d+)")
CSV_FORMAT = "CSV"
#: 日本の経度と緯度の範囲（座標の読み違いを見つける）。
JAPAN_LON, JAPAN_LAT = (122.0, 154.5), (20.0, 46.0)


class FetchError(RuntimeError):
    """取ったものの中身が決まりと違う。"""


@dataclass(frozen=True)
class Item:
    """取るもの 1 つ：置き場所・取り方・確かめ方。`optional` は、配っていないこと（404）がある。"""

    path: Path
    url: str
    params: Mapping[str, str]
    check: Callable[[bytes], None]
    optional: bool = False

    @property
    def absent(self) -> Path:
        """配っていないと分かった印（空のファイル）。"""
        return self.path.with_suffix(ABSENT_SUFFIX)

    @property
    def settled(self) -> bool:
        """取得済みか、配っていないと分かっている。"""
        return self.path.exists() or (self.optional and self.absent.exists())


# --- 区の人口の表 -----------------------------------------------------------------------


def _as_list(value: object) -> list[dict[str, object]]:
    """e-Stat の JSON は、1 つだけのときに配列にならない。"""
    return value if isinstance(value, list) else [value]  # type: ignore[list-item]


def catalog(year: int) -> list[dict[str, object]]:
    """その年の、区の人口の表のあるデータセットの一覧（100 件ずつ）。"""
    found: list[dict[str, object]] = []
    start: str | None = "1"
    while start:
        params = {"statsCode": STATS_CODE, "surveyYears": str(year), "searchWord": TABLE_WORD, "limit": CATALOG_LIMIT, "startPosition": start}
        payload = estat_api.get_json(CATALOG_ENDPOINT, params, context=f"データカタログ {year} 年", root="GET_DATA_CATALOG", timeout_s=TIMEOUT_S)
        page = payload["GET_DATA_CATALOG"]["DATA_CATALOG_LIST_INF"]  # type: ignore[index]
        found += _as_list(page.get("DATA_CATALOG_INF", []))
        start = (page.get("RESULT_INF") or {}).get("NEXT_KEY")
    return found


def table_items(year: int) -> list[Item]:
    """その年の CSV の一覧。不詳補完値のデータセット（2025 年・同じ名前の表がある）は使わない。"""
    items = []
    for dataset in catalog(year):
        name = str(dataset["DATASET"]["TITLE"]["NAME"])  # type: ignore[index]
        prefecture = PREFECTURE_IN_NAME.search(name)
        if IMPUTED_WORD in name or prefecture is None:
            continue
        for resource in _as_list(dataset["RESOURCES"]["RESOURCE"]):  # type: ignore[index]
            if TABLE_WORD in str(resource["TITLE"].get("TABLE_NAME", "")) and resource["FORMAT"] == CSV_FORMAT:  # type: ignore[attr-defined]
                items.append(_table_item(year, prefecture.group(1), str(resource["URL"])))
    if len(items) != BLOCK_TABLES[year].files:
        raise FetchError(f"{year} 年：区の人口の表が {len(items)} 個（{BLOCK_TABLES[year].files} 個のはず）")
    return sorted(items, key=lambda item: item.path)


def _table_item(year: int, prefecture: str, url: str) -> Item:
    file_id = FILE_ID_IN_URL.search(url)
    if file_id is None:
        raise FetchError(f"{year} 年 {prefecture}：ファイルの番号が読めない")
    path = TABLES_DIR / str(year) / f"{prefecture}_{file_id.group(1)}.csv"

    def check(payload: bytes) -> None:
        blocks = read_block_csv(payload, BLOCK_TABLES[year], path.name)
        if not blocks["code"].str.startswith(prefecture).all():
            raise FetchError(f"{path.name}：ほかの都道府県の区がある")

    return Item(path, url, {}, check)


# --- 境界 --------------------------------------------------------------------------


def boundary_people(payload: bytes, columns: tuple[str, ...]) -> pd.DataFrame:
    """境界の zip の属性（`columns` と人口 `JINKO`）。シェープファイルが 1 つだけ入っていること。"""
    try:
        with zipfile.ZipFile(BytesIO(payload)) as archive:
            shapes = [name for name in archive.namelist() if name.lower().endswith(".shp")]
        if len(shapes) != 1:
            raise FetchError(f"シェープファイルが {len(shapes)} 個")
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "boundary.zip"
            path.write_bytes(payload)
            table = pyogrio.read_dataframe(f"zip://{path}", columns=[*columns, "JINKO"], read_geometry=False)
    except (zipfile.BadZipFile, zlib.error, DataSourceError, DataLayerError) as error:
        raise FetchError(f"境界の zip として読めない（{type(error).__name__}）") from error
    return table.assign(people=pd.to_numeric(table["JINKO"], errors="coerce").fillna(0).astype("int64"))


def faces_check(municipality: str, table: pd.Series) -> Callable[[bytes], None]:
    """2020 年の人口の表（区の番号 → 人数）の区が全部あり、区ごとの人口が同じ（表に無い番号の面は、0 人のものだけ）。"""
    def check(payload: bytes) -> None:
        faces = boundary_people(payload, ("K_AREA",))
        people = faces.groupby(municipality + faces["K_AREA"].astype(str).str.strip())["people"].sum()
        both = pd.concat([people, table], axis=1, keys=["faces", "table"])
        missing, wrong = int(both["faces"].isna().sum()), int((both["faces"].fillna(0) != both["table"].fillna(0)).sum())
        if missing > 0 or wrong > 0:
            raise FetchError(f"{municipality}：区ごとの人口が表と違う（境界に無い区 {missing}・人数の違う区 {wrong}）")
    return check


def face_items() -> list[Item]:
    """2020 年の区の境界（人口の表にある市区町村の全部）。"""
    blocks = read_blocks(FACE_YEAR).set_index("code")["people"]
    items = [
        Item(FACES_DIR / f"{municipality}.zip", GIS_DOWNLOAD_URL, {"dlserveyId": FACES_SURVEY_ID, "code": municipality, **BOUNDARY_PARAMS},
             faces_check(municipality, table))
        for municipality, table in blocks.groupby(blocks.index.str[:MUNICIPALITY_DIGITS])
    ]
    if len(items) != FACE_MUNICIPALITIES:
        raise FetchError(f"{FACE_YEAR} 年の市区町村が {len(items)}（{FACE_MUNICIPALITIES} のはず）")
    return items


def _towns_check(prefecture: str, want: int) -> Callable[[bytes], None]:
    def check(payload: bytes) -> None:
        people = int(boundary_people(payload, ("S_NAME",))["people"].sum())
        if people != want:
            raise FetchError(f"{prefecture}：町丁・字の人口の和 {people:,} が、人口の表 {want:,} と違う")
    return check


def town_items() -> list[Item]:
    """2015 年の町丁・字の境界（47 都道府県）。"""
    blocks = read_blocks(BACKTEST_YEAR)
    people = blocks.groupby(blocks["code"].str[:2])["people"].sum()
    return [
        Item(TOWN_FACES_DIR / f"{prefecture}.zip", GIS_DOWNLOAD_URL, {"dlserveyId": TOWN_FACES_SURVEY_ID, "code": prefecture, **BOUNDARY_PARAMS},
             _towns_check(prefecture, int(people[prefecture])))
        for prefecture in PREFECTURES
    ]


# --- 新しい町の場所（位置参照情報・街区レベル） ---------------------------------------------------


def check_street_points(payload: bytes) -> None:
    """町と字の点が 1 つ以上あり、座標が日本の中。"""
    try:
        table = read_street_zip(BytesIO(payload))
    except (zipfile.BadZipFile, zlib.error, EOFError, StopIteration, ValueError) as error:
        raise FetchError(f"街区の点として読めない（{type(error).__name__}）") from error
    if table.empty or not (table["lon"].between(*JAPAN_LON) & table["lat"].between(*JAPAN_LAT)).all():
        raise FetchError("街区の点が無いか、座標が日本の外")


def point_items() -> list[Item]:
    """街区レベルの点：町丁目の点の無い新しい町のある市区町村だけ（答え合わせの 2015 → 2020 年と、本番の 2020 → 2025 年）。"""
    towns, blocks = town_points(), {year: with_keys(read_blocks(year)) for year in BLOCK_TABLES}
    needed = {code for face_year, value_year in ((BACKTEST_YEAR, FACE_YEAR), (FACE_YEAR, TARGET_YEAR))
              for code in unlocated_municipalities(blocks[face_year], blocks[value_year], towns)}
    return [Item(STREET_POINTS_DIR / f"{code}.zip", STREET_POINTS_URL.format(version=STREET_POINTS_VERSION, municipality=code), {}, check_street_points, optional=True)
            for code in sorted(needed)]


# --- 取る・確かめる ------------------------------------------------------------------------


def download(item: Item) -> bytes | None:
    """1 つ取る（4 回まで）。配っていないもの（`optional` の 404）は None。失敗の理由は型と HTTP の状態だけ。"""
    last = ""
    for attempt in range(1, RETRIES + 1):
        try:
            response = requests.get(item.url, params=dict(item.params), timeout=TIMEOUT_S)
            if response.status_code == requests.codes.ok:
                return response.content
            if item.optional and response.status_code == requests.codes.not_found:
                return None
            last = f"HTTP {response.status_code}"
        except requests.RequestException as error:
            last = type(error).__name__
        time.sleep(RETRY_WAIT_S * attempt)
    raise FetchError(f"取れない（{RETRIES} 回・{last}）")


def _save(item: Item, payload: bytes) -> None:
    """途中で止まっても壊れたファイルを残さないように、書き終えてから名前を付ける。"""
    item.path.parent.mkdir(parents=True, exist_ok=True)
    part = item.path.with_suffix(".part")
    part.write_bytes(payload)
    part.replace(item.path)


def fetch_one(item: Item, recheck: bool) -> str | None:
    """取って確かめて保存する（取得済みなら何もしない・`recheck` なら読み直して確かめる）。崩れた理由か None。"""
    try:
        if not item.settled:
            payload = download(item)
            if payload is None:
                item.absent.parent.mkdir(parents=True, exist_ok=True)
                item.absent.touch()
            else:
                item.check(payload)
                _save(item, payload)
            time.sleep(REQUEST_INTERVAL_S)
        elif recheck and item.path.exists():
            item.check(item.path.read_bytes())
    except (FetchError, BlockTableError) as error:
        return f"{item.path.relative_to(RAW_DIR)}: {error}"
    return None


def fetch_all(label: str, items: list[Item], recheck: bool) -> list[str]:
    """まとめて取る。崩れたものの理由を返す（あれば、そのファイルは保存していない）。"""
    have = sum(item.settled for item in items)
    print(f"{label}：{len(items):,} 個のうち取得済み {have:,}")
    problems: list[str] = []
    with ThreadPoolExecutor(PARALLEL) as pool:
        for number, problem in enumerate(pool.map(lambda item: fetch_one(item, recheck), items), start=1):
            if problem is not None:
                problems.append(problem)
            if number % PROGRESS_EVERY == 0 and (have < len(items) or recheck):
                print(f"  {number:,} / {len(items):,}", flush=True)
    return [*problems, *_nothing_provided(label, items)]


def _nothing_provided(label: str, items: list[Item]) -> list[str]:
    """配っていないことのあるもの（`optional`）が 1 つも取れなかった：版か URL が変わったとみて、「無い」の印を消す。"""
    if not items or not all(item.absent.exists() for item in items):
        return []
    for item in items:
        item.absent.unlink()
    return [f"{label}：1 つも配られていない（版か URL が変わっていないか確かめる）"]


def _table_items() -> Iterable[Item]:
    return [item for year in BLOCK_TABLES for item in table_items(year)]


#: 取るものの種類 → 名前と、一覧の作り方（tables を先に取る。境界は、人口の表と照合するため）。
KINDS: dict[str, tuple[str, Callable[[], Iterable[Item]]]] = {
    "tables": ("区の人口の表（CSV）", _table_items),
    "faces": (f"{FACE_YEAR} 年の区の境界（zip）", face_items),
    "towns": (f"{BACKTEST_YEAR} 年の町丁・字の境界（zip）", town_items),
    "points": ("街区と地番の点（zip・配っていない市区町村は「無い」と記録）", point_items),
}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--only", choices=tuple(KINDS), help="この種類だけ")
    parser.add_argument("--list", action="store_true", help="取らずに、取る数と取得済みの数だけ見る")
    parser.add_argument("--check", action="store_true", help="取得済みのものも読み直して確かめる")
    args = parser.parse_args()
    problems: list[str] = []
    try:
        for kind, (label, items_of) in KINDS.items():
            if args.only not in (None, kind):
                continue
            items = list(items_of())
            if args.list:
                print(f"{label}：{len(items):,} 個のうち取得済み {sum(item.settled for item in items):,}")
                continue
            problems += fetch_all(label, items, args.check)
    except (FetchError, BlockTableError) as error:
        problems.append(str(error))
    if problems:
        print("\n".join(["止めました（崩れたものは保存していない）:", *problems[:40]]), file=sys.stderr)
        return 1
    print(f"OK {RAW_DIR.relative_to(ROOT)}/")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

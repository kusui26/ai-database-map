"""基本単位区の人口から 250m のセルの人口を作る（2026-12-23・261222 PR-1）— **手で編集するのはここだけ**。

計画書は `docs/261222_PLAN_population_2025_update.md` §4・付録 E、データの説明は `docs/population_mesh.md` §13。
fetch_census_blocks.py・block_*.py・build_pop_2025.py・backtest_pop_2025.py・validate_pop_2025.py が読む。

2025 年の国勢調査は、いちばん細かい区域（基本単位区）の人口は出ているが、その境界も 250m のメッシュもまだ無い。そこで 2025 年の人を
2020 年の区の面に置き、2020 年のメッシュの人の分布で 250m のセルへ分ける。

言葉（コードの名前）：

- **区**（block）：基本単位区。街区くらいの大きさ。番号は 14 桁（市区町村 5・町字 4・丁目など 2・区 2・分割番号 1）
- **丁目**（chome）：番号の頭の 11 桁が同じ区の集まり
- **面の年**（faces）と**値の年**（counts）：区の境界とメッシュのある年と、人を置きたい年
- **まとまり**（group）：面と人をつないだ 1 組。ふつうは 1 つの区
- **かけら**（piece）：区の面を 250m のセルで切ったもの
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from age_rules import MUNI_CODE_RENAMES
from area_rules import ANCHORS, HAMAMATSU_CODE
from station_columns import STATION_POP_2025_CSV

ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = ROOT / "data"
DERIVED_DIR = DATA_DIR / "derived"

# --- 年 ---------------------------------------------------------------------------

#: 区の境界とメッシュのある、いちばん新しい年。
FACE_YEAR = 2020
#: 人を置く年。
TARGET_YEAR = 2025
#: 答え合わせに使う年（2015 年と 2020 年は、どちらも本物の 250m のメッシュがある）。
BACKTEST_YEAR = 2015

# --- 原典の置き場所（data/ は gitignore） ------------------------------------------------

RAW_DIR = DATA_DIR / "census_blocks_raw"
#: 区の人口の表（`tables/<年>/<都道府県>_<e-Stat のファイルの番号>.csv`）。
TABLES_DIR = RAW_DIR / "tables"
#: 2020 年の区の境界（`faces_2020/<市区町村>.zip`）。
FACES_DIR = RAW_DIR / "faces_2020"
#: 2015 年の町丁・字の境界（`towns_2015/<都道府県>.zip`・答え合わせだけに使う）。
TOWN_FACES_DIR = RAW_DIR / "towns_2015"
#: 読み込みの控え（消しても作り直せる）。
CACHE_DIR = RAW_DIR / "cache"
#: 町丁目の代表の点（国土交通省 位置参照情報・大字・町丁目レベル・`build_towns.ts`）。
TOWN_POINTS_CSV = DERIVED_DIR / "towns.csv"
#: 街区と地番の点（同・街区レベル。小字まで書いてある）。町丁目の点の無い新しい町のある市区町村だけ（`<市区町村>.zip`。無い市区町村は `.none`）。
STREET_POINTS_DIR = RAW_DIR / "street_points"
#: 場所のわからない新しい町を、人が調べて旧町名につないだ表（コミットする）。
RENAMED_TOWNS_CSV = Path(__file__).resolve().parent / "block_renamed_towns.csv"

# --- e-Stat：区の人口の表（小地域集計 第 1 表・CSV） -------------------------------------------

STATS_CODE = "00200521"
CATALOG_ENDPOINT = "https://api.e-stat.go.jp/rest/3.0/app/json/getDataCatalog"
#: カタログを探す言葉と、表の名前に入っている言葉。
TABLE_WORD = "基本単位区"
#: データセットの名前にこの言葉があれば使わない（2025 年は、同じ名前の表が原数値と不詳補完値の 2 つある）。
IMPUTED_WORD = "不詳補完値"


@dataclass(frozen=True)
class BlockTable:
    """区の人口の表 1 年分。数は、読んだあとの照合に使う（どれも 2026-12-22 に原典で確かめた）。"""

    year: int
    files: int  # CSV の数（2015 年は、大きい都道府県が 2〜4 つに分かれている）
    people_label: str  # 総数の列の見出し
    blocks: int
    people: int


BLOCK_TABLES: dict[int, BlockTable] = {
    2015: BlockTable(2015, 68, "総数（男女別）", 1_917_694, ANCHORS[("jp", "pop_2015")]),
    2020: BlockTable(2020, 47, "総数", 1_935_540, ANCHORS[("jp", "pop_2020")]),
    2025: BlockTable(2025, 47, "総数", 1_947_974, ANCHORS[("jp", "pop_2025")]),
}

# --- e-Stat 統計 GIS：境界（シェープファイル・appId は要らない） ----------------------------------

#: 境界の種類（`dlserveyId`）：2020 年の基本単位区（市区町村ごと）・2015 年の町丁・字（都道府県ごと）。
FACES_SURVEY_ID = "B002005212020"
TOWN_FACES_SURVEY_ID = "A002005212015"
#: 世界測地系の緯度経度・シェープファイル。
BOUNDARY_PARAMS: dict[str, str] = {"coordSys": "1", "format": "shape", "downloadType": "5", "datum": "2011"}
#: 2020 年の区の境界の zip の数（政令市は区ごと。2020 年の人口の表にある市区町村と同じ）。
FACE_MUNICIPALITIES = 1_896
#: 位置参照情報（街区レベル）の版（2025 年度）と、市区町村ごとの zip。都市計画区域の無い市区町村には無い（404）。
STREET_POINTS_VERSION = "24.0a"
STREET_POINTS_URL = "https://nlftp.mlit.go.jp/isj/dls/data/{version}/{municipality}-{version}.zip"
PREFECTURES: tuple[str, ...] = tuple(f"{code:02d}" for code in range(1, 48))
#: 面の種類（`HCODE`）：水面調査区（海や港の面なので外す。水面だけの区が全国に 307・23 人〈船に住む人〉あり、市区町村の人の分布で置く）。
WATER_HCODE = 8154

# --- つなぐ範囲 ---------------------------------------------------------------------

#: 浜松市の区（2024-01 に 7 区 → 3 区）。新しい区は前の区を分けて作られたので、市全体の中でつなぐ。
HAMAMATSU_WARDS: tuple[str, ...] = tuple(str(code) for code in range(22131, 22141))
#: 市区町村の番号 → つなぐ範囲（書いていない市区町村は、その市区町村の中だけでつなぐ）。
MATCH_AREAS: dict[str, str] = {**MUNI_CODE_RENAMES[BACKTEST_YEAR], **dict.fromkeys(HAMAMATSU_WARDS, HAMAMATSU_CODE)}

# --- つなぎ方のしきい値（計画書 付録 E。動かしたときの効き方は付録 D） ----------------------------------

#: 区の人数が「合う」：差が 15 人以内か、1.5 倍以内。
ALIKE_GAP = 15
ALIKE_RATIO = 1.5
#: 番号を信じる：同じ番号の区が 4 つ以上あり、その 6 割以上の人数が合う。
TRUST_BLOCKS = 4
TRUST_SHARE = 0.6
#: 4 つに満たない町は、その市で町名でつないだ区（20 以上）の 75% 以上が合えば信じる。
TRUST_AREA_BLOCKS = 20
TRUST_AREA_SHARE = 0.75
#: 人数が「釣り合う」：差が 300 人未満か、2 倍未満。
BALANCED_GAP = 300
BALANCED_RATIO = 2.0
#: 番号の振り直し：増えた人の和と減った人の和の**両方**が、50 人以上かつ丁目の 15% 以上（本当に増えただけの丁目は当たらない）。
RENUMBERED_PEOPLE = 50
RENUMBERED_SHARE = 0.15
#: 丁目の広がり（区の重心を囲む四角の対角線）がこれより大きい大字は、まとめると散りすぎるので振り直しとみない。
RENUMBERED_EXTENT_M = 1500.0
#: 丁目の中の突き合わせ（区の統合・分割）で見る、区の人数の下限と、合う範囲（人数の 0.5〜2 倍）。
RECONCILE_PEOPLE = 30
RECONCILE_RATIO = 2.0
#: 番号を残したまま、人がこの割合に届かなくなった区は「空になった」（いくつもの小さい区に分かれたかを見る）。
EMPTIED_SHARE = 0.2
#: 「すぐ隣」。統合された区を探す範囲・本当に増えた区が隣の消えた区と合わさる範囲。
NEXT_DOOR_M = 300.0
#: 新しい番号の区を、減った区とまとめる丁目の広がりの上限。
SPLIT_EXTENT_M = 2 * NEXT_DOOR_M
#: 「近く」：余った人と余った面を合わせる距離の上限。
NEARBY_M = 1500.0
#: 場所のはっきりした新しい町（丁目・字の点がある）が、余った面と合わさる距離。元の区なら、町の点のすぐ近くにあるはず。
LOCATED_NEARBY_M = 500.0
#: 人のいない消えた区を、新しい町が使える距離。
EMPTY_NEARBY_M = 500.0
#: 今ある町に消えた区を寄せるのは、その区にいた人が、余った人の半分以上のときだけ（寄せたあとの残りが 50 人に満たなければ寄せる）。
CLAIM_SHARE = 0.5
#: 同じ丁目の消えた区へ、新しい番号の区の人を置けるのは、1ha に 500 人まで（それより多ければ、ほかの区から分かれた人が混ざっている）。
CROWDED_PER_HECTARE = 500.0
#: まとまりが「合っていない」：50 人以上で 1.25 倍を超える差か、300 人以上で 1.1 倍を超える差（番号の同じ区だけなら前者だけ）。
MISMATCH_GAP = 50
MISMATCH_RATIO = 1.25
LARGE_MISMATCH_GAP = 300
LARGE_MISMATCH_RATIO = 1.1
#: 名前の似た町を探すとき：重なる文字の数の下限と、減った人の下限。
SIMILAR_NAME_CHARS = 2
SIMILAR_NAME_LOSS = 50

# --- 配り方 ------------------------------------------------------------------------

#: かけらの人数を、区の人数とセルの人数の両方に合わせる計算（反復比例）の回数。
FIT_ROUNDS = 60
#: 面の年の 1.2 倍を超えて増えた分が 100 人以上あれば、その分は面積で配る（新しい住宅は、空いていた所に建つ）。
GROWTH_LIMIT = 1.2
SPREAD_PEOPLE = 100
#: 人がいるとみなす人数（反復比例の端数を、人がいると数えない）。
INHABITED_PEOPLE = 0.5
#: 面の無い新しい町は、その場所からこの距離の中のセルへ置く。
SPOT_RADIUS_M = 250.0

# --- 参考値の印（D-10） ----------------------------------------------------------------

#: 円の中の人のうち、区ごとにつながらず、まとめて割り振った人がこの割合を超える駅に印を付ける。
POOLED_SHARE = 0.10

# --- 出力（data/ は gitignore） --------------------------------------------------------

#: 250m のセルの 2025 年の人口（code・people・pooled）。
CELLS_PARQUET = DERIVED_DIR / "pop_cells_2025.parquet"
#: 駅 × 半径の 2025 年の人口・増減率・印（48 列）。カタログと DB は、駅の値の表（`station_columns.py`）の 1 つとして読む。
STATION_POP_CSV = STATION_POP_2025_CSV
#: 人が見て確かめる一覧（つなぎ方・上位と下位の駅）。
AUDIT_DIR = DERIVED_DIR / "pop_2025_audit"
#: 増減率の、もとの年（新しい順。`pop_gr_2025_<年>_<半径>`）。
GROWTH_BASE_YEARS: tuple[int, ...] = (2020, 2015, 2010, 2005, 2000, 1995)

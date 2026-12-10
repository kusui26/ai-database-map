"""中古マンションの取引価格（70㎡換算）の決まり（2026-12-10・PR-1 データ）— **手で編集するのはここだけ**。

設計は `docs/261210_user_feedback_real_estate.md` §2〜§3（D-1〜D-12 は 2026-12-10 にすべて決定）。
fetch_reinfolib.py・condo_parse.py・condo_stations.py・condo_aggregate.py・build_condo_prices.py・validate_condo_prices.py が読む。

- **原典**：国土交通省「不動産情報ライブラリ」の不動産価格（取引価格・成約価格）情報の CSV。公式サイトの画面を人と同じ手順で
  操作して落とす（D-1。画面の裏の API は直接たたかない＝利用規約 第 6 条⑥）。公共データ利用規約（第 1.0 版）
- **今の値**：直近 8 四半期の取引（取引価格情報＋成約価格情報）を、最寄駅ごとに 1㎡あたりの価格の平均 × 70（D-2・D-5）
- **推移**：全期間。各年の同じ四半期で終わる 8 四半期ずつの点（取引価格情報の線と成約価格情報の線・D-3）
- **増減率**：推移の取引価格情報の線の点どうし（5・10・15 年・D-3）
"""

from __future__ import annotations

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = ROOT / "data"
#: 落とした zip の置き場所（gitignore）。名前は `condo_<始めの四半期>_<終わりの四半期>.zip`（例 `condo_20053_20262.zip`）。
RAW_DIR = DATA_DIR / "reinfolib"
DERIVED_DIR = DATA_DIR / "derived"
STATION_DATASET = DERIVED_DIR / "station_dataset.csv"
STATION_MUNICIPALITY = DERIVED_DIR / "station_municipality.csv"
#: 市区町村の中心（町丁目の代表点の平均）を作る表（`build_towns.ts`・地点のまわり PR-5）。
TOWNS = DERIVED_DIR / "towns.csv"

# --- 取得（公式サイトの画面・D-1） --------------------------------------------------------------

#: 「不動産価格（取引価格・成約価格）情報の検索・ダウンロード」の画面。
PAGE_URL = "https://www.reinfolib.mlit.go.jp/realEstatePrices/"
#: 画面の部品（2026-12-10 に画面で確かめた id）。変わったら取得は止まり、手で落とす手順を出す。
SELECT_PREFECTURE = "#cmbPrefectures"
ALL_PREFECTURES_LABEL = "全都道府県"
CHECK_TRANSACTION_PRICE = "#chkTransactionPrice"
CHECK_CLOSED_PRICE = "#chkClosedPrice"
SELECT_KIND = "#cmbKind"
KIND_LABEL = "中古マンション等"
SELECT_SEASON_FROM = "#cmbSeasonFrom"
SELECT_SEASON_TO = "#cmbSeasonTo"
BUTTON_DOWNLOAD = "#btnDownloadList"
AREA_CONDITION_ADDRESS = 'input[name="rdoAreaCondition"][value="address"]'

# --- CSV の形 -----------------------------------------------------------------------------------

#: 種類を「中古マンション等」だけにしたときの列（21 列。全種類では土地の列が加わって 30 列）。並びが違えば読まずに止める。
HEADER: tuple[str, ...] = (
    "種類", "価格情報区分", "市区町村コード", "都道府県名", "市区町村名", "地区名", "最寄駅：名称", "最寄駅：距離（分）",
    "取引価格（総額）", "間取り", "面積（㎡）", "建築年", "建物の構造", "用途", "今後の利用目的", "都市計画",
    "建ぺい率（％）", "容積率（％）", "取引時期", "改装", "取引の事情等",
)
#: 都道府県ごとに 1 ファイル（`13_Tokyo_20053_20262.csv` のように 2 桁の都道府県コードで始まる）。
PREFECTURE_FILES = 47
ENCODING = "cp932"
KIND = "中古マンション等"

#: 価格情報区分 → 内部の名前。取引価格情報＝取引の当事者へのアンケート、成約価格情報＝指定流通機構（レインズ）の成約価格。
SOURCES: dict[str, str] = {"不動産取引価格情報": "torihiki", "成約価格情報": "seiyaku"}
SOURCE_LABELS_JA: dict[str, str] = {"torihiki": "不動産取引価格情報", "seiyaku": "成約価格情報"}
#: 情報ごとの始まりの四半期（年, 四半期）。推移の点は、窓の始まりがこれより前なら作らない（窓が欠ける）。
SOURCE_START: dict[str, tuple[int, int]] = {"torihiki": (2005, 3), "seiyaku": (2021, 1)}
#: 推移と増減率に使う線（D-2：今の値は両方・推移と増減率は取引価格情報の線）。
GROWTH_SOURCE = "torihiki"

# --- 絞り込み（D-4） ----------------------------------------------------------------------------

#: 専有面積（㎡）。30㎡未満は㎡単価が高く 70 倍すると高く出る（東京カンテイも除く）。150㎡超は別の市場。
AREA_MIN_M2 = 30.0
AREA_MAX_M2 = 150.0
#: 最寄駅までの分（0〜29 は整数・30 分以上は帯の文字）。16 分以上は駅の値を下げるので外す。
WALK_MAX_MIN = 15
#: 30 分以上の帯の文字 → 帯の下端（分）。絞り込みでは 15 分を超えるので外れる（監査の表で数えるのに使う）。
WALK_BANDS: dict[str, int] = {"30分～60分": 30, "1H～1H30": 60, "1H30～2H": 90, "2H～": 120}
#: 取引価格情報の用途のうち住まいとみなすもの（空は住宅として数える）。成約価格情報は用途の列が空なので、すべて入れる。
RESIDENTIAL_USES: tuple[str, ...] = ("住宅", "")

# --- 値（D-5・D-6） -----------------------------------------------------------------------------

#: 換算する広さ（㎡）。1㎡あたりの価格の平均 × これ。
CONVERT_M2 = 70
#: 値を出す件数（これ未満の窓は値を空にし、件数だけ持つ）。
MIN_N = 10
#: これ未満は ⚠（件数が少ない・参考値）。
FLAG_N = 20

# --- 窓（D-3） ----------------------------------------------------------------------------------

#: 今の値と推移の点の窓の長さ（四半期）。今の値は最新の四半期で終わる窓で、推移の最後の点と同じ。
WINDOW_QUARTERS = 8
#: 増減率の年（推移の取引価格情報の線の点どうし）。全国の調査の範囲がそろうのは 2007 年度からなので 15 年まで。
GROWTH_SPANS_Y: tuple[int, ...] = (5, 10, 15)

# --- 駅への結びつけ（§3.7） ---------------------------------------------------------------------

#: 結んだ駅が取引の市区町村の中心からこれより遠ければ結ばない（同じ名前の遠くの駅に結ばれた取引を外す）。
FAR_GUARD_KM = 30.0
#: 字の揺れ（両方の名前にかける）。CSV は「祗」、アプリの駅は「祇」のような食い違いがある（祗園橋・下祇園）。
CHAR_VARIANTS: dict[str, str] = {"祗": "祇", "﨑": "崎", "髙": "高", "ヶ": "ケ", "ヵ": "ケ"}
#: 読みが違う名前（CSV の名前 → アプリの駅名。括弧の手がかりを外したあと・字の揺れをそろえたあと）。
ALIASES: dict[str, str] = {"なんば": "難波", "あびこ": "我孫子", "なかもず": "中百舌鳥"}
#: 括弧の手がかりの略称 → アプリの駅の会社名に含まれる文字。ここに無い手がかりは、都道府県・市区町村の名前の頭、
#: そのままの文字で会社名を探す、の順に試す（`condo_stations.py`）。
OPERATOR_HINTS: dict[str, str] = {
    "JR": "旅客鉄道",
    "JR北海道": "北海道旅客鉄道",
    "JR東日本": "東日本旅客鉄道",
    "JR東海": "東海旅客鉄道",
    "JR西日本": "西日本旅客鉄道",
    "JR四国": "四国旅客鉄道",
    "JR九州": "九州旅客鉄道",
    "東京メトロ": "東京地下鉄",
    "メトロ": "東京地下鉄",
    "都営": "東京都",
    "都電": "東京都",
    "大阪メトロ": "大阪市高速電気軌道",
    "阪急": "阪急電鉄",
    "阪神": "阪神電気鉄道",
    "京阪": "京阪電気鉄道",
    "近鉄": "近畿日本鉄道",
    "南海": "南海電気鉄道",
    "名鉄": "名古屋鉄道",
    "西鉄": "西日本鉄道",
    "京急": "京浜急行電鉄",
    "京福": "京福電気鉄道",
    "京王": "京王電鉄",
    "京成": "京成電鉄",
    "東急": "東急電鉄",
    "小田急": "小田急電鉄",
    "相鉄": "相模鉄道",
    "西武": "西武鉄道",
    "東武": "東武鉄道",
    "上信": "上信電鉄",
    "東海交通": "JR東海交通事業",
    "広電": "広島電鉄",
    "アストラム": "広島高速交通",
    "北九州モノレール": "北九州高速鉄道",
    "IR": "IRいしかわ鉄道",
    "北陸": "北陸鉄道",
    "つくばEXP": "首都圏新都市鉄道",
    "六甲ライナー": "神戸新交通",
    "しなの": "しなの鉄道",
    "熊本電鉄": "熊本電気鉄道",
    "京都市営": "京都市",
    "札幌市営": "札幌市",
    "名古屋市営": "名古屋市",
    "神戸市営": "神戸市",
    "横浜市営": "横浜市",
    "仙台市営": "仙台市",
    "福岡市営": "福岡市",
}
#: 市が営む鉄道（「市営」「市電」）の手がかり。会社名が「市」で終わる駅に絞る（札幌市・熊本市・鹿児島市など）。
MUNICIPAL_HINTS: tuple[str, ...] = ("市営", "市電")

# --- カタログの列（PR-2・計画書 §3.11） ---------------------------------------------------------
#
# 列の名前＝カタログの key（`catalog_rules.py`）。**key には四半期を入れない**——四半期ごとに作り直しても key が変わらず、
# 地図の URL（`?color=condo70`）も DB の行も、値と言い方（期間）を入れ替えるだけで済む。推移の点は年（窓の終わりの年）だけを
# key に持ち、年が進むと列が増える。増減率は年の幅（5・10・15 年）を key に持つ。`pop_`・`lp_` では始めない
# （AI の解決器の前方一致で別の指標にならない・261122 §3.6）。

#: 駅ごとの値の表（`build_condo_prices.py` が書く・全駅・値の無い駅は空）。`station_columns.py` が値の表の右に連結する。
COLUMNS_CSV = DERIVED_DIR / "station_condo_columns.csv"
META_JSON = DERIVED_DIR / "condo_meta.json"
#: 今の値の列（並びがカタログの並び）。
CURRENT_COLUMNS: tuple[str, ...] = (
    "condo70", "condo70_med", "condo_n", "condo_n_torihiki", "condo_n_seiyaku", "condo_age", "condo_area", "condo_lown",
)
#: 推移の列の頭（情報 → 70㎡換算・件数・平均築年数・⚠ の頭）。列は `{頭}_{年}`。
HISTORY_PREFIXES: dict[str, tuple[str, str, str, str]] = {
    "torihiki": ("condo70_t", "condo_n_t", "condo_age_t", "condo_lown_t"),
    "seiyaku": ("condo70_s", "condo_n_s", "condo_age_s", "condo_lown_s"),
}


def growth_column(span: int) -> str:
    """増減率の列（`condo70_gr_5y`）。"""
    return f"condo70_gr_{span}y"


def growth_flag_column(span: int) -> str:
    """増減率の ⚠ の列（`condo70_gr_lown_5y`：どちらかの点が 20 件未満）。"""
    return f"condo70_gr_lown_{span}y"


def window_ja(end_index: int) -> str:
    """窓（終わりの四半期の通し番号 → 8 四半期）の言い方：「2024年7月〜2026年6月」。"""
    start = end_index - WINDOW_QUARTERS + 1
    return f"{start // 4}年{start % 4 * 3 + 1}月〜{end_index // 4}年{end_index % 4 * 3 + 3}月"


# --- 確かめるときの基準（validate_condo_prices.py） --------------------------------------------

#: 国交省の公表（不動産取引価格情報の提供件数・累計）。中古マンション等は 947,337 件（2026-03-31 時点）。
#: https://www.mlit.go.jp/totikensangyo/totikensangyo_tk5_000069.html 。取引価格情報は掲載のあとも足されるので、
#: 公表の時点までの四半期で数えて、この件数以上・+5% 以内を見る。公表が更新されたらここを直す。
PUBLISHED_TORIHIKI_CONDO = 947_337
PUBLISHED_AS_OF = "2026-03-31"
#: 公表の時点で載っていたとみる最後の四半期（2026-03-31 の公表は 2025 年第 4 四半期まで）。
PUBLISHED_LAST_QUARTER = (2025, 4)
PUBLISHED_TOLERANCE = 0.05
#: 駅名のある取引のうち、アプリの駅に結べる割合の下限。
MIN_MATCH_SHARE = 0.995

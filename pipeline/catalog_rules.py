"""AI Database Map — メトリクス・カタログ生成ルール（純ロジック）。

CSV の列名（`docs/dataset.md` §2 の命名規約）を解析し、1 値列＝1 `CatalogEntry` に変換する。
`build_catalog.py`（生成）と、ラベル/出典の単一定義元として共有する。

設計の正: docs/dataset.md（列一覧）・docs/plan_fable.md §3.1（CatalogEntry 型）・
docs/population_mesh.md §8.10（信頼性フラグの紐付け規則）・各データ設計 docs（出典/ライセンス）。
"""

from __future__ import annotations

import json
import re
from dataclasses import asdict, dataclass
from functools import cache
from pathlib import Path

from pop_2025_wording import PROVISIONAL_FLAG_JA, PROVISIONAL_JA, PROVISIONAL_YEAR, SOURCE_JA

# --- 半径 ---------------------------------------------------------------

RADIUS_M: dict[str, int] = {
    "500m": 500,
    "1km": 1000,
    "2km": 2000,
    "5km": 5000,
    "10km": 10000,
    "20km": 20000,
}
# 列サフィックスの半径トークン（非キャプチャ）
RT = r"(?:500m|1km|2km|5km|10km|20km)"

# --- カテゴリ ------------------------------------------------------------

CATEGORY_ORDER: list[str] = [
    "passenger",
    "population",
    "income",
    "sales",
    "population_forecast",
    "land_price",
    "condo",
    "bus",
    "establishment",
    "employee",
]
CATEGORY_LABELS: dict[str, str] = {
    "passenger": "乗降客数",
    "population": "人口",
    "income": "所得",
    "sales": "売上",
    "population_forecast": "将来推計人口",
    "land_price": "地価",
    "condo": "中古マンション",
    "bus": "バス",
    "establishment": "事業所",
    "employee": "従業者",
}

# --- 出典・ライセンス（カテゴリ／グループ別・各データ設計 docs 準拠） ----
SRC: dict[str, tuple[str, str]] = {
    "passenger": (
        "国土数値情報「駅別乗降客数」(S12-25)",
        "CC BY 4.0 相当（国土数値情報 利用約款・出典明記で商用可）",
    ),
    "population": (
        "総務省 国勢調査 地域メッシュ統計（e-Stat）",
        "CC BY 4.0（政府統計・出典明記で商用可）",
    ),
    # 2025 年の人口（2026-12-23・docs/population_mesh.md §13）。国の 2025 年のメッシュが出るまで、基本単位区の人口を割り振った値。
    "population_2025": (SOURCE_JA, "CC BY 4.0（政府統計・出典明記で商用可）"),
    "income": (
        # 2015/2020年度は e-Stat 社会・人口統計体系、2025年度は総務省サイトの xlsx が出所
        # （SSDS は 2024 年度まで）。どちらも同じ原表＝『市町村税課税状況等の調』第11表。
        "総務省『市町村税課税状況等の調』（e-Stat 社会・人口統計体系／2025年度は総務省 xlsx）",
        "CC BY 4.0（政府統計・出典明記で商用可）",
    ),
    "sales": (
        # 売上は市区町村までしか公表されないため、500m メッシュの産業別従業者数を重みに
        # 按分した**推計値**。実測なのは産業別従業者数の方（category=employee・docs/sales.md §1）。
        "経済センサス‑活動調査（総務省・経済産業省／e-Stat）"
        "※市区町村の売上を 500m メッシュの産業別従業者数で按分した推計値",
        "CC BY 4.0 相当（e-Stat 利用規約・出典明記で商用可）",
    ),
    "population_forecast": (
        "国土数値情報 将来推計人口メッシュ（国土交通省 国土政策局・R6/H30推計）",
        "CC BY 4.0 相当（国土数値情報 利用約款）",
    ),
    # 人口の年齢（2026-11-24・docs/population_mesh.md §12）。年齢不詳を補った値なので、補い方を出典に書く。
    "population_age": (
        "総務省 国勢調査 地域メッシュ統計（e-Stat 統計GIS・2015/2020年）"
        "※年齢不詳は市区町村の不詳補完値に合わせて割り振った",
        "CC BY 4.0（政府統計・出典明記で商用可）",
    ),
    "population_age_forecast": (
        "国土数値情報 将来推計人口メッシュ（R6推計）＋ 総務省 国勢調査 地域メッシュ統計（2020年・増減率の分母）"
        "※年齢不詳は市区町村の不詳補完値に合わせて割り振った",
        "CC BY 4.0 相当（国土数値情報 利用約款）／CC BY 4.0（政府統計）",
    ),
    "land_price": (
        "国土数値情報「地価公示」(L01・国土交通省 土地鑑定委員会)",
        "CC BY 4.0 相当（国土数値情報 利用約款・出典明記で商用可）",
    ),
    # 中古マンションの取引価格（2026-12-10・docs/261210_user_feedback_real_estate.md §2.3・§8.2）。公共データ利用規約（PDL1.0）と
    # サイトの利用規約の出典の書き方：出典（国土交通省 不動産情報ライブラリとトップページの URL）＋ 使ったコンテンツの名前 ＋
    # 加工した旨（国が作ったように見せない）。中古マンションの項目はすべてこの 1 つ（説明用ページの出典の一覧で 1 枚にまとめる。
    # 増減率と推移の線は片方の情報だけを使う——どちらかは項目の名前が言う）。
    "condo": (
        "国土交通省 不動産情報ライブラリ（https://www.reinfolib.mlit.go.jp/）。"
        "「不動産取引価格情報」「成約価格情報」（国土交通省）をもとに AI Database Map が作成"
        "（最寄駅ごとに、1㎡あたりの価格の平均を 70㎡に換算）",
        "公共データ利用規約（第1.0版）",
    ),
    "bus": (
        "国土数値情報 バス停留所 P11 ＋ 高速バス停留所 P36",
        "CC BY 4.0（オープンデータ）",
    ),
    "bus_current": (
        "国土数値情報 バス停留所 P11（2022年度）＋ 高速バス停留所 P36（2023年度）",
        "CC BY 4.0（オープンデータ）",
    ),
    "bus_2010": (
        "国土数値情報 バス停留所 P11（2010年度版・増減率の分母）",
        "⚠ 非商用ライセンス（商用利用は要確認。docs/bus_point.md §8）",
    ),
    "establishment": (
        "経済センサス‑活動調査 地域メッシュ統計（総務省・経済産業省／e-Stat）",
        "CC BY 4.0 相当（e-Stat 利用規約・出典明記で商用可）",
    ),
    "employee": (
        "経済センサス‑活動調査 地域メッシュ統計（総務省・経済産業省／e-Stat）",
        "CC BY 4.0 相当（e-Stat 利用規約・出典明記で商用可）",
    ),
}

# --- 識別・駅属性（10列・指標ではない） ---------------------------------
# ※ flag_yoy / flag_covid は信頼性フラグ（他の lowbase/lown と同じ「flag 種別メトリクス」）
#   なので駅属性ではなく build_entry で値エントリ化する（除外/バッジは値経由で解決するため）。
# ※ municipality / municipality_code（260902 PR-4）は CSV に無い **DB 側のサイドカー属性**
#   （docs/dataset.md §2.1 補）。ここに載せると CSV ヘッダ照合が壊れるため、上流整形に
#   列が統合されたときに IDENTITY_COLUMNS へ移す（docs/260828_research_claude_auth.md §9.2 決定 10）。
IDENTITY_COLUMNS: list[dict[str, str]] = [
    {"key": "grp", "type": "string", "labelJa": "駅グループID", "role": "id"},
    {"key": "station_name", "type": "string", "labelJa": "駅名", "role": "name"},
    {"key": "label", "type": "string", "labelJa": "表示ラベル", "role": "label"},
    {"key": "search_label", "type": "string", "labelJa": "検索用ラベル", "role": "search"},
    {"key": "prefecture", "type": "string", "labelJa": "都道府県", "role": "region"},
    {"key": "lon", "type": "number", "labelJa": "経度（EPSG:6668）", "role": "geo"},
    {"key": "lat", "type": "number", "labelJa": "緯度（EPSG:6668）", "role": "geo"},
    {"key": "n_op", "type": "number", "labelJa": "延べ事業者数", "role": "attribute"},
    {"key": "operators", "type": "string", "labelJa": "運営会社名（pax規模降順・「・」連結）", "role": "attribute"},
    {"key": "level_complete", "type": "boolean", "labelJa": "乗降客時系列の完全性", "role": "flag"},
]

# 型・語彙（validate と共有する参照。値の妥当性検証に使う）
UNITS = {"人", "人/日", "円/㎡", "%", "箇所", "事業所", "m", "万円/人", "百万円", "億円", "万円", "件", "年", "㎡", None}
#: `man_yen`＝万円の金額を 10 万円に丸めて 3 桁区切り（中古マンションの 70㎡換算・有効数字 2 桁の取引価格の平均・2026-12-10）。
FORMATS = {"int", "decimal1", "percent1", "ratio1", "yen", "man_yen", None}
KINDS = {"level", "growth", "flag", "error", "ratio"}

# --- 売上の語彙（docs/sales.md §6） --------------------------------------
# 年は**調査年**で、値は**前年 1 年間の売上**。ラベルに両方を書いて取り違えを防ぐ
# （所得の「年度」と同じ趣旨）。2021年調査＝2020年＝コロナ 1 年目の売上。
SALES_YEAR: dict[int, int] = {2016: 2015, 2021: 2020}
#: 業種 → (指標名, 推計に添える但し書き)。但し書きは「誠実さ」のために必ずラベルへ入れる。
SALES_KINDS: dict[str, tuple[str, str]] = {
    "dest": ("目的地としての売上", "小売＋飲食宿泊＋娯楽"),
    "retail": ("小売の売上", "卸売を除く"),
    "food": ("飲食・宿泊の売上", ""),
    "leisure": ("生活関連・娯楽の売上", "本社一括計上を除く"),
}
#: 産業別従業者数（メッシュの**実測**。売上と違い「推計」と書かない）。
SALES_INDUSTRY: dict[str, str] = {
    "trade": "卸売・小売",
    "food": "宿泊・飲食",
    "life": "生活関連・娯楽",
}

# --- 人口の年齢の語彙（2026-11-24・docs/261122_PLAN_population_improvement.md §3） -----------
#: 年齢の割合のファミリ → (指標名, 括弧の中の年齢の言い方)。統計の言葉とふだんの言葉の両方を書く（§3.3）。
AGE_SHARES: dict[str, tuple[str, str]] = {
    "pop15_64_share": ("生産年齢人口の割合", "15〜64歳・"),
    "pop65_share": ("高齢化率", "65歳以上の割合・"),
    "pop75_share": ("75歳以上の割合", ""),
    "pop0_14_share": ("年少人口の割合", "0〜14歳・"),
}


@dataclass(frozen=True)
class CatalogEntry:
    key: str  # CSV 列名＝全レイヤ共通の安定 ID
    baseMetric: str  # 系列を束ねる指標ファミリ（'pop' / 'lp_med' / 'bus_n' …）
    kind: str  # level | growth | flag | error | ratio
    category: str  # 7 カテゴリのいずれか
    labelJa: str  # 命名規約から自動生成した日本語ラベル
    unit: str | None
    format: str | None
    radiusM: int | None  # 500|1000|2000|5000|10000|20000（無ければ null）
    year: int | None  # 対象年（増減率は新年）
    yearBase: int | None  # 増減率の分母年
    vintage: int | None  # 将来推計の推計時点（2024=R6 / 2018=H30）
    reliabilityFlagKey: str | None  # **除外**に使うフラグ列の key（＝値が信用できない）
    noticeFlagKey: str | None  # **バッジ**に使うフラグ列の key（＝読むとき注意が要る）
    rankable: bool  # ランキング/散布の候補にするか
    higherIsBetter: bool | None  # 用途（鉄道/出店/住宅）で反転するため既定 null
    source: str
    license: str
    #: いつの値か（年だけで言えない値の言い方・「2024年7月〜2026年6月」）。中古マンション（2026-12-10）と、コロナ前後の
    #: 増減率 rate_covid（2026-12-13）だけが持ち、ほかの項目では JSON に書かない（`entry_to_dict`・既存の項目の JSON は
    #: 変わらない）。年の無い値でも、バス停の数（現行）と増減率（2010→現行）は年から言える（`domain/metrics` の `periodOf`）。
    periodJa: str | None = None
    #: 作り方の断り（国のメッシュが出るまでの 2025 年の人口だけ・2026-12-23・`pop_2025_wording.py`）。値の下の 1 行・図の点の補足・
    #: AI の返り値が、この文をそのまま出す。ほかの項目では JSON に書かない。
    provisionalJa: str | None = None
    #: 注意のフラグ（`noticeFlagKey`）が立っている駅だけに続ける文（`pop_2025_*` の 6 項目だけ）。ほかの項目では JSON に書かない。
    provisionalFlagJa: str | None = None


def _make(
    key: str,
    base: str,
    kind: str,
    category: str,
    label: str,
    unit: str | None,
    fmt: str | None,
    *,
    radiusM: int | None = None,
    year: int | None = None,
    yearBase: int | None = None,
    vintage: int | None = None,
    flag: str | None = None,
    notice: str | None = None,
    rankable: bool = True,
    srckey: str | None = None,
    periodJa: str | None = None,
    provisionalJa: str | None = None,
    provisionalFlagJa: str | None = None,
) -> CatalogEntry:
    source, lic = SRC[srckey or category]
    return CatalogEntry(
        key=key,
        baseMetric=base,
        kind=kind,
        category=category,
        labelJa=label,
        unit=unit,
        format=fmt,
        radiusM=radiusM,
        year=year,
        yearBase=yearBase,
        vintage=vintage,
        reliabilityFlagKey=flag,
        # 既定では「除外に使うフラグ＝注意喚起にも使う」。両者が食い違うのは、
        # 複数の条件を 1 本に束ねたフラグ（flag_covid）を持つ指標だけ（260731）。
        noticeFlagKey=notice if notice is not None else flag,
        rankable=rankable,
        higherIsBetter=None,
        source=source,
        license=lic,
        periodJa=periodJa,
        provisionalJa=provisionalJa,
        provisionalFlagJa=provisionalFlagJa,
    )


def _population_entry(col: str) -> CatalogEntry | None:
    """人口の実績（1995〜2025 年）・増減率と、そのフラグ。該当しなければ None。

    2025 年は、国のメッシュが出るまでの間、基本単位区の人口を割り振った値（`pop_2025_wording.py`）：出典を分け、作り方の断りを持たせる。
    まとめて割り振った人が 1 割を超える駅の印（`pop_pooled_2025_*`）は**注意だけ**で、順位から外すフラグにはしない——印の付く駅も
    9 割は 5% 以内で、外すと「人口が増えた駅」の上位がかえって悪くなる（計画書 261222 §4.6・D-10）。
    """
    m = re.fullmatch(rf"pop_(\d{{4}})_({RT})", col)
    if m:
        y, r = int(m[1]), m[2]
        provisional = y == PROVISIONAL_YEAR
        return _make(col, "pop", "level", "population", f"人口（{y}年・{r}圏）", "人", "int", radiusM=RADIUS_M[r], year=y,
                     notice=f"pop_pooled_{y}_{r}" if provisional else None,
                     provisionalFlagJa=PROVISIONAL_FLAG_JA if provisional else None, **_made_how(y))
    m = re.fullmatch(r"pop_(\d{4})_500m_hidden_ratio", col)
    if m:
        y = int(m[1])
        return _make(col, "pop_hidden_ratio", "ratio", "population",
                     f"人口 秘匿・合算メッシュ割合（{y}年・500m圏）", "%", "ratio1",
                     radiusM=500, year=y, rankable=False)
    m = re.fullmatch(rf"pop_gr_(\d{{4}})_(\d{{4}})_({RT})", col)
    if m:
        new, old, r = int(m[1]), int(m[2]), m[3]
        return _make(col, "pop_gr", "growth", "population", f"人口増減率（{old}→{new}年・{r}圏）", "%", "percent1",
                     radiusM=RADIUS_M[r], year=new, yearBase=old, flag=f"pop_lowbase_{old}_{r}", **_made_how(new))
    m = re.fullmatch(rf"pop_lowbase_(\d{{4}})_({RT})", col)
    if m:
        y, r = int(m[1]), m[2]
        return _make(col, "pop_lowbase", "flag", "population",
                     f"人口 低基準フラグ（{y}年・{r}圏／基準人口<50人）", None, None,
                     radiusM=RADIUS_M[r], year=y, rankable=False)
    m = re.fullmatch(rf"pop_pooled_(\d{{4}})_({RT})", col)
    if m:
        y, r = int(m[1]), m[2]
        return _make(col, "pop_pooled", "flag", "population",
                     f"人口 {y}年の参考値フラグ（{r}圏／町の番号や区切りが変わり、まとめて割り振った人>10%）", None, None,
                     radiusM=RADIUS_M[r], year=y, rankable=False, srckey="population_2025")
    return None


def _made_how(year: int) -> dict[str, str]:
    """その年の人口の出典と作り方の断り（割り振って作った年だけ。ほかの年は国のメッシュで、カテゴリの出典のまま）。"""
    return {"srckey": "population_2025", "provisionalJa": PROVISIONAL_JA} if year == PROVISIONAL_YEAR else {}


def _age_entry(col: str) -> CatalogEntry | None:
    """人口の年齢の実績（2015・2020 年）と、そのフラグ。該当しなければ None。"""
    m = re.fullmatch(rf"pop15_64_(\d{{4}})_({RT})", col)
    if m:
        y, r = int(m[1]), m[2]
        return _make(col, "pop15_64", "level", "population", f"生産年齢人口（15〜64歳・{y}年・{r}圏）", "人", "int",
                     radiusM=RADIUS_M[r], year=y, notice=f"pop_ageunk_{y}_{r}", srckey="population_age")
    m = re.fullmatch(rf"({'|'.join(AGE_SHARES)})_(\d{{4}})_({RT})", col)
    if m:
        base, y, r = m[1], int(m[2]), m[3]
        name, ages = AGE_SHARES[base]
        return _make(col, base, "ratio", "population", f"{name}（{ages}{y}年・{r}圏）", "%", "percent1",
                     radiusM=RADIUS_M[r], year=y, flag=f"pop_lowbase_{y}_{r}", notice=f"pop_ageunk_{y}_{r}",
                     srckey="population_age")
    m = re.fullmatch(rf"pop15_64_gr_(\d{{4}})_(\d{{4}})_({RT})", col)
    if m:
        new, old, r = int(m[1]), int(m[2]), m[3]
        return _make(col, "pop15_64_gr", "growth", "population",
                     f"生産年齢人口増減率（15〜64歳・{old}→{new}年・{r}圏）", "%", "percent1",
                     radiusM=RADIUS_M[r], year=new, yearBase=old, flag=f"pop_lowbase_{old}_{r}",
                     notice=f"pop_ageunk_{new}_{r}", srckey="population_age")
    m = re.fullmatch(rf"pop65_lowbase_(\d{{4}})_({RT})", col)
    if m:
        y, r = int(m[1]), m[2]
        return _make(col, "pop65_lowbase", "flag", "population",
                     f"65歳以上人口 低基準フラグ（{y}年・{r}圏／65歳以上<50人）", None, None,
                     radiusM=RADIUS_M[r], year=y, rankable=False, srckey="population_age")
    m = re.fullmatch(rf"pop_ageunk_(\d{{4}})_({RT})", col)
    if m:
        y, r = int(m[1]), m[2]
        return _make(col, "pop_ageunk", "flag", "population",
                     f"年齢不詳 注意フラグ（{y}年・{r}圏／補う前の年齢不詳≥10%）", None, None,
                     radiusM=RADIUS_M[r], year=y, rankable=False, srckey="population_age")
    return None


def _age_forecast_entry(col: str) -> CatalogEntry | None:
    """人口の年齢の将来（R6・2020 → 各年）。該当しなければ None。2050 年の高齢化率は R6 だけで作るので注意は付けない。"""
    m = re.fullmatch(rf"pop15_64_gr_pred_2024_(\d{{4}})_({RT})", col)
    if m:
        y, r = int(m[1]), m[2]
        return _make(col, "pop15_64_gr_pred", "growth", "population_forecast",
                     f"生産年齢人口の将来増減率（15〜64歳・2020→{y}年・R6推計・{r}圏）", "%", "percent1",
                     radiusM=RADIUS_M[r], year=y, yearBase=2020, vintage=2024, flag=f"pop_lowbase_2020_{r}",
                     notice=f"pop_ageunk_2020_{r}", srckey="population_age_forecast")
    m = re.fullmatch(rf"pop65_gr_pred_2024_(\d{{4}})_({RT})", col)
    if m:
        y, r = int(m[1]), m[2]
        return _make(col, "pop65_gr_pred", "growth", "population_forecast",
                     f"65歳以上人口の将来増減率（2020→{y}年・R6推計・{r}圏）", "%", "percent1",
                     radiusM=RADIUS_M[r], year=y, yearBase=2020, vintage=2024, flag=f"pop65_lowbase_2020_{r}",
                     notice=f"pop_ageunk_2020_{r}", srckey="population_age_forecast")
    m = re.fullmatch(rf"pop65_share_pred_2024_(\d{{4}})_({RT})", col)
    if m:
        y, r = int(m[1]), m[2]
        return _make(col, "pop65_share_pred", "ratio", "population_forecast",
                     f"将来の高齢化率（65歳以上の割合・{y}年・R6推計・{r}圏）", "%", "percent1",
                     radiusM=RADIUS_M[r], year=y, vintage=2024, flag=f"pop_lowbase_2020_{r}")
    return None


# --- 中古マンション（2026-12-10・docs/261210_user_feedback_real_estate.md §3・PR-2） ----------------------------
#: 中古マンションの列を作った記録（`pipeline/build_condo_prices.py`）。期間の言い方（「2024年7月〜2026年6月」）は
#: 列の名前に入れない（四半期ごとに変わる）ので、ここから読む。
CONDO_META_PATH = Path(__file__).resolve().parents[1] / "data" / "derived" / "condo_meta.json"
#: 推移の列の頭 → 情報の言い方。
CONDO_LINES: dict[str, str] = {"t": "不動産取引価格情報", "s": "成約価格情報"}


@cache
def condo_meta() -> dict[str, object]:
    """中古マンションの記録（今の窓・推移の点の窓の言い方・最新の年）。無ければ止める（列だけあって言い方が無いことはない）。"""
    if not CONDO_META_PATH.exists():
        raise SystemExit(f"{CONDO_META_PATH.name} がありません（先に python3 pipeline/build_condo_prices.py）")
    return json.loads(CONDO_META_PATH.read_text(encoding="utf-8"))


def _condo_now(col: str) -> CatalogEntry | None:
    """今の値（最新の 8 四半期・2 つの情報）。"""
    meta = condo_meta()
    window = str(meta["currentWindow"]["ja"])  # type: ignore[index]
    year = int(meta["latestYear"])  # type: ignore[arg-type]
    common = {"year": year, "periodJa": window}
    specs: dict[str, tuple[str, str, str | None, str | None, str | None, bool]] = {
        # key → (ラベル, kind, 単位, format, 除外と注意のフラグ, rankable)
        "condo70": (f"中古マンションの取引価格（70㎡換算・{window}の平均）", "level", "万円", "man_yen", "condo_lown", True),
        "condo70_med": (f"中古マンションの取引価格の中央値（70㎡換算・{window}）", "level", "万円", "man_yen", "condo_lown", False),
        "condo_n": (f"中古マンションの取引件数（{window}）", "level", "件", "int", None, False),
        "condo_n_torihiki": (f"中古マンションの取引件数（不動産取引価格情報・{window}）", "level", "件", "int", None, False),
        "condo_n_seiyaku": (f"中古マンションの取引件数（成約価格情報・{window}）", "level", "件", "int", None, False),
        "condo_age": (f"中古マンションの平均築年数（{window}の取引）", "level", "年", "decimal1", "condo_lown", False),
        "condo_area": (f"中古マンションの平均専有面積（{window}の取引）", "level", "㎡", "decimal1", "condo_lown", False),
        "condo_lown": (f"中古マンション 件数が少ないフラグ（{window}・10〜19件＝参考値）", "flag", None, None, None, False),
    }
    if col not in specs:
        return None
    label, kind, unit, fmt, flag, rankable = specs[col]
    return _make(col, col, kind, "condo", label, unit, fmt, flag=flag, rankable=rankable, **common)  # type: ignore[arg-type]


def _condo_growth(col: str) -> CatalogEntry | None:
    """増減率（取引価格情報の線の、最新の点と 5・10・15 年前の点の比）と、その ⚠。"""
    m = re.fullmatch(r"condo70_gr(_lown)?_(\d+)y", col)
    if m is None:
        return None
    year = int(condo_meta()["latestYear"])  # type: ignore[arg-type]
    base_year = year - int(m[2])
    if m[1]:
        return _make(col, "condo70_gr_lown", "flag", "condo",
                     f"中古マンションの取引価格の増減率 件数が少ないフラグ（{base_year}→{year}年・どちらかの点が20件未満）", None, None,
                     year=year, yearBase=base_year, rankable=False)
    return _make(col, "condo70_gr", "growth", "condo",
                 f"中古マンションの取引価格の増減率（70㎡換算・{base_year}→{year}年・不動産取引価格情報の2年ずつの平均どうし）", "%", "percent1",
                 year=year, yearBase=base_year, flag=f"condo70_gr_lown_{m[2]}y")


def _condo_history(col: str) -> CatalogEntry | None:
    """推移の点（情報ごと・その年の同じ四半期までの 8 四半期）。"""
    m = re.fullmatch(r"(condo70|condo_n|condo_age|condo_lown)_([ts])_(\d{4})", col)
    if m is None:
        return None
    family, line, year = m[1], m[2], int(m[3])
    source_ja = CONDO_LINES[line]
    window = str(condo_meta()["pointWindowsJa"][str(year)])  # type: ignore[index]
    flag = f"condo_lown_{line}_{year}"
    common = {"year": year, "periodJa": window, "rankable": False}
    if family == "condo70":
        return _make(col, f"condo70_{line}", "level", "condo", f"中古マンションの取引価格（70㎡換算・{source_ja}・{window}の平均）",
                     "万円", "man_yen", flag=flag, **common)  # type: ignore[arg-type]
    if family == "condo_n":
        return _make(col, f"condo_n_{line}", "level", "condo", f"中古マンションの取引件数（{source_ja}・{window}）",
                     "件", "int", **common)  # type: ignore[arg-type]
    if family == "condo_age":
        return _make(col, f"condo_age_{line}", "level", "condo", f"中古マンションの平均築年数（{source_ja}・{window}の取引）",
                     "年", "decimal1", flag=flag, **common)  # type: ignore[arg-type]
    return _make(col, f"condo_lown_{line}", "flag", "condo", f"中古マンション 件数が少ないフラグ（{source_ja}・{window}・10〜19件＝参考値）",
                 None, None, **common)  # type: ignore[arg-type]


def _condo_entry(col: str) -> CatalogEntry | None:
    """中古マンションの列。該当しなければ None。"""
    if not col.startswith("condo"):
        return None
    for rule in (_condo_now, _condo_growth, _condo_history):
        entry = rule(col)
        if entry is not None:
            return entry
    return None


def build_entry(col: str) -> CatalogEntry:
    """1 つの値列名から CatalogEntry を構築する（識別列は build 側で除外済み）。"""
    # --- 乗降客数（passenger） ---
    m = re.fullmatch(r"pax_(\d{4})", col)
    if m:
        y = int(m[1])
        return _make(col, "pax", "level", "passenger", f"乗降客数（{y}年）", "人/日", "int", year=y)
    if col == "rate_yoy":
        return _make(col, "pax_rate", "growth", "passenger", "乗降客数 前年増減率（2023→2024年）",
                     "%", "percent1", year=2024, yearBase=2023, flag="flag_yoy")
    if col == "rate_covid":
        # 除外は「低分母（|率|>100%）」だけに絞る。flag_covid は被覆<100%・pre<2019 も
        # 束ねており、そのままだと新宿・横浜・新横浜のような大駅が「低分母」の名目で
        # 消えてしまう（docs/260731_reliability_flag_semantics.md）。被覆・参照年は
        # 値そのものを損なわない（basket 内で like-for-like）ためバッジで注意を促す。
        # 年（year・yearBase）では言えない値：社ごとにコロナ前（2017〜2019 年の最新）→後（2023〜2024 年の最新）で、
        # 実質 2019→2024 年に揃う（docs/passenger_aggregation.md §6.2）。年が無いと「現行」と読まれ、指標の誤りの
        # 案内には「null」と出ていたので、いつの値かを言い方で持たせる（2026-12-13）。
        return _make(col, "pax_rate", "growth", "passenger", "乗降客数 コロナ前後増減率",
                     "%", "percent1", flag="flag_covid_lown", notice="flag_covid",
                     periodJa="原則2019→2024年")
    # 乗降の信頼性フラグ（他の lowbase/lown と同じ flag 種別メトリクス。rankable=False）。
    # rate_yoy/rate_covid の reliabilityFlagKey が指す先＝除外/バッジがこの値で機能する。
    if col == "flag_yoy":
        return _make(col, "pax_flag", "flag", "passenger",
                     "乗降客数 前年増減率 信頼性フラグ（|前年比|>30%）", None, None,
                     year=2024, yearBase=2023, rankable=False)
    if col == "flag_covid":
        return _make(col, "pax_flag", "flag", "passenger",
                     "乗降客数 コロナ前後増減率 注意フラグ（被覆<100%／pre<2019／|率|>100%）",
                     None, None, rankable=False)
    if col == "flag_covid_lown":
        return _make(col, "pax_flag", "flag", "passenger",
                     "乗降客数 コロナ前後増減率 低分母フラグ（|率|>100%＝小駅の分母ノイズ）",
                     None, None, rankable=False)

    # --- 人口 実績（population） ---
    entry = _population_entry(col)
    if entry is not None:
        return entry

    # --- 人口の年齢（population・2026-11-24・計画書 docs/261122_PLAN_population_improvement.md §3） ---
    # 国勢調査 250m の年齢（2015・2020）を、年齢不詳を市区町村の不詳補完値に合わせて割り振ってから駅 × 半径へ
    # 集計した値（pipeline/build_station_age.py）。キーは `pop_` で始めない（AI の解決器の前方一致で総数の `pop` に
    # ならない・§3.6）。除外は母数のフラグ（割合＝その年の総数・増減率＝分母の年の総数）。注意は年齢不詳のフラグ
    # （補う前の不詳が 10% 以上の駅は、補い方で値が動く）——除外と注意が食い違うのは flag_covid と同じ作り（§3.4）。
    entry = _age_entry(col)
    if entry is not None:
        return entry

    # --- 所得（income・docs/income.md §5-§6） ---
    # 年は**課税年度**（値は前年の所得）。ラベルに「年度」と書いて実績年と区別する。
    m = re.fullmatch(rf"inc_pc_(\d{{4}})_({RT})", col)
    if m:
        y, r = int(m[1]), m[2]
        return _make(col, "inc_pc", "level", "income",
                     f"1人当たり課税対象所得（{y}年度・{r}圏）", "万円/人", "decimal1",
                     radiusM=RADIUS_M[r], year=y, flag=f"inc_lown_{y}_{r}")
    m = re.fullmatch(rf"inc_total_(\d{{4}})_({RT})", col)
    if m:
        y, r = int(m[1]), m[2]
        # 総額は**合計**なので、納税義務者が少なくても値は壊れない（人口・事業所数と同じ扱い）。
        # 低分母フラグ（除外）を付けるのは 1 人当たり（＝割り算）だけ。
        # 政令市フラグは**除外せずバッジだけ**にする（値は正しく、粒度が粗いだけ）。
        # 除外用が無く注意用だけを持つのは本エントリだけで、noticeFlagKey の本来の用途そのもの。
        return _make(col, "inc_total", "level", "income",
                     f"課税対象所得 総額（{y}年度・{r}圏）", "百万円", "int",
                     radiusM=RADIUS_M[r], year=y, notice=f"inc_city_only_{r}")
    m = re.fullmatch(rf"inc_gr_(\d{{4}})_(\d{{4}})_({RT})", col)
    if m:
        new, old, r = int(m[1]), int(m[2]), m[3]
        # 率の分母は**旧年**の 1 人当たりなので、参照するフラグも旧年
        # （人口の pop_gr → pop_lowbase_{旧} と同じ規則。docs/income.md §5 の実測）。
        return _make(col, "inc_gr", "growth", "income",
                     f"1人当たり課税対象所得 増減率（{old}→{new}年度・{r}圏）", "%", "percent1",
                     radiusM=RADIUS_M[r], year=new, yearBase=old, flag=f"inc_lown_{old}_{r}")
    m = re.fullmatch(rf"inc_lown_(\d{{4}})_({RT})", col)
    if m:
        y, r = int(m[1]), m[2]
        return _make(col, "inc_lown", "flag", "income",
                     f"所得 低分母フラグ（{y}年度・{r}圏／納税義務者<1,000人）", None, None,
                     radiusM=RADIUS_M[r], year=y, rankable=False)
    m = re.fullmatch(rf"inc_city_only_({RT})", col)
    if m:
        r = m[1]
        # 政令市は所得が**市単位でしか公表されない**（行政区別が無い）。値が誤りなのではなく
        # 粒度が粗いだけなので除外はしない。UI は駅の注記として出す（docs/income.md §5）。
        return _make(col, "inc_city_only", "flag", "income",
                     f"所得 政令市フラグ（{r}圏／納税義務者の過半が政令市由来＝市全体の平均）",
                     None, None, radiusM=RADIUS_M[r], year=2025, rankable=False)

    # --- 売上（sales・docs/sales.md §6） ---
    # 半径内の対象従業者（Ｉ＋Ｍ＋Ｎ）が 50 人未満だと推計が不安定になるので、
    # 水準・増減率とも `sales_lown` で除外する。率の分母は**旧年**（inc_gr と同じ規則）。
    m = re.fullmatch(rf"sales_dest_gr_(\d{{4}})_(\d{{4}})_({RT})", col)
    if m:
        new, old, r = int(m[1]), int(m[2]), m[3]
        return _make(col, "sales_dest_gr", "growth", "sales",
                     f"目的地としての売上 増減率"
                     f"（{old}→{new}年調査＝{SALES_YEAR[old]}→{SALES_YEAR[new]}年の売上・{r}圏）",
                     "%", "percent1", radiusM=RADIUS_M[r], year=new, yearBase=old,
                     flag=f"sales_gr_unrel_{r}")
    m = re.fullmatch(rf"sales_(dest|retail|food|leisure)_(\d{{4}})_({RT})", col)
    if m:
        kind, y, r = m[1], int(m[2]), m[3]
        name, caveat = SALES_KINDS[kind]
        note = "推計" if caveat == "" else f"推計・{caveat}"
        return _make(col, f"sales_{kind}", "level", "sales",
                     f"{name}（{note}・{y}年調査＝{SALES_YEAR[y]}年の売上・{r}圏）", "億円", "decimal1",
                     radiusM=RADIUS_M[r], year=y, flag=f"sales_lown_{y}_{r}")
    m = re.fullmatch(rf"sales_lown_(\d{{4}})_({RT})", col)
    if m:
        y, r = int(m[1]), m[2]
        return _make(col, "sales_lown", "flag", "sales",
                     f"売上 低分母フラグ（{y}年調査・{r}圏／半径内の対象従業者<50人）", None, None,
                     radiusM=RADIUS_M[r], year=y, rankable=False)
    # 娯楽の「総数 − 本所」は**本所が秘匿の年は引けない**ため、両年で秘匿の状態が違う団体
    # （152/1,894）では 2016↔2021 が同じ定義にならない（docs/sales.md §12-9）。
    # 水準は各年で最善の値を保ち、**増減率だけ**フラグで守る。
    m = re.fullmatch(rf"sales_asym_({RT})", col)
    if m:
        r = m[1]
        return _make(col, "sales_asym", "flag", "sales",
                     f"売上 娯楽の集計定義 非対称フラグ（{r}圏／娯楽を両年とも総数に揃えると"
                     f"増減率が5ポイント以上動く）", None, None,
                     radiusM=RADIUS_M[r], rankable=False)
    m = re.fullmatch(rf"sales_gr_unrel_({RT})", col)
    if m:
        r = m[1]
        return _make(col, "sales_gr_unrel", "flag", "sales",
                     f"売上 増減率 信頼性フラグ（{r}圏／低分母 または 娯楽の集計定義が年で揃わない）",
                     None, None, radiusM=RADIUS_M[r], rankable=False)

    # --- 将来推計人口（population_forecast） ---
    m = re.fullmatch(rf"pop_pred_2024_(\d{{4}})_({RT})", col)
    if m:
        y, r = int(m[1]), m[2]
        return _make(col, "pop_pred", "level", "population_forecast",
                     f"将来推計人口（{y}年・R6推計・{r}圏）", "人", "int",
                     radiusM=RADIUS_M[r], year=y, vintage=2024)
    m = re.fullmatch(rf"pop_pred_2018_(\d{{4}})_({RT})", col)
    if m:
        y, r = int(m[1]), m[2]
        return _make(col, "pop_pred", "level", "population_forecast",
                     f"将来推計人口（{y}年・H30推計・{r}圏）", "人", "int",
                     radiusM=RADIUS_M[r], year=y, vintage=2018)
    m = re.fullmatch(rf"pop_gr_pred_2024_(\d{{4}})_({RT})", col)
    if m:
        y, r = int(m[1]), m[2]
        return _make(col, "pop_gr_pred", "growth", "population_forecast",
                     f"将来人口増減率（2020→{y}年・R6推計・{r}圏）", "%", "percent1",
                     radiusM=RADIUS_M[r], year=y, yearBase=2020, vintage=2024,
                     flag=f"pop_lowbase_2020_{r}")
    m = re.fullmatch(rf"pop_err_2020_pred_2018_({RT})", col)
    if m:
        r = m[1]
        return _make(col, "pop_err", "error", "population_forecast",
                     f"人口予測誤差率（H30推計2020 vs 実績2020・{r}圏）", "%", "percent1",
                     radiusM=RADIUS_M[r], year=2020, vintage=2018, flag=f"pop_lowbase_2020_{r}")
    # 人口の年齢の将来（2026-11-24）。分母は国勢調査 2020 年の補った値（既存の pop_gr_pred と同じ起点・§2.4）。
    entry = _age_forecast_entry(col)
    if entry is not None:
        return entry

    # --- 地価（land_price） ---
    if col == "lp_near_price":
        return _make(col, "lp_near", "level", "land_price", "最寄地価公示価格（2026年）",
                     "円/㎡", "yen", year=2026)
    if col == "lp_near_dist_m":
        return _make(col, "lp_near", "level", "land_price", "最寄地価公示地点までの距離",
                     "m", "int", rankable=False)
    if col == "lp_near_use":
        return _make(col, "lp_near", "level", "land_price", "最寄地価公示地点の用途区分",
                     None, None, rankable=False)
    m = re.fullmatch(rf"lp_med_(\d{{4}})_({RT})", col)
    if m:
        y, r = int(m[1]), m[2]
        return _make(col, "lp_med", "level", "land_price", f"地価中央値（{y}年・{r}圏）",
                     "円/㎡", "yen", radiusM=RADIUS_M[r], year=y, flag=f"lp_lown_{r}")
    m = re.fullmatch(rf"lp_n_({RT})", col)
    if m:
        r = m[1]
        return _make(col, "lp_n", "level", "land_price", f"地価公示地点数（{r}圏）",
                     "箇所", "int", radiusM=RADIUS_M[r], year=2026, rankable=False)
    m = re.fullmatch(rf"lp_lown_({RT})", col)
    if m:
        r = m[1]
        return _make(col, "lp_lown", "flag", "land_price",
                     f"地価 低分母フラグ（{r}圏／地点数が少なく中央値が不安定）", None, None,
                     radiusM=RADIUS_M[r], year=2026, rankable=False)
    m = re.fullmatch(rf"lp_gr_2026_(\d{{4}})_({RT})", col)
    if m:
        old, r = int(m[1]), m[2]
        return _make(col, "lp_gr", "growth", "land_price", f"地価増減率（{old}→2026年・{r}圏）",
                     "%", "percent1", radiusM=RADIUS_M[r], year=2026, yearBase=old,
                     flag=f"lp_gr_lown_2026_{old}_{r}")
    m = re.fullmatch(rf"lp_gr_lown_2026_(\d{{4}})_({RT})", col)
    if m:
        old, r = int(m[1]), m[2]
        return _make(col, "lp_gr_lown", "flag", "land_price",
                     f"地価増減率 低分母フラグ（{old}→2026年・{r}圏）", None, None,
                     radiusM=RADIUS_M[r], year=2026, yearBase=old, rankable=False)

    # --- 中古マンション（condo・2026-12-10） ---
    entry = _condo_entry(col)
    if entry is not None:
        return entry

    # --- バス（bus） ---
    m = re.fullmatch(rf"bus_n_({RT})", col)
    if m:
        r = m[1]
        return _make(col, "bus_n", "level", "bus", f"バス停留所数（現行・{r}圏）", "箇所", "int",
                     radiusM=RADIUS_M[r], srckey="bus_current")
    m = re.fullmatch(rf"bus_n_local_({RT})", col)
    if m:
        r = m[1]
        return _make(col, "bus_n_local", "level", "bus", f"一般バス停留所数（現行・{r}圏）",
                     "箇所", "int", radiusM=RADIUS_M[r], srckey="bus_current")
    m = re.fullmatch(rf"bus_n_hw_({RT})", col)
    if m:
        r = m[1]
        return _make(col, "bus_n_hw", "level", "bus", f"高速バス停留所数（現行・{r}圏）",
                     "箇所", "int", radiusM=RADIUS_M[r], srckey="bus_current")
    m = re.fullmatch(rf"bus_n2010_({RT})", col)
    if m:
        r = m[1]
        return _make(col, "bus_n2010", "level", "bus", f"バス停留所数（2010年度・{r}圏）",
                     "箇所", "int", radiusM=RADIUS_M[r], year=2010, rankable=False, srckey="bus_2010")
    m = re.fullmatch(rf"bus_gr_({RT})", col)
    if m:
        r = m[1]
        return _make(col, "bus_gr", "growth", "bus", f"バス停留所数増減率（2010→現行・{r}圏）",
                     "%", "percent1", radiusM=RADIUS_M[r], yearBase=2010,
                     flag=f"bus_gr_lown_{r}", srckey="bus_2010")
    m = re.fullmatch(rf"bus_gr_lown_({RT})", col)
    if m:
        r = m[1]
        return _make(col, "bus_gr_lown", "flag", "bus",
                     f"バス増減率 低分母フラグ（{r}圏／2010年停留所数<5）", None, None,
                     radiusM=RADIUS_M[r], rankable=False, srckey="bus_2010")

    # --- 事業所 / 従業者（establishment / employee） ---
    m = re.fullmatch(rf"estab_n_(\d{{4}})_({RT})", col)
    if m:
        y, r = int(m[1]), m[2]
        return _make(col, "estab_n", "level", "establishment", f"事業所数（{y}年・{r}圏）",
                     "事業所", "int", radiusM=RADIUS_M[r], year=y)
    m = re.fullmatch(rf"emp_n_(\d{{4}})_({RT})", col)
    if m:
        y, r = int(m[1]), m[2]
        return _make(col, "emp_n", "level", "employee", f"従業者数（{y}年・{r}圏）",
                     "人", "int", radiusM=RADIUS_M[r], year=y)
    m = re.fullmatch(rf"estab_gr_2021_(\d{{4}})_({RT})", col)
    if m:
        old, r = int(m[1]), m[2]
        return _make(col, "estab_gr", "growth", "establishment",
                     f"事業所数増減率（{old}→2021年・{r}圏）", "%", "percent1",
                     radiusM=RADIUS_M[r], year=2021, yearBase=old, flag=f"estab_gr_lown_{r}")
    m = re.fullmatch(rf"emp_gr_2021_(\d{{4}})_({RT})", col)
    if m:
        old, r = int(m[1]), m[2]
        return _make(col, "emp_gr", "growth", "employee",
                     f"従業者数増減率（{old}→2021年・{r}圏）", "%", "percent1",
                     radiusM=RADIUS_M[r], year=2021, yearBase=old, flag=f"estab_gr_lown_{r}")
    m = re.fullmatch(rf"estab_gr_lown_({RT})", col)
    if m:
        r = m[1]
        return _make(col, "estab_gr_lown", "flag", "establishment",
                     f"事業所・従業者 増減率 低分母フラグ（{r}圏／2012年事業所数<5）", None, None,
                     radiusM=RADIUS_M[r], rankable=False)

    # 産業別の従業者数（売上と同じ 2 時点・docs/sales.md §6）。**実測**なので category は
    # employee（決定事項 4）。増減率だけは売上と同じ低分母フラグ（旧年）で除外する。
    m = re.fullmatch(rf"emp_(trade|food|life)_n_(\d{{4}})_({RT})", col)
    if m:
        ind, y, r = m[1], int(m[2]), m[3]
        return _make(col, f"emp_{ind}_n", "level", "employee",
                     f"{SALES_INDUSTRY[ind]}の従業者数（{y}年・{r}圏）", "人", "int",
                     radiusM=RADIUS_M[r], year=y)
    m = re.fullmatch(rf"emp_(trade|food|life)_gr_(\d{{4}})_(\d{{4}})_({RT})", col)
    if m:
        ind, new, old, r = m[1], int(m[2]), int(m[3]), m[4]
        return _make(col, f"emp_{ind}_gr", "growth", "employee",
                     f"{SALES_INDUSTRY[ind]}の従業者数増減率（{old}→{new}年・{r}圏）", "%", "percent1",
                     radiusM=RADIUS_M[r], year=new, yearBase=old, flag=f"sales_lown_{old}_{r}")
    m = re.fullmatch(rf"emp_dest_gr_(\d{{4}})_(\d{{4}})_({RT})", col)
    if m:
        new, old, r = int(m[1]), int(m[2]), m[3]
        return _make(col, "emp_dest_gr", "growth", "employee",
                     f"売上対象3業種の従業者数増減率（{old}→{new}年・{r}圏）", "%", "percent1",
                     radiusM=RADIUS_M[r], year=new, yearBase=old, flag=f"sales_lown_{old}_{r}")

    raise ValueError(f"未分類の列: {col!r}")


#: 持つ項目だけに書く欄（ほかの項目の JSON は前と同じ）。
OPTIONAL_FIELDS: tuple[str, ...] = ("periodJa", "provisionalJa", "provisionalFlagJa")


def entry_to_dict(entry: CatalogEntry) -> dict[str, object]:
    """JSON の 1 項目。`OPTIONAL_FIELDS` は持つ項目だけに書く。"""
    return {key: value for key, value in asdict(entry).items() if value is not None or key not in OPTIONAL_FIELDS}

"""P1 — メトリクス・カタログ 全数検証（独立照合）。

生成物 `src/shared/catalog/catalog.json` を、CSV ヘッダと `docs/dataset.md` §2 の
カテゴリ別件数（＝独立した真実）に照合する。catalog_rules には依存せず、
「生成ロジックのバグ」も検出できるよう期待値を本ファイルに独立記述する。

    python3 pipeline/validate_catalog.py   # 全 PASS で exit 0、1件でも FAIL で exit 1
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from station_columns import dataset_header  # noqa: E402  （4 つの CSV を連結した見出し）

ROOT = Path(__file__).resolve().parents[1]
CAT_PATH = ROOT / "src" / "shared" / "catalog" / "catalog.json"

# docs/dataset.md §2 のカテゴリ別 値列数（ドキュメント＝独立した真実）
EXPECTED_CATEGORY_COUNTS = {
    "passenger": 19,  # pax 14 + rate 2 + flag 3（flag_yoy/flag_covid/flag_covid_lown）
    # 実績42 + 増減率54 + lowbase36 ＋ 年齢（261124）：15〜64 歳6 + 割合24 + 15〜64 歳の増減率6 + フラグ12
    # ＋ 2025 年（261222）：人口6 + 増減率36 + 参考値の印6
    "population": 228,
    "income": 72,  # inc_pc18 + inc_total18 + inc_gr12 + inc_lown18 + inc_city_only6
    "sales": 78,  # sales_{dest,retail,food,leisure}48 + sales_dest_gr6 + sales_lown12 + asym6 + gr_unrel6
    # 推計114 + 推計増減率60 + 誤差6 ＋ 年齢（261124）：15〜64 歳の将来18 + 65 歳以上の将来6 + 高齢化率 2050年6
    "population_forecast": 210,
    "land_price": 153,  # lp_med(年次20×5=100) + lp_n5 + lp_lown5 + lp_gr20 + lp_gr_lown20 + lp_near3
    # 中古マンション（261210）：今の値 8 ＋ 増減率と ⚠ 6 ＋ 推移（取引価格情報 20 年 × 4・成約価格情報 4 年 × 4）
    "condo": 110,
    "bus": 36,
    "establishment": 36,  # estab_n18 + estab_gr12 + estab_gr_lown6
    "employee": 90,  # emp_n18 + emp_gr12 ＋ 産業別 emp_{trade,food,life}_n36 + _gr18 + emp_dest_gr6
}
EXPECTED_ENTRY_TOTAL = 1032
EXPECTED_COLUMN_TOTAL = 1042
# 人口の年齢（docs/261122_PLAN_population_improvement.md §3.3・§3.4）：ファミリ → (除外フラグの頭, 注意フラグの頭)。
# 除外は母数（割合・将来＝2020 年の総数・増減率＝分母の 2015 年・65 歳以上の将来＝2020 年の 65 歳以上）、
# 注意は 2020 年の年齢不詳（2050 年の高齢化率は R6 だけで作るので除外と同じ）。半径は key の末尾と同じ。
EXPECTED_AGE_FLAGS: dict[str, tuple[str | None, str]] = {
    "pop15_64": (None, "pop_ageunk_2020"),
    "pop15_64_share": ("pop_lowbase_2020", "pop_ageunk_2020"),
    "pop65_share": ("pop_lowbase_2020", "pop_ageunk_2020"),
    "pop75_share": ("pop_lowbase_2020", "pop_ageunk_2020"),
    "pop0_14_share": ("pop_lowbase_2020", "pop_ageunk_2020"),
    "pop15_64_gr": ("pop_lowbase_2015", "pop_ageunk_2020"),
    "pop15_64_gr_pred": ("pop_lowbase_2020", "pop_ageunk_2020"),
    "pop65_gr_pred": ("pop65_lowbase_2020", "pop_ageunk_2020"),
    "pop65_share_pred": ("pop_lowbase_2020", "pop_lowbase_2020"),
}
#: 人口の年齢の列の数（ファミリ → 列。第 1 段 66 ＋ フラグ 12）。
EXPECTED_AGE_COUNTS = {
    "pop15_64": 6, "pop15_64_share": 6, "pop65_share": 6, "pop75_share": 6, "pop0_14_share": 6, "pop15_64_gr": 6,
    "pop15_64_gr_pred": 18, "pop65_gr_pred": 6, "pop65_share_pred": 6, "pop65_lowbase": 6, "pop_ageunk": 6,
}
# 2025 年の人口（docs/261222_PLAN_population_2025_update.md §7.1・§7.2）：国のメッシュが出るまで、基本単位区の人口を割り振った値。
# 増減率の旧い年（列の並び）・作り方の断り（人口と増減率）・印の断り（人口だけ）・出典。印は注意だけで、順位から外さない（D-10）。
POP_2025_BASE_YEARS = (2020, 2015, 2010, 2005, 2000, 1995)
RADIUS_NAMES = ("500m", "1km", "2km", "5km", "10km", "20km")
PROVISIONAL_JA = "2025年は国勢調査の小地域の人口を当サイトで割り振った値です。"
PROVISIONAL_FLAG_JA = "この駅の周りは町の番号や区切りが変わったため、参考値です。"
POP_2025_SOURCE = (
    "総務省 令和7年国勢調査 小地域集計（基本単位区）と国勢調査 地域メッシュ統計（e-Stat）をもとに AI Database Map が作成"
)
# 中古マンション（docs/261210_user_feedback_real_estate.md §3.11）：今の値の列 → (単位, format, 除外と注意のフラグ, rankable)。
# 推移の点の年は `build_condo_prices.py` の記録（condo_meta.json の historyYears）から決まる。
CONDO_META = ROOT / "data" / "derived" / "condo_meta.json"
EXPECTED_CONDO_NOW: dict[str, tuple[str | None, str | None, str | None, bool]] = {
    "condo70": ("万円", "man_yen", "condo_lown", True),
    "condo70_med": ("万円", "man_yen", "condo_lown", False),
    "condo_n": ("件", "int", None, False),
    "condo_n_torihiki": ("件", "int", None, False),
    "condo_n_seiyaku": ("件", "int", None, False),
    "condo_age": ("年", "decimal1", "condo_lown", False),
    "condo_area": ("㎡", "decimal1", "condo_lown", False),
    "condo_lown": (None, None, None, False),
}
#: 推移の列の頭 → (単位, format, ⚠ の頭（None＝フラグそのもの・件数はフラグを持たない）)。
EXPECTED_CONDO_POINTS: dict[str, tuple[str | None, str | None, str | None]] = {
    "condo70": ("万円", "man_yen", "condo_lown"),
    "condo_n": ("件", "int", None),
    "condo_age": ("年", "decimal1", "condo_lown"),
    "condo_lown": (None, None, None),
}
CONDO_GROWTH_SPANS = (5, 10, 15)
IDENTITY = {
    "grp", "station_name", "label", "search_label", "prefecture",
    "lon", "lat", "n_op", "operators", "level_complete",
}
ALLOWED_UNITS = {"人", "人/日", "円/㎡", "%", "箇所", "事業所", "m", "万円/人", "百万円", "億円", "万円", "件", "年", "㎡", None}
ALLOWED_FORMATS = {"int", "decimal1", "percent1", "ratio1", "yen", "man_yen", None}
ALLOWED_KINDS = {"level", "growth", "flag", "error", "ratio"}
ALLOWED_CATEGORIES = set(EXPECTED_CATEGORY_COUNTS)
RADIUS_MAP = {"500m": 500, "1km": 1000, "2km": 2000, "5km": 5000, "10km": 10000, "20km": 20000}
_RADIUS_IN_KEY = re.compile(r"_(500m|1km|2km|5km|10km|20km)(?=_|$)")


def radius_from_key(key: str) -> int | None:
    m = _RADIUS_IN_KEY.search(key)
    return RADIUS_MAP[m[1]] if m else None


def age_problems(entries: list[dict[str, object]]) -> list[str]:
    """人口の年齢の項目：ファミリごとの列の数と、除外・注意のフラグの参照先（半径も）が期待どおりか。"""
    problems = []
    counts: dict[str, int] = {}
    for e in entries:
        base = str(e["baseMetric"])
        if base not in EXPECTED_AGE_COUNTS:
            continue
        counts[base] = counts.get(base, 0) + 1
        suffix = str(e["key"]).rsplit("_", 1)[-1]
        if base in EXPECTED_AGE_FLAGS:
            exclude, notice = EXPECTED_AGE_FLAGS[base]
            want = (None if exclude is None else f"{exclude}_{suffix}", f"{notice}_{suffix}")
            got = (e["reliabilityFlagKey"], e.get("noticeFlagKey"))
            if got != want:
                problems.append(f"{e['key']}: フラグ {got}（{want} のはず）")
    if counts != EXPECTED_AGE_COUNTS:
        problems.append(f"ファミリごとの列の数 {counts}")
    return problems


def pop_2025_expected() -> dict[str, tuple[object, ...]]:
    """2025 年の人口の項目（列の並び）→ (系統, 種類, 単位, format, 年, 旧い年, 除外のフラグ, 注意のフラグ, rankable, 断り, 印の断り)。"""
    level = {f"pop_2025_{r}": ("pop", "level", "人", "int", 2025, None, None, f"pop_pooled_2025_{r}", True, PROVISIONAL_JA, PROVISIONAL_FLAG_JA)
             for r in RADIUS_NAMES}
    growth = {f"pop_gr_2025_{old}_{r}": ("pop_gr", "growth", "%", "percent1", 2025, old, f"pop_lowbase_{old}_{r}", f"pop_lowbase_{old}_{r}",
                                         True, PROVISIONAL_JA, None)
              for old in POP_2025_BASE_YEARS for r in RADIUS_NAMES}
    pooled = {f"pop_pooled_2025_{r}": ("pop_pooled", "flag", None, None, 2025, None, None, None, False, None, None) for r in RADIUS_NAMES}
    return level | growth | pooled


def pop_2025_problems(entries: list[dict[str, object]]) -> list[str]:
    """2025 年の人口の 48 項目：並び・フラグ・断り・出典。断りと出典は、ほかの項目に付いていない。"""
    expected = pop_2025_expected()
    problems = []
    here = [e for e in entries if str(e["key"]) in expected]
    if [e["key"] for e in here] != list(expected):
        problems.append("列の並びが期待と違う")
    fields = ("baseMetric", "kind", "unit", "format", "year", "yearBase", "reliabilityFlagKey", "noticeFlagKey", "rankable")
    for e in here:
        got = (*(e.get(field) for field in fields), e.get("provisionalJa"), e.get("provisionalFlagJa"))
        if got != expected[str(e["key"])]:
            problems.append(f"{e['key']}: {got}")
        if e["source"] != POP_2025_SOURCE:
            problems.append(f"{e['key']}: 出典 {e['source']}")
    problems += [f"{e['key']}: 2025 年の人口の断りか出典が付いている" for e in entries if str(e["key"]) not in expected
                 and ("provisionalJa" in e or "provisionalFlagJa" in e or e["source"] == POP_2025_SOURCE)]
    return problems


def condo_expected_keys(meta: dict[str, object]) -> list[str]:
    """中古マンションの列（カタログの並び）：今の値 → 増減率と ⚠ → 推移（情報ごとに頭 × 年）。"""
    keys = list(EXPECTED_CONDO_NOW)
    for span in CONDO_GROWTH_SPANS:
        keys += [f"condo70_gr_{span}y", f"condo70_gr_lown_{span}y"]
    years = meta["historyYears"]
    for line, source in (("t", "torihiki"), ("s", "seiyaku")):
        for head in EXPECTED_CONDO_POINTS:
            keys += [f"{head}_{line}_{year}" for year in years[source]]  # type: ignore[index]
    return keys


def condo_problems(entries: list[dict[str, object]], meta: dict[str, object]) -> list[str]:
    """中古マンションの項目：並び・単位と format・除外と注意のフラグ・順位に使えるか・期間の言い方（今と推移だけ）。"""
    condo = [e for e in entries if e["category"] == "condo"]
    problems = []
    if [e["key"] for e in condo] != condo_expected_keys(meta):
        problems.append("列の並びが期待と違う")
    window = str(meta["currentWindow"]["ja"])  # type: ignore[index]
    windows = meta["pointWindowsJa"]
    for e in condo:
        key = str(e["key"])
        point = re.fullmatch(r"(condo70|condo_n|condo_age|condo_lown)_([ts])_(\d{4})", key)
        growth = re.fullmatch(r"condo70_gr(_lown)?_(\d+)y", key)
        if key in EXPECTED_CONDO_NOW:
            unit, fmt, flag, rankable = EXPECTED_CONDO_NOW[key]
            want = (unit, fmt, flag, flag, rankable, window)
        elif point is not None:
            unit, fmt, flag_head = EXPECTED_CONDO_POINTS[point[1]]
            flag = None if flag_head is None else f"{flag_head}_{point[2]}_{point[3]}"
            want = (unit, fmt, flag, flag, False, windows[point[3]])  # type: ignore[index]
        elif growth is not None:
            flag = None if growth[1] else f"condo70_gr_lown_{growth[2]}y"
            want = (None, None, None, None, False, None) if growth[1] else ("%", "percent1", flag, flag, True, None)
        else:
            problems.append(f"{key}: 知らない列")
            continue
        got = (e["unit"], e["format"], e["reliabilityFlagKey"], e.get("noticeFlagKey"), e["rankable"], e.get("periodJa"))
        if got != want:
            problems.append(f"{key}: {got}（{want} のはず）")
    return problems


def main() -> int:
    header = dataset_header()
    header_set = set(header)
    catalog = json.loads(CAT_PATH.read_text(encoding="utf-8"))
    entries = catalog["entries"]
    attrs = catalog["stationAttributes"]
    entry_keys = [e["key"] for e in entries]

    results: list[tuple[bool, str, str]] = []

    def check(ok: bool, name: str, detail: str = "") -> None:
        results.append((ok, name, detail))

    # 1. 総数
    check(len(header) == EXPECTED_COLUMN_TOTAL, f"CSV 列数 = {EXPECTED_COLUMN_TOTAL}", f"actual {len(header)}")
    check(len(header) == len(header_set), "CSV 列名に重複なし")
    check(len(entries) == EXPECTED_ENTRY_TOTAL, f"エントリ数 = {EXPECTED_ENTRY_TOTAL}", f"actual {len(entries)}")
    check(len(attrs) == len(IDENTITY), f"駅属性 = {len(IDENTITY)}", f"actual {len(attrs)}")
    check(len(entries) + len(attrs) == len(header), "エントリ + 属性 = 列数")

    # 2. key の網羅・一意・分離
    check(len(entry_keys) == len(set(entry_keys)), "エントリ key が一意")
    attr_keys = {a["key"] for a in attrs}
    check(set(entry_keys) | attr_keys == header_set, "エントリ ∪ 属性 = CSV 列集合",
          f"欠落{sorted(header_set - set(entry_keys) - attr_keys)[:3]} 余分{sorted((set(entry_keys) | attr_keys) - header_set)[:3]}")
    check(not (set(entry_keys) & IDENTITY), "識別列がエントリに混入していない")
    check(attr_keys == IDENTITY, f"駅属性 = 識別{len(IDENTITY)}列", f"diff {sorted(attr_keys ^ IDENTITY)}")

    # 3. カテゴリ別件数が dataset.md §2 と一致
    per_cat: dict[str, int] = {}
    for e in entries:
        per_cat[e["category"]] = per_cat.get(e["category"], 0) + 1
    for cat, exp in EXPECTED_CATEGORY_COUNTS.items():
        check(per_cat.get(cat, 0) == exp, f"カテゴリ {cat} = {exp}", f"actual {per_cat.get(cat, 0)}")
    check(set(per_cat) <= ALLOWED_CATEGORIES, "未知カテゴリなし", f"{set(per_cat) - ALLOWED_CATEGORIES}")

    # 4. 語彙（unit / format / kind）
    check(all(e["unit"] in ALLOWED_UNITS for e in entries), "unit が語彙内",
          f"{sorted({e['unit'] for e in entries if e['unit'] not in ALLOWED_UNITS})}")
    check(all(e["format"] in ALLOWED_FORMATS for e in entries), "format が語彙内",
          f"{sorted({e['format'] for e in entries if e['format'] not in ALLOWED_FORMATS})}")
    check(all(e["kind"] in ALLOWED_KINDS for e in entries), "kind が語彙内",
          f"{sorted({e['kind'] for e in entries if e['kind'] not in ALLOWED_KINDS})}")

    # 5. 信頼性フラグ参照が「flag 種別の実在エントリ」を指す（＝除外/バッジが機能する不変条件・再発防止）
    #    ※ かつて flag_yoy/flag_covid は駅属性で entries 外だったため参照先が解決できず、除外もバッジも無効化していた。
    entry_by_key = {e["key"]: e for e in entries}
    refs = [(e["key"], e["reliabilityFlagKey"]) for e in entries if e["reliabilityFlagKey"]]
    missing = [(k, f) for k, f in refs if f not in entry_by_key]
    check(not missing, "reliabilityFlagKey が全て実在エントリ（metric_columns 化される）", f"{missing[:3]}")
    nonflag = [(k, f) for k, f in refs if entry_by_key.get(f, {}).get("kind") != "flag"]
    check(not nonflag, "reliabilityFlagKey が flag 種別エントリを指す", f"{nonflag[:3]}")

    # 5b. 注意フラグ（バッジ用）も同じ不変条件を満たす。除外用と別々に持つのは、
    #     複合フラグ（flag_covid）で「除外すべき条件」と「注意を促すだけの条件」が
    #     混ざるため（docs/260731_reliability_flag_semantics.md）。
    notices = [(e["key"], e["noticeFlagKey"]) for e in entries if e.get("noticeFlagKey")]
    missing_notice = [(k, f) for k, f in notices if f not in entry_by_key]
    check(not missing_notice, "noticeFlagKey が全て実在エントリ", f"{missing_notice[:3]}")
    nonflag_notice = [(k, f) for k, f in notices if entry_by_key.get(f, {}).get("kind") != "flag"]
    check(not nonflag_notice, "noticeFlagKey が flag 種別エントリを指す", f"{nonflag_notice[:3]}")
    # 除外フラグを持つ指標は必ず注意フラグも持つ（＝除外される値が無印になることはない）
    silent = [e["key"] for e in entries if e["reliabilityFlagKey"] and not e.get("noticeFlagKey")]
    check(not silent, "除外フラグを持つ指標は注意フラグも持つ", f"{silent[:3]}")

    # 6. radiusM が key のサフィックスと整合
    bad_radius = [e["key"] for e in entries if e["radiusM"] != radius_from_key(e["key"])]
    check(not bad_radius, "radiusM が key の半径と整合", f"{bad_radius[:3]}")

    # 7. flag は rankable=false、level/growth は数量 format を持つ
    bad_rank = [e["key"] for e in entries if e["kind"] == "flag" and e["rankable"]]
    check(not bad_rank, "flag エントリは rankable=false", f"{bad_rank[:3]}")

    # 8. growth は起点（yearBase）か、いつの値かの言い方（periodJa）を持つ。起点も言い方も無い増減率は、
    #    いつからいつまでかを誰も言えない（コロナ前後比は periodJa を持つ・2026-12-13 に名指しの例外をやめた）
    bad_growth = [e["key"] for e in entries
                  if e["kind"] == "growth" and e["yearBase"] is None and e.get("periodJa") is None]
    check(not bad_growth, "growth は yearBase か periodJa を持つ", f"{bad_growth[:3]}")

    # 9. 将来推計は vintage（2018/2024）を持つ
    bad_vintage = [e["key"] for e in entries
                   if e["category"] == "population_forecast" and e["vintage"] not in (2018, 2024)]
    check(not bad_vintage, "将来推計は vintage=2018/2024", f"{bad_vintage[:3]}")

    # 10. 必須文字列（labelJa / source / license）が非空
    bad_text = [e["key"] for e in entries if not (e["labelJa"] and e["source"] and e["license"])]
    check(not bad_text, "labelJa/source/license が非空", f"{bad_text[:3]}")

    # 11. 人口の年齢（261124）：列の数・除外と注意のフラグ（計画書 §3.4）・既存の列の後ろ（id が動かない）
    age = age_problems(entries)
    check(not age, "人口の年齢：ファミリごとの列の数と、除外・注意のフラグ", f"{age[:3]}")
    first_age = next((i for i, e in enumerate(entries) if e["baseMetric"] in EXPECTED_AGE_COUNTS), len(entries))
    age_count = sum(EXPECTED_AGE_COUNTS.values())
    age_block = all(e["baseMetric"] in EXPECTED_AGE_COUNTS for e in entries[first_age:first_age + age_count])
    pop_2025_count = len(pop_2025_expected())
    check(age_block and first_age == EXPECTED_ENTRY_TOTAL - EXPECTED_CATEGORY_COUNTS["condo"] - pop_2025_count - age_count,
          "人口の年齢の列は既存の列の後ろ・2025 年の人口の前（既存の id が動かない）", f"先頭 {first_age}")

    # 11b. 2025 年の人口（261222）：並び・フラグ・作り方の断り・出典。年齢の後ろ・中古マンションの前
    pop_2025 = pop_2025_problems(entries)
    check(not pop_2025, "2025 年の人口：並び・注意だけの印・作り方の断り・出典（ほかの項目には付いていない）", f"{pop_2025[:3]}")
    first_2025 = next((i for i, e in enumerate(entries) if e["key"] in pop_2025_expected()), len(entries))
    check(first_2025 == first_age + age_count and first_2025 + pop_2025_count == EXPECTED_ENTRY_TOTAL - EXPECTED_CATEGORY_COUNTS["condo"],
          "2025 年の人口の列は年齢の後ろ・中古マンションの前", f"先頭 {first_2025}")

    # 12. 中古マンション（261210）：列の並び・単位と format・フラグ・順位・期間の言い方。カタログの末尾（年齢の後ろ）
    meta = json.loads(CONDO_META.read_text(encoding="utf-8"))
    condo = condo_problems(entries, meta)
    check(not condo, "中古マンション：並び・単位と format・除外と注意のフラグ・順位・期間の言い方", f"{condo[:3]}")
    first_condo = next((i for i, e in enumerate(entries) if e["category"] == "condo"), len(entries))
    check(first_condo == EXPECTED_ENTRY_TOTAL - EXPECTED_CATEGORY_COUNTS["condo"]
          and all(e["category"] == "condo" for e in entries[first_condo:]),
          "中古マンションの列はカタログの末尾（ほかの id が動かない）", f"先頭 {first_condo}")
    # 期間の言い方（periodJa）は、年から言えない値だけが持つ：中古マンション（2 年分の取引の窓）と、起点も終点の年も
    # 無い増減率（コロナ前後比・2026-12-13）。ほかは年から言う（`domain/metrics` の `periodOf`）
    stray_period = [e["key"] for e in entries if "periodJa" in e and e["category"] != "condo"
                    and not (e["kind"] == "growth" and e["year"] is None and e["yearBase"] is None)]
    check(not stray_period, "期間の言い方（periodJa）は年から言えない値だけ（中古マンション・年の無い増減率）",
          f"{stray_period[:3]}")

    # --- 出力 ---
    passed = sum(1 for ok, _, _ in results if ok)
    print(f"メトリクス・カタログ検証 — {passed}/{len(results)} checks\n")
    for ok, name, detail in results:
        mark = "✓" if ok else "✗ FAIL"
        tail = "" if ok else f"  [{detail}]"
        print(f"  {mark}  {name}{tail}")
    all_ok = passed == len(results)
    print("\n" + ("✅ ALL PASS" if all_ok else "❌ FAILED"))
    return 0 if all_ok else 1


if __name__ == "__main__":
    raise SystemExit(main())

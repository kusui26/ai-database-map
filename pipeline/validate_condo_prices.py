"""中古マンションの 70㎡換算（PR-1）を、作ったスクリプトとは別の読み方で確かめる（2026-12-10・全 PASS で exit 0）。

`build_condo_prices.py` の読み方（pandas）・絞り込み・窓・集計を使わず、zip を Python の csv モジュールで読み直して、
**全駅の今の値・推移・増減率を数え直して突き合わせる**。決まり（しきい値・窓の長さ）は `condo_rules.py` だけを共有する。
駅への結びつけは、作った表（`condo_station_match.csv`）を使い、表そのものを別に確かめる。

1. 原典：47 都道府県・21 列の並び・種類と価格情報区分・件数（`condo_meta.json` と）・最初と最新の四半期・取得の記録（.json）
2. 公表件数：取引価格情報の中古マンション等（公表の時点までの四半期）が公表以上・+5% 以内
3. 結びつけ：組ごとに 1 つ・アプリにある駅だけ・駅名のある取引の 99.5% 以上・決め方の内訳・例の名前
4. 今の値：全駅の件数（内訳）・平均・中央値・平均築年数・平均面積・⚠ が数え直しと一致・10 件未満は値が空
5. 推移：全点の件数・平均・平均築年数が一致・点の年（取引価格情報 2007 年〜・成約価格情報は窓が 2021 年から）・最後の点の窓 ＝ 今の値の窓
6. 増減率：推移の点から数え直して一致・どちらかの点が 10 件未満なら空
7. 計画書の数字（最新が 2026 年第 2 四半期のときだけ）：例の 8 駅（日吉 6,060 万円・250 件 など）

    python3 pipeline/validate_condo_prices.py              # data/derived/ と、condo_meta.json が指す zip（約 20 秒）
    python3 pipeline/validate_condo_prices.py --derived DIR --zip PATH
"""

from __future__ import annotations

import argparse
import csv
import io
import json
import math
import re
import statistics
import sys
import zipfile
from collections import defaultdict
from dataclasses import dataclass, field
from pathlib import Path

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from condo_rules import (  # noqa: E402
    AREA_MAX_M2,
    AREA_MIN_M2,
    CONVERT_M2,
    DERIVED_DIR,
    ENCODING,
    FLAG_N,
    GROWTH_SOURCE,
    GROWTH_SPANS_Y,
    HEADER,
    KIND,
    MIN_MATCH_SHARE,
    MIN_N,
    PREFECTURE_FILES,
    PUBLISHED_AS_OF,
    PUBLISHED_LAST_QUARTER,
    PUBLISHED_TOLERANCE,
    PUBLISHED_TORIHIKI_CONDO,
    RAW_DIR,
    RESIDENTIAL_USES,
    SOURCE_START,
    SOURCES,
    STATION_DATASET,
    WALK_MAX_MIN,
    WINDOW_QUARTERS,
)

PERIOD = re.compile(r"^(\d{4})年第([1-4])四半期$")
DIGITS = re.compile(r"^\d+$")
BUILT = re.compile(r"^(\d{4})年$")
#: 書き出した値は小数 1 桁。数え直した値との差は丸めの半分まで（丸めの境目を許す）。
TOLERANCE = 0.05 + 1e-6
#: 計画書 §3.9 の例（2024 年 7 月〜2026 年 6 月）：70㎡換算（万円・10 万円に丸め）・件数・平均築年数・中央値の 70㎡換算（万円）。
PLAN_EXAMPLES: dict[str, tuple[int, int, float, int]] = {
    "日吉#1": (6060, 250, 25.7, 5640),
    "武蔵小杉#0": (9810, 633, 15.1, 10110),
    "大宮#1": (6150, 357, 19.2, 5950),
    "新百合ヶ丘#0": (5950, 128, 19.6, 5820),
    "流山おおたかの森#0": (6000, 193, 11.1, 6120),
    "豊洲#0": (11400, 761, 17.5, 11580),
    "吉祥寺#0": (8090, 166, 32.4, 7640),
    "千里中央#0": (4840, 362, 22.6, 5060),
}
PLAN_LATEST = "20262"
#: 名前の結びつけの例（CSV の名前・都道府県 → 駅）。括弧の手がかり・副名・字の揺れ・丁目の数・読み替え・末尾の「駅」・会社の略称。
NAME_EXAMPLES: dict[tuple[str, str], str] = {
    ("大宮(埼玉)", "埼玉県"): "大宮#1",
    ("日吉(神奈川)", "神奈川県"): "日吉#1",
    ("府中(東京)", "東京都"): "府中#0",
    ("中津(大阪メトロ)", "大阪府"): "中津#1",
    ("住吉(ＪＲ・六甲ライナー)", "兵庫県"): "住吉#2",
    ("三ノ宮(ＪＲ)", "兵庫県"): "三ノ宮#0",
    ("西鉄福岡(天神)", "福岡県"): "西鉄福岡（天神）#0",
    ("中町", "富山県"): "中町（西町北）#0",
    ("諫早", "長崎県"): "諫早#0",
    ("本町６丁目", "愛媛県"): "本町六丁目#0",
    ("祗園橋", "熊本県"): "祇園橋#0",
    ("下祇園", "広島県"): "下祗園#0",
    ("なんば(大阪メトロ)", "大阪府"): "難波#0",
    ("あびこ", "大阪府"): "我孫子#0",
    ("我孫子", "千葉県"): "我孫子#1",
    ("東山・おかでんミュージアム駅", "岡山県"): "東山・おかでんミュージアム#0",
    ("栄(名古屋)", "愛知県"): "栄#2",
}


class Checks:
    def __init__(self) -> None:
        self.failed = 0
        self.total = 0

    def add(self, ok: bool, name: str, detail: str = "") -> None:
        self.total += 1
        self.failed += 0 if ok else 1
        print(f"{'PASS' if ok else 'FAIL'}  {name}{'  ' + detail if detail else ''}")


def quarter_of(text: str) -> int:
    match = PERIOD.match(text)
    if match is None:
        raise ValueError(f"取引時期が読めない: {text}")
    return int(match.group(1)) * 4 + int(match.group(2)) - 1


def code_of(index: int) -> str:
    return f"{index // 4}{index % 4 + 1}"


# --- 1. 原典を csv モジュールで読む -----------------------------------------------------------


@dataclass
class Raw:
    rows: list[dict[str, str]]
    files: int
    headers_ok: bool


def read_raw(zip_path: Path) -> Raw:
    rows: list[dict[str, str]] = []
    headers_ok = True
    with zipfile.ZipFile(zip_path) as archive:
        names = [name for name in archive.namelist() if name.lower().endswith(".csv")]
        for name in names:
            with archive.open(name) as handle:
                reader = csv.reader(io.TextIOWrapper(handle, encoding=ENCODING, newline=""))
                header = next(reader)
                headers_ok &= tuple(header) == HEADER
                rows.extend(dict(zip(header, values, strict=True)) for values in reader)
    return Raw(rows, len(names), headers_ok)


# --- 4〜6. 数え直す ---------------------------------------------------------------------------


@dataclass
class Tally:
    n: int = 0
    units: list[float] = field(default_factory=list)
    ages: list[float] = field(default_factory=list)
    areas: list[float] = field(default_factory=list)
    by_source: dict[str, int] = field(default_factory=lambda: defaultdict(int))

    def add(self, source: str, unit: float, age: float | None, area: float) -> None:
        self.n += 1
        self.units.append(unit)
        self.areas.append(area)
        self.by_source[source] += 1
        if age is not None:
            self.ages.append(age)


def target_row(row: dict[str, str]) -> tuple[str, float, float, float | None, int] | None:
    """D-4 の対象なら（情報・1㎡あたりの価格・面積・築年数・四半期）。駅は別に引く。"""
    source = SOURCES[row["価格情報区分"]]
    if source == "torihiki" and row["用途"] not in RESIDENTIAL_USES:
        return None
    if row["取引の事情等"] != "":
        return None
    walk, area, price = row["最寄駅：距離（分）"], row["面積（㎡）"], row["取引価格（総額）"]
    if not (DIGITS.match(walk) and int(walk) <= WALK_MAX_MIN and DIGITS.match(area) and DIGITS.match(price)):
        return None
    area_m2 = float(area)
    if not AREA_MIN_M2 <= area_m2 <= AREA_MAX_M2 or float(price) <= 0:
        return None
    qi = quarter_of(row["取引時期"])
    built = BUILT.match(row["建築年"])
    age = max(0, qi // 4 - int(built.group(1))) if built else None
    return source, float(price) / area_m2, area_m2, age, qi


def point_years(qi: int, latest: int, source: str) -> list[int]:
    """四半期 `qi` の取引が入る推移の点の年（窓は最新と同じ四半期で終わる 8 四半期・窓の始まりは情報の始まり以降）。"""
    first = SOURCE_START[source][0] * 4 + SOURCE_START[source][1] - 1
    years = []
    for year in range(qi // 4 - 1, qi // 4 + 3):
        end = year * 4 + latest % 4
        start = end - WINDOW_QUARTERS + 1
        if start <= qi <= end and start >= first and end <= latest:
            years.append(year)
    return years


def first_point_year(source: str, latest: int) -> int:
    """推移のいちばん古い点の年：窓（最新と同じ四半期で終わる 8 四半期）の始まりが、情報の始まり以降になる最初の年。"""
    first = SOURCE_START[source][0] * 4 + SOURCE_START[source][1] - 1
    year = SOURCE_START[source][0]
    while year * 4 + latest % 4 - WINDOW_QUARTERS + 1 < first:
        year += 1
    return year


def recount(raw: Raw, match: dict[tuple[str, str, str], str], latest: int) -> tuple[dict[str, Tally], dict[tuple[str, str, int], Tally]]:
    current: dict[str, Tally] = defaultdict(Tally)
    history: dict[tuple[str, str, int], Tally] = defaultdict(Tally)
    for row in raw.rows:
        grp = match.get((row["最寄駅：名称"], row["都道府県名"], row["市区町村コード"]))
        picked = target_row(row) if grp else None
        if picked is None:
            continue
        source, unit, area, age, qi = picked
        if latest - WINDOW_QUARTERS < qi <= latest:
            current[grp].add(source, unit, age, area)
        for year in point_years(qi, latest, source):
            history[(grp, source, year)].add(source, unit, age, area)
    return current, history


def p70(units: list[float]) -> float:
    return sum(units) / len(units) * CONVERT_M2 / 10_000


def close(expected: float | None, actual: object) -> bool:
    """数え直した値（丸めない）と書き出した値（小数 1 桁・空は NaN）。"""
    actual_value = float(actual) if actual is not None and not (isinstance(actual, float) and math.isnan(actual)) else None
    if expected is None or actual_value is None:
        return expected is None and actual_value is None
    return abs(expected - actual_value) <= TOLERANCE


# --- 検査 -------------------------------------------------------------------------------------


def check_source(checks: Checks, raw: Raw, meta: dict, zip_path: Path) -> int:
    checks.add(raw.files == PREFECTURE_FILES, f"原典：都道府県ごとの CSV が {PREFECTURE_FILES} 個", f"{raw.files} 個")
    checks.add(raw.headers_ok, f"原典：全ファイルの列が {len(HEADER)} 列の並び")
    kinds = {row["種類"] for row in raw.rows}
    checks.add(kinds == {KIND}, f"原典：種類は「{KIND}」だけ", str(sorted(kinds)))
    by_source = defaultdict(int)
    for row in raw.rows:
        by_source[row["価格情報区分"]] += 1
    checks.add(dict(by_source) == meta["rowsBySource"] and len(raw.rows) == meta["rows"], "原典：件数が condo_meta.json と同じ",
               f"{len(raw.rows):,} 件 {dict(by_source)}")
    quarters = [quarter_of(row["取引時期"]) for row in raw.rows]
    latest = max(quarters)
    checks.add(code_of(min(quarters)) == meta["firstQuarter"] and code_of(latest) == meta["latestQuarter"], "原典：最初と最新の四半期",
               f"{code_of(min(quarters))}〜{code_of(latest)}")
    record = zip_path.with_suffix(".json")
    if record.exists():
        fetched = json.loads(record.read_text(encoding="utf-8"))
        checks.add(fetched["choices"]["to"] == f"{latest // 4}年第{latest % 4 + 1}四半期", "取得の記録：選んだ最新の四半期 ＝ CSV の最新",
                   f"{fetched['choices']['from']}〜{fetched['choices']['to']}・{fetched['downloadedAt']}")
    published_end = PUBLISHED_LAST_QUARTER[0] * 4 + PUBLISHED_LAST_QUARTER[1] - 1
    torihiki = sum(1 for row, qi in zip(raw.rows, quarters, strict=True) if row["価格情報区分"] == "不動産取引価格情報" and qi <= published_end)
    ratio = torihiki / PUBLISHED_TORIHIKI_CONDO
    checks.add(1 <= ratio <= 1 + PUBLISHED_TOLERANCE, f"公表件数：取引価格情報の中古マンション等（{PUBLISHED_AS_OF} 公表）以上・+{PUBLISHED_TOLERANCE:.0%} 以内",
               f"{torihiki:,} 件 ÷ 公表 {PUBLISHED_TORIHIKI_CONDO:,} 件 ＝ {ratio:.4f}")
    return latest


def check_matches(checks: Checks, matches: pd.DataFrame) -> dict[tuple[str, str, str], str]:
    keys = ["station_name", "prefecture", "municipality_code"]
    checks.add(not matches.duplicated(keys).any(), "結びつけ：組ごとに 1 つ")
    app = set(pd.read_csv(STATION_DATASET, usecols=["grp"])["grp"])
    matched = matches[matches["grp"].notna()]
    checks.add(set(matched["grp"]) <= app, "結びつけ：アプリにある駅だけ", f"{matched['grp'].nunique():,} 駅")
    named = matches[matches["method"] != "no-station"]
    share = named.loc[named["grp"].notna(), "rows"].sum() / named["rows"].sum()
    checks.add(share >= MIN_MATCH_SHARE, f"結びつけ：駅名のある取引の {MIN_MATCH_SHARE:.1%} 以上", f"{share:.4%}・内訳 {matches.groupby('method')['rows'].sum().to_dict()}")
    lookup = {(row.station_name, row.prefecture): row.grp for row in matched.itertuples(index=False)}
    wrong = {key: (lookup.get(key), grp) for key, grp in NAME_EXAMPLES.items() if lookup.get(key) != grp}
    checks.add(not wrong, f"結びつけ：例の名前 {len(NAME_EXAMPLES)} 個", f"違い {wrong}" if wrong else "")
    return {(row.station_name, row.prefecture, row.municipality_code): row.grp for row in matched.itertuples(index=False)}


def check_current(checks: Checks, current: dict[str, Tally], table: pd.DataFrame) -> None:
    rows = table.set_index("grp")
    bad: list[str] = []
    for grp, tally in current.items():
        row = rows.loc[grp] if grp in rows.index else None
        shown = tally.n >= MIN_N
        expected = {
            "p70_mean_man": p70(tally.units) if shown else None,
            "p70_median_man": statistics.median(tally.units) * CONVERT_M2 / 10_000 if shown else None,
            "age_mean": (sum(tally.ages) / len(tally.ages) if tally.ages else None) if shown else None,
            "area_mean": sum(tally.areas) / len(tally.areas) if shown else None,
        }
        ok = (
            row is not None
            and int(row["n"]) == tally.n
            and int(row["n_torihiki"]) == tally.by_source["torihiki"]
            and int(row["n_seiyaku"]) == tally.by_source["seiyaku"]
            and all(close(value, row[column]) for column, value in expected.items())
            and close((1.0 if tally.n < FLAG_N else 0.0) if shown else None, row["lown"])
        )
        if not ok:
            bad.append(grp)
    extra = set(rows.index[rows["n"] > 0]) - set(current)
    checks.add(not bad and not extra, f"今の値：全 {len(current):,} 駅が数え直しと一致（件数・内訳・平均・中央値・築年数・面積・⚠）",
               f"違い {bad[:5]}・余分 {sorted(extra)[:5]}" if bad or extra else "")
    hidden = rows[rows["n"] < MIN_N]
    checks.add(bool(hidden[["p70_mean_man", "p70_median_man", "age_mean", "area_mean", "lown"]].isna().all().all()), f"今の値：{MIN_N} 件未満の駅は値が空",
               f"{len(hidden):,} 駅")


def check_history(checks: Checks, history: dict[tuple[str, str, int], Tally], table: pd.DataFrame, latest: int) -> None:
    rows = table.set_index(["grp", "source", "year"])
    bad = []
    for key, tally in history.items():
        row = rows.loc[key] if key in rows.index else None
        shown = tally.n >= MIN_N
        ok = (
            row is not None
            and int(row["n"]) == tally.n
            and close(p70(tally.units) if shown else None, row["p70_mean_man"])
            and close((sum(tally.ages) / len(tally.ages) if tally.ages else None) if shown else None, row["age_mean"])
        )
        if not ok:
            bad.append(key)
    extra = set(rows.index) - set(history)
    checks.add(not bad and not extra, f"推移：全 {len(history):,} 点が数え直しと一致（件数・平均・平均築年数）",
               f"違い {bad[:5]}・余分 {sorted(extra)[:5]}" if bad or extra else "")
    years = {source: (int(group.min()), int(group.max())) for source, group in table.groupby("source")["year"]}
    expected = {source: (first_point_year(source, latest), latest // 4) for source in SOURCES.values()}
    checks.add(years == expected, "推移：点の年（窓の始まりが情報の始まり以降で、最新の年まで）", f"{years}")
    last = table[(table["source"] == GROWTH_SOURCE) & (table["year"] == latest // 4)]
    window_ok = set(last["from_q"]) == {code_of(latest - WINDOW_QUARTERS + 1)} and set(last["to_q"]) == {code_of(latest)}
    checks.add(window_ok, "推移：最後の点の窓 ＝ 今の値の窓", f"{code_of(latest - WINDOW_QUARTERS + 1)}〜{code_of(latest)}")


def check_growth(checks: Checks, history: dict[tuple[str, str, int], Tally], table: pd.DataFrame, latest: int) -> None:
    rows = table.set_index("grp")
    last = latest // 4
    bad = []
    for grp in rows.index:
        for span in GROWTH_SPANS_Y:
            end, base = history.get((grp, GROWTH_SOURCE, last)), history.get((grp, GROWTH_SOURCE, last - span))
            expected = (p70(end.units) / p70(base.units) - 1) * 100 if end and base and end.n >= MIN_N and base.n >= MIN_N else None
            if not close(expected, rows.loc[grp, f"gr_{span}y"]):
                bad.append((grp, span))
    counts = {span: int(rows[f"gr_{span}y"].notna().sum()) for span in GROWTH_SPANS_Y}
    checks.add(not bad, "増減率：全駅の 5・10・15 年が推移の点から数え直したものと一致・10 件未満の点なら空", f"違い {bad[:5]}" if bad else f"駅の数 {counts}")


def check_plan(checks: Checks, table: pd.DataFrame, meta: dict) -> None:
    if meta["latestQuarter"] != PLAN_LATEST:
        print(f"SKIP  計画書の例（最新が {PLAN_LATEST} のときだけ。いまは {meta['latestQuarter']}）")
        return
    rows = table.set_index("grp")
    wrong = {}
    for grp, (value, n, age, median) in PLAN_EXAMPLES.items():
        row = rows.loc[grp]
        got = (round(float(row["p70_mean_man"]), -1), int(row["n"]), round(float(row["age_mean"]), 1), round(float(row["p70_median_man"]), -1))
        if got != (value, n, age, median):
            wrong[grp] = got
    checks.add(not wrong, f"計画書 §3.9 の例 {len(PLAN_EXAMPLES)} 駅（70㎡換算・件数・平均築年数・中央値）", f"違い {wrong}" if wrong else "")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--derived", type=Path, default=DERIVED_DIR)
    parser.add_argument("--zip", type=Path, default=None)
    args = parser.parse_args()
    meta = json.loads((args.derived / "condo_meta.json").read_text(encoding="utf-8"))
    zip_path = args.zip or RAW_DIR / meta["source"]["zip"]
    checks = Checks()
    raw = read_raw(zip_path)
    latest = check_source(checks, raw, meta, zip_path)
    matches = pd.read_csv(args.derived / "condo_station_match.csv", dtype={"municipality_code": str}, keep_default_na=False, na_values={"grp": [""]})
    match = check_matches(checks, matches)
    current, history = recount(raw, match, latest)
    station_table = pd.read_csv(args.derived / "station_condo.csv")
    history_table = pd.read_csv(args.derived / "station_condo_history.csv", dtype={"from_q": str, "to_q": str})
    check_current(checks, current, station_table)
    check_history(checks, history, history_table, latest)
    check_growth(checks, history, station_table, latest)
    check_plan(checks, station_table, meta)
    print(f"\n{checks.total - checks.failed}/{checks.total} PASS")
    return 1 if checks.failed else 0


if __name__ == "__main__":
    raise SystemExit(main())

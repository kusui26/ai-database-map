"""駅名の読みの表を作る（駅名の検索用・2026-12-25・`docs/261001_fix_user_feedback_ui.md` §6.9.4）。

    python3 pipeline/build_station_readings.py    # → data/derived/station_readings.csv（grp, reading）
    python3 pipeline/load_station_readings.py     # → DB（public.stations.reading）

検索欄に「しんじゅく」と打っても新宿が出るように、駅ごとに読み（ひらがな）を 1 つ持つ。読みは、駅データ.jp の有料版にだけある
「駅名称(カナ)」を加工して作る（利用規約：商用可・加工したデータの第三者提供可。原典そのものはリポジトリにも DB にも置かない）。

## 決め方（上から順に）

1. 直しの表 `station_reading_fixes.csv`：人が確かめた読み（出典つき）。原典の誤り（大池遊園は 1999 年から「おいけゆうえん」）・
   原典では別の駅名（宝町 → スタジアムシティサウス）・原典に無い駅（ケーブルカー・黒部峡谷・ディズニーリゾートライン）・会社で読みの違う
   駅（木幡は JR が「こはた」・京阪が「こわた」。もう片方を別名に入れる）
2. 路線の取り込み（`build_lines.py`）で結びつけた駅レコードの読み
3. 廃止の駅：同じ名前で 2km 以内にある、廃止のレコードの読み（路線の取り込みは営業中のレコードだけを結びつける）

## 検証（このスクリプト自身が落とす）

- 全駅に、ひらがなだけの読みが 1 つ付く（読みが 2 つに割れた駅は、直しの表で決める）
- 直しの表は、駅の番号と駅名が合い、原典の読みと違う（原典が直ったら、直しの行を消す）
- 知っている読み（難読・別名つき・廃止・直し）が合う

原典とは独立の 2 つ（ウィキデータの「かな名」・ウィキペディアの記事の冒頭）とも突き合わせてある：9,273 駅のうち 9,203 駅がどちらかと一致し、
残りの 70 駅（記事が無い・となりの別の駅の記事に行き着く など）は、1 駅ずつ読みを確かめた（2026-12-25・§6.9.4）。
"""

from __future__ import annotations

import re
import unicodedata
from collections import Counter, defaultdict
from dataclasses import dataclass
from pathlib import Path

import line_common as common
import line_rules as rules

FIXES_CSV = Path(__file__).resolve().parent / "station_reading_fixes.csv"
READINGS_CSV = common.DERIVED / "station_readings.csv"
READING_COLUMNS = ["grp", "reading"]

#: 廃止のレコードを同じ駅とみなす距離の上限（m）。
CLOSED_MAX_M = 2_000
#: 「ァ〜ヶ」と「ぁ〜ゖ」の文字コードの差。
KATAKANA_OFFSET = ord("ァ") - ord("ぁ")
#: 駅名に添えた別名の始まり（「押上〈スカイツリー前〉」「西鉄福岡（天神）」）。
ALIAS_MARK = re.compile(r"[（(〈]")
#: 読みの形：ひらがなと「ー」。別名の読みは半角の括弧に入れる（「ひろしまこう(うじな)」）。
READING_FORM = re.compile(r"[ぁ-ゖー]+(\([ぁ-ゖー]+\))?")

#: 知っている読み（難読・原典の別名を外したもの・廃止の駅・直しの表・同じ名前で読みの違う駅）。
KNOWN: dict[str, str] = {
    "新宿#0": "しんじゅく",
    "放出#0": "はなてん",
    "十三#0": "じゅうそう",
    "特牛#0": "こっとい",
    "獨協大学前#0": "どっきょうだいがくまえ",
    "押上#0": "おしあげ",
    "広島港（宇品）#0": "ひろしまこう(うじな)",
    "木幡#0": "こはた(こわた)",
    "増毛#0": "ましけ",
    "大池遊園#0": "おいけゆうえん",
    "黒部ダム#0": "くろべだむ",
}


@dataclass(frozen=True)
class Reading:
    """1 駅の読みと、その決め方。"""

    grp: str
    text: str
    how: str


def hiragana(kana: str) -> str:
    """カタカナ → ひらがな（空白と「・」は除き、括弧は半角で残す）。"""
    text = re.sub(r"[\s・]", "", unicodedata.normalize("NFKC", kana))
    return "".join(chr(ord(c) - KATAKANA_OFFSET) if "ァ" <= c <= "ヶ" else c for c in text)


def reading_of(record: dict[str, str], station: common.AppStation) -> str:
    """駅レコードの読み。原典の駅名にだけ別名が付いていれば、別名の読みを外す（「オシアゲ　スカイツリーマエ」→ おしあげ）。"""
    kana = record["station_name_k"]
    if ALIAS_MARK.search(record["station_name"]) and not ALIAS_MARK.search(station.name):
        kana = re.split(r"[（(〈\s]", kana)[0]
    return hiragana(kana)


def linked_readings(records: list[dict[str, str]], stations: list[common.AppStation]) -> dict[str, list[str]]:
    """路線の取り込みで結びつけた駅レコードの読み（grp → 読み・ふつうは 1 つ）。"""
    by_cd = {record["station_cd"]: record for record in records}
    by_grp = {station.grp: station for station in stations}
    found: dict[str, set[str]] = defaultdict(set)
    for link in common.read_csv(common.LINE_LINKS_CSV):
        if link["grp"]:
            found[link["grp"]].add(reading_of(by_cd[link["station_cd"]], by_grp[link["grp"]]))
    return {grp: sorted(readings) for grp, readings in found.items()}


def closed_readings(records: list[dict[str, str]], stations: list[common.AppStation]) -> dict[str, list[str]]:
    """廃止の駅の読み：同じ名前で、いちばん近い（2km 以内の）営業中でないレコード。"""
    by_key: dict[str, list[dict[str, str]]] = defaultdict(list)
    for record in records:
        if record["e_status"] != common.ACTIVE:
            by_key[common.name_key(record["station_name"])].append(record)
    found: dict[str, list[str]] = {}
    for station in stations:
        near = sorted(
            (common.distance_m(station.lon, station.lat, float(r["lon"]), float(r["lat"])), r["station_cd"], r)
            for r in by_key.get(station.key, [])
        )
        if near and near[0][0] <= CLOSED_MAX_M:
            found[station.grp] = [reading_of(near[0][2], station)]
    return found


def read_fixes(stations: list[common.AppStation]) -> dict[str, str]:
    """直しの表（grp → 読み）。駅の番号と駅名が合わない行があれば止まる（駅マスタが変わったら、番号も変わりうる）。"""
    names = {station.grp: station.name for station in stations}
    rows = common.read_csv(FIXES_CSV)
    wrong = [row["grp"] for row in rows if names.get(row["grp"]) != row["station_name"]]
    if wrong:
        raise SystemExit(f"直しの表の駅が、駅の一覧と合いません: {wrong[:10]}")
    return {row["grp"]: row["reading"] for row in rows}


def decide(
    station: common.AppStation, fixes: dict[str, str], linked: dict[str, list[str]], closed: dict[str, list[str]]
) -> Reading:
    if station.grp in fixes:
        return Reading(station.grp, fixes[station.grp], "直しの表")
    for how, source in (("路線の取り込みの結びつけ", linked), ("廃止のレコード", closed)):
        readings = source.get(station.grp, [])
        if len(readings) == 1:
            return Reading(station.grp, readings[0], how)
        if readings:
            raise SystemExit(f"{station.grp} の読みが割れています: {readings} — {FIXES_CSV.name} で決めてください")
    raise SystemExit(f"{station.grp} の読みがありません — {FIXES_CSV.name} に足してください")


def check(readings: list[Reading], fixes: dict[str, str], linked: dict[str, list[str]], closed: dict[str, list[str]]) -> None:
    malformed = [r for r in readings if not READING_FORM.fullmatch(r.text)]
    if malformed:
        raise SystemExit(f"読みの形が違います: {malformed[:10]}")
    needless = [grp for grp, text in fixes.items() if (linked.get(grp) or closed.get(grp)) == [text]]
    if needless:
        raise SystemExit(f"原典の読みと同じ直し（要らない行）: {needless}")
    by_grp = {r.grp: r.text for r in readings}
    unknown = {grp: (by_grp.get(grp), text) for grp, text in KNOWN.items() if by_grp.get(grp) != text}
    if unknown:
        raise SystemExit(f"知っている読みと違います（作った読み, 正しい読み）: {unknown}")


def main() -> int:
    stations = common.load_app_stations()
    records = common.read_csv(common.SOURCE_DIR / rules.STATION_FILE)
    linked, closed = linked_readings(records, stations), closed_readings(records, stations)
    fixes = read_fixes(stations)
    readings = [decide(station, fixes, linked, closed) for station in stations]
    check(readings, fixes, linked, closed)
    common.write_csv(READINGS_CSV, READING_COLUMNS, [{"grp": r.grp, "reading": r.text} for r in readings])
    print(f"OK {READINGS_CSV.name} {len(readings):,} 駅（{dict(Counter(r.how for r in readings))}）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

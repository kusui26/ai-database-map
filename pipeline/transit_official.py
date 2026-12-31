"""国の「交通空白」等リストアップ一覧表（地域の足）を、市区町村ごとの表にする（2026-12-31・PR-2 DB と API）。

国土交通省が、市区町村の届けをまとめた PDF（`transit_rules.OFFICIAL_LIST_URL`）。まちの画面と AI が、出どころつきで添える。

- **「交通空白」地区**：移動の足が無い・使いにくいなど、地域交通のお困りごとがあり、何らかの対応が要ると市区町村が考えている地区。
  **距離だけで決めたものではない**ので、この作品の「1 路線だけの場所」とは、数え方の考えが違う
- **要モニタリング地区**：いますぐの対応までは要らないが、お困りごとが起きないように見守る地区
- 政令指定都市は市でまとめて 1 行（`muni_code` は市のコード）。数字の無い（「-」の）市区町村も、数を空にして残す
- 人口は千人・面積は km2 の整数で載っている（丸める前の値は公開されていない）

    python3 pipeline/transit_official.py   # PDF を取り（あれば取らない）、読んで確かめ、data/derived/transit/official_list.csv に書く

確かめること（合わなければ書き出さない）：市区町村が行政区域と 1 つずつ対応する・地区の数＝実施中＋準備中＋検討中・都道府県ごとと全国の合計が、
PDF の合計の行と同じ（人口と面積は、丸めの分だけの差を許す）。
"""

from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

import pandas as pd
import requests

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fetch_transit_feeds import HEADERS, TIMEOUT_S  # noqa: E402
from transit_rules import DERIVED_DIR, OFFICIAL_LIST_URL, OFFICIAL_NAMES, OUT_DIR, RAW_DIR, ROOT  # noqa: E402

PDF = RAW_DIR / "official" / OFFICIAL_LIST_URL.rsplit("/", 1)[-1]
OFFICIAL_LIST_CSV = OUT_DIR / "official_list.csv"
AREA_UNITS_CSV = DERIVED_DIR / "area_units.csv"
#: 数の列（PDF の左から）：「交通空白」地区の総数・実施中・準備中・検討中・居住人口（千人）・面積／要モニタリング地区の総計・居住人口（千人）・面積。
COLUMNS: tuple[str, ...] = (
    "gap_areas", "gap_running", "gap_preparing", "gap_considering", "gap_people_k", "gap_km2", "watch_areas", "watch_people_k", "watch_km2",
)
#: 1 つずつ数えた列（合計がぴったり合う）と、丸めてある列（行の数 × 0.5 まで合計とずれる）。
COUNTS: tuple[str, ...] = ("gap_areas", "gap_running", "gap_preparing", "gap_considering", "watch_areas")
ROUNDED: tuple[str, ...] = ("gap_people_k", "gap_km2", "watch_people_k", "watch_km2")
#: 県の合計の行と、全国の合計の行の名前。
PREFECTURE_TOTAL, NATIONAL_TOTAL = "自治体計", "合計"
NOT_WRITTEN = "-"
_PREFECTURE = r"北海道|東京都|京都府|大阪府|\S{2,3}県"
_NUMBERS = rf"((?:(?:[\d,]+|{NOT_WRITTEN})\s+){{8}}(?:[\d,]+|{NOT_WRITTEN}))"
#: 市区町村（と県の合計）の行。終わりは「計画の位置づけ」の印（合計の行では、印の数）。
ROW = re.compile(rf"^\s*({_PREFECTURE})\s+(\S+)\s+{_NUMBERS}\s*([〇○]|{NOT_WRITTEN}|[\d,]+)?\s*$")
TOTAL_ROW = re.compile(rf"^\s*({NATIONAL_TOTAL})\s+{_NUMBERS}\s+([\d,]+)\s*$")


def fetch(path: Path = PDF) -> Path:
    """PDF を取る（手元にあれば取らない）。"""
    if not path.exists():
        response = requests.get(OFFICIAL_LIST_URL, headers=HEADERS, timeout=TIMEOUT_S)
        response.raise_for_status()
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(response.content)
    return path


def text_of(path: Path) -> str:
    """PDF の文字（列の並びを保つ）。poppler の `pdftotext` を使う。"""
    return subprocess.run(["pdftotext", "-layout", str(path), "-"], check=True, capture_output=True, text=True, encoding="utf-8").stdout


def number(text: str) -> float:
    return float("nan") if text == NOT_WRITTEN else float(text.replace(",", ""))


def parse(text: str) -> pd.DataFrame:
    """PDF の文字 → 行ごとの表：prefecture・name（市区町村か、合計の行の名前）・数の列・planned（印。合計の行では印の数）。"""
    rows = []
    for line in text.splitlines():
        if (found := ROW.match(line)) is not None:
            prefecture, name, numbers, mark = found.groups()
        elif (found := TOTAL_ROW.match(line)) is not None:
            (name, numbers, mark), prefecture = found.groups(), ""
        else:
            continue
        counted = mark is not None and mark not in ("〇", "○", NOT_WRITTEN)
        rows.append((prefecture, name, *map(number, numbers.split()), number(mark) if counted else float(mark in ("〇", "○"))))
    return pd.DataFrame(rows, columns=["prefecture", "name", *COLUMNS, "planned"])


def total_problems(rows: pd.DataFrame, totals: pd.DataFrame) -> list[str]:
    """合計の行（`totals` は県ごと。全国は prefecture が空）と、市区町村の和の違い。"""
    problems = []
    for total in totals.itertuples(index=False):
        part = rows if total.prefecture == "" else rows[rows["prefecture"] == total.prefecture]
        for column in (*COUNTS, "planned", *ROUNDED):
            allowed = 0.5 * (len(part) + 1) if column in ROUNDED else 0.0
            if abs(part[column].sum() - getattr(total, column)) > allowed:
                problems.append(f"{total.prefecture or '全国'} {column}：和 {part[column].sum():,.0f}・合計の行 {getattr(total, column):,.0f}")
    return problems


def problems_of(rows: pd.DataFrame, totals: pd.DataFrame) -> list[str]:
    """表の中のつじつま。"""
    broken = rows[(rows["gap_areas"] != rows[["gap_running", "gap_preparing", "gap_considering"]].sum(axis=1, min_count=3)) & rows["gap_areas"].notna()]
    found = [f"地区の数が内訳の和と違う: {name}" for name in broken["name"].head(5)]
    expected = {"", *rows["prefecture"]}
    if set(totals["prefecture"]) != expected or len(totals) != len(expected):
        found.append("県か全国の合計の行が足りない・多い")
    return found + total_problems(rows, totals)


def with_codes(rows: pd.DataFrame, units: pd.DataFrame) -> pd.DataFrame:
    """市区町村のコードを付ける（政令指定都市は市のコード）。行政区域と 1 つずつ対応しなければ止まる。"""
    official = units[units["kind"].isin(["municipality", "city"])]
    codes = dict(zip(zip(official["prefecture"], official["name"], strict=True), official["code"], strict=True))
    names = [(prefecture, OFFICIAL_NAMES.get((prefecture, name), name)) for prefecture, name in zip(rows["prefecture"], rows["name"], strict=True)]
    if len(set(names)) != len(names) or set(names) != set(codes):
        raise ValueError(f"行政区域と 1 つずつ対応しない: {sorted(set(names) ^ set(codes))[:5]}")
    return rows.assign(muni_code=[codes[name] for name in names]).sort_values("muni_code", ignore_index=True)


def official_list(text: str, units: pd.DataFrame) -> pd.DataFrame:
    """PDF の文字と行政区域の一覧 → 市区町村ごとの表（`muni_code`・数の列・`planned`＝地域公共交通計画に位置づけている）。"""
    table = parse(text)
    summed = table["name"].isin([PREFECTURE_TOTAL, NATIONAL_TOTAL])
    rows, totals = table[~summed].reset_index(drop=True), table[summed].reset_index(drop=True)
    if problems := problems_of(rows, totals):
        raise ValueError("／".join(problems[:5]))
    coded = with_codes(rows, units)
    whole = coded.astype({column: "Int64" for column in COLUMNS})
    return whole.assign(planned=(coded["planned"] > 0).astype("boolean").mask(coded["gap_areas"].isna()))[["muni_code", *COLUMNS, "planned"]]


def main() -> int:
    table = official_list(text_of(fetch()), pd.read_csv(AREA_UNITS_CSV, dtype=str))
    OFFICIAL_LIST_CSV.parent.mkdir(parents=True, exist_ok=True)
    table.to_csv(OFFICIAL_LIST_CSV, index=False)
    written = table["gap_areas"].notna()
    print(f"市区町村 {len(table):,}（数字のあるもの {int(written.sum()):,}）・「交通空白」地区 {int(table['gap_areas'].sum()):,}・要モニタリング地区 {int(table['watch_areas'].sum()):,}")
    print(f"書き出した → {OFFICIAL_LIST_CSV.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

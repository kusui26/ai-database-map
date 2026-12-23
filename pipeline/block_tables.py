"""区（基本単位区）の人口の表の読み方（2026-12-23・261222 PR-1）— e-Stat の小地域集計 第 1 表（都道府県ごとの CSV）。

年によって列の位置が違う（2025 年は「政令市・郡・振興局名」の列が増えた）ので、**見出しの名前で列を探す**。1 つの区が調査区
（約 50 世帯）ごとの行に分かれているので、区の番号で足す。CSV ごとに、次が崩れたら止める：

- 値が数か「-」（該当なし＝0 人）だけ。秘匿の「X」が 1 つでもあれば止める（この表に秘匿は無い）
- 区の番号が 9 桁の数字
- 市区町村の合計の行 ＝ その市区町村の区の和（1 人単位）

年ごとに、区の数と人数の和を `block_rules.BLOCK_TABLES`（公表値）と照合する。
"""

from __future__ import annotations

import csv
import io
import itertools
from pathlib import Path

import pandas as pd

from block_names import normalize
from block_rules import BLOCK_TABLES, CACHE_DIR, MATCH_AREAS, ROOT, TABLES_DIR, BlockTable

ENCODING = "cp932"
#: 見出しの行を探す範囲（先頭は表の名前と注）。
HEADER_SEARCH_LINES = 10
MUNICIPALITY_LABEL = "市区町村コード"
BLOCK_LABEL = "基本単位区番号"
TOWN_LABEL = "大字・町名"
CHOME_LABEL = "字・丁目名"
#: 値と番号の「無い」の書き方（2015 年は空、2020・2025 年は「-」）。
NOTHING: frozenset[str] = frozenset({"", "-"})
BLOCK_NUMBER = r"\d{9}"
#: 区の番号（14 桁）の切れ目：市区町村・丁目（町字と丁目などまで）・区の番号の頭 2 桁。
MUNICIPALITY_DIGITS = 5
CHOME_DIGITS = 11
BLOCK_HEAD_DIGITS = 13


class BlockTableError(RuntimeError):
    """表の形が決まりと違う（列が無い・値が数でない・合計が合わない）。"""


# --- CSV 1 つ ------------------------------------------------------------------------


def _find_header(text: str, source: str) -> tuple[int, list[str]]:
    """見出しの行までの行数（値はその次の行から）と、列の名前。"""
    reader = csv.reader(io.StringIO(text))
    for labels in itertools.islice(reader, HEADER_SEARCH_LINES):
        if MUNICIPALITY_LABEL in labels:
            return reader.line_num, labels
    raise BlockTableError(f"{source}: 見出しの行（{MUNICIPALITY_LABEL}）が先頭の {HEADER_SEARCH_LINES} 行に無い")


def _column_positions(labels: list[str], table: BlockTable, source: str) -> dict[int, str]:
    """列の位置 → 名前（番号・町名・人数の 5 つだけ）。"""
    wanted = {MUNICIPALITY_LABEL: "municipality", BLOCK_LABEL: "number", TOWN_LABEL: "town_ja", CHOME_LABEL: "chome_ja",
              table.people_label: "people"}
    missing = [label for label in wanted if labels.count(label) != 1]
    if missing:
        raise BlockTableError(f"{source}: 見出しに {missing} が 1 つだけ無い（{labels}）")
    return {labels.index(label): name for label, name in wanted.items()}


def _people(text: pd.Series, source: str) -> pd.Series:
    """人数の列 → 整数（「-」と空は 0）。ほかの記号があれば止める。"""
    present = ~text.isin(NOTHING)
    odd = text[present & ~text.str.fullmatch(r"\d+")]
    if len(odd) > 0:
        raise BlockTableError(f"{source}: 人数に数でない値 {sorted(set(odd))[:5]}")
    return text.where(present, "0").astype("int64")


def _check_totals(rows: pd.DataFrame, is_total: pd.Series, source: str) -> None:
    """市区町村の合計の行 ＝ 区の和。合計の行は、どの市区町村にも 1 つ。"""
    totals = rows[is_total].set_index("municipality")["people"]
    sums = rows[~is_total].groupby("municipality")["people"].sum()
    if not totals.index.is_unique or set(totals.index) != set(sums.index):
        raise BlockTableError(f"{source}: 合計の行が市区町村ごとに 1 つでない（合計 {len(totals)}・区のある市区町村 {len(sums)}）")
    wrong = sums.index[sums != totals.reindex(sums.index)]
    if len(wrong) > 0:
        raise BlockTableError(f"{source}: 区の和が市区町村の合計と違う {list(wrong[:5])}")


def _read_rows(payload: bytes, table: BlockTable, source: str) -> pd.DataFrame:
    """CSV の行（番号・町名・人数の 5 列・どれも文字のまま）。途中で切れたもの・別のもの（エラーの画面など）なら止める。"""
    try:
        text = payload.decode(ENCODING)
        header_lines, labels = _find_header(text, source)
        positions = _column_positions(labels, table, source)
        rows = pd.read_csv(io.StringIO(text), skiprows=header_lines, header=None, usecols=list(positions), dtype=str, keep_default_na=False)
    except (UnicodeDecodeError, csv.Error, pd.errors.ParserError) as error:
        raise BlockTableError(f"{source}: CSV として読めない（{type(error).__name__}）") from error
    return rows.rename(columns=positions)


def read_block_csv(payload: bytes, table: BlockTable, source: str) -> pd.DataFrame:
    """CSV 1 つ → 区（code・people・town_ja・chome_ja）。区の番号の順は表のまま。"""
    rows = _read_rows(payload, table, source)
    rows["number"] = rows["number"].str.strip()
    is_total = rows["number"].isin(NOTHING)
    if not rows["number"][~is_total].str.fullmatch(BLOCK_NUMBER).all():
        raise BlockTableError(f"{source}: 区の番号が 9 桁の数字でない行がある")
    rows["people"] = _people(rows["people"].str.strip(), source)
    _check_totals(rows, is_total, source)
    blocks = rows[~is_total]
    blocks = blocks.assign(code=blocks["municipality"] + blocks["number"])
    return blocks.groupby("code", sort=False, as_index=False).agg(
        people=("people", "sum"), town_ja=("town_ja", "first"), chome_ja=("chome_ja", "first"))


# --- 1 年分 --------------------------------------------------------------------------


def table_paths(year: int) -> list[Path]:
    """取得済みの CSV（名前の順＝都道府県の順）。数が決まりと違えば止める。"""
    paths = sorted((TABLES_DIR / str(year)).glob("*.csv"))
    expected = BLOCK_TABLES[year].files
    if len(paths) != expected:
        raise SystemExit(f"{(TABLES_DIR / str(year)).relative_to(ROOT)} の CSV が {len(paths)} 個（{expected} 個のはず）。"
                         "先に python3 pipeline/fetch_census_blocks.py を実行してください")
    return paths


def _check_year(blocks: pd.DataFrame, table: BlockTable) -> None:
    people = int(blocks["people"].sum())
    if not blocks["code"].is_unique:
        raise BlockTableError(f"{table.year} 年：同じ番号の区が 2 つの CSV にある")
    if (len(blocks), people) != (table.blocks, table.people):
        raise BlockTableError(f"{table.year} 年：区 {len(blocks):,}・{people:,} 人（{table.blocks:,}・{table.people:,} のはず）")


def read_blocks(year: int) -> pd.DataFrame:
    """1 年分の区（code・people・town_ja・chome_ja）。読んだ控えが CSV より新しければ、控えを読む。"""
    paths = table_paths(year)
    cache = CACHE_DIR / f"blocks_{year}.parquet"
    if cache.exists() and cache.stat().st_mtime >= max(path.stat().st_mtime for path in paths):
        return pd.read_parquet(cache)
    table = BLOCK_TABLES[year]
    blocks = pd.concat([read_block_csv(path.read_bytes(), table, f"{year}/{path.name}") for path in paths], ignore_index=True)
    _check_year(blocks, table)
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    blocks.to_parquet(cache, index=False)
    return blocks


# --- つなぐための列 ---------------------------------------------------------------------


def match_areas(codes: pd.Series) -> pd.Series:
    """区の番号 → つなぐ範囲（ふつうは市区町村。浜松市は市全体）。"""
    municipality = codes.str[:MUNICIPALITY_DIGITS]
    return municipality.map(MATCH_AREAS).fillna(municipality)


def with_keys(blocks: pd.DataFrame) -> pd.DataFrame:
    """つなぐための列を足す：area（範囲）・town と name（書き方をそろえた町名・町名＋字）・chome・block（3 桁）・head（頭 2 桁）。"""
    pairs = blocks[["town_ja", "chome_ja"]].drop_duplicates()
    town = pairs["town_ja"].map(normalize)
    names = pairs.assign(town=town, name=town + pairs["chome_ja"].map(normalize))
    keyed = blocks.merge(names, on=["town_ja", "chome_ja"], how="left", validate="many_to_one")
    code = keyed["code"]
    return keyed.assign(area=match_areas(code), chome=code.str[:CHOME_DIGITS], block=code.str[CHOME_DIGITS:],
                        head=code.str[CHOME_DIGITS:BLOCK_HEAD_DIGITS])

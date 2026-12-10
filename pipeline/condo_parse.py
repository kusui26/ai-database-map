"""不動産情報ライブラリの CSV（中古マンション等）の読み方（2026-12-10・PR-1 データ）。

zip の中の都道府県ごとの CSV（cp932・21 列）を読み、列の並びを確かめてから、数の列を読む。並び・種類・価格情報区分・
取引時期が想定と違えば、黙って読み飛ばさずに止める（変な数字を出さない）。決まりは `condo_rules.py`。
"""

from __future__ import annotations

import re
import zipfile
from pathlib import Path

import numpy as np
import pandas as pd

from condo_rules import ENCODING, HEADER, KIND, PREFECTURE_FILES, RESIDENTIAL_USES, SOURCES, WALK_BANDS

#: 「2025年第3四半期」。
PERIOD_PATTERN = re.compile(r"^(\d{4})年第([1-4])四半期$")
#: zip の中の CSV の名前（`13_Tokyo_20053_20262.csv`）。頭の 2 桁が都道府県コード。
MEMBER_PATTERN = re.compile(r"^(\d{2})_.+_(\d{5})_(\d{5})\.csv$")
#: 建築年（「1999年」）。「戦前」と空は読めない（築年数を出さない）。
BUILT_PATTERN = re.compile(r"^(\d{4})年$")


class CsvShapeError(ValueError):
    """CSV の形が想定と違う（列の並び・種類・ファイルの数など）。"""


# --- 四半期 ------------------------------------------------------------------------------------


def quarter_index(year: int, quarter: int) -> int:
    """四半期の通し番号（年 × 4 ＋ 四半期 − 1）。差がそのまま四半期の数になる。"""
    return year * 4 + quarter - 1


def quarter_of(index: int) -> tuple[int, int]:
    """通し番号 → （年, 四半期）。"""
    return index // 4, index % 4 + 1


def quarter_code(index: int) -> str:
    """通し番号 → 「20253」（年 4 桁 ＋ 四半期 1 桁。公式サイトのファイル名と同じ書き方）。"""
    year, quarter = quarter_of(index)
    return f"{year}{quarter}"


def quarter_label(index: int) -> str:
    """通し番号 → 「2025年第3四半期」（公式サイトの選択肢と同じ書き方）。"""
    year, quarter = quarter_of(index)
    return f"{year}年第{quarter}四半期"


def parse_quarter_label(text: str) -> int | None:
    """「2025年第3四半期」→ 通し番号。形が違えば None。"""
    match = PERIOD_PATTERN.match(text.strip())
    return quarter_index(int(match.group(1)), int(match.group(2))) if match else None


# --- 列の読み方（ベクトル） --------------------------------------------------------------------


def parse_walk(texts: pd.Series) -> pd.Series:
    """最寄駅までの分：整数はそのまま、30 分以上の帯は下端（30・60・90・120）、空と読めないものは NaN。"""
    numbers = pd.to_numeric(texts.where(texts.str.fullmatch(r"\d+")), errors="coerce")
    bands = texts.map(WALK_BANDS)
    return numbers.fillna(bands).astype(float)


def parse_number(texts: pd.Series) -> pd.Series:
    """数字だけの列（価格・面積）。「2,000㎡以上」のような丸めた文字や空は NaN。"""
    return pd.to_numeric(texts.where(texts.str.fullmatch(r"\d+(\.\d+)?")), errors="coerce").astype(float)


def parse_built(texts: pd.Series) -> pd.Series:
    """建築年（「1999年」→ 1999）。「戦前」・空は NaN。"""
    return pd.to_numeric(texts.str.extract(BUILT_PATTERN, expand=False), errors="coerce").astype(float)


def parse_period(texts: pd.Series) -> pd.Series:
    """取引時期 → 四半期の通し番号。読めない行があれば止める（原典の形が変わった）。"""
    parts = texts.str.extract(PERIOD_PATTERN)
    if parts.isna().any().any():
        bad = texts[parts.isna().any(axis=1)].unique()[:5].tolist()
        raise CsvShapeError(f"取引時期が読めない: {bad}")
    return parts[0].astype(int) * 4 + parts[1].astype(int) - 1


# --- zip を読む --------------------------------------------------------------------------------


def csv_members(archive: zipfile.ZipFile) -> list[str]:
    """zip の中の都道府県ごとの CSV（47 個・都道府県コード 01〜47 が 1 つずつ）。数が違えば止める。"""
    names = sorted(name for name in archive.namelist() if name.lower().endswith(".csv"))
    codes = sorted(match.group(1) for name in names if (match := MEMBER_PATTERN.match(Path(name).name)))
    expected = [f"{code:02d}" for code in range(1, PREFECTURE_FILES + 1)]
    if len(names) != PREFECTURE_FILES or codes != expected:
        raise CsvShapeError(f"都道府県ごとの CSV が {PREFECTURE_FILES} 個そろっていない（{len(names)} 個）")
    return names


def read_member(archive: zipfile.ZipFile, name: str) -> pd.DataFrame:
    """CSV 1 つを文字のまま読む。列の並びが `HEADER` と違えば止める。"""
    with archive.open(name) as handle:
        frame = pd.read_csv(handle, encoding=ENCODING, dtype=str, keep_default_na=False)
    if tuple(frame.columns) != HEADER:
        raise CsvShapeError(f"列の並びが想定と違う: {name}: {list(frame.columns)}")
    return frame


def read_zip(path: Path) -> pd.DataFrame:
    """zip の 47 都道府県の CSV を 1 つの表にする（文字のまま）。"""
    with zipfile.ZipFile(path) as archive:
        frames = [read_member(archive, name) for name in csv_members(archive)]
    return pd.concat(frames, ignore_index=True)


# --- 数の表にする ------------------------------------------------------------------------------


def check_values(raw: pd.DataFrame) -> None:
    """種類と価格情報区分が想定の値だけか。違えば止める（別の種類を落とした・区分の名前が変わった）。"""
    kinds = set(raw["種類"].unique())
    if kinds != {KIND}:
        raise CsvShapeError(f"種類が「{KIND}」だけではない: {sorted(kinds)}")
    sources = set(raw["価格情報区分"].unique())
    if not sources <= set(SOURCES):
        raise CsvShapeError(f"知らない価格情報区分: {sorted(sources - set(SOURCES))}")


def tidy(raw: pd.DataFrame) -> pd.DataFrame:
    """文字の表 → 集計に使う列だけの数の表。1 行 1 取引（行の並びはそのまま）。"""
    check_values(raw)
    qi = parse_period(raw["取引時期"])
    price = parse_number(raw["取引価格（総額）"])
    area = parse_number(raw["面積（㎡）"])
    built = parse_built(raw["建築年"])
    source = raw["価格情報区分"].map(SOURCES)
    year = qi // 4
    return pd.DataFrame(
        {
            "source": source,
            "qi": qi,
            "year": year,
            "prefecture": raw["都道府県名"],
            "municipality_code": raw["市区町村コード"],
            "station_name": raw["最寄駅：名称"],
            "walk_min": parse_walk(raw["最寄駅：距離（分）"]),
            "price_yen": price,
            "area_m2": area,
            "unit_yen_m2": price / area,
            "age_y": (year - built).clip(lower=0),
            "use_ok": (source == "seiyaku") | raw["用途"].isin(RESIDENTIAL_USES),
            "circumstance_ok": raw["取引の事情等"] == "",
        }
    ).replace([np.inf, -np.inf], np.nan)

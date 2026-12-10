"""駅ごとの値の表（カタログの列）を作る（2026-12-10・PR-2 指標・計画書 §3.11）。

`condo_aggregate.py` の今の値・推移・増減率（丸める前）を、カタログの key を列の名前にした横長の表にする。行はアプリの全駅
（値の無い駅は空）。`station_columns.py` がこの表を値の表の右に連結し、カタログ・投入・照合が同じ表を読む。

- 値は書き出す CSV（`station_condo.csv`・`station_condo_history.csv`）と同じく小数 1 桁に丸める
- 件数は 1 件以上の窓だけ（0 件は空＝DB に行を作らない）。70㎡換算・平均築年数・平均面積は 10 件以上の窓だけ
- ⚠ は値のある窓のうち 20 件未満で 1、ほかは 0（DB は 0 を入れない）。増減率の ⚠ はどちらかの点が 20 件未満で 1
"""

from __future__ import annotations

import numpy as np
import pandas as pd

from condo_rules import (
    CURRENT_COLUMNS,
    FLAG_N,
    GROWTH_SOURCE,
    GROWTH_SPANS_Y,
    HISTORY_PREFIXES,
    MIN_N,
    SOURCES,
    growth_column,
    growth_flag_column,
)


def rounded(values: pd.Series) -> pd.Series:
    return values.astype(float).round(1)


def counts(n: pd.Series) -> pd.Series:
    """件数（0 件は空）。"""
    return n.where(n >= 1).astype(float)


def low_n(n: pd.Series) -> pd.Series:
    """⚠：値のある窓（10 件以上）のうち 20 件未満で 1、ほかは 0。"""
    return ((n >= MIN_N) & (n < FLAG_N)).astype(float)


def current_columns(current: pd.DataFrame) -> pd.DataFrame:
    """今の値の 8 列（`CURRENT_COLUMNS` の並び）。"""
    n = current["n"]
    table = pd.DataFrame(
        {
            "condo70": rounded(current["p70_mean_man"]),
            "condo70_med": rounded(current["p70_median_man"]),
            "condo_n": counts(n),
            "condo_n_torihiki": counts(current["n_torihiki"]),
            "condo_n_seiyaku": counts(current["n_seiyaku"]),
            "condo_age": rounded(current["age_mean"]),
            "condo_area": rounded(current["area_mean"]),
            "condo_lown": low_n(n),
        },
        index=current.index,
    )
    return table[list(CURRENT_COLUMNS)]


def growth_columns(growth: pd.DataFrame, history: pd.DataFrame, latest_year: int) -> pd.DataFrame:
    """増減率（5・10・15 年）と、その ⚠（どちらかの点が 20 件未満）。"""
    line = history[history["source"] == GROWTH_SOURCE].pivot(index="grp", columns="year", values="n")
    missing = pd.Series(np.nan, index=growth.index)
    columns = {}
    for span in GROWTH_SPANS_Y:
        value = growth[f"gr_{span}y"]
        end, base = line.get(latest_year), line.get(latest_year - span)
        end_n = missing if end is None else end.reindex(value.index)
        base_n = missing if base is None else base.reindex(value.index)
        columns[growth_column(span)] = rounded(value)
        columns[growth_flag_column(span)] = (value.notna() & ((end_n < FLAG_N) | (base_n < FLAG_N))).astype(float)
    return pd.DataFrame(columns, index=growth.index)


def history_columns(history: pd.DataFrame) -> pd.DataFrame:
    """推移の列（情報ごとに、70㎡換算・件数・平均築年数・⚠ の頭 × 年の昇順）。"""
    frames = []
    for source in SOURCES.values():
        rows = history[history["source"] == source]
        years = sorted(rows["year"].unique())
        value_prefix, n_prefix, age_prefix, flag_prefix = HISTORY_PREFIXES[source]
        pivot = rows.pivot(index="grp", columns="year")
        for prefix, column, convert in (
            (value_prefix, "p70_mean_man", rounded),
            (n_prefix, "n", counts),
            (age_prefix, "age_mean", rounded),
            (flag_prefix, "n", low_n),
        ):
            block = pd.DataFrame({f"{prefix}_{year}": convert(pivot[(column, year)]) for year in years}, index=pivot.index)
            frames.append(block)
    return pd.concat(frames, axis=1)


def wide_table(
    current: pd.DataFrame, growth: pd.DataFrame, history: pd.DataFrame, stations: pd.Index, latest_year: int
) -> pd.DataFrame:
    """アプリの全駅 × カタログの列（今の値 → 増減率 → 推移）。値の無いところは空、⚠ は 0 で埋める。"""
    table = pd.concat(
        [current_columns(current), growth_columns(growth, history, latest_year), history_columns(history)], axis=1
    ).reindex(stations)
    flags = [column for column in table.columns if "_lown" in column]
    table[flags] = table[flags].fillna(0.0)
    table.index.name = "grp"
    return table


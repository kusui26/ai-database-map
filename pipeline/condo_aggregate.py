"""駅ごとの今の値・推移・増減率（2026-12-10・PR-1 データ・計画書 §3・D-2〜D-6）。

入力は `condo_parse.tidy` の表に `grp`（`condo_stations.match_table` で結んだ駅）を足したもの。

- **対象**（D-4）：駅に結んだ・住まい・事情なし・30〜150㎡・徒歩 15 分以内
- **今の値**（D-2・D-5）：最新の四半期で終わる 8 四半期の取引（2 つの情報を合わせて）の、1㎡あたりの価格の平均 × 70
- **推移**（D-3）：情報ごとに、最新の四半期と同じ四半期で終わる 8 四半期ずつの点。窓が情報の始まりより前にかかる点は作らない
- **増減率**（D-3）：取引価格情報の線の、最新の点と 5・10・15 年前の点の比
- **件数**（D-6）：10 件未満の窓は値を空にして件数だけ。20 件未満は ⚠（`lown`）

値は丸めずに持つ（丸めるのは書き出すとき・`build_condo_prices.py`）。
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pandas as pd

from condo_parse import quarter_index, quarter_of
from condo_rules import (
    AREA_MAX_M2,
    AREA_MIN_M2,
    CONVERT_M2,
    FLAG_N,
    GROWTH_SOURCE,
    GROWTH_SPANS_Y,
    MIN_N,
    SOURCE_START,
    SOURCES,
    WALK_MAX_MIN,
    WINDOW_QUARTERS,
)

YEN_PER_MAN = 10_000


@dataclass(frozen=True)
class Window:
    """四半期の通し番号の範囲（両端を含む）。"""

    start: int
    end: int


def window_ending(end: int) -> Window:
    """`end` の四半期で終わる 8 四半期。"""
    return Window(end - WINDOW_QUARTERS + 1, end)


def in_definition(rows: pd.DataFrame) -> pd.Series:
    """D-4 の対象か（1 行 1 取引）。駅に結べない・住まいでない・事情がある・広さや駅までの分が外れる・価格が無い取引は外す。"""
    return (
        rows["grp"].notna()
        & rows["use_ok"]
        & rows["circumstance_ok"]
        & rows["area_m2"].between(AREA_MIN_M2, AREA_MAX_M2)
        & (rows["walk_min"] <= WALK_MAX_MIN)
        & (rows["unit_yen_m2"] > 0)
    )


def history_windows(latest: int, source: str) -> dict[int, Window]:
    """推移の点（年 → 窓）：最新の四半期と同じ四半期で終わる 8 四半期ずつ。窓の始まりが情報の始まりより前なら作らない。"""
    first = quarter_index(*SOURCE_START[source])
    last_year, quarter = quarter_of(latest)
    windows = {year: window_ending(quarter_index(year, quarter)) for year in range(SOURCE_START[source][0], last_year + 1)}
    return {year: window for year, window in windows.items() if window.start >= first}


def window_stats(rows: pd.DataFrame, window: Window) -> pd.DataFrame:
    """窓の中の取引を駅ごとに：件数・1㎡あたりの価格の平均と中央値・平均築年数（建築年のある取引だけ）・平均面積。"""
    inside = rows[(rows["qi"] >= window.start) & (rows["qi"] <= window.end)]
    grouped = inside.groupby("grp")
    return pd.DataFrame(
        {
            "n": grouped.size(),
            "unit_mean": grouped["unit_yen_m2"].mean(),
            "unit_median": grouped["unit_yen_m2"].median(),
            "age_mean": grouped["age_y"].mean(),
            "area_mean": grouped["area_m2"].mean(),
        }
    )


def to_p70_man(unit_yen_m2: pd.Series) -> pd.Series:
    """1㎡あたりの価格（円）→ 70㎡換算（万円）。"""
    return unit_yen_m2 * CONVERT_M2 / YEN_PER_MAN


def shown(values: pd.Series, n: pd.Series) -> pd.Series:
    """10 件未満の窓の値は空にする（件数は残す）。"""
    return values.where(n >= MIN_N)


def low_n_flag(n: pd.Series) -> pd.Series:
    """⚠（件数が少ない・参考値）：値のある窓のうち 20 件未満で 1、20 件以上で 0、値の無い窓は空。"""
    return pd.Series(np.where(n < FLAG_N, 1, 0), index=n.index, dtype="Int64").where(n >= MIN_N)


def current_table(rows: pd.DataFrame, latest: int) -> pd.DataFrame:
    """今の値（駅ごと・最新の四半期で終わる 8 四半期・2 つの情報を合わせて）。"""
    window = window_ending(latest)
    stats = window_stats(rows, window)
    inside = rows[(rows["qi"] >= window.start) & (rows["qi"] <= window.end)]
    by_source = inside.groupby(["grp", "source"]).size().unstack(fill_value=0).reindex(columns=list(SOURCES.values()), fill_value=0)
    n = stats["n"]
    return pd.DataFrame(
        {
            "n": n,
            "n_torihiki": by_source["torihiki"].reindex(n.index, fill_value=0),
            "n_seiyaku": by_source["seiyaku"].reindex(n.index, fill_value=0),
            "p70_mean_man": shown(to_p70_man(stats["unit_mean"]), n),
            "p70_median_man": shown(to_p70_man(stats["unit_median"]), n),
            "age_mean": shown(stats["age_mean"], n),
            "area_mean": shown(stats["area_mean"], n),
            "lown": low_n_flag(n),
        }
    )


def history_table(rows: pd.DataFrame, latest: int) -> pd.DataFrame:
    """推移（縦持ち：駅 × 情報 × 年）。1 件もない点は行を作らない。`unit_mean` は増減率のために丸めずに残す（10 件未満は空）。"""
    frames = []
    for source in SOURCES.values():
        source_rows = rows[rows["source"] == source]
        for year, window in history_windows(latest, source).items():
            stats = window_stats(source_rows, window)
            frames.append(
                pd.DataFrame(
                    {
                        "grp": stats.index,
                        "source": source,
                        "year": year,
                        "start_qi": window.start,
                        "end_qi": window.end,
                        "n": stats["n"].to_numpy(),
                        "unit_mean": shown(stats["unit_mean"], stats["n"]).to_numpy(),
                        "p70_mean_man": shown(to_p70_man(stats["unit_mean"]), stats["n"]).to_numpy(),
                        "age_mean": shown(stats["age_mean"], stats["n"]).to_numpy(),
                    }
                )
            )
    return pd.concat(frames, ignore_index=True)


def growth_table(history: pd.DataFrame, latest: int) -> pd.DataFrame:
    """増減率（%・駅ごと）：取引価格情報の線の最新の点 ÷ 5・10・15 年前の点 − 1。どちらかの点が 10 件未満なら空。"""
    line = history[history["source"] == GROWTH_SOURCE].set_index(["grp", "year"])["unit_mean"]
    last_year, _ = quarter_of(latest)
    end = line.xs(last_year, level="year") if last_year in line.index.get_level_values("year") else pd.Series(dtype=float)
    columns = {}
    for span in GROWTH_SPANS_Y:
        years = line.index.get_level_values("year")
        base = line[years == last_year - span].droplevel("year") if (years == last_year - span).any() else pd.Series(dtype=float)
        columns[f"gr_{span}y"] = (end / base.reindex(end.index) - 1) * 100
    return pd.DataFrame(columns, index=end.index)

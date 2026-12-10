"""中古マンションの取引価格（70㎡換算）を駅ごとに作る（2026-12-10・PR-1 データ）。

設計は `docs/261210_user_feedback_real_estate.md` §2〜§3（D-1〜D-12 は決定）。決まりは `condo_rules.py`。

1. 読む（`condo_parse.py`）：`data/reinfolib/` のいちばん新しい zip（`fetch_reinfolib.py` が落とす）。列の並び・種類・期間を確かめる
2. 駅に結ぶ（`condo_stations.py`）：最寄駅の名前 → アプリの駅（grp）。結べない組は理由つきで監査の表へ
3. 集める（`condo_aggregate.py`）：今の値（最新の 8 四半期・2 つの情報）・推移（情報ごとに 8 四半期ずつの点）・増減率（5・10・15 年）

出力（`data/derived/`・gitignore）：
- `station_condo.csv`：駅ごとの今の値（件数・内訳・70㎡換算の平均と中央値〈万円〉・平均築年数・平均面積・⚠）と増減率（%）
- `station_condo_history.csv`：推移（駅 × 情報 × 年。窓の始まりと終わりの四半期・件数・70㎡換算・平均築年数）
- `condo_station_match.csv`：結びつけの監査（名前・都道府県・市区町村コード → 駅・決め方・取引の件数）
- `station_condo_columns.csv`：アプリの全駅 × カタログの列（今の値・増減率・推移・⚠・PR-2）。値の表の右に連結される（`station_columns.py`）
- `condo_meta.json`：原典（zip の名前と sha256）・期間・窓（とその言い方）・件数・結べた割合・駅の数

    python3 pipeline/build_condo_prices.py                     # data/reinfolib/ のいちばん新しい zip から（1〜2 分）
    python3 pipeline/build_condo_prices.py --zip PATH --out DIR
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from condo_aggregate import current_table, growth_table, history_table, history_windows, in_definition, window_ending  # noqa: E402
from condo_columns import wide_table  # noqa: E402
from condo_parse import quarter_code, quarter_label, read_zip, tidy  # noqa: E402
from condo_rules import (  # noqa: E402
    COLUMNS_CSV,
    DERIVED_DIR,
    META_JSON,
    SOURCES,
    FLAG_N,
    GROWTH_SPANS_Y,
    MIN_N,
    RAW_DIR,
    SOURCE_LABELS_JA,
    STATION_DATASET,
    STATION_MUNICIPALITY,
    TOWNS,
    WINDOW_QUARTERS,
    window_ja,
)
from condo_stations import UNMATCHED_METHODS, StationIndex, match_table  # noqa: E402

ZIP_PATTERN = re.compile(r"^condo_(\d{5})_(\d{5})\.zip$")
KEYS = ["station_name", "prefecture", "municipality_code"]
JST = timezone(timedelta(hours=9))
CURRENT_COLUMNS = ["n", "n_torihiki", "n_seiyaku", "p70_mean_man", "p70_median_man", "age_mean", "area_mean", "lown"]
ROUND_1 = ["p70_mean_man", "p70_median_man", "age_mean", "area_mean"] + [f"gr_{span}y" for span in GROWTH_SPANS_Y]


def latest_zip(raw_dir: Path) -> Path:
    """`condo_<始め>_<終わり>.zip` のうち、終わりの四半期がいちばん新しいもの。"""
    found = sorted((match.group(2), path) for path in raw_dir.glob("condo_*.zip") if (match := ZIP_PATTERN.match(path.name)))
    if not found:
        raise SystemExit(f"zip が無い: {raw_dir}（先に python3 pipeline/fetch_reinfolib.py）")
    return found[-1][1]


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def attach_stations(rows: pd.DataFrame, index: StationIndex) -> tuple[pd.DataFrame, pd.DataFrame]:
    """取引に駅（grp）を足す。結びつけの表（組ごと・取引の件数つき）も返す。"""
    matches = match_table(rows, index)
    counts = rows.groupby(KEYS).size().rename("rows").reset_index()
    matches = matches.merge(counts, on=KEYS, how="left")
    return rows.merge(matches[KEYS + ["grp"]], on=KEYS, how="left"), matches


def current_output(current: pd.DataFrame, growth: pd.DataFrame, grps: pd.Index) -> pd.DataFrame:
    """駅ごとの今の値と増減率（推移にしか出ない駅も 0 件で並べる）。値は小数 1 桁。"""
    table = current.reindex(grps)
    table[["n", "n_torihiki", "n_seiyaku"]] = table[["n", "n_torihiki", "n_seiyaku"]].fillna(0).astype(int)
    table = table.join(growth.reindex(grps))
    table[ROUND_1] = table[ROUND_1].round(1)
    table.index.name = "grp"
    return table.reset_index()


def history_output(history: pd.DataFrame) -> pd.DataFrame:
    table = history.assign(
        from_q=history["start_qi"].map(quarter_code),
        to_q=history["end_qi"].map(quarter_code),
        p70_mean_man=history["p70_mean_man"].round(1),
        age_mean=history["age_mean"].round(1),
    )
    return table[["grp", "source", "year", "from_q", "to_q", "n", "p70_mean_man", "age_mean"]].sort_values(["grp", "source", "year"])


def summary(rows: pd.DataFrame, matches: pd.DataFrame, current: pd.DataFrame, history: pd.DataFrame, growth: pd.DataFrame, latest: int) -> dict:
    """`condo_meta.json` の中身（数はすべて int）。"""
    named = matches[matches["method"] != "no-station"]
    window = window_ending(latest)
    return {
        "rows": int(len(rows)),
        "rowsBySource": {SOURCE_LABELS_JA[key]: int(value) for key, value in rows["source"].value_counts().items()},
        "firstQuarter": quarter_code(int(rows["qi"].min())),
        "latestQuarter": quarter_code(latest),
        "latestQuarterJa": quarter_label(latest),
        "currentWindow": {"from": quarter_code(window.start), "to": quarter_code(window.end), "quarters": WINDOW_QUARTERS,
                          "ja": window_ja(window.end)},
        "latestYear": latest // 4,
        "pointWindowsJa": {str(year): window_ja(point.end) for source in SOURCES.values()
                           for year, point in history_windows(latest, source).items()},
        "historyYears": {source: sorted(int(year) for year in history.loc[history["source"] == source, "year"].unique()) for source in ("torihiki", "seiyaku")},
        "matchShareOfNamedRows": round(float(named.loc[named["grp"].notna(), "rows"].sum() / named["rows"].sum()), 6),
        "unmatchedRows": {method: int(matches.loc[matches["method"] == method, "rows"].sum()) for method in UNMATCHED_METHODS},
        "matchMethods": {method: int(value) for method, value in matches.groupby("method")["rows"].sum().items()},
        "definitionRows": int(in_definition(rows).sum()),
        "stations": {
            "withAnyRow": int(len(set(current.index) | set(history["grp"]))),
            "currentN1": int((current["n"] >= 1).sum()),
            f"currentN{MIN_N}": int((current["n"] >= MIN_N).sum()),
            f"currentN{FLAG_N}": int((current["n"] >= FLAG_N).sum()),
            **{f"growth{span}y": int(growth[f"gr_{span}y"].notna().sum()) for span in GROWTH_SPANS_Y},
        },
        "rules": {"minN": MIN_N, "flagN": FLAG_N, "windowQuarters": WINDOW_QUARTERS, "growthSpansY": list(GROWTH_SPANS_Y)},
    }


def build(zip_path: Path, out_dir: Path) -> dict:
    started = time.time()
    raw = read_zip(zip_path)
    rows = tidy(raw)
    index = StationIndex.load(STATION_DATASET, STATION_MUNICIPALITY, TOWNS)
    rows, matches = attach_stations(rows, index)
    latest = int(rows["qi"].max())
    target = rows[in_definition(rows)]
    current = current_table(target, latest)
    history = history_table(target, latest)
    growth = growth_table(history, latest)
    grps = pd.Index(sorted(set(current.index) | set(history["grp"])), name="grp")
    app_stations = pd.Index(pd.read_csv(STATION_DATASET, usecols=["grp"])["grp"], name="grp")
    out_dir.mkdir(parents=True, exist_ok=True)
    current_output(current, growth, grps).to_csv(out_dir / "station_condo.csv", index=False)
    wide_table(current, growth, history, app_stations, latest // 4).to_csv(out_dir / COLUMNS_CSV.name)
    history_output(history).to_csv(out_dir / "station_condo_history.csv", index=False)
    matches.sort_values("rows", ascending=False).to_csv(out_dir / "condo_station_match.csv", index=False)
    meta = {
        "builtAt": datetime.now(JST).isoformat(timespec="seconds"),
        "source": {"zip": zip_path.name, "sha256": sha256_of(zip_path)},
        **summary(rows, matches, current, history, growth, latest),
        "seconds": round(time.time() - started, 1),
    }
    (out_dir / META_JSON.name).write_text(json.dumps(meta, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    return meta


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--zip", type=Path, default=None, help="読む zip（既定は data/reinfolib/ のいちばん新しいもの）")
    parser.add_argument("--out", type=Path, default=DERIVED_DIR, help="書き出す場所（既定は data/derived/）")
    args = parser.parse_args()
    zip_path = args.zip or latest_zip(RAW_DIR)
    meta = build(zip_path, args.out)
    stations = meta["stations"]
    print(f"OK {meta['rows']:,} 件（{meta['firstQuarter']}〜{meta['latestQuarter']}）→ {args.out}")
    print(f"  今の値の窓 {meta['currentWindow']['from']}〜{meta['currentWindow']['to']}：{MIN_N} 件以上 {stations[f'currentN{MIN_N}']:,} 駅・"
          f"{FLAG_N} 件以上 {stations[f'currentN{FLAG_N}']:,} 駅")
    print(f"  結べた割合（駅名のある取引）{meta['matchShareOfNamedRows']:.4%}・結べない {meta['unmatchedRows']}")
    print(f"  増減率 {', '.join(f'{span} 年 {stations[f"growth{span}y"]:,} 駅' for span in GROWTH_SPANS_Y)}・{meta['seconds']} 秒")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

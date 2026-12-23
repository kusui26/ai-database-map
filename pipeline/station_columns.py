"""駅 × 値の表の読み方（2026-11-24・人口の年齢 PR-2）— カタログ・投入・照合が、同じ 1 つの表を読む。

値の表は 3 つの CSV からなる（どれも `data/derived/`・gitignore）：

- `station_dataset.csv`：ノートブック（`script/create_dataset_for_AI_Database_Map.ipynb`）が作る 806 列
- `station_age.csv`：`build_station_age.py` が作る年齢の列（第 1 段 66 列・フラグ 12 列・計画書 261122 §3.3）
- `station_condo_columns.csv`：`build_condo_prices.py` が作る中古マンションの列（今の値・増減率・推移・⚠ の 110 列・
  2026-12-10・計画書 261210 §3.11）

ノートブックは触らずに、**`station_dataset.csv` の右に、年齢・中古マンションの順で駅（grp）で連結**した 1 つの表として扱う。
カタログの id は列の並びで振るので、足した列は末尾に来て既存の id は動かない（年齢は `load_to_supabase.py --append`、
中古マンションは四半期ごとに値を入れ替える `load_condo_prices.py`）。
"""

from __future__ import annotations

import csv
from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
STATION_DATASET_CSV = ROOT / "data" / "derived" / "station_dataset.csv"
STATION_AGE_CSV = ROOT / "data" / "derived" / "station_age.csv"
STATION_CONDO_CSV = ROOT / "data" / "derived" / "station_condo_columns.csv"
#: 右に連結する表（並びが列の並び＝カタログの id の並び）。
EXTRA_CSVS: tuple[Path, ...] = (STATION_AGE_CSV, STATION_CONDO_CSV)
#: 連結の鍵（駅グループの ID）。足す CSV の先頭の列。
JOIN_KEY = "grp"
#: 表の出どころ（catalog.json の `generatedFrom`）。
GENERATED_FROM = (
    "data/derived/station_dataset.csv + data/derived/station_age.csv + data/derived/station_condo_columns.csv（grp で連結）"
)


def _header(path: Path) -> list[str]:
    if not path.exists():
        raise SystemExit(f"{path.relative_to(ROOT)} がありません")
    with path.open(newline="", encoding="utf-8") as handle:
        return next(csv.reader(handle))


def extra_columns() -> list[str]:
    """右に足す CSV の列（grp を除く・カタログの並び）。`station_dataset.csv`（ノートブック）の列は含まない。"""
    return [column for path in EXTRA_CSVS for column in _header(path)[1:]]


def dataset_header() -> list[str]:
    """連結した表の列（`station_dataset.csv` の列 ＋ 足す CSV の grp 以外の列）。標準ライブラリだけで読む。"""
    columns = _header(STATION_DATASET_CSV)
    for path in EXTRA_CSVS:
        extra = _header(path)
        if extra[:1] != [JOIN_KEY]:
            raise SystemExit(f"{path.name} の先頭の列が {JOIN_KEY} でない: {extra[:1]}")
        overlap = sorted(set(columns) & set(extra[1:]))
        if overlap:
            raise SystemExit(f"{path.name} の列が前の表と重なる: {overlap[:5]}")
        columns = columns + extra[1:]
    return columns


def read_dataset_frame(**read_csv_options: object) -> "pd.DataFrame":
    """連結した表（行は `station_dataset.csv` の順＝station_id の順）。駅の集合が CSV ごとに違えば落とす。"""
    import pandas as pd

    joined = pd.read_csv(STATION_DATASET_CSV, **read_csv_options)
    stations = set(joined[JOIN_KEY])
    for path in EXTRA_CSVS:
        extra = pd.read_csv(path)
        if extra[JOIN_KEY].duplicated().any() or set(extra[JOIN_KEY]) != stations:
            raise SystemExit(f"{path.name} の駅が {STATION_DATASET_CSV.name} と合わない（作り直してください）")
        joined = joined.merge(extra, on=JOIN_KEY, how="left", validate="one_to_one", sort=False)
    if list(joined.columns) != dataset_header():
        raise SystemExit("連結した表の列の並びが見出しと違う")
    return joined

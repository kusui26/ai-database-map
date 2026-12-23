"""駅 × 値の表の読み方（2026-11-24・人口の年齢 PR-2）— カタログ・投入・照合が、同じ 1 つの表を読む。

値の表は 4 つの CSV からなる（どれも `data/derived/`・gitignore）：

- `station_dataset.csv`：ノートブック（`script/create_dataset_for_AI_Database_Map.ipynb`）が作る 806 列
- `station_age.csv`：`build_station_age.py` が作る年齢の列（第 1 段 66 列・フラグ 12 列・計画書 261122 §3.3）
- `station_pop_2025.csv`：`build_pop_2025.py` が作る 2025 年の人口の列（人口 6・増減率 36・参考値の印 6・2026-12-23・計画書 261222 §7.1）
- `station_condo_columns.csv`：`build_condo_prices.py` が作る中古マンションの列（今の値・増減率・推移・⚠ の 110 列・
  2026-12-10・計画書 261210 §3.11）

ノートブックは触らずに、**`station_dataset.csv` の右に、年齢・2025 年の人口・中古マンションの順で駅（grp）で連結**した 1 つの表として扱う。
カタログの id は列の並びで振るので、それより前の id は動かない。四半期ごとに値を入れ替える中古マンションを、いつも最後に置く
（`load_condo_prices.py`）。途中に足した列は、そこから後ろだけを入れ替える `load_station_tail.py` で DB に入れる。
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
STATION_POP_2025_CSV = ROOT / "data" / "derived" / "station_pop_2025.csv"
STATION_CONDO_CSV = ROOT / "data" / "derived" / "station_condo_columns.csv"
#: 右に連結する表（並びが列の並び＝カタログの id の並び）。
EXTRA_CSVS: tuple[Path, ...] = (STATION_AGE_CSV, STATION_POP_2025_CSV, STATION_CONDO_CSV)
#: 連結の鍵（駅グループの ID）。足す CSV の先頭の列。
JOIN_KEY = "grp"
#: 表の出どころ（catalog.json の `generatedFrom`）。
GENERATED_FROM = (
    "data/derived/station_dataset.csv + data/derived/station_age.csv + data/derived/station_pop_2025.csv"
    " + data/derived/station_condo_columns.csv（grp で連結）"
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


def read_station_columns(columns: list[str]) -> "pd.DataFrame":
    """選んだ列だけの表（grp が索引・行は `station_dataset.csv` の順）。列は 4 つの CSV のどれにあってもよい。無い列があれば落とす。

    全部を連結する `read_dataset_frame` より軽い（沿線・地点の照合は、1,000 を超える列のうち数十〜百列だけを使う）。
    """
    import pandas as pd

    parts, found = [], set()
    for path in (STATION_DATASET_CSV, *EXTRA_CSVS):
        here = [column for column in columns if column in set(_header(path))]
        if here:
            parts.append(pd.read_csv(path, usecols=[JOIN_KEY, *here]).set_index(JOIN_KEY))
            found |= set(here)
    missing = [column for column in columns if column not in found]
    if missing:
        raise SystemExit(f"駅の値の表に無い列: {missing[:5]}")
    order = pd.read_csv(STATION_DATASET_CSV, usecols=[JOIN_KEY])[JOIN_KEY]
    wrong = [len(part) for part in parts if not part.index.is_unique or set(part.index) != set(order)]
    if wrong:
        raise SystemExit(f"駅の値の表の駅が {STATION_DATASET_CSV.name} と合わない（作り直してください）")
    return pd.concat([part.reindex(order) for part in parts], axis=1)[columns]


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

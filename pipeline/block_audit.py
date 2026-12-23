"""つなぎ方を人が見て確かめる一覧（2026-12-23・261222 PR-1・計画書 §9.1）。

つなぎ方の間違いは、市区町村の合計にも、全国の当たり具合の数字にも出ないことがある（市の中で人が動くだけだから）。いちばん効いたのは、
**上位・下位の駅を区までたどって見る**こと（`trace_pop_2025.py`）。ここでは、そのための表と、次の 4 つの一覧を書き出す：

- `doubted.csv`：番号の使い回し・振り直しとみた丁目（2 つの年の町名と人数）
- `pooled.csv`：区ごとにつながらず、まとめて割り振った所（人数の差の大きい順）
- `vanished.csv`：人がいたのに、値の年にだれも来なかった区（多い順）
- `towns.csv`：値の年にだけある番号の町の、場所・手がかり・入れた先（人の多い順）
"""

from __future__ import annotations

import numpy as np
import pandas as pd

from block_allocate import Allocation
from block_estimate import Estimate
from block_match import BLOCK_GROUP, Doubted, Sides
from block_rules import AUDIT_DIR, CACHE_DIR, TARGET_YEAR

#: まとまり × セルの表と、まとまりの説明（`trace_pop_2025.py` が読む）。
ALLOCATION_CACHE = CACHE_DIR / f"allocation_{TARGET_YEAR}.parquet"
GROUPS_CACHE = CACHE_DIR / f"groups_{TARGET_YEAR}.parquet"
#: 一覧に並べる町名の数の上限（残りは「ほか n」）。
NAMES_SHOWN = 6


def _joined(names: pd.Series) -> str:
    """町名を「・」でつなぐ（多ければ「ほか n」）。"""
    unique = sorted(set(names))
    more = f" ほか {len(unique) - NAMES_SHOWN}" if len(unique) > NAMES_SHOWN else ""
    return "・".join(unique[:NAMES_SHOWN]) + more


def _named(blocks: pd.DataFrame) -> pd.DataFrame:
    """原典のままの町名（町名＋字。「-」は無し）を `label` に入れる。"""
    return blocks.assign(label=blocks["town_ja"] + blocks["chome_ja"].where(blocks["chome_ja"] != "-", ""))


def _side_by_side(sides: Sides, key: str, keys: pd.Index) -> pd.DataFrame:
    """鍵ごとの、2 つの年の町名・区の数・人数と、その差。"""
    parts = []
    for name, side in zip(("faces", "counts"), sides, strict=True):
        rows = _named(side[side[key].isin(keys)])
        parts.append(rows.groupby(key).agg(**{f"names_{name}": ("label", _joined), f"blocks_{name}": ("code", "size"), f"people_{name}": ("people", "sum")}))
    table = pd.concat(parts, axis=1).reindex(keys)
    numbers = [column for column in table.columns if not column.startswith("names")]
    table[numbers] = table[numbers].fillna(0).astype("int64")
    return table.assign(difference=table["people_counts"] - table["people_faces"])


def doubted_table(sides: Sides, doubted: Doubted) -> pd.DataFrame:
    """番号の使い回し・振り直しとみた丁目。"""
    kinds = {key.removeprefix("number:"): kind for kind, keys in (("使い回し", doubted.reused), ("振り直し", doubted.renumbered)) for key in keys}
    table = _side_by_side(sides, "chome", pd.Index(sorted(kinds), name="chome"))
    table.insert(0, "kind", table.index.map(kinds))
    return table.sort_values(["kind", "people_counts"], ascending=[True, False], kind="stable")


def pooled_table(sides: Sides) -> pd.DataFrame:
    """区ごとにつながらず、まとめて割り振った所（人数の差の大きい順）。"""
    counts = sides.counts[~sides.counts["group"].str.startswith(BLOCK_GROUP)]
    first = counts.drop_duplicates("group").set_index("group")[["area", "stage"]]
    table = first.join(_side_by_side(sides, "group", first.index))
    return table.sort_values("difference", key=np.abs, ascending=False, kind="stable")


def vanished_table(faces: pd.DataFrame) -> pd.DataFrame:
    """人がいたのに、値の年にだれも来なかった区（多い順）。"""
    gone = _named(faces[faces["group"].isna() & (faces["people"] > 0)])
    return gone.sort_values("people", ascending=False, kind="stable")[["code", "area", "label", "people", "lon", "lat"]]


def group_labels(sides: Sides, allocation: Allocation) -> pd.DataFrame:
    """まとまりの説明：町名（面の年 → 値の年）・段・2 つの年の人数。行は `allocation.groups` の並び。"""
    names = [_named(side).drop_duplicates("group").set_index("group")["label"].reindex(allocation.groups.index) for side in sides]
    stage = sides.counts.drop_duplicates("group").set_index("group")["stage"].reindex(allocation.groups.index)
    return allocation.groups.assign(names_faces=names[0], names_counts=names[1], stage=stage).reset_index(names="group")


def write_audit(result: Estimate) -> None:
    """一覧と、たどるための表を書き出す。"""
    AUDIT_DIR.mkdir(parents=True, exist_ok=True)
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    sides, allocation = result.sides, result.allocation
    tables = {
        "doubted.csv": doubted_table(sides, result.doubted).reset_index(),
        "pooled.csv": pooled_table(sides).reset_index(),
        "vanished.csv": vanished_table(sides.faces),
        "towns.csv": result.towns.sort_values("people", ascending=False, kind="stable").drop(columns="key"),
    }
    for name, table in tables.items():
        table.to_csv(AUDIT_DIR / name, index=False)
    group_labels(sides, allocation).to_parquet(GROUPS_CACHE, index=False)
    pd.DataFrame({"group": allocation.group, "key": allocation.cells[allocation.cell], "people": allocation.people, "before": allocation.before}).to_parquet(
        ALLOCATION_CACHE, index=False)
    print("  一覧：" + "・".join(f"{name} {len(table):,} 行" for name, table in tables.items()))

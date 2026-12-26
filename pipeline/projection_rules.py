"""推計の無い駅の将来推計を、値の無い駅として扱う決まり（2026-12-26・計画書 261222 §21）。

将来推計は、もとの国勢調査の年（R6 推計は 2020 年・H30 推計は 2015 年）に人の住んでいた区画だけにある。ノートブックの表
（`station_dataset.csv`）は、もとの年に人のいなかった駅の推計を 0 で持つが、これは「0 人になる」という推計ではなく、**推計が無い**。DB には
行を作らない——順位・散布・地図の色・CSV が、ほかの値の無い駅と同じに扱う。0 で入っていたあいだは、「福島県で 2050 年の人口が少ない駅」の
1 位・2 位が、2025 年に 194 人・138 人いる双葉・大野だった。

- 見分けるのは、もとの年の列（版 × 半径のいちばん古い年）が 0 かどうか。四捨五入した人数なので、1 人に満たない駅も入る（東京ディズニーシー・
  ステーションと台場の 500m は、あとの年に「1」がある）
- もとの年に 1 人でもいて、0 人になる推計（土合の 1km：2 人 → 0 人）は推計の値なので、0 のまま持つ
- 一緒に空にするのは、同じ版 × 半径の人数の全部の年と、H30 推計の誤差（`pop_err`・−100 だった）。増減率は、もとの年が 0 なら前から空

本番の DB から消したのは migration 20261226140000（同じ決まり）。戻すのは `restore_missing_projections.py`。アプリの同じ決まりは
`src/domain/stations/projection-base.ts`。
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    import pandas as pd

CatalogItem = dict[str, object]

PROJECTION = "pop_pred"
ERROR = "pop_err"


@dataclass(frozen=True)
class Edition:
    """推計の版 × 半径。`base` はもとの国勢調査の年の人数の列、`keys` は一緒に空にする列。"""

    base: str
    keys: tuple[str, ...]


def _edition_of(items: list[CatalogItem]) -> Edition:
    people = [item for item in items if item["baseMetric"] == PROJECTION]
    oldest = min(people, key=lambda item: int(str(item["year"])))
    return Edition(str(oldest["key"]), tuple(str(item["key"]) for item in items))


def projection_editions(entries: list[CatalogItem]) -> list[Edition]:
    """カタログにある推計の版 × 半径（2 版 × 6 半径）。"""
    groups: dict[tuple[object, object], list[CatalogItem]] = {}
    for entry in entries:
        if entry["baseMetric"] in (PROJECTION, ERROR):
            groups.setdefault((entry["vintage"], entry["radiusM"]), []).append(entry)
    return [_edition_of(items) for items in groups.values()]


def blank_missing_projections(table: "pd.DataFrame", entries: list[CatalogItem]) -> "pd.DataFrame":
    """推計の無い駅の推計を空にした表（もとの表は変えない・列の並びは同じ）。"""
    import pandas as pd

    blanked = {
        key: table[key].astype("float64").where(table[edition.base] != 0)
        for edition in projection_editions(entries)
        for key in edition.keys
    }
    return pd.concat([table.drop(columns=list(blanked)), pd.DataFrame(blanked)], axis=1)[list(table.columns)]

"""250m のセルの地区の名前（2026-12-27・PR-1 データ）。

国勢調査 2020 年のいちばん小さい区（基本単位区）をセルで切り、**セルの中で人がいちばん多い町名（丁目・字まで）**を付ける。区の人は、国の
250m メッシュの人数に合うように割り振ってある（`block_faces.py`・2025 年の人口を作ったのと同じ部品）。

はじめの試作は「町の代表点の近さ」で付けていて、隣の地区の人数が混ざった（中浜と松尾）。代表点は、山の中の広い町では家の無い所に落ちる。
"""

from __future__ import annotations

import re

import numpy as np
import pandas as pd

from block_cells import keys_of
from block_faces import fit_people, read_cut_faces
from block_rules import FACE_YEAR
from block_tables import read_blocks
from mesh_cells_common import GRID_250

#: 町名の後ろのかっこ書き（「宮ケ丘（番地）」）。
NOTE = re.compile(r"（.*?）")
#: 国勢調査に町名の無い市街地や村（宇多津町・白浜町の一部など・全国で約 5 万人）。
UNNAMED = "（町名なし）"


def district_name(town: str, chome: str) -> str:
    """町名と、丁目・字をつないだ名前。両方に同じ名前が書いてある町（三朝町の「牧」）は 1 回だけ書く。"""
    base, detail = NOTE.sub("", town).strip(), NOTE.sub("", chome).strip()
    return base if detail in ("", base) else base + detail


def most_people(cells: np.ndarray, names: np.ndarray, people: np.ndarray) -> pd.Series:
    """セルごとに、人がいちばん多い名前（同じ人数なら、名前の順で先のもの）。人のいない名前は選ばない。"""
    table = pd.DataFrame({"cell": cells, "name": names, "people": people})
    total = table[table["people"] > 0].groupby(["cell", "name"], as_index=False)["people"].sum()
    best = total.sort_values(["people", "name"], ascending=[False, True], kind="stable").drop_duplicates("cell")
    return best.set_index("cell")["name"]


def district_names() -> pd.Series:
    """セルの鍵（`block_cells.keys_of`）→ 地区の名前。約 15 秒・メモリ約 1GB。"""
    mesh = pd.read_parquet(GRID_250.parquet, columns=["row", "col", f"pop_{FACE_YEAR}"])
    cell_people = pd.Series(mesh[f"pop_{FACE_YEAR}"].fillna(0.0).to_numpy(), index=keys_of(mesh["row"].to_numpy(), mesh["col"].to_numpy()))
    cut = fit_people(read_cut_faces(), cell_people)
    blocks = read_blocks(FACE_YEAR)
    names = dict(zip(blocks["code"], map(district_name, blocks["town_ja"].fillna(""), blocks["chome_ja"].fillna("")), strict=True))
    face_names = cut.faces["code"].map(names).fillna("").to_numpy()
    found = most_people(cut.cells[cut.cell], face_names[cut.face], cut.people)
    return found.replace("", UNNAMED)


def with_districts(cells: pd.DataFrame) -> pd.DataFrame:
    """セルの表に、地区の名前（`district`）を足す。2020 年に人のいなかったセルは「町名なし」。"""
    names = district_names().reindex(keys_of(cells["row"].to_numpy(), cells["col"].to_numpy()))
    return cells.assign(district=names.fillna(UNNAMED).to_numpy())

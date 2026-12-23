"""できて間もない町を、人が調べた表で面の年の区へつなぐ（2026-12-23・261222 PR-1・計画書 §9.1）。

町名の変わった町は、ふつうは名前か場所（位置参照情報）でつながる。できて間もない町は位置参照情報にまだ無く、名前の似た町から
当てると外れる（駅のすぐそばの町もある）。そこで、市の新旧対照表・告示・区域図を人が調べ、**新しい町が重なる 2020 年の区の番号**を
`block_renamed_towns.csv` に書いておく（2 つの町が合わさって、別々の場所の区が同じ番号になった町も）。1 行が「町 × 2020 年の区」で、
列は次のとおり：

- municipality・municipality_ja・town・chome：2025 年の表の書き方のままの、新しい町
- old_number：重なる 2020 年の区の番号の頭（市区町村より後ろ。6 桁なら丁目の全部、9 桁なら区 1 つ）
- old_name：その 2020 年の町名（表と合うことを読むたびに確かめる）
- effective_date：町名の変わった日（区画整理の途中で、国勢調査だけが新しい名前を使っている町は空）
- basis：町の対応の根拠（公的なページの旧町名・区画整理の区域・国勢調査の番号と人数）。区の番号は、どれも位置と人数で決めた
- source_url：根拠のページ（市の新旧対照表・告示・区域図など）

旧町の人口では分けない：新しい町が、だれも住んでいなかった所にできることがある（佐世保市ひうみ町は、できた日の人口が 0 人）。区の面へ
入れ、増えた分を面積で配る（`block_allocate.py`）のは、ほかのまとまりと同じ。
"""

from __future__ import annotations

import numpy as np
import pandas as pd

from block_match import BLOCK_GROUP, Sides, starts_with
from block_names import normalize
from block_rules import RENAMED_TOWNS_CSV
from block_tables import MUNICIPALITY_DIGITS, match_areas

#: この表でつないだまとまりの頭の言葉と、段。
TABLE_GROUP = "table:"
STAGE_TABLE = "調べた表でつないだ"


class RenamedTownsError(RuntimeError):
    """表が原典と合わない（町が無い・2020 年の区が無い・町名が違う）。"""


def renamed_towns() -> pd.DataFrame:
    """表を読む（key＝新しい町の鍵・number＝2020 年の区の番号の頭〈市区町村から〉・old_name）。"""
    table = pd.read_csv(RENAMED_TOWNS_CSV, dtype=str, keep_default_na=False)
    name = table["town"].map(normalize) + table["chome"].map(normalize)
    return pd.DataFrame({"key": match_areas(table["municipality"]) + "|" + name, "number": table["municipality"] + table["old_number"], "old_name": table["old_name"]})


def no_renamed_towns() -> pd.DataFrame:
    """空の表（答え合わせで使う。表は 2025 年の町のもの）。"""
    return pd.DataFrame({column: pd.Series(dtype=object) for column in ("key", "number", "old_name")})


def _overlapped_faces(faces: pd.DataFrame, renamed: pd.DataFrame) -> pd.DataFrame:
    """表の行ごとの、重なる面の年の区（key・row＝区の行）。番号が無い・町名が違えば止める。"""
    near = faces[faces["code"].str[:MUNICIPALITY_DIGITS].isin(set(renamed["number"].str[:MUNICIPALITY_DIGITS]))]
    label = near["town_ja"] + near["chome_ja"].where(near["chome_ja"] != "-", "")
    parts = []
    for row in renamed.itertuples():
        mine = near.index[near["code"].str.startswith(row.number)]
        if len(mine) == 0 or set(label[mine]) != {row.old_name}:
            raise RenamedTownsError(f"{row.key}：2020 年の区 {row.number}（{row.old_name}）が無いか、町名が違う（{sorted(set(label[mine]))}）")
        parts.append(pd.DataFrame({"key": row.key, "row": mine}))
    return pd.concat(parts, ignore_index=True)


def _taken_groups(sides: Sides, rows: pd.Series) -> np.ndarray:
    """表の行ごとの、新しい町と一緒にするまとまり。

    前の町に人が残っている区は、残った人ごと一緒にする（新しい町は、その区から切り出されたもの）。残っているのは、値の年にも同じ番号の区が
    あるときと、**面を取り出すと、そのまとまりに面が 1 つも無くなる**とき（枝番だけ変わって残った。佐世保市白岳町の 190 → 191・192）。
    ほかの番号の消えた区は、その区の面だけを取り出す（枝番の違う区の、残りの面と人はそのまま）。
    """
    faces, counts = sides
    listed = faces.loc[rows]
    alive = set(counts["group"] + "/" + counts["block"])
    same_number = starts_with(listed["group"], BLOCK_GROUP) & (listed["group"] + "/" + listed["block"]).isin(alive)
    left_behind = set(counts["group"].dropna()) - set(faces["group"].drop(index=listed.index.unique()).dropna())
    return np.where(same_number | listed["group"].isin(left_behind), listed["group"], "face:" + listed["code"])


def _connected(links: pd.DataFrame) -> dict[str, str]:
    """新しい町とまとまりのつながり（key・group）→ まとまり（と町）ごとの、合わせたまとまりの名前。"""
    name = {node: node for node in (*links["key"], *links["group"])}
    changed = True
    while changed:
        smallest = links.assign(name=[min(name[key], name[group]) for key, group in zip(links["key"], links["group"], strict=True)])
        updated = {**smallest.groupby("key")["name"].min(), **smallest.groupby("group")["name"].min()}
        changed = updated != name
        name = updated
    return {node: TABLE_GROUP + root for node, root in name.items()}


def link_by_table(sides: Sides, renamed: pd.DataFrame) -> None:
    """表にある新しい町を、それが重なる面の年の区と 1 つのまとまりにする（group・stage を書き込む）。

    1 つの区から町がいくつもできていれば、全部を 1 つのまとまりにする。
    """
    if renamed.empty:
        return
    faces, counts = sides
    town = counts["area"] + "|" + counts["name"]
    missing = sorted(set(renamed["key"]) - set(town))
    if missing:
        raise RenamedTownsError(f"値の年の表に無い町：{missing[:5]}")
    links = _overlapped_faces(faces, renamed)
    links = links.assign(group=_taken_groups(sides, links["row"]))
    joined = _connected(links)
    for side in sides:
        merged = side["group"].map(joined)
        side["group"] = side["group"].where(merged.isna(), merged)
    faces.loc[links["row"], "group"] = links["group"].map(joined).to_numpy()
    new = town.map({key: joined[key] for key in set(renamed["key"])})
    counts["group"] = counts["group"].where(new.isna(), new)
    counts.loc[counts["group"].isin(set(joined.values())), "stage"] = STAGE_TABLE

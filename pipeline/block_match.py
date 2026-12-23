"""区のつなぎ方の前半：丁目と町の中で、区の番号でつなぐ（2026-12-23・261222 PR-1・計画書 §4.3 の段 0〜3・付録 E）。

値の年（2025 年）の境界が無いので、値の年の区を面の年（2020 年）の区に、番号・町名の順でつなぐ。**細かくつなげる所は、必ず細かい
ままつなぐ**。残った人と面は、後半（`block_nearby.py`・段 4〜5）が近くどうしで合わせる。

0. **疑う**：番号は、ときどき別の町に使い回され、丁目の中で振り直される。丁目ごとに、町名と人数が合うかを見る
   （市区町村の単位で見ていると気づけない）
1. **区**：丁目の番号が両方の年にあれば、その中の区の番号でつなぐ
2. **町名**：番号の変わった町は、範囲（市区町村）の中の同じ町名でつなぐ。区の番号が保たれていれば区ごと、いなければ町で 1 つに
3. **丁目の中**：同じ丁目の、消えた区と新しい番号の区を、人数が釣り合えば合わせる

表の列（`block_tables.with_keys` の列に、次を足していく）：

- town_key：同じ町（丁目）とみた組。頭の言葉は、つないだ手がかり（number・name・finest・town）
- group：まとまり（面と人をつないだ 1 組）。頭の言葉は作り方（block＝区ごと・pool＝町でまとめた・rest＝丁目の中の残り）
- stage（値の年だけ）：どの段でつないだか
"""

from __future__ import annotations

from typing import NamedTuple

import numpy as np
import pandas as pd

from block_cells import M_PER_DEG_LAT, M_PER_DEG_LON
from block_names import contains, finest_part
from block_rules import (
    ALIKE_GAP,
    ALIKE_RATIO,
    BALANCED_GAP,
    BALANCED_RATIO,
    EMPTIED_SHARE,
    NEARBY_M,
    NEXT_DOOR_M,
    RECONCILE_PEOPLE,
    RECONCILE_RATIO,
    RENUMBERED_EXTENT_M,
    RENUMBERED_PEOPLE,
    RENUMBERED_SHARE,
    SPLIT_EXTENT_M,
    TRUST_AREA_BLOCKS,
    TRUST_AREA_SHARE,
    TRUST_BLOCKS,
    TRUST_SHARE,
)

#: つないだ段（値の年の区の `stage`・一覧と記録に出す言葉）。
STAGE_BLOCK = "区ごと"
STAGE_RECONCILED = "区の統合・分割（丁目の中）"
STAGE_LEFTOVER = "消えた区と新しい区（丁目の中）"
STAGE_TOWN = "町でまとめた"
#: まとまりの頭の言葉。区ごとにつながったもの（block）のほかは「まとめて割り振った」と数える（D-10）。
BLOCK_GROUP = "block:"
POOL_GROUP = "pool:"
REST_GROUP = "rest:"


def starts_with(values: pd.Series, prefix: str) -> pd.Series:
    """鍵やまとまりの頭の言葉が `prefix` か（空は False）。"""
    return values.str.startswith(prefix, na=False)


def fill_empty(blocks: pd.DataFrame, column: str, values: pd.Series) -> None:
    """列の空いている所だけに入れる。どちらも全部が空でも、文字の列のままにする（pandas は、空だけの列を数の列に変える）。"""
    blocks[column] = blocks[column].astype(object).where(blocks[column].notna(), values.astype(object))


class Sides(NamedTuple):
    """面の年と値の年の区の表。つなぐたびに、両方の表の同じ列へ書き込む。"""

    faces: pd.DataFrame
    counts: pd.DataFrame


# --- 人数と場所の比べ方 -------------------------------------------------------------------


def within_ratio(a: pd.Series, b: pd.Series) -> pd.Series:
    """2 つの年の人数が 1.5 倍以内。"""
    return np.maximum(a, b) <= ALIKE_RATIO * np.minimum(a, b)


def alike(a: pd.Series, b: pd.Series) -> pd.Series:
    """区の人数が合う：差が 15 人以内か、1.5 倍以内。"""
    return ((a - b).abs() <= ALIKE_GAP) | within_ratio(a, b)


def balanced(a: pd.Series, b: pd.Series) -> pd.Series:
    """人数が釣り合う：差が 300 人未満か、2 倍未満。"""
    return ((a - b).abs() < BALANCED_GAP) | (np.maximum(a, b) < BALANCED_RATIO * np.minimum(a, b))


def distance_m(lon: pd.Series, lat: pd.Series, at_lon: float, at_lat: float) -> pd.Series:
    """点からの距離（m・近い所だけに使う平面の近似）。"""
    return np.hypot((lon - at_lon) * np.cos(np.radians(at_lat)) * M_PER_DEG_LON, (lat - at_lat) * M_PER_DEG_LAT)


def _block_people(sides: Sides) -> pd.DataFrame:
    """町の鍵 × 区の番号ごとの、2 つの年の人数（faces・counts。片方の年に無い番号は NaN）。"""
    sums = [side.groupby(["town_key", "block"])["people"].sum() for side in sides]
    return pd.concat(sums, axis=1, keys=["faces", "counts"]).reset_index()


def _common_blocks(blocks: pd.DataFrame) -> pd.DataFrame:
    """両方の年にある番号のうち、どちらかの年に人のいる区。"""
    common = blocks.dropna(subset=["faces", "counts"])
    return common[(common["faces"] > 0) | (common["counts"] > 0)]


# --- 段 0：番号を疑う ---------------------------------------------------------------------


def _same_town(names_a: frozenset[str], names_b: frozenset[str]) -> bool:
    """2 つの年の町名の集まりが、同じ町とみてよい（同じ名前がある・2 字以上の名前がもう一方を含む）。"""
    return bool(names_a & names_b) or any(contains(a, b) for a in names_a for b in names_b if min(len(a), len(b)) >= 2)


def _town_profile(blocks: pd.DataFrame) -> pd.DataFrame:
    """町の鍵ごとの、人数と名前の集まり。"""
    return blocks[blocks["town_key"].notna()].groupby("town_key").agg(
        people=("people", "sum"), names=("name", frozenset), towns=("town", frozenset))


def reused_numbers(sides: Sides) -> set[str]:
    """番号の使い回し：同じ番号の丁目なのに、町名が合わず、人数も合わない（別の町にその番号が使われた）。"""
    both = _town_profile(sides.faces).join(_town_profile(sides.counts), lsuffix="_faces", rsuffix="_counts", how="inner")
    both = both[(both["people_faces"] > 0) & (both["people_counts"] > 0)]
    known = [_same_town(row.names_faces, row.names_counts) or _same_town(row.towns_faces, row.towns_counts)
             for row in both.itertuples()]
    strangers = both[~np.array(known, dtype=bool)]
    inside = Sides(*(side[side["town_key"].isin(strangers.index)] for side in sides))
    common = _common_blocks(_block_people(inside))
    share = alike(common["faces"], common["counts"]).groupby(common["town_key"]).mean().reindex(strangers.index)
    kept = (share >= TRUST_SHARE) & balanced(strangers["people_faces"], strangers["people_counts"])
    return set(strangers.index[~kept])


def extents_m(blocks: pd.DataFrame, key: str) -> pd.Series:
    """鍵ごとの広がり：区の点を囲む四角の対角線（m）。"""
    box = blocks[blocks["lon"].notna()].groupby(key).agg(
        west=("lon", "min"), east=("lon", "max"), south=("lat", "min"), north=("lat", "max"))
    width = (box["east"] - box["west"]) * np.cos(np.radians(box["south"])) * M_PER_DEG_LON
    return np.hypot(width, (box["north"] - box["south"]) * M_PER_DEG_LAT)


def renumbered_towns(sides: Sides) -> set[str]:
    """番号の振り直し：同じ番号の区の人数が合わず、増えた人と減った人の**両方**が多い丁目（丁目で 1 つにまとめる）。

    本当に人が増えただけの丁目（新しい住宅）は、減った人が少ないので当たらない。番号の組が変わらない丁目（建て替え）と、
    広い大字（まとめると人が何 km も動く）も外す。
    """
    blocks = _block_people(sides)
    common = _common_blocks(blocks)
    trust = alike(common["faces"], common["counts"]).groupby(common["town_key"]).agg(["size", "mean"])
    changed = set(blocks["town_key"][blocks["faces"].isna() | blocks["counts"].isna()])
    filled = blocks.fillna({"faces": 0.0, "counts": 0.0})
    gain = filled["counts"] - filled["faces"]
    churn = pd.DataFrame({"up": gain.clip(lower=0), "down": -gain.clip(upper=0), "faces": filled["faces"], "counts": filled["counts"]})
    churn = churn.groupby(filled["town_key"]).sum().join(trust)
    both_ways = churn[["up", "down"]].min(axis=1)
    enough = (both_ways >= RENUMBERED_PEOPLE) & (both_ways >= RENUMBERED_SHARE * churn[["faces", "counts"]].max(axis=1))
    suspects = churn.index[(churn["size"] >= TRUST_BLOCKS) & (churn["mean"] < TRUST_SHARE) & enough & churn.index.isin(changed)]
    extent = extents_m(sides.faces[sides.faces["town_key"].isin(suspects)], "town_key").reindex(suspects).fillna(0.0)
    return set(suspects[extent <= RENUMBERED_EXTENT_M])


# --- 段 1・2：町の鍵 -----------------------------------------------------------------------


def _fill_shared(sides: Sides, keys: list[pd.Series]) -> None:
    """両方の年にある鍵だけを、まだ鍵の無い区に入れる。"""
    shared = set(keys[0].dropna()) & set(keys[1].dropna())
    for side, key in zip(sides, keys, strict=True):
        fill_empty(side, "town_key", key.where(key.isin(shared)))


def link_by_number(sides: Sides) -> None:
    """丁目の番号が両方の年にある区に、町の鍵を入れる。"""
    for side in sides:
        side["town_key"] = pd.Series(np.nan, index=side.index, dtype=object)
    _fill_shared(sides, ["number:" + side["chome"] for side in sides])


def link_by_name(sides: Sides) -> None:
    """番号でつながらなかった町どうしを、範囲の中の同じ名前（町名＋字）でつなぐ。"""
    _fill_shared(sides, [
        ("name:" + side["area"] + "|" + side["name"]).where(side["town_key"].isna() & (side["name"] != "")) for side in sides])


def _unlinked_towns(blocks: pd.DataFrame) -> pd.DataFrame:
    """まだつながらない町（area・name）の、人数・町名・いちばん細かい名前。"""
    rest = blocks[blocks["town_key"].isna() & (blocks["name"] != "")]
    towns = rest.groupby(["area", "name"]).agg(people=("people", "sum"), town=("town", "first")).reset_index()
    finest = [finest_part(town, name) for town, name in zip(towns["town"], towns["name"], strict=True)]
    return towns.assign(finest=pd.Series(finest, index=towns.index, dtype=object))


def _is_elsewhere(drawn: pd.DataFrame, area: str, town: str, name: str) -> bool:
    """値の年の町名（`town`）が面の年にもあるのに、面の年の町 `name` は、そこから 1.5km より遠い（同じ字の名前の、別の町）。"""
    near = drawn[drawn["area"] == area]
    home, found = near[near["town"] == town], near[near["name"] == name]
    if home.empty:
        return False
    return all(distance_m(home["lon"], home["lat"], lon, lat).min() > NEARBY_M for lon, lat in zip(found["lon"], found["lat"], strict=True))


def _finest_pairs(sides: Sides) -> pd.DataFrame:
    """いちばん細かい名前（2 字以上）が同じで、人数が釣り合う町の組。町名も近いものを先に、人数の近い順。

    町名どうしが似ていなければ（片方がもう一方を含まない）、場所も見る：阿南市では、「見能林町東野」と 9km 離れた「椿町東野」が組になった。
    """
    faces, counts = (_unlinked_towns(side) for side in sides)
    pairs = faces.merge(counts, on=["area", "finest"], suffixes=("_faces", "_counts"))
    pairs = pairs[(pairs["finest"].str.len() >= 2) & balanced(pairs["people_faces"], pairs["people_counts"])]
    drawn = sides.faces[sides.faces["lon"].notna() & sides.faces["area"].isin(pairs["area"])]
    together = [contains(row.town_faces, row.town_counts) or not _is_elsewhere(drawn, row.area, row.town_counts, row.name_faces)
                for row in pairs.itertuples()]
    pairs = pairs[np.array(together, dtype=bool)]
    near = [contains(row.town_faces, row.town_counts) or contains(row.town_faces, row.finest) or contains(row.town_counts, row.finest)
            for row in pairs.itertuples()]
    pairs = pairs.assign(near=near, gap=(pairs["people_counts"] - pairs["people_faces"]).abs())
    return pairs.sort_values(["near", "gap"], ascending=[False, True], kind="stable")


def link_by_finest_name(sides: Sides) -> None:
    """町名の付け方が変わった所を、いちばん細かい名前でつなぐ（「上狛北部・乾町」と「上狛・乾町」）。町は 1 度ずつ使う。

    町名が遠いときは、範囲の中で 1 対 1 のときだけつなぐ（どこにでもある字の名前で、別の町とつながないように）。
    """
    pairs = _finest_pairs(sides)
    alone = [pairs.groupby(["area", name])[name].transform("size") == 1 for name in ("name_faces", "name_counts")]
    pairs = pairs[pairs["near"] | (alone[0] & alone[1])]
    used: tuple[set[tuple[str, str]], set[tuple[str, str]]] = (set(), set())
    keys: tuple[dict[tuple[str, str], str], dict[tuple[str, str], str]] = ({}, {})
    for row in pairs.itertuples():
        towns = ((row.area, row.name_faces), (row.area, row.name_counts))
        if towns[0] in used[0] or towns[1] in used[1]:
            continue
        for at, town in enumerate(towns):
            used[at].add(town)
            keys[at][town] = f"finest:{row.area}|{row.name_counts}"
    for side, key_of in zip(sides, keys, strict=True):
        rest = side[side["town_key"].isna()]
        found = pd.Series(list(zip(rest["area"], rest["name"], strict=True)), index=rest.index, dtype=object).map(key_of)
        fill_empty(side, "town_key", found.reindex(side.index))


def _town_part(blocks: pd.DataFrame, finest: bool) -> pd.Series:
    """まだつながらない区の「範囲｜町名」（`finest` なら、町名の代わりにいちばん細かい名前）。"""
    rest = blocks[blocks["town_key"].isna() & (blocks["town"] != "")]
    part = [finest_part(town, name) for town, name in zip(rest["town"], rest["name"], strict=True)] if finest else rest["town"]
    return rest["area"] + "|" + pd.Series(part, index=rest.index, dtype=object)


def link_by_town_name(sides: Sides) -> None:
    """町名だけでつなぐ（字が書かれなくなった「広丘野村・野村」と「広丘野村」・町名が字に移った「下宮守・27地割」と「宮守町・下宮守」）。"""
    for finest_faces, finest_counts in ((False, False), (False, True), (True, False)):
        parts = [_town_part(sides.faces, finest_faces), _town_part(sides.counts, finest_counts)]
        sums = pd.concat([side.loc[part.index, "people"].groupby(part).sum() for side, part in zip(sides, parts, strict=True)],
                         axis=1, keys=["faces", "counts"], join="inner")
        long_enough = sums.index.str.split("|").str[1].str.len() >= 2
        shared = sums.index[long_enough & balanced(sums["faces"], sums["counts"])]
        for side, part in zip(sides, parts, strict=True):
            fill_empty(side, "town_key", ("town:" + part).where(part.isin(shared)).reindex(side.index))


# --- 段 2：町名でつないだ町の、区の番号が保たれているか -------------------------------------------------


def _trusted_towns(common: pd.DataFrame) -> set[str]:
    """同じ番号の区の人数が合い、番号が保たれているとみてよい町。区が 4 つに満たない町は、その市の全体で見る。"""
    fits = within_ratio(common["faces"], common["counts"])
    towns = fits.groupby(common["town_key"]).agg(["size", "mean"])
    area_of = common["town_key"].str.split("|").str[0]
    areas = fits.groupby(area_of).agg(["size", "mean"])
    good_areas = areas.index[(areas["size"] >= TRUST_AREA_BLOCKS) & (areas["mean"] >= TRUST_AREA_SHARE)]
    enough = towns["size"] >= TRUST_BLOCKS
    in_good_area = towns.index.str.split("|").str[0].isin(good_areas)
    return set(towns.index[(enough & (towns["mean"] >= TRUST_SHARE)) | (~enough & in_good_area)])


def towns_to_pool(sides: Sides, prefix: str) -> set[str]:
    """町名でつないだ町のうち、区の番号が保たれている証拠の無い町（町で 1 つにまとめる）。

    町名でつないだ町は番号が付け直されている。証拠は、1 つの町の中で番号が重ならない・どちらかの年の区の 6 割以上が共通・
    同じ番号の区の人数が合う、の 3 つ。
    """
    linked = Sides(*(side[starts_with(side["town_key"], prefix)] for side in sides))
    if linked.faces.empty:
        return set()
    blocks = _block_people(linked)
    both = blocks.dropna(subset=["faces", "counts"])
    trusted = _trusted_towns(both[(both["faces"] > 0) & (both["counts"] > 0)])
    doubled = {key for side in linked for key in side["town_key"][side.duplicated(["town_key", "block"])]}
    counted = blocks.groupby("town_key")[["faces", "counts"]].count()
    common = both.groupby("town_key").size().reindex(counted.index).fillna(0)
    scattered = counted.index[(common < TRUST_SHARE * counted["faces"]) & (common < TRUST_SHARE * counted["counts"])]
    return set(linked.faces["town_key"]) - (trusted - doubled - set(scattered))


# --- 段 1〜3：まとまり ---------------------------------------------------------------------


def pool_towns(sides: Sides, towns: set[str]) -> None:
    """町（丁目）で 1 つのまとまりにする。"""
    for side in sides:
        side.loc[side["town_key"].isin(towns), "group"] = POOL_GROUP + side["town_key"]
    sides.counts.loc[sides.counts["town_key"].isin(towns), "stage"] = STAGE_TOWN


def _open(blocks: pd.DataFrame) -> pd.DataFrame:
    """町の鍵はあるが、まとまりの決まっていない区。"""
    return blocks[blocks["town_key"].notna() & blocks["group"].isna()]


def link_blocks(sides: Sides) -> None:
    """町の中で、区の番号ごとにまとまりを作る。頭 2 桁の下の分割番号の組が 2 つの年で同じなら 3 桁で、違えば 2 桁で。"""
    numbers = [_open(side)[["town_key", "head", "block"]].drop_duplicates() for side in sides]
    common = numbers[0].merge(numbers[1], on=["town_key", "head", "block"])
    sizes = pd.concat([table.groupby(["town_key", "head"]).size() for table in (*numbers, common)], axis=1, keys=["faces", "counts", "common"])
    shared = sizes.dropna(subset=["faces", "counts"])
    exact = (shared["faces"] == shared["counts"]) & (shared["faces"] == shared["common"])
    exact.index = [f"{town_key}/{head}" for town_key, head in exact.index]
    for side in sides:
        rows = _open(side)
        head = rows["town_key"] + "/" + rows["head"]
        full = head + rows["block"].str[-1]
        same = head.map(exact)
        side.loc[rows.index, "group"] = (BLOCK_GROUP + full.where(same.eq(True), head)).where(same.notna())
    sides.counts.loc[sides.counts["group"].notna() & sides.counts["stage"].isna(), "stage"] = STAGE_BLOCK


def link_leftovers(sides: Sides) -> None:
    """丁目の中で、消えた区の人の和と、新しい番号の区の人の和が釣り合えば、その 2 つを 1 つにまとめる。"""
    rests = [_open(side) for side in sides]
    sums = pd.concat([rest.groupby("town_key")["people"].sum() for rest in rests], axis=1, keys=["faces", "counts"], join="inner")
    fits = sums.index[balanced(sums["faces"], sums["counts"])]
    for side, rest in zip(sides, rests, strict=True):
        rows = rest.index[rest["town_key"].isin(fits)]
        side.loc[rows, "group"] = REST_GROUP + side.loc[rows, "town_key"]
    sides.counts.loc[starts_with(sides.counts["group"], REST_GROUP), "stage"] = STAGE_LEFTOVER


# --- 段 3：区の統合・分割 -------------------------------------------------------------------


def _merged_into(units: pd.DataFrame, block: pd.Series) -> str | None:
    """消えた区の人が移った区：すぐ隣で、同じくらいの人数だけ増えた、いちばん近い区。"""
    fits = units[units["gain"].between(block["people"] / RECONCILE_RATIO, block["people"] * RECONCILE_RATIO)]
    away = distance_m(fits["lon"], fits["lat"], block["lon"], block["lat"])
    away = away[away <= NEXT_DOOR_M]
    return None if away.empty else str(away.idxmin())


def _split_from(units: pd.DataFrame, block: pd.Series) -> str | None:
    """新しい番号の区の人が分かれてきた区：同じくらいの人数だけ減った、いちばん人数の合う区（場所がわからないので、狭い丁目だけ）。"""
    fits = units[(-units["gain"]).between(block["people"] / RECONCILE_RATIO, block["people"] * RECONCILE_RATIO)]
    return None if fits.empty else str((fits["gain"] + block["people"]).abs().idxmin())


def _emptied_into(units: pd.DataFrame, people: float) -> str | None:
    """番号を残したまま空になった区で、減った人が、新しい番号の区の人の和（`people`）に合うもの（1 つの区が、いくつもの小さい区に分かれた）。"""
    emptied = units[units["people"] + units["gain"] < EMPTIED_SHARE * units["people"]]
    fits = emptied[(-emptied["gain"]).between(people / RECONCILE_RATIO, people * RECONCILE_RATIO)]
    return None if fits.empty else str((fits["gain"] + people).abs().idxmin())


def _reconcile_town(units: pd.DataFrame, vanished: pd.DataFrame, appeared: pd.DataFrame) -> tuple[dict[int, str], dict[int, str]]:
    """1 つの丁目の中で、消えた区と新しい番号の区の入る先（行の番号 → まとまり）。人数の多い区から決める。"""
    units = units.copy()
    merged: dict[int, str] = {}
    split: dict[int, str] = {}
    for index, block in vanished.sort_values("people", ascending=False, kind="stable").iterrows():
        unit = _merged_into(units, block)
        if unit is not None:
            merged[index] = unit
            units.loc[unit, "gain"] -= block["people"]
    if units["extent"].iloc[0] <= SPLIT_EXTENT_M:
        for index, block in appeared[appeared["people"] >= RECONCILE_PEOPLE].sort_values("people", ascending=False, kind="stable").iterrows():
            unit = _split_from(units, block)
            if unit is not None:
                split[index] = unit
                units.loc[unit, "gain"] += block["people"]
    rest = appeared.drop(index=list(split))
    unit = _emptied_into(units, float(rest["people"].sum())) if rest["people"].sum() >= RECONCILE_PEOPLE else None
    if unit is not None:
        split.update(dict.fromkeys(rest.index, unit))
    return merged, split


def _town_units(sides: Sides, towns: set[str]) -> pd.DataFrame:
    """丁目の中の、もうつながった区（まとまり）ごとの、増えた人・場所・丁目の広がり。"""
    linked = Sides(*(side[side["town_key"].isin(towns) & side["group"].notna()] for side in sides))
    units = linked.faces.groupby("group").agg(
        town_key=("town_key", "first"), people=("people", "sum"), lon=("lon", "mean"), lat=("lat", "mean"))
    units["gain"] = linked.counts.groupby("group")["people"].sum().reindex(units.index).fillna(0.0) - units["people"]
    units["extent"] = units["town_key"].map(extents_m(units, "town_key")).fillna(0.0)
    return units


def reconcile_blocks(sides: Sides) -> None:
    """丁目の中の、区の統合と分割：消えた区の人が隣の増えた区に合えばその区へ、新しい番号の区の人が減った区に合えばその区へ。

    合わなければ何もしない（本当に人が減った・増えた）。
    """
    vanished, appeared = (_open(side) for side in sides)
    vanished = vanished[vanished["people"] >= RECONCILE_PEOPLE]
    gone, new = dict(list(vanished.groupby("town_key"))), dict(list(appeared.groupby("town_key")))
    merged: dict[int, str] = {}
    split: dict[int, str] = {}
    for town_key, units in _town_units(sides, set(gone) | set(new)).groupby("town_key"):
        town_merged, town_split = _reconcile_town(units, gone.get(town_key, vanished[:0]), new.get(town_key, appeared[:0]))
        merged.update(town_merged)
        split.update(town_split)
    for side, found in zip(sides, (merged, split), strict=True):
        side.loc[list(found), "group"] = pd.Series(found, dtype=object)
    sides.counts.loc[sides.counts["group"].isin({*merged.values(), *split.values()}), "stage"] = STAGE_RECONCILED


# --- まとめ ---------------------------------------------------------------------------


class Doubted(NamedTuple):
    """段 0 で疑った丁目（一覧に出して、人が見る）。"""

    reused: set[str]
    renumbered: set[str]


def link_within_towns(sides: Sides) -> Doubted:
    """段 0〜3。2 つの表に town_key・group・stage を書き込む（まとまりの決まらない区は NaN のまま）。疑った丁目を返す。"""
    link_by_number(sides)
    reused = reused_numbers(sides)
    for side in sides:
        side["group"] = pd.Series(np.nan, index=side.index, dtype=object)
        side.loc[side["town_key"].isin(reused), "town_key"] = np.nan
    sides.counts["stage"] = pd.Series(np.nan, index=sides.counts.index, dtype=object)
    renumbered = renumbered_towns(sides)
    link_by_name(sides)
    link_by_finest_name(sides)
    link_by_town_name(sides)
    pooled = renumbered | towns_to_pool(sides, "name:") | towns_to_pool(sides, "finest:")
    pool_towns(sides, pooled | set(sides.faces["town_key"][starts_with(sides.faces["town_key"], "town:")]))
    link_blocks(sides)
    link_leftovers(sides)
    reconcile_blocks(sides)
    return Doubted(reused, renumbered)

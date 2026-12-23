"""2025 年のセルの人口と駅の値を、作ったときとは別の道で確かめる（2026-12-23・261222 PR-1・計画書 §9.1・§13）。

  1. 原典：CSV を別の読み方（csv モジュール・1 行ずつ）で数え直し、市区町村ごとの人口が人口等基本集計（別の表）と 1 人単位で同じ
  2. 調べた表（`block_renamed_towns.csv`）：新しい町が 2025 年の表に、2020 年の区が 2020 年の表にある・町名が同じ・同じ行が 2 つない
  3. セル：コードの形・重なり・負の値が無い・全国の和 ＝ 公表値・まとめて割り振った人 ≤ その人数
  4. 駅の値：全駅で、円とセルの重なりを全部測って足し直すと ±1 人（駅の値は按分の近道を使っている）・印も同じ
  5. 駅の値の形：全駅がある・半径を広げて減らない・増減率を整数の人口から計算し直して同じ・もとが 0 人の所だけ空
  6. 増減率の作り方：同じ計算で、アプリの今の列（2015→2020 年）が全駅で再現できる
  7. 計画書 §5.5 の駅（20 駅 × 3 半径）の値

    python3 pipeline/validate_pop_2025.py   # 約 1 分・全 PASS で exit 0
"""

from __future__ import annotations

import csv
import io
import sys
from collections import Counter
from pathlib import Path

import numpy as np
import pandas as pd
import shapely

sys.path.insert(0, str(Path(__file__).resolve().parent))
import station_radii as sr  # noqa: E402
from area_mesh import BUFFER_QUAD_SEGS, cell_polygons  # noqa: E402
from block_rules import BLOCK_TABLES, CELLS_PARQUET, FACE_YEAR, GROWTH_BASE_YEARS, POOLED_SHARE, RENAMED_TOWNS_CSV, STATION_POP_CSV, TARGET_YEAR  # noqa: E402
from block_tables import ENCODING, read_blocks, table_paths  # noqa: E402
from build_pop_2025 import official_people  # noqa: E402

#: 足し直す半径（m）。もっと広い円は、同じ按分の部品を `station_radii_test.py` が確かめている。
RECOUNT_RADII_M: tuple[int, ...] = (500, 1000, 2000)
#: 足し直した値との差の許し（人・整数にするときの丸め）。
PEOPLE_TOLERANCE = 1
#: 印を足し直して比べるときに外す、しきい値のすぐそばの駅（割合の差）。
SHARE_EDGE = 1e-6
SUM_TOLERANCE = 1e-3
#: 計画書 §5.5 の駅（500m・1km・2km の 2025 年の人口）。作り直したときに値が動いていないかを見る。
#: 60 の値のうち 5 つは、試作の値から動いた：阿南（1,802・6,165・12,164 人。番号をまるごと付け直した市で、字の場所の手がかりが町名までから
#: 字までになった）と、流山おおたかの森の 1km・2km（38,384・97,986 人。新しい番号の三輪野山四丁目を、町全体でなくその丁目へ置いた）。
KNOWN: dict[str, tuple[int, int, int]] = {
    "勝どき#0": (27713, 74888, 171588), "市場前#0": (715, 17935, 155349), "豊洲#0": (16719, 62535, 214055),
    "新宿#0": (1114, 25543, 217512), "北千住#0": (13948, 52712, 181869), "八王子#0": (10617, 46368, 123574),
    "吉祥寺#0": (8863, 40356, 194793), "武蔵小杉#0": (27140, 78961, 224903), "つくば#0": (5141, 19842, 56043),
    "流山おおたかの森#0": (15419, 38418, 97935), "名古屋#0": (1769, 28494, 129353), "栄#2": (2380, 29548, 145744),
    "金山#0": (9725, 35324, 135645), "大阪#0": (2441, 28593, 177012), "博多#0": (5656, 48003, 184348), "札幌#0": (4047, 27409, 138088),
    "仙台#0": (5849, 37982, 146583), "浜松#0": (4841, 23719, 81698), "塩尻#0": (3347, 9336, 22060), "阿南#0": (1758, 6130, 12120),
}


class Checks:
    def __init__(self) -> None:
        self.failed = 0
        self.total = 0

    def add(self, ok: bool, name: str, detail: str = "") -> None:
        self.total += 1
        self.failed += 0 if ok else 1
        print(f"{'PASS' if ok else 'FAIL'}  {name}{'  ' + detail if detail else ''}")


# --- 1・2. 原典と、調べた表 ------------------------------------------------------------------


def counted_people() -> Counter[str]:
    """CSV を 1 行ずつ読み、市区町村ごとの人口を区の行から足す。"""
    people: Counter[str] = Counter()
    for path in table_paths(TARGET_YEAR):
        rows = csv.reader(io.StringIO(path.read_text(encoding=ENCODING)))
        header = next(row for row in rows if "市区町村コード" in row)
        code, number, value = (header.index(label) for label in ("市区町村コード", "基本単位区番号", BLOCK_TABLES[TARGET_YEAR].people_label))
        for row in rows:
            if row[number].strip().isdigit():
                people[row[code]] += int(row[value]) if row[value].strip().isdigit() else 0
    return people


def source(checks: Checks) -> None:
    people, official = counted_people(), official_people()
    wrong = [code for code, count in people.items() if official.get(code) != count]
    checks.add(not wrong and len(people) > 0, f"原典を別の読み方で数え直した人口 ＝ 人口等基本集計（{len(people):,} 市区町村・{sum(people.values()):,} 人）", f"違う {wrong[:5]}")


def renamed_table(checks: Checks) -> None:
    table = pd.read_csv(RENAMED_TOWNS_CSV, dtype=str, keep_default_na=False)
    names = {}
    for year in (FACE_YEAR, TARGET_YEAR):
        blocks = read_blocks(year)
        names[year] = blocks.assign(label=blocks["town_ja"] + blocks["chome_ja"].where(blocks["chome_ja"] != "-", ""), municipality=blocks["code"].str[:5])
    new = set(zip(names[TARGET_YEAR]["municipality"], names[TARGET_YEAR]["label"], strict=True))
    missing = [town for town in {(row.municipality, row.town + row.chome) for row in table.itertuples()} if town not in new]
    checks.add(not missing, f"調べた表の新しい町が、2025 年の表にある（{table.groupby(['municipality', 'town', 'chome']).ngroups} 町）", f"無い {missing[:5]}")
    old = names[FACE_YEAR][names[FACE_YEAR]["municipality"].isin(set(table["municipality"]))]
    wrong = [row.old_number for row in table.itertuples() if set(old["label"][old["code"].str.startswith(row.municipality + row.old_number)]) != {row.old_name}]
    checks.add(not wrong, f"調べた表の 2020 年の区が、同じ町名で 2020 年の表にある（{len(table)} 行）", f"違う {wrong[:5]}")
    checks.add(not table.duplicated(["municipality", "town", "chome", "old_number"]).any(), "調べた表に同じ行が 2 つない")
    checks.add(table["source_url"].str.startswith("https://").all(), "調べた表のどの行にも、根拠のページがある")


# --- 3. セル -------------------------------------------------------------------------


def cells(checks: Checks, table: pd.DataFrame) -> None:
    checks.add(table["code"].str.fullmatch(r"\d{8}[1-4]{2}").all() and table["code"].is_unique, f"セルのコードは 10 桁・重なりなし（{len(table):,} セル）")
    checks.add(bool((table["people"] > 0).all() and (table["pooled"] >= 0).all() and (table["pooled"] <= table["people"] + SUM_TOLERANCE).all()),
               "負の人数が無い・まとめて割り振った人は、そのセルの人数まで")
    total, want = float(table["people"].sum()), BLOCK_TABLES[TARGET_YEAR].people
    checks.add(abs(total - want) < SUM_TOLERANCE, "セルの和 ＝ 全国の公表値", f"{total:,.3f} / {want:,}")


# --- 4. 駅の値を足し直す ----------------------------------------------------------------------


def recount(table: pd.DataFrame, stations: sr.Stations) -> tuple[np.ndarray, np.ndarray]:
    """駅の人口と、まとめて割り振った人（駅 × 半径）。近道を使わず、円とセルの重なりを全部測る。"""
    shapes = cell_polygons(table["code"])
    tree = shapely.STRtree(shapes)
    people, pooled, area = table["people"].to_numpy(), table["pooled"].to_numpy(), shapely.area(shapes)
    out = np.zeros((2, len(stations.grps), len(RECOUNT_RADII_M)))
    for row, (x, y) in enumerate(zip(stations.x, stations.y, strict=True)):
        for column, radius_m in enumerate(RECOUNT_RADII_M):
            circle = shapely.Point(x, y).buffer(radius_m, quad_segs=BUFFER_QUAD_SEGS)
            hit = tree.query(circle, predicate="intersects")
            weight = shapely.area(shapely.intersection(shapes[hit], circle)) / area[hit]
            out[:, row, column] = (people[hit] * weight).sum(), (pooled[hit] * weight).sum()
    return out[0], out[1]


def station_recount(checks: Checks, table: pd.DataFrame, values: pd.DataFrame, stations: sr.Stations) -> None:
    people, pooled = recount(table, stations)
    names = [sr.RADIUS_NAMES[radius_m] for radius_m in RECOUNT_RADII_M]
    gap = np.abs(values[[f"pop_{TARGET_YEAR}_{name}" for name in names]].to_numpy() - people)
    checks.add(bool((gap <= PEOPLE_TOLERANCE).all()), f"駅の値 ＝ 円とセルの重なりを全部測って足した値（{len(values):,} 駅 × {len(names)} 半径・±{PEOPLE_TOLERANCE} 人）", f"最大の差 {gap.max():.2f}")
    share = np.divide(pooled, people, out=np.zeros_like(people), where=people > 0.5)
    clear = np.abs(share - POOLED_SHARE) > SHARE_EDGE
    flags = values[[f"pop_pooled_{TARGET_YEAR}_{name}" for name in names]].to_numpy() == 1
    checks.add(bool(((share > POOLED_SHARE) == flags)[clear].all()), "参考値の印も、足し直した割合と同じ", f"印 {int(flags.sum())}")


# --- 5〜7. 駅の値の形・増減率・計画書の値 ---------------------------------------------------------


def growth_problems(new: np.ndarray, old: np.ndarray, rates: np.ndarray) -> int:
    """整数の人口から計算し直した増減率（小数 1 桁）と違う数。もとが 0 人なら空であること。"""
    with np.errstate(divide="ignore", invalid="ignore"):
        want = np.where(old > 0, np.round((new / old - 1) * 100, 1), np.nan)
    return int((~np.isclose(want, rates, atol=1e-9, equal_nan=True)).sum())


def station_shape(checks: Checks, values: pd.DataFrame, base: pd.DataFrame) -> None:
    people = values[sr.column_names(f"pop_{TARGET_YEAR}")].to_numpy()
    checks.add(values["grp"].tolist() == base["grp"].tolist(), f"アプリの全駅が、同じ並びである（{len(values):,} 駅）")
    checks.add(values.shape[1] == 1 + 6 + 6 * len(GROWTH_BASE_YEARS) + 6, "列は 48（人口 6・増減率 36・印 6）", f"{values.shape[1] - 1}")
    checks.add(bool((np.diff(people, axis=1) >= 0).all() and (people[:, -1] > 0).all()), "半径を広げて減らない・20km に人のいない駅が無い")
    wrong = {year: growth_problems(people, base[sr.column_names(f"pop_{year}")].to_numpy(), values[sr.column_names(f"pop_gr_{TARGET_YEAR}_{year}")].to_numpy()) for year in GROWTH_BASE_YEARS}
    checks.add(not any(wrong.values()), "増減率 ＝ 整数の人口から計算し直した値（もとが 0 人なら空）", f"違う {wrong}")
    now = growth_problems(base[sr.column_names("pop_2020")].to_numpy(), base[sr.column_names("pop_2015")].to_numpy(), base[sr.column_names("pop_gr_2020_2015")].to_numpy())
    checks.add(now == 0, "同じ計算で、アプリの今の増減率（2015→2020 年）が全駅で再現できる", f"違う {now}")


def known_values(checks: Checks, values: pd.DataFrame) -> None:
    columns = [f"pop_{TARGET_YEAR}_{sr.RADIUS_NAMES[radius_m]}" for radius_m in RECOUNT_RADII_M]
    got = values.set_index("grp").loc[list(KNOWN), columns]
    wrong = [f"{grp} {tuple(row)}≠{KNOWN[grp]}" for grp, row in zip(got.index, got.to_numpy().tolist(), strict=True) if tuple(row) != KNOWN[grp]]
    checks.add(not wrong, f"計画書 §5.5 の駅の値（{len(KNOWN)} 駅 × {len(columns)} 半径）", "・".join(wrong[:4]))


def main() -> int:
    for path in (CELLS_PARQUET, STATION_POP_CSV):
        if not path.exists():
            raise SystemExit(f"{path.name} がありません。先に python3 pipeline/build_pop_2025.py を実行してください")
    checks = Checks()
    source(checks)
    renamed_table(checks)
    table, values = pd.read_parquet(CELLS_PARQUET), pd.read_csv(STATION_POP_CSV)
    cells(checks, table)
    station_recount(checks, table, values, sr.read_stations())
    base_columns = [name for year in GROWTH_BASE_YEARS for name in sr.column_names(f"pop_{year}")] + sr.column_names("pop_gr_2020_2015")
    station_shape(checks, values, pd.read_csv(sr.STATION_DATASET_CSV, usecols=["grp", *base_columns]))
    known_values(checks, values)
    print(f"\n{checks.total - checks.failed} / {checks.total} PASS")
    return 0 if checks.failed == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())

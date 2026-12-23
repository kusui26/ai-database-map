"""5 年前で同じことをして、国の本物のメッシュと比べる（2026-12-23・261222 PR-1・計画書 §5.1・§9.1）。

2025 年の本物のメッシュはまだ無いので、2015 年と 2020 年（どちらも本物がある）で、`build_pop_2025.py` と**同じ手順**（`block_estimate.py`）を流す。

| 名前 | 面とメッシュ | 置く人 | 比べる本物 | 何がわかるか |
|---|---|---|---|---|
| same | 2020 年 | 2020 年 | 2020 年 | 置き直すだけで、今の値に戻るか（面とメッシュの食い違い） |
| reverse | 2020 年 | 2015 年 | 2015 年 | 面は本番と同じもの。ただし時間の向きが逆 |
| forward | 2015 年 | 2020 年 | 2020 年 | **本番と同じ向き**（新しい丁目・新しい住宅が、本番と同じ向きに起きる） |

2015 年の区の境界は公開されていないので、forward では作り直す：reverse で区ごとにつながった 2015 年の区は 2020 年の面を使い、残りは
「2015 年の町丁・字の面 − つながった区の面」を町丁ごとに 1 つの面にする。

    python3 pipeline/backtest_pop_2025.py                  # 3 つとも（約 12 分）
    python3 pipeline/backtest_pop_2025.py --only reverse

本物の値は、アプリの駅の値（`station_dataset.csv`・国のメッシュの按分）。どちらかの年が 1,000 人未満の駅・半径は比べない。
決めた線（`LIMITS`）を超えたら exit 1。駅ごとのずれは `data/derived/pop_2025_audit/backtest_<名前>.csv` に書く。
"""

from __future__ import annotations

import argparse
import sys
import time
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import pandas as pd
import pyogrio

sys.path.insert(0, str(Path(__file__).resolve().parent))
import station_radii as sr  # noqa: E402
from block_cells import centers  # noqa: E402
from block_estimate import StationPeople, estimate, face_blocks, mesh_people, station_people  # noqa: E402
from block_faces import CutFaces, block_points, cut_by_cells, fit_people, read_cut_faces, to_cut_faces, valid_geometry  # noqa: E402
from block_match import BLOCK_GROUP, Sides, balanced  # noqa: E402
from block_places import CENTER, Points, no_points, points_table, read_points  # noqa: E402
from block_renamed import no_renamed_towns  # noqa: E402
from block_rules import AUDIT_DIR, BACKTEST_YEAR, FACE_YEAR, PREFECTURES, TOWN_FACES_DIR, WATER_HCODE  # noqa: E402
from block_tables import CHOME_DIGITS, MUNICIPALITY_DIGITS, match_areas, read_blocks, with_keys  # noqa: E402
from mesh_grid import CELL_LAT_DEG, CELL_LON_DEG  # noqa: E402

#: 比べる駅の、2 つの年の人口の下限。
MIN_PEOPLE = 1000
#: 増減の向きを比べる駅の、本物の増減率の下限。
MOVED_SHARE = 0.02
#: 上位・下位の重なりを見る駅の数。
TOP = 50
#: 残りの面（町丁の面 − つながった区の面）の、境界のずれでできた細い切れ端：セルの 2% 未満か、町丁のかけらの 1 割未満は捨てる。
SLIVER_OF_CELL = 0.02
SLIVER_OF_PIECE = 0.1
#: 残りの面が町丁の 1% も無ければ、町丁の全部を使う（つながった区が町丁を埋めている）。
EXHAUSTED_SHARE = 0.01


@dataclass(frozen=True)
class Limit:
    """1km で許す線：ずれの中央（%）と、ずれが 10% を超える駅の数。"""

    median_percent: float
    over_10_percent: int


LIMITS: dict[str, Limit] = {"same": Limit(0.2, 0), "reverse": Limit(0.35, 10), "forward": Limit(0.35, 15)}


# --- 2015 年の町丁・字 --------------------------------------------------------------------


def _read_towns(prefecture: str, geometry: bool) -> pd.DataFrame:
    fields = ["PREF", "CITY", "S_AREA", "S_NAME", "HCODE", "JINKO", "X_CODE", "Y_CODE"]
    path = TOWN_FACES_DIR / f"{prefecture}.zip"
    if not path.exists():
        raise SystemExit(f"{path.name} がありません。先に python3 pipeline/fetch_census_blocks.py を実行してください")
    table = pyogrio.read_dataframe(f"zip://{path}", columns=fields, read_geometry=geometry)
    chome = table["PREF"].astype(str).str.zfill(2) + table["CITY"].astype(str).str.zfill(3) + table["S_AREA"].astype(str).str.zfill(6)
    return table.assign(chome=chome, people=pd.to_numeric(table["JINKO"], errors="coerce").fillna(0))


def old_town_points() -> Points:
    """2015 年の町の代表の点（reverse で、2015 年にだけある町の場所に使う。境界の図形の中心）。同じ名前がいくつもあれば、人の多い所。"""
    towns = pd.concat([_read_towns(prefecture, geometry=False).sort_values("people", ascending=False, kind="stable") for prefecture in PREFECTURES], ignore_index=True)
    towns = towns[towns["S_NAME"].notna()].reset_index(drop=True)
    places = pd.DataFrame({"lon": pd.to_numeric(towns["X_CODE"]), "lat": pd.to_numeric(towns["Y_CODE"])})
    return Points(points_table(match_areas(towns["chome"].str[:MUNICIPALITY_DIGITS]), towns["S_NAME"], places), no_points())


def old_town_pieces(chomes: pd.Index) -> pd.DataFrame:
    """2015 年の町丁・字の面をセルで切ったもの（chome・key・area）。`chomes` の町丁だけ。"""
    parts = []
    for prefecture in PREFECTURES:
        towns = _read_towns(prefecture, geometry=True)
        used = towns["chome"].isin(chomes) & (pd.to_numeric(towns["HCODE"], errors="coerce") != WATER_HCODE) & towns.geometry.notna()
        towns = towns[used].reset_index(drop=True)
        if len(towns) > 0:
            pieces = cut_by_cells(valid_geometry(towns.geometry.to_numpy()))
            parts.append(pieces.assign(chome=towns["chome"].to_numpy()[pieces["face"]]))
    return pd.concat(parts).groupby(["chome", "key"], as_index=False)["area"].sum()


# --- 2015 年の区の面を作り直す ---------------------------------------------------------------


def carried_groups(sides: Sides) -> pd.Series:
    """reverse で区ごとにつながり、人数も釣り合うまとまり → 2015 年の区の番号（まとまりの中で最小のもの）。"""
    people = pd.concat([side.groupby("group")["people"].sum() for side in sides], axis=1, keys=["faces", "counts"], join="inner")
    kept = people.index[people.index.str.startswith(BLOCK_GROUP) & balanced(people["faces"], people["counts"])]
    return sides.counts[sides.counts["group"].isin(kept)].groupby("group")["code"].min()


def carried_pieces(cut: CutFaces, sides: Sides, code_of: pd.Series) -> tuple[pd.DataFrame, pd.DataFrame]:
    """つながった 2015 年の区の、かけら（code・key・area）と区の表（code → people・lon・lat）。面は 2020 年のもの。"""
    group_of_face = cut.faces["code"].map(sides.faces.set_index("code")["group"])
    code = group_of_face.map(code_of)
    pieces = pd.DataFrame({"code": code.to_numpy()[cut.face], "key": cut.cells[cut.cell], "area": cut.area})
    pieces = pieces.dropna(subset=["code"]).groupby(["code", "key"], as_index=False)["area"].sum()
    widest = cut.faces.assign(code=code).dropna(subset=["code"]).sort_values("area", ascending=False, kind="stable").drop_duplicates("code")
    people = sides.counts.groupby("group")["people"].sum()
    blocks = widest.set_index("code")[CENTER].assign(people=pd.Series(people[code_of.index].to_numpy(), index=code_of.to_numpy()))
    return pieces, blocks


def leftover_pieces(counts: pd.DataFrame, code_of: pd.Series, carried: pd.DataFrame) -> tuple[pd.DataFrame, pd.DataFrame]:
    """つながらなかった 2015 年の区を、町丁ごとに 1 つの面にする：町丁・字の面から、つながった区の面を引いた残り。"""
    rest = counts[~counts["group"].isin(code_of.index)].groupby("chome").agg(code=("code", "min"), people=("people", "sum"))
    pieces = old_town_pieces(rest.index)
    taken = carried.assign(chome=carried["code"].str[:CHOME_DIGITS]).groupby(["chome", "key"])["area"].sum()
    left = pieces["area"] - taken.reindex(pd.MultiIndex.from_frame(pieces[["chome", "key"]])).fillna(0.0).to_numpy()
    left = left.where((left >= SLIVER_OF_CELL * CELL_LAT_DEG * CELL_LON_DEG) & (left >= SLIVER_OF_PIECE * pieces["area"]), 0.0)
    share = left.groupby(pieces["chome"]).transform("sum") / pieces.groupby("chome")["area"].transform("sum")
    pieces = pieces.assign(area=left.where(share >= EXHAUSTED_SHARE, pieces["area"]), code=pieces["chome"].map(rest["code"]))
    pieces = pieces[pieces["area"] > 0]
    lon, lat = centers(pieces["key"].to_numpy())
    weighted = pd.DataFrame({"lon": lon * pieces["area"], "lat": lat * pieces["area"], "area": pieces["area"]}).groupby(pieces["code"]).sum()
    blocks = weighted[CENTER].div(weighted["area"], axis=0).assign(people=rest.set_index("code")["people"])
    return pieces[["code", "key", "area"]], blocks


def old_faces(cut: CutFaces, sides: Sides) -> tuple[CutFaces, pd.DataFrame]:
    """2015 年の区の面（作り直したもの・人数は国の 2015 年のメッシュに合わせる）と、つなぐための区の表。"""
    code_of = carried_groups(sides)
    carried, carried_blocks = carried_pieces(cut, sides, code_of)
    leftover, leftover_blocks = leftover_pieces(sides.counts, code_of, carried)
    print(f"  2015 年の面：区ごと {len(carried_blocks):,}・{int(carried_blocks['people'].sum()):,} 人／町丁の残り {len(leftover_blocks):,}・{int(leftover_blocks['people'].sum()):,} 人")
    blocks = pd.concat([carried_blocks, leftover_blocks])
    pieces = pd.concat([carried, leftover], ignore_index=True)
    pieces = pieces.assign(face=blocks.index.get_indexer(pieces["code"]))
    faces = blocks.rename_axis("code").reset_index().assign(unit=np.arange(len(blocks)), area=np.bincount(pieces["face"], weights=pieces["area"], minlength=len(blocks)))
    old_cut = fit_people(to_cut_faces(faces, pieces), mesh_people(BACKTEST_YEAR))
    names = with_keys(read_blocks(BACKTEST_YEAR)).set_index("code").loc[blocks.index]
    return old_cut, names.assign(people=blocks["people"]).join(block_points(old_cut.faces)).rename_axis("code").reset_index()


# --- 比べる -------------------------------------------------------------------------


def real_people(stations: sr.Stations, year: int) -> np.ndarray:
    """アプリの駅の値（駅 × 半径）。"""
    columns = sr.column_names(f"pop_{year}")
    return pd.read_csv(sr.STATION_DATASET_CSV, usecols=["grp", *columns]).set_index("grp").loc[list(stations.grps), columns].to_numpy(dtype=float)


def station_errors(stations: sr.Stations, values: StationPeople, truth: np.ndarray, base: np.ndarray) -> pd.DataFrame:
    """駅 × 半径の縦の表（どちらの年も 1,000 人以上）：もとの年・本物・推計・ずれ（%）・印。"""
    prefecture = pd.read_csv(sr.STATION_DATASET_CSV, usecols=["grp", "prefecture"]).set_index("grp")["prefecture"]
    parts = [pd.DataFrame({"grp": stations.grps, "radius": sr.RADIUS_NAMES[radius_m], "base": base[:, at], "truth": truth[:, at],
                           "estimate": values.people[:, at], "pooled": values.pooled[:, at]}) for at, radius_m in enumerate(sr.RADII_M)]
    table = pd.concat(parts, ignore_index=True)
    table = table[(table["base"] >= MIN_PEOPLE) & (table["truth"] >= MIN_PEOPLE)]
    return table.assign(prefecture=table["grp"].map(prefecture), error=(table["estimate"] / table["truth"] - 1) * 100)


def _overlap(real: pd.Series, estimated: pd.Series, smallest: bool) -> int:
    """増減率の上位（下位）50 駅のうち、重なる駅の数。"""
    pick = (lambda rates: rates.nsmallest(TOP)) if smallest else (lambda rates: rates.nlargest(TOP))
    return len(set(pick(real).index) & set(pick(estimated).index))


def score(rows: pd.DataFrame) -> dict[str, float]:
    """1 つの半径の成績。"""
    size, real, estimated = rows["error"].abs(), rows["truth"] / rows["base"] - 1, rows["estimate"] / rows["base"] - 1
    moved = real.abs() >= MOVED_SHARE
    flagged = rows["pooled"]
    return {
        "stations": len(rows), "median": size.median(), "p90": size.quantile(0.9), "p99": size.quantile(0.99), "worst": size.max(),
        "over5": int((size > 5).sum()), "over10": int((size > 10).sum()),
        "direction": float((np.sign(real[moved]) == np.sign(estimated[moved])).mean() * 100) if moved.any() else np.nan,
        "correlation": float(np.corrcoef(real, estimated)[0, 1]) if moved.any() else np.nan,
        "top": _overlap(real, estimated, smallest=False), "bottom": _overlap(real, estimated, smallest=True), "change": real.abs().median() * 100,
        "flagged": int(flagged.sum()), "flagged_median": size[flagged].median(), "unflagged_median": size[~flagged].median(),
        "over10_flagged": int((flagged & (size > 10)).sum()),
    }


def report(name: str, errors: pd.DataFrame) -> pd.DataFrame:
    """半径ごとの成績を出す（計画書 §5.1・§4.6 の表と同じ並び）。"""
    scores = pd.DataFrame({radius: score(rows) for radius, rows in errors.groupby("radius", sort=False)}).T
    print(f"[{name}] 半径（駅）：ずれの中央・9 割・99%・最大｜5% 超・10% 超｜向き・相関｜上位／下位 50｜印の駅・中央（印あり／なし）・10% 超のうち印")
    for radius, row in scores.iterrows():
        print(f"  {radius}（{row['stations']:,.0f}）：{row['median']:.2f}・{row['p90']:.2f}・{row['p99']:.2f}・{row['worst']:.1f}｜{row['over5']:.0f}・{row['over10']:.0f}"
              f"｜{row['direction']:.1f}・{row['correlation']:.3f}｜{row['top']:.0f}／{row['bottom']:.0f}"
              f"｜{row['flagged']:.0f}・{row['flagged_median']:.2f}／{row['unflagged_median']:.2f}・{row['over10_flagged']:.0f}")
    return scores


def limit_problems(name: str, scores: pd.DataFrame) -> list[str]:
    """1km の成績が、決めた線の中にある。"""
    row, limit = scores.loc["1km"], LIMITS[name]
    if row["median"] < limit.median_percent and row["over10"] <= limit.over_10_percent:
        return []
    return [f"{name}：1km のずれの中央 {row['median']:.2f}%（{limit.median_percent}% 未満のはず）・10% を超えた駅 {row['over10']:.0f}（{limit.over_10_percent} 以下のはず）"]


# --- 3 つの答え合わせ -----------------------------------------------------------------------


class Backtest:
    """面と駅を 1 度だけ読み、答え合わせを順に流す。"""

    def __init__(self) -> None:
        self.stations = sr.read_stations()
        self.cut = fit_people(read_cut_faces(), mesh_people(FACE_YEAR))
        self.problems: list[str] = []

    def judge(self, name: str, values: StationPeople, truth_year: int, base_year: int) -> None:
        errors = station_errors(self.stations, values, real_people(self.stations, truth_year), real_people(self.stations, base_year))
        AUDIT_DIR.mkdir(parents=True, exist_ok=True)
        errors.to_csv(AUDIT_DIR / f"backtest_{name}.csv", index=False)
        self.problems += limit_problems(name, report(name, errors))

    def same(self) -> None:
        result = estimate(self.cut, face_blocks(self.cut, FACE_YEAR), with_keys(read_blocks(FACE_YEAR)), read_points(FACE_YEAR, FACE_YEAR), no_renamed_towns())
        self.judge("same", station_people(result.allocation, self.stations, "same"), FACE_YEAR, BACKTEST_YEAR)

    def reverse(self, judged: bool) -> Sides:
        """2020 年の面に 2015 年の人を置く。つないだ表を返す（forward が、2015 年の面を作り直すのに使う）。"""
        result = estimate(self.cut, face_blocks(self.cut, FACE_YEAR), with_keys(read_blocks(BACKTEST_YEAR)), old_town_points(), no_renamed_towns())
        if judged:
            self.judge("reverse", station_people(result.allocation, self.stations, "reverse"), BACKTEST_YEAR, FACE_YEAR)
        return result.sides

    def forward(self, reverse_sides: Sides) -> None:
        cut, faces = old_faces(self.cut, reverse_sides)
        result = estimate(cut, faces, with_keys(read_blocks(FACE_YEAR)), read_points(BACKTEST_YEAR, FACE_YEAR), no_renamed_towns())
        self.judge("forward", station_people(result.allocation, self.stations, "forward"), FACE_YEAR, BACKTEST_YEAR)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--only", choices=tuple(LIMITS), help="この答え合わせだけ")
    args = parser.parse_args()
    started = time.time()
    backtest = Backtest()
    if args.only in (None, "same"):
        backtest.same()
    if args.only != "same":
        sides = backtest.reverse(judged=args.only in (None, "reverse"))
        if args.only != "reverse":
            backtest.forward(sides)
    if backtest.problems:
        print("\n".join(["決めた線を超えた:", *backtest.problems]))
        return 1
    print(f"OK（{time.time() - started:.0f} 秒）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

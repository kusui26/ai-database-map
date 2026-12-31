"""全国の地図（`/bus`）の四角と、まちの名前の置き場所を、画面が読む JSON に書き出す（2026-12-31・PR-3）。

`build_transit.py` の出力（`cells.parquet`）のセルを、一辺 10km・5km・2.5km ほどの四角にまとめ、「住む人のうち、バスが 1 路線だけの場所に住む人」の
割合を出す。引いた地図で 250m のセルをそのまま描くと、細かすぎて消えるため。DB には入れない（全国で 1 つの絵で、API の値ではない）。

- 四角は緯度経度の格子（250m のセル 40・20・10 個ずつ）。割合は % の切り捨て（色の境目の 10・30・60% を、四捨五入でまたがない）。
  0 より大きく 1 に届かない割合は 0.5 と書く（切り捨てて 0 にすると、いるのに「0%」になる。画面は「1% 未満」と言う）
- 四角には、住む人のいちばん多いまちのコードを付ける（地図で指すと名前が出て、押すとそのまちが開く）
- まちの名前は、人のいちばん多い 2.5km の四角の、住む人の重心に置く。重なる名前は、人口の多いまちから出す（千人の単位の人口を添える）
- 列車の来ない駅（廃止・長い運休）も書き出す（まちの地図に、いまの駅のように描かないため）

    python3 pipeline/transit_squares.py                  # data/derived/transit/ → public/transit/（数秒）
    python3 pipeline/transit_squares.py --check          # 書き出さず、いまの public/transit/ が集計と合っているかを見る（違えば exit 1）
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from area_common import AREA_UNITS_CSV  # noqa: E402
from mesh_grid import CELLS_PER_DEG_LAT, CELLS_PER_DEG_LON, PRIMARY_LON_ORIGIN_DEG  # noqa: E402
from transit_cells import with_people  # noqa: E402
from transit_rules import BASE_YEAR, OUT_DIR, people_column  # noqa: E402

PUBLIC_DIR = Path(__file__).resolve().parents[1] / "public" / "transit"
#: 四角の一辺（250m のセルの数）→ ファイルの名前。
SQUARES: dict[int, str] = {40: "squares-10km.json", 20: "squares-5km.json", 10: "squares-2500m.json"}
PLACES = "places.json"
#: まちの名前を置く所を決める四角の一辺と、経度緯度の小数の桁（約 10m）。
LABEL_SIDE, DECIMALS = 10, 4
#: 浮動小数点の誤差で、ちょうど 30% が 29% にならないための足し。
FLOOR_SLACK = 1e-9
#: 0 より大きく 1 に届かない割合（%）の書き方。
UNDER_ONE_PERCENT = 0.5
#: 人の和の、許す差（0.5 人）。
PEOPLE_TOLERANCE = 0.5
PEOPLE = "people"

Json = dict[str, object]


def inhabited(folder: Path) -> pd.DataFrame:
    """人の住むセル：行・列・まち・人・1 路線だけの場所の人。"""
    cells = pd.read_parquet(folder / "cells.parquet", columns=["row", "col", "town", "kind"])
    counted = with_people(cells.astype({"row": int, "col": int}), people_column(BASE_YEAR)).rename(columns={people_column(BASE_YEAR): PEOPLE})
    if counted[PEOPLE].isna().any():
        raise SystemExit("人の分からないセルがある（人口メッシュと cells.parquet の版が違う）")
    return counted.assign(one=counted[PEOPLE].where(counted["kind"] == "one", 0.0))


def fullest_town(cells: pd.DataFrame, keys: list[str]) -> pd.Series:
    """四角ごとの、住む人のいちばん多いまち（同じなら、コードの小さいほう）。"""
    by_town = cells.groupby([*keys, "town"], as_index=False)[PEOPLE].sum().sort_values([PEOPLE, "town"], ascending=[False, True])
    return by_town.drop_duplicates(keys).set_index(keys)["town"]


def percents(one: pd.Series, people: pd.Series) -> pd.Series:
    """割合（%・切り捨て。0 より大きく 1 に届かないものは `UNDER_ONE_PERCENT`）。"""
    floored = np.floor(100 * one / people + FLOOR_SLACK)
    return floored.mask((one > 0) & (floored == 0), UNDER_ONE_PERCENT)


def squares(cells: pd.DataFrame, side: int) -> pd.DataFrame:
    """一辺 `side` セルの四角：行・列・まち・人・1 路線だけの場所の人・その割合（`percents`）。"""
    keys = ["y", "x"]
    placed = cells.assign(y=cells["row"] // side, x=cells["col"] // side)
    table = placed.groupby(keys)[[PEOPLE, "one"]].sum()
    return table.assign(town=fullest_town(placed, keys), percent=percents(table["one"], table[PEOPLE])).reset_index()


def short_numbers(values: np.ndarray) -> list[int | float]:
    """整数は小数点を付けずに書く（「65.0」と書くと、ファイルが大きくなる）。"""
    return [int(value) if float(value).is_integer() else float(value) for value in values]


def squares_json(table: pd.DataFrame, side: int, taken_on: str) -> Json:
    """まちごとに [行, 列, 割合, 行, 列, 割合, …] を並べる（コードを四角の数だけ繰り返さない）。"""
    grouped = {str(town): short_numbers(rows[["y", "x", "percent"]].to_numpy().ravel()) for town, rows in table.groupby("town", sort=True)}
    return {"takenOn": taken_on, "cellsPerSide": side, "municipalities": grouped}


def label_points(cells: pd.DataFrame) -> pd.DataFrame:
    """まちごとの、名前を置く所（経度・緯度）と人口（千人）。"""
    keys = ["town", "y", "x"]
    placed = cells.assign(y=cells["row"] // LABEL_SIDE, x=cells["col"] // LABEL_SIDE, wy=(cells["row"] + 0.5) * cells[PEOPLE], wx=(cells["col"] + 0.5) * cells[PEOPLE])
    summed = placed.groupby(keys, as_index=False)[[PEOPLE, "wy", "wx"]].sum().sort_values([PEOPLE, "y", "x"], ascending=[False, True, True]).drop_duplicates("town")
    return pd.DataFrame({
        "lon": (summed["wx"] / summed[PEOPLE] / CELLS_PER_DEG_LON + PRIMARY_LON_ORIGIN_DEG).round(DECIMALS).to_numpy(),
        "lat": (summed["wy"] / summed[PEOPLE] / CELLS_PER_DEG_LAT).round(DECIMALS).to_numpy(),
        "thousand": (cells.groupby("town")[PEOPLE].sum().reindex(summed["town"]) / 1000).round().astype(int).to_numpy(),
    }, index=summed["town"].to_numpy())


def places_json(cells: pd.DataFrame, folder: Path, taken_on: str) -> Json:
    """まちの名前と置き場所（[都道府県, 名前, 経度, 緯度, 人口（千人）]）と、列車の来ない駅。"""
    units = pd.read_csv(AREA_UNITS_CSV, dtype=str)
    names = units[units["kind"].isin(["municipality", "ward"])].set_index("code")
    points = label_points(cells).sort_index()
    unnamed = sorted(set(points.index) - set(names.index))
    if unnamed:
        raise SystemExit(f"名前の分からないまちがある: {unnamed[:5]}")
    closed = pd.read_csv(folder / "closed_stations.csv", dtype=str)["grp"].sort_values()
    return {
        "takenOn": taken_on,
        "municipalities": {row.Index: [names.at[row.Index, "prefecture"], names.at[row.Index, "name"], row.lon, row.lat, row.thousand] for row in points.itertuples()},
        "closedStations": closed.tolist(),
    }


def problems_of(cells: pd.DataFrame, tables: dict[int, pd.DataFrame], national: dict[str, float], towns: set[str]) -> list[str]:
    """四角の人の和が全国の値と合い、どのまちも、いちばん細かい四角のどれかに名前が付いているか。"""
    problems = [
        f"{side} セルの四角：{name} の和 {table[column].sum():.1f} ≠ 全国 {want}"
        for side, table in tables.items()
        for name, column, want in (("人", PEOPLE, national["people"]), ("1 路線だけの人", "one", national["one"]))
        if abs(table[column].sum() - want) > PEOPLE_TOLERANCE
    ]
    if set(cells["town"]) != towns:
        problems.append(f"セルのまち {cells['town'].nunique()} と、まちの表 {len(towns)} が違う")
    return problems


def outputs(folder: Path) -> dict[str, str]:
    """ファイルの名前 → 中身（文字列）。"""
    summary = json.loads((folder / "meta.json").read_text(encoding="utf-8"))
    taken_on = datetime.strptime(str(summary["snapshot"]), "%Y%m%d").date().isoformat()
    cells = inhabited(folder)
    tables = {side: squares(cells, side) for side in SQUARES}
    national = {"people": float(summary["national"]["people"]), "one": float(summary["national"]["byKind"]["one"])}
    problems = problems_of(cells, tables, national, set(pd.read_csv(folder / "towns.csv", dtype={"town": str})["town"]))
    if problems:
        raise SystemExit("\n".join(problems))
    documents = {SQUARES[side]: squares_json(table, side, taken_on) for side, table in tables.items()} | {PLACES: places_json(cells, folder, taken_on)}
    return {name: json.dumps(document, ensure_ascii=False, separators=(",", ":")) + "\n" for name, document in documents.items()}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", type=Path, default=OUT_DIR)
    parser.add_argument("--check", action="store_true", help="書き出さず、いまのファイルが集計と合っているかを見る")
    args = parser.parse_args()
    files = outputs(args.out)
    if args.check:
        stale = [name for name, text in files.items() if not (PUBLIC_DIR / name).exists() or (PUBLIC_DIR / name).read_text(encoding="utf-8") != text]
        print("合っている" if not stale else f"集計と違う（作り直す）: {', '.join(stale)}")
        return 1 if stale else 0
    PUBLIC_DIR.mkdir(parents=True, exist_ok=True)
    for name, text in files.items():
        (PUBLIC_DIR / name).write_text(text, encoding="utf-8")
        print(f"  {name}：{len(text.encode()) / 1000:,.0f} KB")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

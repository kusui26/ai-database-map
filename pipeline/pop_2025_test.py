"""区（基本単位区）から 2025 年の人口を作る部品を、作り例で確かめる（2026-12-23・261222 PR-1）。通信も本物のデータも使わない（数秒）。

  1. 町名のそろえ方と比べ方（`block_names.py`）
  2. 人口の表の読み方（`block_tables.py`）：年で違う列の位置・合計の行・秘匿や番号の形が崩れたら止める。取得
     （`fetch_census_blocks.py`）：崩れたものは保存しない
  3. セルの番号（`block_cells.py`）・面を切る・かけらの人数（`block_faces.py`）
  4. つなぎ方（`block_match.py`・`block_places.py`・`block_nearby.py`）：どの例も、全国の計算で実際に出た形を小さくしたもの
     — 区が 1 つ消えただけの丁目・区の分割と統合・番号の付け直し・町の番号の詰め直し・町名の段の変化・番号の使い回し・丁目の中の
     振り直し・新しい丁目・今ある町の中の新しい区・建て替えの隣の新しい住宅・人のいなかった町・場所のわからない町・旧町名の表
  5. 配り方（`block_allocate.py`）：増えた分・人のいなかった面・面の無い町・1 人も消えない
  6. 駅の値・参考値の印（`block_estimate.py`）と、作るときの検査（`build_pop_2025.py`）
  7. 答え合わせの成績（`backtest_pop_2025.py`）・後ろだけの入れ替えの「どこから」（`load_station_tail.py`）

    python3 pipeline/pop_2025_test.py
"""

from __future__ import annotations

import sys
import tempfile
import zipfile
from collections.abc import Callable
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pandas as pd
import shapely

sys.path.insert(0, str(Path(__file__).resolve().parent))
import backtest_pop_2025 as backtest  # noqa: E402
import block_cells as cells  # noqa: E402
import block_names as names  # noqa: E402
import block_places as places  # noqa: E402
import build_pop_2025 as build  # noqa: E402
import fetch_census_blocks as fetch  # noqa: E402
import load_station_tail as tail  # noqa: E402
import station_radii as sr  # noqa: E402
import station_values_swap as values_swap  # noqa: E402
from block_allocate import Allocation, AllocationError, allocate  # noqa: E402
from block_cells import M_PER_DEG_LAT, M_PER_DEG_LON  # noqa: E402
from block_estimate import StationPeople, estimate, station_people  # noqa: E402
from block_faces import CutFaces, block_points, cut_by_cells, fit_people, to_cut_faces  # noqa: E402
from block_match import (  # noqa: E402
    STAGE_BLOCK,
    STAGE_LEFTOVER,
    STAGE_RECONCILED,
    STAGE_TOWN,
    Sides,
    link_within_towns,
)
from block_nearby import INTO_CHOME, INTO_NAME, STAGE_INTO_TOWN, STAGE_NEARBY, STAGE_SPOT, STAGE_UNKNOWN, link_nearby  # noqa: E402
from block_places import BY_STREET, Points, no_points  # noqa: E402
from block_renamed import STAGE_TABLE, RenamedTownsError, link_by_table, no_renamed_towns  # noqa: E402
from block_rules import BLOCK_TABLES  # noqa: E402
from block_tables import BlockTableError, read_block_csv, with_keys  # noqa: E402
from mesh_grid import CELLS_PER_DEG_LAT, CELLS_PER_DEG_LON, mesh_code_of_cell  # noqa: E402
from station_values_swap import LoadError  # noqa: E402

#: 作り例を置く所（東京駅の近く）。
BASE_LON, BASE_LAT = 139.7625, 35.66875
AREA = "13102"
#: 点が 1 つも無い、位置参照情報。
NO_POINTS = Points(no_points(), no_points())


class Checks:
    def __init__(self) -> None:
        self.failed = 0
        self.total = 0

    def add(self, ok: bool, name: str, detail: str = "") -> None:
        self.total += 1
        self.failed += 0 if ok else 1
        print(f"{'PASS' if ok else 'FAIL'}  {name}{'  ' + detail if detail else ''}")


def raises(call: Callable[[], object], kind: type[BaseException]) -> str:
    """落ちたら文を、落ちなければ空を返す。"""
    try:
        call()
    except kind as error:
        return str(error) or kind.__name__
    return ""


# --- 作り例の区 -------------------------------------------------------------------------


def at(x_m: float, y_m: float) -> tuple[float, float]:
    """作り例の原点からの距離（m）→ 経度・緯度。"""
    return BASE_LON + x_m / (np.cos(np.radians(BASE_LAT)) * M_PER_DEG_LON), BASE_LAT + y_m / M_PER_DEG_LAT


def block(number: str, people: int, town: str, chome: str = "", x_m: float = 0.0, y_m: float = 0.0, hectares: float = 1.0) -> dict[str, object]:
    """区 1 つ。`number` は「町字など 6 桁＋区 3 桁」。場所は面の年の表だけで使う。"""
    lon, lat = at(x_m, y_m)
    return {"code": AREA + number, "people": people, "town_ja": town, "chome_ja": chome, "lon": lon, "lat": lat, "hectares": hectares}


def link(faces: list[dict[str, object]], counts: list[dict[str, object]], points: Points = NO_POINTS,
         renamed: pd.DataFrame | None = None) -> tuple[Sides, pd.DataFrame]:
    """2 つの年の区をつなぐ（段 0〜5。`renamed` は人が調べた新しい町の表）。"""
    sides = Sides(with_keys(pd.DataFrame(faces)), with_keys(pd.DataFrame(counts)).drop(columns=["lon", "lat", "hectares"]))
    link_within_towns(sides)
    link_by_table(sides, no_renamed_towns() if renamed is None else renamed)
    return sides, link_nearby(sides, points)


def groups(sides: Sides) -> dict[str, tuple[list[str], list[str]]]:
    """まとまり → 面の年の区と、値の年の区（番号の 9 桁）。"""
    found: dict[str, tuple[list[str], list[str]]] = {}
    for side_at, side in enumerate(sides):
        for code, group in zip(side["code"], side["group"], strict=True):
            if isinstance(group, str):
                found.setdefault(group, ([], []))[side_at].append(code.removeprefix(AREA))
    return found


def partners(sides: Sides, number: str) -> list[str]:
    """値の年の区 `number` の人を置く、面の年の区。"""
    group = sides.counts.set_index("code")["group"][AREA + number]
    return groups(sides)[group][0]


def groups_of(sides: Sides, number: str) -> str:
    """値の年の区 `number` のまとまりの名前。"""
    return str(sides.counts.set_index("code")["group"][AREA + number])


def stage(sides: Sides, number: str) -> str:
    return str(sides.counts.set_index("code")["stage"][AREA + number])


# --- 1. 町名 ---------------------------------------------------------------------------


def town_names(checks: Checks) -> None:
    same = [("１丁目", "一丁目"), ("12丁目", "十二丁目"), ("一五区", "十五区"), ("宮ヶ丘", "宮ケ丘"), ("大字立木", "立木"), ("字御茶屋", "御茶屋"),
            ("霞ノ目", "霞の目"), ("中嶋", "中島"), ("二七地割", "二十七地割"), ("青葉台 二丁目", "青葉台二丁目")]
    checks.add(all(names.normalize(a) == names.normalize(b) for a, b in same), "書き方の違いをそろえる（丁目の数・位ごとの漢数字・ケとヶ・大字と字・旧字・空白）",
               str([(a, names.normalize(a), names.normalize(b)) for a, b in same if names.normalize(a) != names.normalize(b)]))
    checks.add(names.normalize("-") == "" and names.normalize("") == "", "「-」（町名なし）は空")
    checks.add(names.normalize("上狛北部") != names.normalize("上狛"), "町の名前そのものは変えない")
    checks.add([names.kanji_number(n) for n in (1, 10, 15, 20, 99, 100)] == ["一", "十", "十五", "二十", "九十九", "100"], "漢数字：1〜99 は位つき・100 からは算用数字のまま")
    checks.add(names.without_chome("城西一丁目") == "城西" and names.without_chome("一番町") == "一番町", "末尾の丁目だけを外す")
    checks.add(names.without_cho("沢野南町三丁目") == "沢野南三丁目" and names.without_cho("本町") == "本町", "丁目の前の「町」だけを外す")
    checks.add(names.finest_part("上狛", "上狛乾町") == "乾町" and names.finest_part("知手浜", "知手浜") == "知手浜", "いちばん細かい名前：字があれば字、無ければ町名")
    checks.add(names.shared_length("南日和田一丁目", "日和田町") == 3, "続いて重なる文字の数")


# --- 2. 人口の表 -------------------------------------------------------------------------


HEADER_2015 = '"市区町村コード","基本単位区番号","調査区番号","都道府県名","市区町村名","大字・町名","字・丁目名","人口集中地区符号","総数（男女別）","男","女","世帯数"'
HEADER_2025 = ('"市区町村コード","基本単位区番号","調査区番号","都道府県名","政令市・郡・振興局名","市区町村名","大字・町名","字・丁目名","人口集中地区符号",'
               '"総数","男","女","-"')


def table_csv(header: str, rows: list[str]) -> bytes:
    lines = ["国勢調査　小地域集計", "第1表　男女別人口及び世帯数", ",".join([""] * 12), header, *rows]
    return "\n".join(f"{number},{line}" for number, line in enumerate(lines, start=1)).encode("cp932")


def population_tables(checks: Checks) -> None:
    old = read_block_csv(table_csv(HEADER_2015, [
        '"13102","","","東京都","中央区","","","",30,15,15,12', '"13102","001001010","  1.1","東京都","中央区","晴海","１丁目","01",10,5,5,4',
        '"13102","001001010","  1.2","東京都","中央区","晴海","１丁目","01",20,10,10,8', '"13102","001001020","  1.3","東京都","中央区","晴海","１丁目","01",-,-,-,-',
    ]), BLOCK_TABLES[2015], "2015")
    checks.add(old[["code", "people"]].to_numpy().tolist() == [["13102001001010", 30], ["13102001001020", 0]],
               "2015 年の形：調査区ごとの行を区で足す・「-」は 0 人・合計の行は入れない", str(old.to_numpy().tolist()))
    row = '"13102","001001010","  1.1","東京都","-","中央区","晴海","一丁目","01",{},{},{},4'
    total = '"13102","-","-","東京都","-","中央区","-","-","",{},5,5,4'
    new = read_block_csv(table_csv(HEADER_2025, [total.format(10), row.format(10, 5, 5)]), BLOCK_TABLES[2025], "2025")
    checks.add(new.iloc[0].tolist() == ["13102001001010", 10, "晴海", "一丁目"], "2025 年の形：列が 1 つ増えても、見出しの名前で読む", str(new.to_numpy().tolist()))
    checks.add("合計" in raises(lambda: read_block_csv(table_csv(HEADER_2025, [total.format(11), row.format(10, 5, 5)]), BLOCK_TABLES[2025], "x"), BlockTableError),
               "区の和が市区町村の合計と 1 人でも違えば止める")
    checks.add("数でない" in raises(lambda: read_block_csv(table_csv(HEADER_2025, [total.format(10), row.format("X", 5, 5)]), BLOCK_TABLES[2025], "x"), BlockTableError),
               "秘匿の X があれば止める（黙って 0 にしない）")
    checks.add("9 桁" in raises(lambda: read_block_csv(table_csv(HEADER_2025, [total.format(10), row.replace("001001010", "00100101").format(10, 5, 5)]),
                                                      BLOCK_TABLES[2025], "x"), BlockTableError), "区の番号の形が違えば止める")
    checks.add("見出し" in raises(lambda: read_block_csv(table_csv(HEADER_2015, []), BLOCK_TABLES[2025], "x"), BlockTableError), "見出しが違う年の表なら止める")
    whole = table_csv(HEADER_2025, [total.format(10), row.format(10, 5, 5)])
    cut_short = raises(lambda: read_block_csv(whole[: whole.rindex("一丁目".encode("cp932")) + 2], BLOCK_TABLES[2025], "x"), BlockTableError)
    other_page = raises(lambda: read_block_csv("<html>工事中です</html>".encode(), BLOCK_TABLES[2025], "x"), BlockTableError)
    checks.add("読めない" in cut_short and other_page != "", "途中で切れた CSV・別の画面が返ったときも、理由を言って止める", f"{cut_short}・{other_page}")
    keyed = with_keys(pd.DataFrame([{**block("001001011", 1, "晴海", "１丁目"), "code": code} for code in ("13102001001011", "22139001001011", "22101001001011")]))
    checks.add(keyed["area"].tolist() == ["13102", "22130", "22101"], "つなぐ範囲：浜松市の区は市全体・ほかは市区町村", str(keyed["area"].tolist()))
    checks.add(keyed.loc[0, ["chome", "block", "head", "town", "name"]].tolist() == ["13102001001", "011", "01", "晴海", "晴海一丁目"], "番号の切れ目と、そろえた名前")


def downloads(checks: Checks) -> None:
    """取得（通信はしない）：崩れたものは保存せず、理由を返す。"""
    def refuse(_: bytes) -> None:
        raise fetch.FetchError("人口が表と違う")
    empty_zip = BytesIO()
    with zipfile.ZipFile(empty_zip, "w") as archive:
        archive.writestr("読んでください.txt", "面は無い")
    broken = {"別の画面": b"<html>", "途中で切れた zip": empty_zip.getvalue()[:-8], "面の無い zip": empty_zip.getvalue()}
    said = {name: raises(lambda payload=payload: fetch.boundary_people(payload, ("K_AREA",)), fetch.FetchError) for name, payload in broken.items()}
    checks.add(all(said.values()), "境界：zip でないもの・途中で切れたもの・面の無いものは、理由を言って断る", str(said))
    real, table = fetch.boundary_people, pd.Series({"13102001001010": 10, "13102001001020": 0})
    drawn = {"合う": [("001001010", 6), ("001001010", 4), ("001001020", 0), ("000000000", 0)], "1 人違う": [("001001010", 9), ("001001020", 0)], "区が 1 つ無い": [("001001010", 10)], "表に無い区に人": [("001001010", 10), ("001001020", 0), ("009001010", 3)]}
    said = {}
    for name, rows in drawn.items():
        fetch.boundary_people = lambda _, columns, rows=rows: pd.DataFrame(rows, columns=[*columns, "people"])
        said[name] = raises(lambda: fetch.faces_check("13102", table)(b""), fetch.FetchError)
    fetch.boundary_people = real
    checks.add([bool(text) for text in said.values()] == [False, True, True, True], "境界：区が全部あり、区ごとの人口が表と同じときだけ通す（0 人の区が無いだけでも断る）", str(said))
    with tempfile.TemporaryDirectory() as folder:
        fetch.RAW_DIR, fetch.REQUEST_INTERVAL_S, fetch.download = Path(folder), 0.0, lambda _: b"new"
        bad, good = (fetch.Item(Path(folder) / name, "", {}, check) for name, check in (("bad.csv", refuse), ("good.csv", lambda _: None)))
        checks.add("違う" in (fetch.fetch_one(bad, recheck=False) or "") and not bad.path.exists(), "取ったものの中身が違えば、保存しない")
        checks.add(fetch.fetch_one(good, recheck=False) is None and good.path.read_bytes() == b"new" and [path.name for path in Path(folder).iterdir()] == ["good.csv"], "合っていれば保存する（途中のファイルは残さない）")
        good.path.write_bytes(b"old")
        checks.add(fetch.fetch_one(good, recheck=False) is None and good.path.read_bytes() == b"old", "取得済みのものは取り直さない")


# --- 3. セル・面・かけら ---------------------------------------------------------------------


def cell_numbers(checks: Checks) -> None:
    rng = np.random.default_rng(3)
    rows, cols = rng.integers(0, 320, 500), rng.integers(0, 320, 500)
    codes = pd.Series([mesh_code_of_cell("5339", int(row), int(col)) for row, col in zip(rows, cols, strict=True)])
    keys = cells.keys_of_codes(codes)
    checks.add(np.array_equal(keys, cells.keys_of(53 * 320 + rows, 39 * 320 + cols)), "メッシュコード → 鍵（mesh_grid.py と同じ割り方・500 個）")
    checks.add(cells.codes_of_keys(keys).tolist() == codes.tolist(), "鍵 → メッシュコード（往復して同じ）")
    lon, lat = cells.centers(keys[:1])
    checks.add(int(lat[0] * CELLS_PER_DEG_LAT) == 53 * 320 + rows[0] and int((lon[0] - 100) * CELLS_PER_DEG_LON) == 39 * 320 + cols[0], "セルの中心は、そのセルの中にある")
    around = cells.with_neighbors(np.array([cells.keys_of(np.array([10]), np.array([20]))[0]]))
    checks.add(len(around) == 9 and around.min() == 9 * cells.KEY_STRIDE + 19 and around.max() == 11 * cells.KEY_STRIDE + 21, "セルと、周り 8 つのセル")


def cell_box(row: float, col: float, rows: float = 1.0, cols: float = 1.0) -> shapely.Geometry:
    """格子の単位で書いた四角（1 × 1 がセル 1 つ）。作り例の原点のセルから数える。"""
    south, west = np.floor(BASE_LAT * CELLS_PER_DEG_LAT) + row, np.floor((BASE_LON - 100) * CELLS_PER_DEG_LON) + col
    return shapely.box(100 + west / CELLS_PER_DEG_LON, south / CELLS_PER_DEG_LAT, 100 + (west + cols) / CELLS_PER_DEG_LON, (south + rows) / CELLS_PER_DEG_LAT)


def cell_key(row: int, col: int) -> int:
    return int(cells.keys_of(np.floor(BASE_LAT * CELLS_PER_DEG_LAT) + row, np.floor((BASE_LON - 100) * CELLS_PER_DEG_LON) + col))


def cut_of(faces: list[tuple[str, int, shapely.Geometry]]) -> CutFaces:
    """面（番号 9 桁・人数・形）→ セルで切った面（人数を持つ単位は面ごと）。"""
    shapes = np.array([shape for _, _, shape in faces], dtype=object)
    centroid = shapely.centroid(shapes)
    table = pd.DataFrame({"code": [AREA + number for number, _, _ in faces], "unit": np.arange(len(faces)), "people": [people for _, people, _ in faces],
                          "lon": shapely.get_x(centroid), "lat": shapely.get_y(centroid), "area": shapely.area(shapes)})
    return to_cut_faces(table, cut_by_cells(shapes))


def people_in(cut: CutFaces, values: np.ndarray) -> dict[int, float]:
    """セルの鍵 → 人数（小数 3 桁）。"""
    return {int(key): round(float(value), 3) for key, value in zip(cut.cells, values, strict=True)}


def faces_and_pieces(checks: Checks) -> None:
    pieces = cut_by_cells(np.array([cell_box(0.25, 0.5, 0.5, 1.0), cell_box(3.1, 3.1, 0.2, 0.2)], dtype=object))
    whole = shapely.area(cell_box(0, 0))
    checks.add(sorted(pieces["key"]) == [cell_key(0, 0), cell_key(0, 1), cell_key(3, 3)] and np.allclose(sorted(pieces["area"] / whole), [0.04, 0.25, 0.25]),
               "面をセルで切る：2 つのセルにまたがる面は 2 つのかけら・収まる面は 1 つ", str((pieces["area"] / whole).round(3).tolist()))
    cut = cut_of([("001001010", 100, cell_box(0.25, 0.5, 0.5, 1.0)), ("001001020", 40, cell_box(0.1, 0.1, 0.1, 0.1))])
    fitted = fit_people(cut, pd.Series({cell_key(0, 0): 70.0, cell_key(0, 1): 70.0}))
    checks.add(np.allclose(np.bincount(fitted.face, weights=fitted.people), [100, 40]), "かけらの和 ＝ 区の人数")
    checks.add(people_in(fitted, np.bincount(fitted.cell, weights=fitted.people)) == {cell_key(0, 0): 70.0, cell_key(0, 1): 70.0},
               "セルの和 ＝ メッシュの人数（面積なら 50：50 の区が、30：70 に分かれる）", str(fitted.people.round(2).tolist()))
    empty = fit_people(cut, pd.Series({cell_key(0, 0): 140.0}))
    checks.add(np.allclose(empty.people[cut.cell == 1], 0.0), "メッシュに人のいないセルには置かない")


# --- 4. つなぎ方 -------------------------------------------------------------------------


def block_places_of_faces(checks: Checks) -> None:
    """区の点と広さ：面がいくつかに分かれた区は、いちばん広い面の中心と、広さの和。"""
    cut = cut_of([("001001010", 10, cell_box(0, 0, 0.5, 0.5)), ("001001020", 10, cell_box(2, 2)), ("001001030", 0, cell_box(4, 4))])
    cut.faces.loc[1, "code"] = cut.faces.loc[0, "code"]
    table = block_points(cut.faces)
    whole_ha = (table["hectares"].iloc[-1], table["hectares"].loc[AREA + "001001010"])
    checks.add(len(table) == 2 and table.loc[AREA + "001001010", "lon"] == cut.faces.loc[1, "lon"] and 6.0 < whole_ha[0] < 7.0 and abs(whole_ha[1] / whole_ha[0] - 1.25) < 0.001,
               "区の点はいちばん広い面・広さは全部の面の和（250m のセルは約 6.5ha）", str([round(value, 2) for value in whole_ha]))


def numbers_first(checks: Checks) -> None:
    sides, _ = link(
        [block("001005010", 1800, "晴海", "五丁目"), block("001005020", 0, "晴海", "五丁目", 300), block("001005030", 0, "晴海", "五丁目", 500), block("001005040", 0, "晴海", "五丁目", 700)],
        [block("001005010", 1790, "晴海", "五丁目"), block("001005020", 4000, "晴海", "五丁目"), block("001005030", 4200, "晴海", "五丁目")])
    checks.add([partners(sides, n) for n in ("001005010", "001005020", "001005030")] == [["001005010"], ["001005020"], ["001005030"]],
               "区が 1 つ消えただけの丁目：残りの区は区ごとのまま（晴海五丁目。丁目でまとめない）")
    checks.add(sides.faces["group"].isna().tolist() == [False, False, False, True], "人のいない消えた区には、だれも来ない")
    sides, _ = link(
        [block("001001010", 100, "南", "一丁目"), block("001001020", 90, "南", "一丁目", 100), block("001001030", 80, "南", "一丁目", 900)],
        [block("001001010", 195, "南", "一丁目"), block("001001030", 82, "南", "一丁目")])
    checks.add(sorted(partners(sides, "001001010")) == ["001001010", "001001020"] and stage(sides, "001001010") == STAGE_RECONCILED,
               "区の統合：消えた区の人が、隣の区の増えた人に合えば、その区とまとめる", stage(sides, "001001010"))
    sides, _ = link(
        [block("001001010", 100, "南", "一丁目"), block("001001020", 90, "南", "一丁目", 900)], [block("001001010", 195, "南", "一丁目")])
    checks.add(partners(sides, "001001010") == ["001001010"], "300m より遠い消えた区は、人数が合っても統合とみない")
    sides, _ = link(
        [block("001001010", 200, "南", "一丁目"), block("001001030", 80, "南", "一丁目", 200)],
        [block("001001010", 95, "南", "一丁目"), block("001001020", 108, "南", "一丁目"), block("001001030", 82, "南", "一丁目")])
    checks.add(partners(sides, "001001020") == ["001001010"] and partners(sides, "001001030") == ["001001030"], "区の分割：新しい番号の人が、減った区の人に合えば、その区へ")
    sides, _ = link(
        [block("001001011", 50, "南", "一丁目"), block("001001012", 60, "南", "一丁目", 60), block("001001020", 80, "南", "一丁目", 200)],
        [block("001001010", 112, "南", "一丁目"), block("001001020", 82, "南", "一丁目")])
    checks.add(sorted(partners(sides, "001001010")) == ["001001011", "001001012"] and stage(sides, "001001010") == STAGE_BLOCK, "分割番号の組が変わった区は、頭 2 桁でつなぐ")
    sides, _ = link(
        [block("001001010", 100, "南", "一丁目"), block("001001020", 500, "南", "一丁目", 100)],
        [block("001001010", 102, "南", "一丁目"), block("001001030", 450, "南", "一丁目")])
    checks.add(partners(sides, "001001030") == ["001001020"] and stage(sides, "001001030") == STAGE_LEFTOVER, "丁目の中で、消えた区と新しい番号の区の人が釣り合えば合わせる")


def doubted_numbers(checks: Checks) -> None:
    people = [120, 40, 200, 75, 160]
    faces = [block(f"001001{n}0", p, "谷塚", "一丁目", 60 * n) for n, p in zip(range(10, 15), people, strict=True)]
    shifted = [block(f"001001{n}0", p, "谷塚", "一丁目") for n, p in zip(range(10, 16), [15, *people], strict=True)]
    sides, _ = link(faces, shifted)
    checks.add(stage(sides, "001001110") == STAGE_TOWN and len(partners(sides, "001001110")) == 5, "丁目の中の振り直し（番号が 1 つずれた）：丁目で 1 つにまとめる（草加市）")
    grown = [block(f"001001{n}0", p, "谷塚", "一丁目") for n, p in zip(range(10, 16), [400, 300, 600, 300, 500, 200], strict=True)]
    sides, _ = link(faces, grown)
    checks.add(all(partners(sides, f"001001{n}0") == [f"001001{n}0"] for n in range(10, 15)), "人が増えただけの丁目は、振り直しとみない（新しい住宅の人を散らさない）")
    wide = [{**row, "lon": row["lon"] + 0.01 * n} for n, row in enumerate(faces)]
    sides, _ = link(wide, shifted)
    checks.add(stage(sides, "001001110") == STAGE_BLOCK, "広い大字では、振り直しとみてまとめない（人が何 km も動く）")
    sides, _ = link(
        [block("024001010", 300, "北平尾", "", 0), block("025001010", 80, "北河原", "", 2500), block("026001010", 150, "観音寺", "", 5000)],
        [block("024001010", 82, "北河原"), block("025001010", 148, "観音寺"), block("026001010", 305, "北平尾")])
    checks.add([partners(sides, n) for n in ("024001010", "025001010", "026001010")] == [["025001010"], ["026001010"], ["024001010"]],
               "町の番号の詰め直し：番号でなく、町名と人数でつなぐ（木津川市）")
    sides, _ = link(
        [block("030001010", 300, "上西郷", "", 0), block("030001020", 200, "上西郷", "", 100)],
        [block("030001010", 40, "長谷"), block("030001020", 900, "長谷"), block("090001010", 310, "上西郷"), block("090001020", 190, "上西郷")])
    checks.add(sorted(partners(sides, "090001010")) == ["030001010", "030001020"] and stage(sides, "030001010") == STAGE_UNKNOWN,
               "番号の使い回し：前の町は町名でつなぎ、同じ番号の別の町とはつながない（掛川市）")
    sides, _ = link([block("030001010", 300, "上狛北部", "", 0)], [block("030001010", 290, "上狛")])
    checks.add(partners(sides, "030001010") == ["030001010"] and stage(sides, "030001010") == STAGE_BLOCK, "町名が少し違うだけ（片方がもう一方を含む）なら、番号のまま")
    sides, _ = link([block("030001010", 300, "上狛北部", "", 0), block("070001010", 320, "川原", "", 900)], [block("030001010", 900, "上狛"), block("071001010", 310, "上狛北部")])
    checks.add(partners(sides, "030001010") == ["030001010"], "町名の片方がもう一方を含めば、人が大きく増えていても番号のまま（使い回しとみない）")
    sides, _ = link([block("030001010", 300, "東町", "", 0), block("030001020", 100, "東町", "", 90)], [block("030001010", 290, "若葉"), block("030001020", 104, "若葉")])
    checks.add(stage(sides, "030001010") == STAGE_BLOCK, "町名が変わっても、区の人数がどれも合えば番号のまま（町名だけの変更）")
    small = [block(f"030001{n}0", people, "東町", "", 90 * n) for n, people in zip(range(10, 13), [10, 8, 12], strict=True)]
    sides, _ = link(small, [block(f"030001{n}0", people, "若葉") for n, people in zip(range(10, 13), [22, 3, 20], strict=True)])
    checks.add(stage(sides, "030001100") == STAGE_BLOCK, "小さな区は、15 人以内の差なら合うとみる（10 → 22 人は 2 倍でも、番号を疑わない）")


def by_names(checks: Checks) -> None:
    people = [210, 95, 330, 150, 60]
    faces = [block(f"010000{n}0", p, "富岡町", "滝の下", 80 * n) for n, p in zip(range(10, 15), people, strict=True)]
    kept = [block(f"510000{n}0", p + 4, "富岡町", "滝の下") for n, p in zip(range(10, 15), people, strict=True)]
    sides, _ = link(faces, kept)
    checks.add([partners(sides, f"510000{n}0") for n in range(10, 15)] == [[f"010000{n}0"] for n in range(10, 15)], "市の番号の付け直し：同じ町名の中で、区の番号が保たれていれば区ごと（阿南市）")
    moved = [block(f"510000{n}0", p, "富岡町", "滝の下") for n, p in zip(range(10, 15), people[::-1], strict=True)]
    sides, _ = link(faces, [*moved[:2], block("510000120", 40, "富岡町", "滝の下"), *moved[3:]])
    checks.add(stage(sides, "510000100") == STAGE_TOWN and len(partners(sides, "510000100")) == 5, "同じ町名でも、区の人数が合わなければ町で 1 つに")
    sides, _ = link([block("010000010", 300, "竹園", "三丁目", 0)], [block("510000010", 1500, "竹園", "三丁目")])
    checks.add(partners(sides, "510000010") == ["010000010"] and stage(sides, "510000010") == STAGE_TOWN, "番号が変わり、人が 5 倍に増えていても、同じ町名ならつなぐ")
    sides, _ = link([block("010000010", 500, "広丘野村", "野村", 0), block("010000020", 400, "広丘野村", "角前", 200)], [block("610000010", 920, "広丘野村")])
    checks.add(sorted(partners(sides, "610000010")) == ["010000010", "010000020"] and stage(sides, "610000010") == STAGE_TOWN, "字が書かれなくなった町は、町名だけでつなぐ（塩尻市）")
    sides, _ = link([block("010000010", 500, "上狛北部", "乾町", 0), block("011000010", 90, "上狛北部", "東町", 900)],
                    [block("610000010", 510, "上狛", "乾町"), block("611000010", 88, "上狛", "東町")])
    checks.add([partners(sides, n) for n in ("610000010", "611000010")] == [["010000010"], ["011000010"]], "町名の付け方が変わった町は、いちばん細かい名前でつなぐ（木津川市）")
    sides, _ = link([block("010000010", 500, "川西", "本町", 0), block("020000010", 480, "山東", "本町", 6000)], [block("610000010", 505, "緑野", "本町")])
    checks.add(stage(sides, "610000010") not in (STAGE_BLOCK, STAGE_TOWN), "町名が遠く、同じ字がほかにもあるときは、つながない（どこにでもある字の名前）", stage(sides, "610000010"))


def far_namesakes(checks: Checks) -> None:
    """いちばん細かい名前が同じでも、町名が違い、その町名の町が遠くにあれば、別の町（阿南市）。"""
    home = block("001000010", 400, "見能林町", "本村", 0)
    counts = [block("001000010", 400, "見能林町", "本村"), block("610000010", 51, "見能林町", "東野")]
    far, _ = link([home, block("020000010", 38, "椿町", "東野", 9000)], counts)
    near, _ = link([home, block("020000010", 38, "津乃峰町", "東野", 1200)], counts)
    checks.add(partners(far, "610000010") != ["020000010"] and partners(near, "610000010") == ["020000010"], "町名の違う同じ字は、その町名の町から 1.5km 以内のときだけつなぐ（阿南市の見能林町東野と椿町東野）")
    alone, _ = link([home, block("020000010", 38, "椿町", "東野", 9000), block("030000010", 45, "津乃峰町", "東野", 1200)], counts)
    checks.add(partners(alone, "610000010") == ["030000010"], "遠い町を除いて 1 対 1 なら、つなぐ")
    renamed, _ = link([home, block("020000010", 380, "千代田", "六区", 9000)], [counts[0], block("610000010", 390, "つくし座", "六区")])
    checks.add(partners(renamed, "610000010") == ["020000010"], "町名が新しく、前の年にどこにも無ければ、1 対 1 でつなぐ（町名の変更）")


def point_table(*towns: tuple[str, float, float]) -> pd.DataFrame:
    """点の表（町名・x・y）。"""
    spots = [at(x_m, y_m) for _, x_m, y_m in towns]
    return pd.DataFrame({"lon": [lon for lon, _ in spots], "lat": [lat for _, lat in spots]}, index=[f"{AREA}|{name}" for name, _, _ in towns])


def points_of(*towns: tuple[str, float, float]) -> Points:
    """町丁目の点だけがある、位置参照情報。"""
    return Points(point_table(*towns), no_points())


def located_towns(checks: Checks) -> None:
    """場所のはっきりした町（丁目・字の点がある）と、町名までしか手がかりの無い町。"""
    town = [block("001000010", 1000, "四郷町", "天道", 0), block("002000010", 660, "浄水町", "原山", -1300)]
    kept = [block("001000010", 1010, "四郷町", "天道"), block("001000090", 1105, "四郷町", "森前南")]
    street = Points(no_points(), point_table(("四郷町森前南", 100, 0)))
    sides, table = link(town, kept, street)
    checks.add(stage(sides, "001000090") == STAGE_SPOT and bool(table["located"].all()) and table["how"].tolist() == [BY_STREET],
               "場所のはっきりした新しい字は、1.3km 先の空きと合わせず、丁目に広げもせず、その場所へ（豊田市四郷町森前南）", stage(sides, "001000090"))
    sides, _ = link([town[0], block("002000010", 660, "浄水町", "原山", -300)], kept, street)
    checks.add(partners(sides, "001000090") == ["002000010"], "場所のはっきりした新しい字も、500m 以内の空きとは合わせる")
    sides, _ = link([*town[:1], block("002000010", 660, "浄水町", "原山", -1300)], [kept[0], block("050000010", 700, "緑野")], points_of(("緑野", 100, 0)))
    checks.add(partners(sides, "050000010") == ["002000010"], "大字だけの町は、代表の点が集落から離れていることがあるので、1.5km まで探す")
    stays = block("007000030", 2000, "大神", "", 300)
    old = [block("007000010", 600, "大神", "", 0), block("007000020", 500, "大神", "", 900), stays]
    placed = []
    for east, west in ((1000, 400), (400, 1000)):  # どちらの字に人が多くても、同じ面へ
        sides, _ = link(old, [block("070001010", east, "大神", "東原"), block("070002010", west, "大神", "西原"), stays])
        placed += [partners(sides, number) for number in ("070001010", "070002010")]
    checks.add(placed == [["007000010", "007000020"]] * 4, "場所を区別できない町（手がかりが町名までで、同じ点になる）は、名前の順で取り合わず、1 つにまとめて合わせる", str(placed))


def own_places(checks: Checks) -> None:
    """面の相手の無い町を、よその面へ動かさない（隣の丁目・別の町へ流れない）。"""
    ichiba = [block("016001010", 261, "市場東", "一丁目", 0), block("016002010", 386, "市場東", "二丁目", 300), block("016003010", 238, "市場東", "三丁目", 600)]
    split = [block(f"01600{chome}010", people, "市場東", f"{name}丁目") for chome, people, name in ((1, 0, "一"), (2, 27, "二"), (3, 0, "三"))]
    split += [block(f"01600{chome}{n}0", people, "市場東", f"{name}丁目") for chome, people, name in ((1, 60, "一"), (2, 62, "二"), (3, 38, "三")) for n in range(20, 26)]
    sides, _ = link(ichiba, split)
    checks.add([(partners(sides, f"01600{chome}250"), stage(sides, f"01600{chome}250")) for chome in (1, 2, 3)] == [([f"01600{chome}010"], STAGE_RECONCILED) for chome in (1, 2, 3)],
               "番号を残したまま空になった区は、同じ丁目の新しい小さい区に分かれたとみる（泉佐野市の市場東。隣の丁目へ流れない）", str([groups_of(sides, f"01600{chome}250") for chome in (1, 2, 3)]))
    wide = [block("016001010", 500, "市場東", "一丁目", 0), block("016001030", 500, "市場東", "一丁目", 1500)]
    sides, _ = link(wide, [block("016001010", 280, "市場東", "一丁目"), wide[1], *(block(f"016001{n}0", 40, "市場東", "一丁目") for n in range(20, 26))])
    checks.add(groups_of(sides, "016001250") == f"{INTO_CHOME}number:{AREA}016001", "人の半分残っている区は、分かれたとみない（新しい区は、その丁目の中へ）", groups_of(sides, "016001250"))
    old = [block("005000340", 87, "坂浜", "", 0), block("005000390", 77, "坂浜", "", -150), block("005000100", 900, "坂浜", "", 2500)]
    new = [block("005000100", 900, "坂浜"), block("105003010", 615, "坂浜", "三丁目"), block("105004010", 1095, "坂浜", "四丁目")]
    sides, _ = link(old, new, points_of(("坂浜三丁目", -50, 0), ("坂浜四丁目", -400, 0)))
    checks.add(partners(sides, "105003010") == ["005000340", "005000390"] and stage(sides, "105004010") == STAGE_SPOT,
               "場所のはっきりした丁目は、近くの空きを隣の丁目が使っていれば、その面へ押し込まず、自分の場所へ（稲城市の坂浜四丁目）", stage(sides, "105004010"))
    koge = [block("001000010", 300, "郡家", "はなさき台", 0), block("002000010", 900, "郡家", "本町", 3000)]
    sides, _ = link(koge, [*koge, block("003000010", 226, "郡家", "はなさき台")])
    checks.add(groups_of(sides, "003000010") == f"{INTO_NAME}{AREA}|郡家はなさき台", "番号は違っても同じ名前の町があれば、町全体でなくそこへ（八頭町の郡家はなさき台）", groups_of(sides, "003000010"))
    village = [block("001000010", 1000, "旧村", "", 0), block("009000010", 900, "となり", "", 1200)]
    sides, _ = link(village, [village[0], block("001000050", 620, "旧村", "東原"), block("009000010", 200, "となり")])
    checks.add(partners(sides, "001000050") == ["009000010"], "町名までの手がかりの町は、1.5km まで空きを探す（人の大きく減った、番号の同じ区とも合わせる）", groups_of(sides, "001000050"))
    sides, _ = link([block("001000010", 1000, "旧村", "", 0), block("001000030", 503, "旧村", "", 1200, hectares=7.0)], [block("001000010", 1000, "旧村"), block("001000050", 0, "旧村")])
    checks.add(bool(sides.faces["group"].isna().iloc[1]), "人のいない新しい区は、人のいた消えた区を使わない（だれも来なかった区として一覧に出る。加古川市の平岡町二俣）")


def street_points(checks: Checks) -> None:
    """位置参照情報（街区レベル）の読み方と、要る市区町村の選び方。"""
    packed = BytesIO()
    with zipfile.ZipFile(packed, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("x/23211_2025.csv", ('"都道府県名","市区町村名","大字・丁目名","小字・通称名","街区符号・地番","座標系番号","Ｘ座標","Ｙ座標","緯度","経度"\r\n'
                         '"愛知県","豊田市","四郷町","森前南","1","7","0","0","35.1210","137.1660"\r\n"愛知県","豊田市","四郷町","森前南","2","7","0","0","35.1220","137.1670"\r\n'
                         '"愛知県","豊田市","四郷町","森前南","3","7","0","0","35.1300","137.1665"\r\n"愛知県","豊田市","浄水町","","4","7","0","0","35.13","137.14"\r\n').encode("cp932"))
    table = places.read_street_zip(BytesIO(packed.getvalue()))
    checks.add(table.to_numpy().tolist() == [["四郷町", "森前南", 137.1665, 35.122, 3], ["浄水町", "", 137.14, 35.13, 1]], "街区の点：町と字ごとに、点の中央（離れた 1 点に引かれない）", str(table.to_numpy().tolist()))
    checks.add(raises(lambda: fetch.check_street_points(packed.getvalue()), fetch.FetchError) == "" and "読めない" in raises(lambda: fetch.check_street_points(b"<html>"), fetch.FetchError), "街区の点：読めるものだけ保存する")
    broken = bytearray(packed.getvalue())
    broken[30 + len("x/23211_2025.csv")] = 0xFF  # 圧縮した中身の先頭（zip の見出し 30 バイト＋名前の後ろ）
    checks.add("読めない" in raises(lambda: fetch.check_street_points(bytes(broken)), fetch.FetchError), "街区の点：中身の壊れた zip も、理由を言って断る")
    faces, counts = with_keys(pd.DataFrame([block("001000010", 9, "旧村")])), with_keys(pd.DataFrame([block("001000010", 9, "旧村"), block("002000010", 9, "新町", "一丁目"), block("003000010", 9, "新町", "字東")]))
    checks.add(places.unlocated_municipalities(faces, counts[:2], point_table(("新町一丁目", 0, 0))) == set() and places.unlocated_municipalities(faces, counts, point_table(("新町一丁目", 0, 0))) == {AREA},
               "街区の点が要るのは、前の年にも町丁目の点にも無い名前の町がある市区町村だけ")
    with tempfile.TemporaryDirectory() as folder:
        fetch.RAW_DIR, fetch.download = Path(folder), lambda _: None
        item = fetch.Item(Path(folder) / "01430.zip", "", {}, fetch.check_street_points, optional=True)
        first = fetch.fetch_one(item, recheck=False)
        fetch.download = lambda _: b"never"
        checks.add(first is None and item.settled and fetch.fetch_one(item, recheck=True) is None and not item.path.exists(), "配っていない市区町村は「無い」と覚えて、次から取りに行かない")
        other = fetch.Item(Path(folder) / "23211.zip", "", {}, fetch.check_street_points, optional=True)
        fetch.download = lambda wanted: packed.getvalue() if wanted.path == other.path else None
        some = fetch.fetch_all("点", [item, other], recheck=False)
        other.path.unlink()
        fetch.download = lambda _: None
        none = fetch.fetch_all("点", [item, other], recheck=False)
        checks.add(some == [] and len(none) == 1 and not item.settled and not other.settled, "1 つも配られていなければ、版か URL の間違いとみて知らせる（「無い」の印も残さない）", str(none))


def nearby(checks: Checks) -> None:
    fixed = [block("001000010", 1000, "旧村", "", 0), block("001000020", 900, "旧村", "", 3000)]
    sides, _ = link([*fixed, block("001000030", 600, "旧村", "", 400), block("001000040", 550, "旧村", "", 2600)],
                    [block("001000010", 1000, "旧村"), block("001000020", 900, "旧村"), block("050001010", 620, "新町", "一丁目"), block("050002010", 540, "新町", "二丁目")],
                    points_of(("新町一丁目", 450, 0), ("新町二丁目", 2500, 0)))
    checks.add([partners(sides, n) for n in ("050001010", "050002010")] == [["001000030"], ["001000040"]] and stage(sides, "050001010") == STAGE_NEARBY,
               "新しい丁目：近くの消えた区と、近い順に合わせる（区画整理・住居表示）")
    sides, _ = link([*fixed, block("001000030", 0, "旧村", "", 300)], [block("001000010", 1000, "旧村"), block("001000020", 900, "旧村"), block("050001010", 2900, "プリムタウン", "一丁目")],
                    points_of(("プリムタウン一丁目", 350, 0)))
    checks.add(partners(sides, "050001010") == ["001000030"], "新しい街：すぐ近くの、人のいない消えた区へ（南草津プリムタウン）")
    grown = [block("001000010", 1000, "旧村"), block("001000020", 900, "旧村"), block("001000050", 400, "旧村")]
    sides, _ = link([*fixed, block("001000030", 0, "旧村", "", 1200, hectares=7.0)], grown)
    checks.add(partners(sides, "001000050") == ["001000030"] and stage(sides, "001000050") == STAGE_LEFTOVER, "今ある丁目の新しい区は、同じ丁目の、空き地だった消えた区へ（東海市加木屋町の社山）", stage(sides, "001000050"))
    sides, _ = link([*fixed, block("001000030", 38, "旧村", "", 1200, hectares=6.5)], [*grown[:2], block("001000050", 957, "旧村")])
    checks.add(partners(sides, "001000050") == ["001000030"], "消えた区に少し人がいて、だれも来ていないときも、そこへ（交野市の星田北六丁目）", stage(sides, "001000050"))
    sides, _ = link([*fixed, block("001000030", 0, "旧村", "", 1200, hectares=0.5)], grown)
    checks.add(stage(sides, "001000050") == STAGE_INTO_TOWN, "消えた区が狭すぎる（1ha に 500 人を超える）なら、その丁目の中へ", stage(sides, "001000050"))
    sides, _ = link([*fixed, block("001000030", 0, "旧村", "", 1200, hectares=7.0)], [*grown[:2], block("001000050", 400, "旧村", "東原")], Points(no_points(), point_table(("旧村東原", 2500, 0))))
    checks.add(stage(sides, "001000050") == STAGE_SPOT, "字の場所がはっきりしていれば、同じ丁目の消えた区でなく、その場所へ", stage(sides, "001000050"))
    sides, _ = link([*fixed, block("008000010", 0, "となり村", "", 200, hectares=7.0)], grown)
    checks.add(stage(sides, "001000050") == STAGE_INTO_TOWN, "今ある町の中の新しい区は、隣の町の空の区へ飛ばさず、その町の中へ", stage(sides, "001000050"))
    sides, _ = link([*fixed, block("008000010", 0, "となり村", "", 200)], [block("001000010", 1000, "旧村"), block("001000020", 900, "旧村"), block("001000050", 30, "旧村")])
    checks.add(stage(sides, "001000050") == STAGE_INTO_TOWN, "今ある町の、30 人の新しい区も、隣の町の空の区へ飛ばさない", stage(sides, "001000050"))
    sides, _ = link([*fixed, block("001000030", 40, "旧村", "", 200)], [block("001000010", 1000, "旧村"), block("001000020", 900, "旧村"), block("001000050", 900, "旧村")])
    checks.add(stage(sides, "001000050") == STAGE_INTO_TOWN and pd.isna(sides.faces["group"].iloc[2]), "少しの人（50 人未満）がいた消えた区には、今ある町の大勢の新しい人を寄せない")
    sides, _ = link([block("001000010", 700, "南町", "", 0), block("001000020", 200, "南町", "", 150), block("009000010", 60, "遠い町", "", 9000)],
                    [block("001000010", 100, "南町"), block("001000020", 800, "南町")])
    checks.add([partners(sides, n) for n in ("001000010", "001000020")] == [["001000010"], ["001000020"]],
               "番号の同じ区どうしは合わせない（建て替えで減った区の隣で、新しい住宅が増えた）")
    sides, _ = link([block("001000010", 200, "南町", "", 0), block("002000010", 500, "北町", "", 100), block("003000010", 100, "西町", "", 5000)],
                    [block("001000010", 690, "南町"), block("003000010", 100, "西町")])
    checks.add(sorted(partners(sides, "001000010")) == ["001000010", "002000010"], "増えた区のすぐ隣で町ごと消えた区は、合わせる")
    sides, _ = link([block("010000010", 400, "和泉町", "", 0), block("010000020", 300, "和泉町", "", 200), block("060001010", 800, "和泉中央", "一丁目", 500)],
                    [block("090000010", 1100, "和泉町"), block("090000030", 420, "和泉町")])
    checks.add(sorted(partners(sides, "090000010")) == ["010000010", "010000020", "060001010"], "町でまとめた町が、近くの消えた区を引き取る（横浜市泉区の和泉町）",
               str(partners(sides, "090000010")))
    sides, _ = link(fixed, [block("001000010", 1000, "旧村"), block("001000020", 900, "旧村"), block("050001010", 60, "はるか台")], points_of(("はるか台", 9000, 0)))
    checks.add(stage(sides, "050001010") == STAGE_SPOT, "相手の面が無い新しい町は、その町の点へ")
    sides, _ = link(fixed, [block("001000010", 1000, "旧村"), block("001000020", 900, "旧村"), block("050001010", 60, "ひうみ")])
    checks.add(stage(sides, "050001010") == STAGE_UNKNOWN, "場所のわからない町は、市区町村の全体へ")


def by_table(checks: Checks) -> None:
    faces = [block("001000010", 1000, "鳴海町", "細根", 0), block("001000020", 900, "緑町", "", 3000), block("002000010", 700, "鳴海町", "明願", 5000), block("003000010", 60, "白岳町", "", 9000)]
    counts = [block("001000010", 1000, "鳴海町", "細根"), block("001000020", 900, "緑町"), block("050000010", 690, "東陵"), block("003000010", 55, "白岳町"), block("060000010", 1300, "ひうみ町")]
    renamed = pd.DataFrame({"key": [f"{AREA}|東陵", f"{AREA}|ひうみ町"], "number": [f"{AREA}002000", f"{AREA}003000010"], "old_name": ["鳴海町明願", "白岳町"]})
    before, _ = link(faces, counts)
    after, _ = link(faces, counts, renamed=renamed)
    checks.add(stage(before, "050000010") == STAGE_UNKNOWN and partners(after, "050000010") == ["002000010"] and stage(after, "050000010") == STAGE_TABLE,
               "調べた表：できて間もない町を、書いた 2020 年の区へつなぐ（名古屋市緑区東陵）")
    checks.add(partners(after, "060000010") == ["003000010"] and groups(after)[after.counts["group"].iloc[4]][1] == ["003000010", "060000010"],
               "調べた表：区に人が残っていれば、残った人とも一緒にする（佐世保市ひうみ町）", str(groups(after)[after.counts["group"].iloc[4]]))
    branches = [block("142000591", 271, "猪野", "", 0), block("142000592", 40, "猪野", "", 200), block("142000600", 500, "猪野", "", 800)]
    split, _ = link(branches, [block("142000591", 280, "猪野"), block("142000600", 480, "猪野"), block("361003010", 90, "新明治", "三丁目")],
                    renamed=pd.DataFrame({"key": [f"{AREA}|新明治三丁目"], "number": [f"{AREA}142000592"], "old_name": ["猪野"]}))
    checks.add([partners(split, n) for n in ("142000591", "361003010")] == [["142000591"], ["142000592"]],
               "調べた表：番号の消えた区は、枝番のまとまりから抜き出す（大分市の猪野と新明治）", str([partners(split, n) for n in ("142000591", "361003010")]))
    stayed, _ = link([block("109001180", 300, "白岳町", "", 0), block("109001190", 218, "白岳町", "", 300)],
                     [block("109001180", 310, "白岳町"), block("109001191", 221, "白岳町"), block("109001192", 48, "白岳町"), block("210000010", 1375, "ひうみ町")],
                     renamed=pd.DataFrame({"key": [f"{AREA}|ひうみ町"], "number": [f"{AREA}109001190"], "old_name": ["白岳町"]}))
    checks.add([partners(stayed, n) for n in ("109001191", "109001192", "210000010", "109001180")] == [["109001190"]] * 3 + [["109001180"]],
               "調べた表：枝番だけ変わって残った人の面は、取り上げない（佐世保市白岳町の 190 → 191・192）", str([partners(stayed, n) for n in ("109001191", "210000010")]))
    shared = pd.DataFrame({"key": [f"{AREA}|東陵", f"{AREA}|ひうみ町"], "number": [f"{AREA}002000", f"{AREA}002000010"], "old_name": ["鳴海町明願"] * 2})
    both, _ = link(faces, counts, renamed=shared)
    checks.add(partners(both, "050000010") == partners(both, "060000010") == ["002000010"], "調べた表：1 つの区からできた 2 つの町は、1 つのまとまりに")
    wrong = renamed.assign(old_name=["鳴海町細根", "白岳町"])
    checks.add("町名が違う" in raises(lambda: link(faces, counts, renamed=wrong), RenamedTownsError), "調べた表：2020 年の町名が合わなければ止める（番号の書き間違い）")
    checks.add("無い町" in raises(lambda: link(faces, counts[:3], renamed=renamed), RenamedTownsError), "調べた表：値の年に無い町があれば止める")


# --- 5. 配り方 --------------------------------------------------------------------------


def allocated(faces: list[tuple[str, int, shapely.Geometry]], mesh: dict[int, float], counts: list[dict[str, object]], town: str = "本町",
              points: Points = NO_POINTS) -> dict[int, float]:
    """面とメッシュと値の年の区 → セルごとの人数。"""
    cut = fit_people(cut_of(faces), pd.Series(mesh))
    table = pd.DataFrame([{**block(number, people, town), "lon": lon, "lat": lat} for (number, people, _), lon, lat in
                          zip(faces, cut.faces["lon"], cut.faces["lat"], strict=True)])
    sides, towns = link(table.to_dict("records"), counts, points)
    return {key: value for key, value in people_in(cut, allocate(cut, sides, towns).cell_people()).items() if value > 0}


def allocation(checks: Checks) -> None:
    two = [("001000010", 100, cell_box(0.2, 0.5, 0.6, 1.0))]
    mesh = {cell_key(0, 0): 20.0, cell_key(0, 1): 80.0}
    checks.add(allocated(two, mesh, [block("001000010", 115, "本町")]) == {cell_key(0, 0): 23.0, cell_key(0, 1): 92.0}, "1.2 倍までの増え方は、面の年の人の分布のまま")
    checks.add(allocated(two, mesh, [block("001000010", 200, "本町")]) == {cell_key(0, 0): 40.0, cell_key(0, 1): 160.0}, "増えた分が 100 人に足りなければ、分布のまま")
    grown = allocated(two, mesh, [block("001000010", 520, "本町")])
    checks.add(grown == {cell_key(0, 0): 224.0, cell_key(0, 1): 296.0}, "1.2 倍を超えた分（400 人）は、面積で半分ずつ", str(grown))
    wide = [("001000010", 100, cell_box(0.0, 0.0, 1.0, 6.0))]
    far = allocated(wide, {cell_key(0, 0): 100.0}, [block("001000010", 1120, "本町")])
    checks.add(set(far) == {cell_key(0, 0), cell_key(0, 1)} and far[cell_key(0, 1)] == 500.0, "面積で配る先は、人のいたセルとその隣だけ（山林へ散らさない）", str(far))
    empty = [("001000010", 50, cell_box(0, 0)), ("001000020", 0, cell_box(3.0, 3.0, 1.0, 1.6))]
    few = allocated(empty, {cell_key(0, 0): 50.0}, [block("001000010", 50, "本町"), block("001000020", 40, "本町")])
    checks.add(few == {cell_key(0, 0): 50.0, cell_key(3, 3): 40.0}, "人のいなかった面の少人数は、いちばん広く重なる 1 つのセルへ（双葉町）", str(few))
    many = allocated(empty, {cell_key(0, 0): 50.0}, [block("001000010", 50, "本町"), block("001000020", 320, "本町")])
    checks.add(many == {cell_key(0, 0): 50.0, cell_key(3, 3): 200.0, cell_key(3, 4): 120.0}, "人のいなかった面の 100 人以上は、面積で", str(many))
    base = [("001000010", 60, cell_box(0, 0)), ("001000020", 40, cell_box(0, 1)), ("001000030", 0, cell_box(4, 4))]
    unknown = allocated(base, {cell_key(0, 0): 60.0, cell_key(0, 1): 40.0}, [block("001000010", 60, "本町"), block("001000020", 40, "本町"), block("090000010", 10, "ひうみ")])
    checks.add(unknown == {cell_key(0, 0): 66.0, cell_key(0, 1): 44.0}, "場所のわからない町は、市区町村の人の分布で", str(unknown))
    row_of_cells = [("001000010", 60, cell_box(0, 0)), ("001000020", 0, cell_box(4, 2, 1, 5))]
    lon, lat = cells.centers(np.array([cell_key(4, 4)]))
    spot = Points(pd.DataFrame({"lon": lon, "lat": lat}, index=[f"{AREA}|はるか台"]), no_points())
    placed = allocated([*base[:2], ("001000030", 0, cell_box(4, 4, 1, 1))], {cell_key(0, 0): 60.0, cell_key(0, 1): 40.0},
                       [block("001000010", 60, "本町"), block("001000020", 40, "本町"), block("001000030", 0, "本町"), block("090000010", 70, "はるか台")], points=spot)
    checks.add(placed == {cell_key(0, 0): 60.0, cell_key(0, 1): 40.0, cell_key(4, 4): 70.0}, "場所だけわかる町は、その点の周りのセルへ", str(placed))
    around = allocated(row_of_cells, {cell_key(0, 0): 60.0}, [block("001000010", 60, "本町"), block("001000020", 0, "本町"), block("090000010", 70, "はるか台")], points=spot)
    checks.add(around == {cell_key(0, 0): 60.0, cell_key(4, 4): 70.0}, "周りは 250m まで（東西の隣のセルの中心は約 280m なので入らない）", str(around))


def into_same_name(checks: Checks) -> None:
    """同じ名前の面へ置く町は、その面のセルへ配る（町全体へ広げない）。"""
    cut = cut_of([("001000010", 300, cell_box(0, 0)), ("002000010", 900, cell_box(0, 8))])
    cut = fit_people(cut, pd.Series({cell_key(0, 0): 300.0, cell_key(0, 8): 900.0}))
    names_of = [("郡家", "はなさき台"), ("郡家", "本町")]
    faces = with_keys(pd.DataFrame([{**block(code.removeprefix(AREA), people, town, chome), "lon": lon, "lat": lat} for (code, people, lon, lat), (town, chome) in
                                    zip(cut.faces[["code", "people", "lon", "lat"]].itertuples(index=False), names_of, strict=True)]))
    counts = with_keys(pd.DataFrame([block("001000010", 300, *names_of[0]), block("002000010", 900, *names_of[1]), block("003000010", 226, *names_of[0])])).drop(columns=["lon", "lat", "hectares"])
    result = estimate(cut, faces, counts, NO_POINTS, no_renamed_towns())
    checks.add(people_in(cut, result.allocation.cell_people()) == {cell_key(0, 0): 526.0, cell_key(0, 8): 900.0}, "同じ名前の町へ置いた人は、その町のセルへ", str(people_in(cut, result.allocation.cell_people())))


def nobody_lost(checks: Checks) -> None:
    cut = fit_people(cut_of([("001000010", 100, cell_box(0, 0))]), pd.Series({cell_key(0, 0): 100.0}))
    sides, towns = link([{**block("001000010", 100, "本町"), "lon": BASE_LON, "lat": BASE_LAT}], [block("001000010", 100, "本町"), block("001000020", 30, "本町")])
    sides.counts.loc[1, "group"] = "block:どこにも無い"
    checks.add("どこにも無い" in raises(lambda: allocate(cut, sides, towns), AllocationError), "置けない人が 1 人でもいれば止める")


def order_of_rows(checks: Checks) -> None:
    """原典の行の並びが変わっても、結果は同じ。

    区の多い町は、点を 100m のます目ごとに最初の 1 点へ間引く。町の東西 1,480m に消えた区を 1 つずつ置くと、どの点が残るかで、東の区が 1.5km に
    入ったり入らなかったりする。
    """
    town = [(f"001{row}{column}0010", 20, x_m, 25.0 * row) for row in range(9) for column, x_m in enumerate(np.linspace(0, 200, 9))]
    spots = [*town, ("001990010", 600, 200.0 + 1480.0, 100.0), ("001970010", 610, -1480.0, 100.0)]
    corners = [at(x_m, y_m) for _, _, x_m, y_m in spots]
    cut = cut_of([(number, people, shapely.box(lon - 5e-5, lat - 5e-5, lon + 5e-5, lat + 5e-5)) for (number, people, _, _), (lon, lat) in zip(spots, corners, strict=True)])
    share = cut.faces["people"].to_numpy()[cut.face] * cut.area / cut.faces["area"].to_numpy()[cut.face]
    cut = fit_people(cut, pd.Series(np.bincount(cut.cell, weights=share), index=cut.cells))
    names_of = ["旧村"] * len(town) + ["東どなり", "西どなり"]
    faces = with_keys(pd.DataFrame([{**block(number, people, name), "lon": lon, "lat": lat} for (number, people, _, _), (lon, lat), name in zip(spots, corners, names_of, strict=True)]))
    counts = with_keys(pd.DataFrame([*(block(number, people, "旧村") for number, people, _, _ in town), block("001980010", 580, "旧村")])).drop(columns=["lon", "lat", "hectares"])
    placed = [estimate(cut, f, c, NO_POINTS, no_renamed_towns()).allocation.cell_people() for f, c in ((faces, counts), (faces[::-1], counts[::-1]))]
    checks.add(np.array_equal(placed[0], placed[1]), "原典の行の並びが変わっても、配った結果は同じ", f"違う人数 {np.abs(placed[0] - placed[1]).sum() / 2:.0f}")


# --- 6. 駅の値と検査 ----------------------------------------------------------------------


def station_values(checks: Checks) -> None:
    keys = np.array([cell_key(0, 0), cell_key(0, 1), cell_key(0, 2)])
    groups_table = pd.DataFrame({"people": [90.0, 20.0], "pooled": [False, True], "before": [80.0, 0.0]}, index=["block:a", "pool:b"])
    made = Allocation(groups_table, keys, np.array([0, 1, 0]), np.array([0, 0, 1]), np.array([40.0, 20.0, 50.0]), np.array([40.0, 0.0, 40.0]))
    checks.add(people_in_cells(made.cell_people()) == [60.0, 50.0, 0.0] and people_in_cells(made.cell_people(only_pooled=True)) == [20.0, 0.0, 0.0], "セルの人数と、まとめて割り振った人")
    geometry = sr.mesh_geometry(pd.Series(cells.codes_of_keys(keys)))
    stations = sr.Stations(("近く#0", "遠く#0"), np.array([geometry.cx[1], geometry.cx[1] + 3000.0]), np.array([geometry.cy[1], geometry.cy[1]]))
    values = station_people(made, stations, label="")
    checks.add(values.people[0].tolist() == [110, 110, 110, 110, 110, 110] and values.people[1].tolist() == [0, 0, 0, 110, 110, 110], "駅の値：円の中のセルを足す", str(values.people.tolist()))
    checks.add(values.pooled.tolist() == [[True] * 6, [False] * 3 + [True] * 3], "参考値の印：まとめて割り振った人が 1 割を超える駅（人のいない円には付けない）")
    part = Allocation(groups_table.assign(people=[99.6, 0.0]), keys, np.array([0]), np.array([0]), np.array([99.6]), np.zeros(1))
    checks.add(station_people(part, stations, label="").people[0].tolist() == [100] * 6, "駅の値は、足したあとで四捨五入する")
    few = Allocation(groups_table.assign(people=[99.0, 11.0]), keys, np.array([0, 1]), np.array([0, 1]), np.array([99.0, 11.0]), np.zeros(2))
    checks.add(not station_people(few, stations, label="").pooled[0].any(), "ちょうど 1 割なら、印は付けない")
    real = sr.apportion
    sr.apportion = lambda *args, **options: {"people": np.array([[5.0, 9.0, 8.75, 9.0, 9.0, 9.0]]), "pooled": np.zeros((1, 6))}
    dented = station_people(made, stations, label="")
    sr.apportion = real
    checks.add(dented.largest_drop == 0.25 and dented.people.tolist() == [[5, 9, 9, 9, 9, 9]] and values.largest_drop < 1e-9, "半径を広げて減った人数は、ならす前の値で測る（作るときに止める）")


def people_in_cells(values: np.ndarray) -> list[float]:
    return [round(float(value), 6) for value in values]


def build_checks(checks: Checks) -> None:
    blocks = pd.DataFrame({"code": ["13101001001010", "13101001001020", "13102001001010"], "people": [10, 5, 7]})
    official = pd.Series({"13101": 15.0, "13102": 7.0, "13103": 1.0})
    checks.add(build.municipality_problems(blocks, official) == [] and len(build.municipality_problems(blocks, official + pd.Series({"13101": 1.0, "13102": 0.0, "13103": 0.0}))) == 1,
               "市区町村の区の和が、公表値と 1 人でも違えば止める")
    checks.add(len(build.municipality_problems(blocks, official.drop("13102"))) == 1, "公表値に無い市区町村があっても止める")
    stations = sr.Stations(("a#0", "b#0"), np.zeros(2), np.zeros(2))
    good, bad = np.array([[1, 2, 3, 4, 5, 6], [0, 0, 0, 0, 0, 9]]), np.array([[1, 2, 3, 4, 5, 6], [0, 0, 0, 0, 0, 0]])
    flags = np.zeros((2, 6), dtype=bool)
    checks.add(build.station_problems(stations, StationPeople(good, flags, 1e-9)) == [] and len(build.station_problems(stations, StationPeople(bad, flags, 0.5))) == 2,
               "半径を広げて減る駅・20km に人のいない駅があれば止める")


# --- 7. 答え合わせと、後ろだけの入れ替え --------------------------------------------------------------


def back_test(checks: Checks) -> None:
    stations = 60
    base, truth = np.full(stations, 2000.0), 2000.0 + 10.0 * np.arange(stations)
    rows = pd.DataFrame({"grp": np.arange(stations), "base": base, "truth": truth, "estimate": truth * 1.01, "pooled": np.arange(stations) < 6})
    rows.loc[0, "estimate"] = 2300.0  # 15% のずれ
    rows["error"] = (rows["estimate"] / rows["truth"] - 1) * 100
    got = backtest.score(rows)
    checks.add(round(got["median"], 6) == 1.0 and got["over5"] == 1 and got["over10"] == 1 and got["over10_flagged"] == 1 and got["flagged"] == 6, "成績：ずれの中央・5%／10% を超えた駅・印の付いた駅",
               str({key: got[key] for key in ("median", "over5", "over10", "flagged")}))
    checks.add(got["top"] == 49, "成績：増減率の上位 50 駅の重なり（1 駅だけ入れ替わる）", str(got["top"]))
    scores = pd.DataFrame({"1km": {"median": 0.3, "over10": 15}}).T
    checks.add(backtest.limit_problems("forward", scores) == [] and len(backtest.limit_problems("reverse", scores)) == 1, "決めた線：本番と同じ向きは 15 駅まで・逆向きは 10 駅まで")


def empty_dsn(checks: Checks) -> None:
    """`--dsn "$DSN"` の変数を入れ忘れても、本番につながない。"""
    opened: list[str] = []
    values_swap.db_params = lambda: opened.append("本番") or {}
    values_swap.psycopg = SimpleNamespace(connect=lambda *args, **options: opened.append("つないだ"))
    said = [raises(lambda text=text: values_swap.connect(text), LoadError) for text in ("", "  ")]
    checks.add(all("空" in text for text in said) and opened == [], "空の --dsn では、どこにもつながない（本番に入れない）", str(said))
    values_swap.connect("host=127.0.0.1")
    checks.add(opened == ["つないだ"], "--dsn があれば、そこだけにつなぐ")


def tail_start(checks: Checks) -> None:
    fixed, extra = ["pop_2020_1km", "lp_2025"], ["pop65_share_2020_1km", "pop_2025_1km", "condo70"]
    tail.extra_columns = lambda: extra  # 足した CSV の列（作り例では、本物の CSV を読まない）
    entries = [{"key": key} for key in (*fixed, *extra)]
    stored = [(number, str(entry["key"])) for number, entry in enumerate(entries, start=1)]
    checks.add(tail.movable_from(entries) == 3 and tail.first_difference(stored, entries) == 6, "同じ並びなら、食い違いは最後の列の次")
    checks.add(tail.first_column([*stored[:3], (4, extra[2])], entries, None) == 4, "途中に足した列から後ろを入れ替える（DB は 1 つずれている）")
    checks.add(tail.first_column([*stored, (6, "余分")], entries, None) == 6, "DB の列が多いとき（戻すとき）も、食い違う所から")
    checks.add("ノートブック" in raises(lambda: tail.first_column([(1, "pop_2020_1km"), (2, "違う")], entries, None), LoadError), "ノートブックの列が違えば止める")
    checks.add(tail.first_column(stored, entries, extra[1]) == 4 and bool(raises(lambda: tail.first_column(stored, entries, "lp_2025"), LoadError))
               and bool(raises(lambda: tail.first_column(stored[:3], entries, extra[2]), LoadError)), "--from は、足した CSV の列で、食い違いより手前のものだけ")


def main() -> int:
    checks = Checks()
    for part in (town_names, population_tables, downloads, cell_numbers, faces_and_pieces, block_places_of_faces, numbers_first, doubted_numbers, by_names, far_namesakes, street_points, located_towns, own_places, nearby, by_table, allocation, into_same_name, nobody_lost, order_of_rows,
                 station_values, build_checks, back_test, empty_dsn, tail_start):
        part(checks)
    print(f"\n{checks.total - checks.failed} / {checks.total} PASS")
    return 0 if checks.failed == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())

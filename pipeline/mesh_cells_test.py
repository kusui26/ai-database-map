"""地点のまわりを数える（PR-1）の部品を、作り例で確かめる（2026-12-08）。通信も DB も使わない（数秒）。

  1. 格子の位置（`build_mesh_cells.grid_index`）：知っているコードの行・列・`mesh_grid.cell_of_mesh_code` と同じ割り方・
     角の経度緯度と合う・桁の違うコードは落とす
  2. 列の決まり（`mesh_cells_common`）：250m は 48・500m は 6・区域の指標の key（沿線と同じ 52）と年齢不詳・重なりが無い・
     あとから足した 2025 年の人口は最後
  3. migration と決まりが同じ（DB に当てる前に、文字の上で）：表の列の名前と並び（作ったときの列 ＋ 足した列）・いまの関数の
     足し算の列・いまの関数と作ったときの関数の違いが、足した列と区画の数え方だけ・SRID の定義文字列
  4. 送る CSV（`load_mesh_cells.csv_chunks`）：4 バイトの値と 8 バイトの重心が、読み戻して 1 ビットも変わらない・空は \\N
  5. 整数にする（`point_mesh_parity.integers`）：総数は偶数への丸め（np.rint・駅の値と同じ）・年齢は累積の四捨五入（和 ＝ 総数）
  6. 比べる（`point_mesh_parity.Tally`）：国勢調査の人口・事業所・従業者は 1 人でも違えば落とす、推計・年齢は ±1 人まで

    python3 pipeline/mesh_cells_test.py
"""

from __future__ import annotations

import io
import re
import sys
from collections.abc import Callable
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from area_mesh import ALBERS_PROJ  # noqa: E402
from area_rules import area_metrics  # noqa: E402
from build_mesh_cells import grid_index, grid_index_problems  # noqa: E402
from load_mesh_cells import csv_chunks  # noqa: E402
from mesh_cells_common import (  # noqa: E402
    AGE_UNKNOWN_COLUMNS,
    ALBERS_SRID,
    GRID_250,
    GRID_500,
    POSITION_COLUMNS,
    ROOT,
    table_columns,
    value_columns,
)
from mesh_grid import cell_of_mesh_code  # noqa: E402
from point_mesh_parity import AGE_KEYS_BY_YEAR, EXACT_KEYS, TOTAL_KEYS, Tally, integers  # noqa: E402

SEED = 8
#: 表と SRID を作った migration と、列を足して関数を入れ替えた migration（いまの関数は後ろのほう）。
MIGRATION = ROOT / "supabase" / "migrations" / "20261208230000_point_mesh_cells.sql"
ADDED_MIGRATION = ROOT / "supabase" / "migrations" / "20261223203000_mesh_cells_pop_2025.sql"
#: 乱数で作る 250m のコードの数。
RANDOM_CODES = 2000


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


# --- 1. 格子の位置 ------------------------------------------------------------------


def random_codes(rng: np.random.Generator, count: int) -> pd.Series:
    """日本の範囲の 1 次メッシュの中の、でたらめな 250m のコード（2 次 0〜7・3 次 0〜9・4 次と 5 次 1〜4）。"""
    parts = [
        rng.integers(30, 69, count), rng.integers(22, 54, count), rng.integers(0, 8, count), rng.integers(0, 8, count),
        rng.integers(0, 10, count), rng.integers(0, 10, count), rng.integers(1, 5, count), rng.integers(1, 5, count),
    ]
    return pd.Series([f"{a:02d}{b:02d}{c}{d}{e}{f}{g}{h}" for a, b, c, d, e, f, g, h in zip(*parts, strict=True)])


def grid_position(checks: Checks) -> None:
    row, col = grid_index(pd.Series(["5339461132"]), GRID_250)
    checks.add((int(row[0]), int(col[0])) == (17126, 12725), "250m：5339461132 → 行 17126・列 12725（南端 35.6792°・西端 139.7656°）",
               f"{int(row[0])}, {int(col[0])}")
    row, col = grid_index(pd.Series(["533946113"]), GRID_500)
    checks.add((int(row[0]), int(col[0])) == (8563, 6362), "500m：533946113 → 行 8563・列 6362（同じ南端）", f"{int(row[0])}, {int(col[0])}")
    codes = random_codes(np.random.default_rng(SEED), RANDOM_CODES)
    rows, cols = grid_index(codes, GRID_250)
    local = [cell_of_mesh_code(code) for code in codes]
    expected_rows = [int(code[0:2]) * 320 + r for code, (_, r, _) in zip(codes, local, strict=True)]
    expected_cols = [int(code[2:4]) * 320 + c for code, (_, _, c) in zip(codes, local, strict=True)]
    checks.add(rows.tolist() == expected_rows and cols.tolist() == expected_cols,
               f"250m：mesh_grid.cell_of_mesh_code と同じ割り方（1 次の中の行・列 ＋ 1 次 × 320・{RANDOM_CODES} 個）")
    problems = grid_index_problems(codes, rows, cols, GRID_250)
    checks.add(not problems, "250m：行・列が南西の角の経度緯度（cell_bounds）× 1 度あたりの数と合う", f"{problems}")
    codes_500 = codes.str[:9]
    rows_500, cols_500 = grid_index(codes_500, GRID_500)
    checks.add(not grid_index_problems(codes_500, rows_500, cols_500, GRID_500) and bool((rows // 2 == rows_500).all())
               and bool((cols // 2 == cols_500).all()), "500m：角の経度緯度と合い、250m の行・列の半分（同じ 500m の中）")
    message = raises(lambda: grid_index(pd.Series(["533946113"]), GRID_250), ValueError)
    checks.add("10 桁" in message, "桁の違うコードは落とす（250m に 9 桁）", message[:40])


# --- 2. 列の決まり ------------------------------------------------------------------


def column_contract(checks: Checks) -> None:
    columns_250, columns_500 = value_columns(GRID_250), value_columns(GRID_500)
    line_keys = {metric.key for metric in area_metrics() if metric.line is not None}
    checks.add(len(columns_250) == 48 and len(columns_500) == 6, "値の列は 250m 48・500m 6", f"{len(columns_250)}・{len(columns_500)}")
    checks.add(columns_250[-1] == "pop_2025" and columns_250[:2] == ["pop_2015", "pop_2020"],
               "あとから足した 2025 年の人口は、表のいちばん後ろ（ほかの列の並びは前のまま）", f"{columns_250[:3]} … {columns_250[-3:]}")
    checks.add(set(columns_250) | set(columns_500) == line_keys | set(AGE_UNKNOWN_COLUMNS),
               f"値の列 ＝ 沿線と同じ区域の指標 {len(line_keys)} ＋ 年齢不詳 {len(AGE_UNKNOWN_COLUMNS)}")
    checks.add(len(set(columns_250 + columns_500)) == len(columns_250) + len(columns_500), "列の名前が重ならない")
    checks.add(all(key.startswith(("estab_n_", "emp_n_")) for key in columns_500), "500m は事業所・従業者だけ")
    checks.add(table_columns(GRID_250)[:4] == list(POSITION_COLUMNS), "表は位置（cx, cy, row, col）から始まる")


# --- 3. migration と決まり --------------------------------------------------------------


def create_table_columns(sql: str, table: str) -> list[str]:
    body = re.search(rf"create table public\.{table} \((.*?)\n\);", sql, re.S)
    if body is None:
        return []
    return [match.group(1) for match in re.finditer(r"^\s+(\w+)\s+(?:double precision|smallint|real)\b", body.group(1), re.M)]


def added_columns(sql: str, table: str) -> list[str]:
    """あとから足した列（`alter table public.<表> add column <列> real`）。DB では表のいちばん後ろに付く。"""
    return re.findall(rf"^alter table public\.{table} add column (\w+) real;", sql, re.M)


def summed_columns(sql: str, table: str) -> list[str]:
    """関数の、その表を読む副問い合わせの足し算（`coalesce(sum(w.X * w.weight), 0) as X`）の列（並び）。

    その表を読む `from public.<表> m` の直前の `select count(*) …` から数える（2 つの表の足し算を混ぜない）。
    """
    end = sql.find(f"from public.{table} m")
    start = sql.rfind("select count(*) filter (where w.weight > 0", 0, end)
    if end < 0 or start < 0:
        return []
    pairs = re.findall(r"coalesce\(sum\(w\.(\w+) \* w\.weight\), 0\) as (\w+)", sql[start:end])
    return [left if left == right else f"{left}≠{right}" for left, right in pairs]


#: 250m の区画の数え方のうち、足した条件（2025 年にだけ人のいるセルは、推計も年齢も無いので数えない）。
CENSUS_OR_R6_CELLS = """
                              and coalesce(w.pop_2015, w.pop_2020, w.pop_pred_2024_2020) is not null"""


def function_body(sql: str) -> str:
    """関数の定義（引数から本文の終わりまで・コメントは除く）。"""
    start = sql.find("function public.point_mesh_values(\n")  # create function（作ったとき）／create or replace function（いま）
    body = sql[start:sql.find("$$;", start)]
    return re.sub(r"--[^\n]*", "", body)


def squeezed(text: str) -> str:
    """空白の違いを無くした文字（折り返しだけの違いを見ない）。"""
    return " ".join(text.split())


def migration_contract(checks: Checks) -> None:
    sql, latest = MIGRATION.read_text(encoding="utf-8"), ADDED_MIGRATION.read_text(encoding="utf-8")
    for grid in (GRID_250, GRID_500):
        columns = [*create_table_columns(sql, grid.table), *added_columns(latest, grid.table)]
        checks.add(columns == table_columns(grid), f"migration の {grid.table} の列（足した列は最後）＝ mesh_cells_common（名前と並び）")
        checks.add(summed_columns(latest, grid.table) == value_columns(grid),
                   f"いまの関数は {grid.table} の値の列をどれも 1 回ずつ足す（同じ名前で返す）")
    # いまの関数は、作ったときの関数と、足した列の足し算と、区画の数え方（2025 年にだけ人のいるセルを数えない）だけが違う
    changed = function_body(latest).replace(CENSUS_OR_R6_CELLS, "")
    for grid in (GRID_250, GRID_500):
        for column in added_columns(latest, grid.table):
            changed = re.sub(rf",\s*coalesce\(sum\(w\.{column} \* w\.weight\), 0\) as {column}\b", "", changed)
    checks.add(squeezed(changed) == squeezed(function_body(sql)),
               "いまの関数は、足した列の足し算と区画の数え方のほか、作ったときの関数と 1 字も違わない（入力の範囲・守り・決まり）")
    checks.add(CENSUS_OR_R6_CELLS in function_body(latest),
               "区画の数は、2020 年までの国勢調査か R6 のあるセルだけ（2025 年にだけ人のいるセルは数えない）")
    registered = re.search(r"values \((\d+), null, null, null,\s*'([^']+)'\)", sql)
    checks.add(registered is not None and int(registered.group(1)) == ALBERS_SRID and registered.group(2) == ALBERS_PROJ,
               f"migration が登録する SRID {ALBERS_SRID} の定義 ＝ area_mesh.ALBERS_PROJ")
    function = latest[latest.find("create or replace function public.point_mesh_values"):]
    to_albers_count = len(re.findall(rf", {ALBERS_SRID}\)", function))
    checks.add(to_albers_count == 3, "関数は地点と、帯のセルの矩形（250m・500m）を登録した SRID で変換する（3 か所）",
               f"{to_albers_count} か所")


# --- 4. 送る CSV --------------------------------------------------------------------


def csv_round_trip(checks: Checks) -> None:
    columns = table_columns(GRID_500)
    tricky = np.array([0.1, 1 / 3, 16_777_215, 1e-8, np.nan, 12_345.678], dtype=np.float32)
    frame = pd.DataFrame({"cx": [427502.66123456789, -1e6 / 3, 0.0, 1.0, 2.0, 3.0],
                          "cy": [-123456.7890123, 1e6 / 7, 5.5, 6.5, 7.5, 8.5],
                          "row": np.arange(6, dtype=np.int16), "col": np.arange(6, dtype=np.int16)})
    for index, column in enumerate(columns[4:]):
        frame[column] = np.roll(tricky, index)
    text = b"".join(csv_chunks(frame)).decode("utf-8")
    back = pd.read_csv(io.StringIO(text), names=columns, na_values=["\\N"], keep_default_na=False,
                       dtype={column: np.float64 for column in columns})
    values_same = all(np.array_equal(back[c].to_numpy().astype(np.float32), frame[c].to_numpy(), equal_nan=True) for c in columns[4:])
    centers_same = bool((back["cx"].to_numpy() == frame["cx"].to_numpy()).all() and (back["cy"].to_numpy() == frame["cy"].to_numpy()).all())
    checks.add(values_same, "4 バイトの値（0.1・1/3・2^24−1・1e-8・12345.678）が読み戻して同じ・空は \\N")
    checks.add(centers_same, "8 バイトの重心が読み戻して同じ（最短で元に戻る表記）")
    checks.add("np.float64" not in text and "nan" not in text.lower(), "CSV に numpy の表記と nan が出ない")


# --- 5〜6. 整数にする・比べる ------------------------------------------------------------


def integer_rules(checks: Checks) -> None:
    base = {key: 0.0 for key in TOTAL_KEYS} | {key: 0.0 for keys in AGE_KEYS_BY_YEAR.values() for key in keys}
    halves = integers(base | {"pop_2020": 2.5, "pop_2015": 3.5, "pop_2025": 6.5, "emp_n_2021": 1234.4999})
    checks.add((halves["pop_2020"], halves["pop_2015"], halves["pop_2025"], halves["emp_n_2021"]) == (2, 4, 6, 1234),
               "総数は偶数への丸め（2.5 → 2・3.5 → 4・2025 年の 6.5 → 6・駅の値の np.rint と同じ）")
    keys = AGE_KEYS_BY_YEAR[2020]
    ages = integers(base | dict(zip(keys, (0.4, 0.4, 0.4, 0.4), strict=True)))
    counts = [ages[key] for key in keys]
    checks.add(counts == [0, 1, 0, 1] and sum(counts) == round(1.6), "年齢は累積の四捨五入（0.4 × 4 → 0・1・0・1、和 2 ＝ 1.6 の四捨五入）",
               f"{counts}")
    tally = Tally()
    exact_key = EXACT_KEYS[0]
    rounded_key = "pop_pred_2024_2050"
    tally.add("例", {exact_key: 10, rounded_key: 11}, {exact_key: 10, rounded_key: 10})
    checks.add(not tally.breaches and tally.mismatched == 1, "推計の ±1 人は許す（数えるが、超えた例にしない）")
    tally.add("例", {exact_key: 11, rounded_key: 12}, {exact_key: 10, rounded_key: 10})
    checks.add(len(tally.breaches) == 2, f"{exact_key} は 1 人でも、推計は 2 人で超えた例になる", f"{tally.breaches}")
    latest = Tally()
    latest.add("例", {"pop_2025": 11}, {"pop_2025": 10})
    checks.add("pop_2025" not in EXACT_KEYS and not latest.breaches, "2025 年の人口（セルの値が小数）は ±1 人を許す")


def main() -> int:
    checks = Checks()
    for part in (grid_position, column_contract, migration_contract, csv_round_trip, integer_rules):
        part(checks)
    print(f"\n{checks.total - checks.failed} / {checks.total} PASS")
    return 0 if checks.failed == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())

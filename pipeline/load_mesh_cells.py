"""メッシュのセルの値の投入（2026-12-08・261208 PR-1）— parquet → Supabase（冪等・COPY・投入後の確認つき）。

`build_mesh_cells.py` が書いた `data/derived/mesh_cells_250.parquet`・`mesh_cells_500.parquet`・`mesh_grids.csv` を、
`public.mesh_cells_250`・`mesh_cells_500`・`mesh_grids` へ入れる（migration `20261208230000_point_mesh_cells.sql` を先に当てる）。

冪等性と守り（`load_area_values.py` と同じ作り・2026-11-25 の事故の直し）：

1. 送る前に、上りの速さを測る（読むだけの問い合わせに 1MB を載せる）。遅ければ送らない（11/25 は約 15KB/s まで落ちた）
2. 一時の表（`stage_*`・トランザクションの終わりで消える）へ COPY する。本物の表はロックしない
3. 本物の 3 つの表をサーバの中で入れ替える（**delete** → insert … select・行と列の順に）。表を空にしない（truncate しない）ので、
   読み手（地点のカード）は待たされず、確定まで前の値を読む（2026-12-23・261222 PR-1。truncate のときは、入れ替えと確認の
   約 1 分のあいだ読み手が全部待たされ、3 秒で打ち切られて失敗した）
4. 投入後の確認（件数・列ごとの和と値のある数・全国計・格子の決まり・正積図法の SRID・駅の代表点で数えた値＝駅の値）。
   1 つでも崩れたらロールバック（旧データのまま）
5. 確定のあと `vacuum (freeze, analyze)`（読み手が最初に触れたときにヒントビットを書き込まずに済む。消した行の場所も空くが、
   表の大きさは入れ替えのあいだの約 2 倍のまま残り、次の入れ替えで使い回される）

    python3 pipeline/build_mesh_cells.py      # 先に作る（約 1 分）
    python3 pipeline/load_mesh_cells.py       # 本番（.env の SUPABASE_DB_URL）。約 570MB を送る
    python3 pipeline/load_mesh_cells.py --dsn "host=127.0.0.1 port=5546 user=postgres dbname=pointmesh"   # 手元で試す
"""

from __future__ import annotations

import argparse
import io
import math
import sys
import time
from collections.abc import Iterator
from pathlib import Path

import numpy as np
import pandas as pd
import psycopg

sys.path.insert(0, str(Path(__file__).resolve().parent))
from area_mesh import ALBERS_PROJ  # noqa: E402
from area_rules import AGE_METRIC_PREFIXES, ANCHORS  # noqa: E402
from mesh_cells_common import ALBERS_SRID, GRIDS, MESH_GRIDS_CSV, table_columns, value_columns  # noqa: E402
from point_mesh_parity import Tally, integers, read_station_values  # noqa: E402

#: 入れ替えのロックを待つ上限（ほかの投入と重なったら待たずに落とす・`load_area_values.py` と同じ）。
LOCK_TIMEOUT = "10s"
#: 上りの速さを測るときに送る大きさと、これより遅ければ送らない速さ（MB/秒・約 570MB を 10 分で送れる速さ）。
SPEED_PROBE_BYTES = 1 << 20
MIN_UPLOAD_MB_PER_S = 1.0
#: CSV に書き出す行のまとまり（メモリを抑える）。
CSV_CHUNK_ROWS = 100_000
#: 4 バイトの実数を 10 進で書いて元に戻る桁数（9 桁）。重心（8 バイト）は repr（最短で元に戻る表記）で書く。
FLOAT32_FORMAT = "%.9g"
#: 投入後に、関数で数えて駅の値と比べる駅（都心・郊外・地方・西端と南・北端・東端）と半径。
CHECK_GRPS: tuple[str, ...] = ("東京#0", "日吉#1", "旭川#0", "那覇空港#0", "稚内#0", "東根室#0")
CHECK_RADII_M: tuple[int, ...] = (500, 1000, 5000)
#: 列ごとの和を、表とファイルで比べるときの許し（足し算の順番の違いだけ・相対）。
SUM_RELATIVE_TOLERANCE = 1e-9

Check = tuple[str, bool, str]


# --- 読み込み -----------------------------------------------------------------------


def read_tables() -> dict[int, pd.DataFrame]:
    """parquet（格子ごと）。列の並びが決まり（`mesh_cells_common`）と違えば止める。"""
    tables = {}
    for grid in GRIDS:
        if not grid.parquet.exists():
            raise SystemExit(f"{grid.parquet.name} がありません。先に pipeline/build_mesh_cells.py を実行してください")
        table = pd.read_parquet(grid.parquet)
        if list(table.columns) != table_columns(grid):
            raise SystemExit(f"{grid.parquet.name} の列が決まりと違う（build_mesh_cells.py を流し直す）")
        tables[grid.cell_m] = table
    return tables


def read_grids() -> pd.DataFrame:
    grids = pd.read_csv(MESH_GRIDS_CSV)
    if sorted(grids["cell_m"]) != sorted(grid.cell_m for grid in GRIDS):
        raise SystemExit(f"{MESH_GRIDS_CSV.name} の格子が 250m・500m の 2 つではない")
    return grids


# --- DB の形 -----------------------------------------------------------------------


def db_columns(cur: psycopg.Cursor, table: str) -> list[str]:
    cur.execute("select column_name from information_schema.columns where table_schema = 'public' and table_name = %s "
                "order by ordinal_position", (table,))
    return [row[0] for row in cur.fetchall()]


def schema_problems(cur: psycopg.Cursor) -> list[str]:
    """DB の表の列が決まりと同じ並びか（migration と mesh_cells_common のずれを、送る前に見つける）。"""
    problems = []
    for grid in GRIDS:
        columns = db_columns(cur, grid.table)
        if not columns:
            problems.append(f"public.{grid.table} が無い（migration 20261208230000 を先に当てる）")
        elif columns != table_columns(grid):
            problems.append(f"public.{grid.table} の列が決まりと違う")
    return problems


def upload_mb_per_s(cur: psycopg.Cursor) -> float:
    """上りの速さ（MB/秒）。読むだけの問い合わせに 1MB の文字を載せて測る。"""
    payload = "x" * SPEED_PROBE_BYTES
    started = time.perf_counter()
    cur.execute("select length(%s)", (payload,))
    cur.fetchone()
    return SPEED_PROBE_BYTES / 1024 / 1024 / (time.perf_counter() - started)


# --- 送る・入れ替える --------------------------------------------------------------------


def csv_chunks(table: pd.DataFrame) -> Iterator[bytes]:
    """表 → COPY の CSV（まとまりごと）。値は 4 バイトの実数として元に戻る 9 桁、重心は最短で元に戻る表記、空は \\N。"""
    for start in range(0, len(table), CSV_CHUNK_ROWS):
        part = table.iloc[start:start + CSV_CHUNK_ROWS].copy()
        for column in ("cx", "cy"):
            part[column] = part[column].map(float.__repr__)  # numpy 2 の repr（np.float64(…)）にしない
        buffer = io.StringIO()
        part.to_csv(buffer, index=False, header=False, na_rep="\\N", float_format=FLOAT32_FORMAT)
        yield buffer.getvalue().encode("utf-8")


def stage(cur: psycopg.Cursor, tables: dict[int, pd.DataFrame], grids: pd.DataFrame) -> int:
    """一時の表へ COPY する（本物の表はロックしない）。送った大きさ（バイト）を返す。"""
    sent = 0
    cur.execute("create temp table stage_mesh_grids (like public.mesh_grids) on commit drop")
    with cur.copy("copy stage_mesh_grids (cell_m, rows_per_deg, cols_per_deg, margin_m) from stdin") as copy:
        for row in grids.itertuples(index=False):
            copy.write_row([int(row.cell_m), int(row.rows_per_deg), int(row.cols_per_deg), float(row.margin_m)])
    for grid in GRIDS:
        columns = ", ".join(table_columns(grid))
        cur.execute(f"create temp table stage_{grid.table} (like public.{grid.table}) on commit drop")
        with cur.copy(f"copy stage_{grid.table} ({columns}) from stdin with (format csv, null '\\N')") as copy:
            for chunk in csv_chunks(tables[grid.cell_m]):
                copy.write(chunk)
                sent += len(chunk)
    return sent


def swap(cur: psycopg.Cursor) -> None:
    """本物の 3 つの表を一時の表の中身に入れ替える（サーバの中だけ）。行と列の順に入れる。

    空にする（truncate）と、確定まで読み手が全部待たされる。行を消す（delete）なら、読み手は確定まで前の値を読む。
    """
    cur.execute(f"set local lock_timeout = '{LOCK_TIMEOUT}'")
    for table in ("mesh_grids", *(grid.table for grid in GRIDS)):
        cur.execute(f"delete from public.{table}")
    cur.execute("insert into public.mesh_grids select * from stage_mesh_grids")
    for grid in GRIDS:
        cur.execute(f"insert into public.{grid.table} select * from stage_{grid.table} order by row, col")


# --- 投入後の確認 ------------------------------------------------------------------------


def count_and_sum_checks(cur: psycopg.Cursor, tables: dict[int, pd.DataFrame]) -> list[Check]:
    """件数・列ごとの値のある数と和（8 バイトで足す）がファイルと同じ。全国計（総数）が公表値と同じ。"""
    checks: list[Check] = []
    sums: dict[str, float] = {}
    for grid in GRIDS:
        table, columns = tables[grid.cell_m], value_columns(grid)
        select = ", ".join(f"count({c}), sum({c}::double precision)" for c in columns)
        cur.execute(f"select count(*), {select} from public.{grid.table}")
        row = cur.fetchone()
        checks.append((f"{grid.table} の行の数 ＝ ファイル", row[0] == len(table), f"{row[0]:,} / {len(table):,}"))
        bad = []
        for index, column in enumerate(columns):
            count, total = row[1 + index * 2], row[2 + index * 2] or 0.0
            want = float(np.nansum(table[column].to_numpy(dtype=np.float64)))
            sums[column] = total
            if count != int(table[column].notna().sum()) or not math.isclose(total, want, rel_tol=SUM_RELATIVE_TOLERANCE):
                bad.append(column)
        checks.append((f"{grid.table} の列ごとの値のある数と和 ＝ ファイル（{len(columns)} 列）", not bad, f"{bad[:3]}"))
    anchors = {key: want for (area, key), want in ANCHORS.items()
               if area == "jp" and key in sums and not key.startswith(AGE_METRIC_PREFIXES)}
    off = [f"{key} {sums[key]:,.1f}≠{want:,}" for key, want in anchors.items() if round(sums[key]) != want]
    checks.append((f"全国計 ＝ 公表値（{', '.join(anchors)}）", not off, f"{off}"))
    return checks


def grid_checks(cur: psycopg.Cursor, grids: pd.DataFrame) -> list[Check]:
    """格子の決まりがファイルと同じ・正積図法の SRID が登録した定義のまま。"""
    cur.execute("select cell_m, rows_per_deg, cols_per_deg, margin_m from public.mesh_grids order by cell_m")
    actual = [tuple(row) for row in cur.fetchall()]
    expected = [(int(r.cell_m), int(r.rows_per_deg), int(r.cols_per_deg), float(r.margin_m))
                for r in grids.sort_values("cell_m").itertuples(index=False)]
    cur.execute("select proj4text from extensions.spatial_ref_sys where srid = %s", (ALBERS_SRID,))
    srs = cur.fetchone()
    return [
        ("格子の決まり（mesh_grids）＝ mesh_grids.csv", actual == expected, f"{actual}"),
        (f"SRID {ALBERS_SRID} は正積図法（area_mesh.ALBERS_PROJ）", srs is not None and srs[0] == ALBERS_PROJ, f"{srs}"),
    ]


def station_checks(cur: psycopg.Cursor) -> list[Check]:
    """駅の代表点で関数を呼び、駅の値と同じ決まりで整数にして、駅の値と比べる（総数は 0・推計と年齢は ±1）。"""
    stations = read_station_values(list(CHECK_GRPS))
    tally = Tally()
    for grp in CHECK_GRPS:
        lon, lat = stations.lon_lat(grp)
        for radius_m in CHECK_RADII_M:
            cur.execute("select public.point_mesh_values(%s, %s, %s)", (lon, lat, radius_m))
            (result,) = cur.fetchone()
            tally.add(f"{grp} {radius_m}m", integers(result["values"]), stations.expected(grp, radius_m))
    return [(f"駅の代表点で数えた値 ＝ 駅の値（{len(CHECK_GRPS)} 駅 × {len(CHECK_RADII_M)} 半径・許す差の内）",
             not tally.breaches, f"{tally.summary()}・超えた {tally.breaches[:3]}")]


def run_post_load_checks(cur: psycopg.Cursor, tables: dict[int, pd.DataFrame], grids: pd.DataFrame) -> list[str]:
    checks = [*count_and_sum_checks(cur, tables), *grid_checks(cur, grids), *station_checks(cur)]
    for name, ok, detail in checks:
        print(f"  {'PASS' if ok else 'FAIL'}  {name}（{detail}）")
    return [name for name, ok, _ in checks if not ok]


# --- 本体 ----------------------------------------------------------------------------


def connect(dsn: str | None, autocommit: bool = False) -> psycopg.Connection:
    """既定は本番（`load_to_supabase.db_params`・extra_float_digits = 3）。dsn を渡すと手元の DB（同じ設定で）。"""
    if dsn is not None:
        return psycopg.connect(dsn, autocommit=autocommit, options="-c extra_float_digits=3")
    from load_to_supabase import db_params

    return psycopg.connect(**db_params(), autocommit=autocommit)


def vacuum_and_report(dsn: str | None) -> None:
    """確定のあと：凍結と統計（トランザクションの外でしか流せない）・大きさ。"""
    with connect(dsn, autocommit=True) as conn, conn.cursor() as cur:
        cur.execute("set statement_timeout = 0")
        for table in ("mesh_grids", *(grid.table for grid in GRIDS)):
            started = time.time()
            cur.execute(f"vacuum (freeze, analyze) public.{table}")
            print(f"  vacuum (freeze, analyze) public.{table}：{time.time() - started:.0f} 秒")
        for grid in GRIDS:
            cur.execute("select pg_size_pretty(pg_relation_size(%s)), pg_size_pretty(pg_indexes_size(%s)), "
                        "pg_size_pretty(pg_total_relation_size(%s))", (f"public.{grid.table}",) * 3)
            heap, index, total = cur.fetchone()
            print(f"  public.{grid.table}：表 {heap}・索引 {index}・合計 {total}")
        cur.execute("select pg_size_pretty(pg_database_size(current_database()))")
        print(f"  DB の大きさ：{cur.fetchone()[0]}")


def preflight_problems(cur: psycopg.Cursor) -> list[str]:
    """送る前：DB の表の列が決まりと同じ・上りが十分に速い（どちらも何も書かない）。"""
    problems = schema_problems(cur)
    if problems:
        return problems
    speed = upload_mb_per_s(cur)
    print(f"上りの速さ：{speed:.1f} MB/秒")
    return [] if speed >= MIN_UPLOAD_MB_PER_S else [f"上りが {MIN_UPLOAD_MB_PER_S} MB/秒より遅い（{speed:.2f}）"]


def load(cur: psycopg.Cursor, tables: dict[int, pd.DataFrame], grids: pd.DataFrame) -> list[str]:
    """一時の表へ送り、入れ替えて、投入後の確認をする（呼び出し側のトランザクションの中）。崩れた確認の名前を返す。"""
    cur.execute("set statement_timeout = 0")
    started = time.time()
    sent = stage(cur, tables, grids)
    staged = time.time()
    swap(cur)
    print(f"一時の表へ送る {sent / 1024 / 1024:,.0f}MB・{staged - started:.0f} 秒／入れ替え {time.time() - staged:.0f} 秒")
    return run_post_load_checks(cur, tables, grids)


def main() -> int:
    parser = argparse.ArgumentParser(description="メッシュのセルの値を DB へ入れる（261208 PR-1）")
    parser.add_argument("--dsn", help="既定は .env の SUPABASE_DB_URL（本番）。手元の PostgreSQL で試すときに渡す")
    args = parser.parse_args()
    tables, grids = read_tables(), read_grids()
    with connect(args.dsn) as conn:
        with conn.cursor() as cur:
            problems = preflight_problems(cur)
            if problems:
                print("\n".join(["送る前の確かめが崩れた（何もしていない）:", *problems]))
                return 1
            failures = load(cur, tables, grids)
            checked = time.time()
            if failures:
                conn.rollback()
                print(f"投入後の確認が崩れたのでロールバックした：{failures}")
                return 1
        conn.commit()
    print(f"コミットした（確認のあと確定まで {time.time() - checked:.1f} 秒）")
    vacuum_and_report(args.dsn)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

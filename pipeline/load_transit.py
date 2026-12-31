"""まちごとの「来る路線の数」を DB に入れる（2026-12-31・PR-2 DB と API・冪等・投入後の確認つき）。

`build_transit.py`・`backtest_transit.py`・`transit_official.py` が書いた `data/derived/transit/` を、migration `20261231200000_transit.sql` の 8 つの表へ
入れる。表の形にそろえるのは `transit_db_tables.py`。時刻表を取り直したときも、これを流し直せば全部が入れ替わる（8 つの表の数字はいつもそろっている）。

守り（`load_mesh_cells.py` と同じ作り）：

1. 送る前に、ファイルの中と、ファイルどうしのつじつま（人の合計・路線とまちのつながり）と、DB の列の並びと、上りの速さを見る。だめなら何もしない
2. 一時の表（`stage_*`・トランザクションの終わりで消える）へ COPY する。本物の表はロックしない
3. 本物の 8 つの表をサーバの中で入れ替える（**delete** → insert … select）。表を空にしない（truncate しない）ので、読み手は待たされず、
   確定まで前の値を読む
4. 投入後の確認：行の数・列ごとの和と空の数 ＝ ファイル・ほかの表（駅の一覧・行政区域）とのつながり・関数で読んだ値 ＝ ファイル。
   1 つでも崩れたらロールバック（前の値のまま）
5. 確定のあと `vacuum (freeze, analyze)`（消した行の場所が、次の入れ替えで使い回される）

    python3 pipeline/load_transit.py                    # 本番（.env の SUPABASE_DB_URL）。約 130MB を送る
    python3 pipeline/load_transit.py --dsn "host=127.0.0.1 port=5546 user=postgres dbname=trial"   # 手元で試す
    python3 pipeline/load_transit.py --check-files      # DB につながず、ファイルのつじつまだけを見る
"""

from __future__ import annotations

import argparse
import io
import math
import sys
import time
from collections.abc import Iterator
from pathlib import Path

import pandas as pd
import psycopg

sys.path.insert(0, str(Path(__file__).resolve().parent))
from load_mesh_cells import CSV_CHUNK_ROWS, LOCK_TIMEOUT, MIN_UPLOAD_MB_PER_S, Check, connect, db_columns, upload_mb_per_s  # noqa: E402
from transit_db_tables import COLUMNS, problems_of, read_outputs, tables_of  # noqa: E402
from transit_rules import OUT_DIR  # noqa: E402

#: DB が自分で入れる列。
FILLED_BY_DB: dict[str, tuple[str, ...]] = {"transit_edition": ("loaded_at",)}
#: 入れる並び（まちのセルが続けて並ぶと、まちの地図が速い）。書いていない表は、ファイルの並び。
ORDER_BY: dict[str, str] = {"transit_cells": "order by muni_code nulls last, row, col", "transit_districts": "order by muni_code, district, line_no"}
#: 和を比べるときの許し（足し算の順番の違いだけ・相対）と、空のしるし。
SUM_RELATIVE_TOLERANCE, NULL = 1e-9, "\\N"
#: 投入後に、関数で読んでファイルと比べるまちの数（人の多い順）。
CHECKED_TOWNS = 5

Tables = dict[str, pd.DataFrame]


# --- 送る前 ----------------------------------------------------------------------------------------------


def schema_problems(cur: psycopg.Cursor) -> list[str]:
    """DB の表の列が決まりと同じ並びか。"""
    problems = []
    for table, columns in COLUMNS.items():
        found = db_columns(cur, table)
        if not found:
            problems.append(f"public.{table} が無い（migration 20261231200000_transit.sql を先に当てる）")
        elif found != [*columns, *FILLED_BY_DB.get(table, ())]:
            problems.append(f"public.{table} の列が決まりと違う")
    return problems


def preflight_problems(cur: psycopg.Cursor) -> list[str]:
    """列の並びと、上りの速さ（どちらも何も書かない）。"""
    if problems := schema_problems(cur):
        return problems
    speed = upload_mb_per_s(cur)
    print(f"上りの速さ：{speed:.1f} MB/秒")
    return [] if speed >= MIN_UPLOAD_MB_PER_S else [f"上りが {MIN_UPLOAD_MB_PER_S} MB/秒より遅い（{speed:.2f}）"]


# --- 送る・入れ替える -------------------------------------------------------------------------------------


def csv_chunks(table: pd.DataFrame) -> Iterator[bytes]:
    for start in range(0, len(table), CSV_CHUNK_ROWS):
        buffer = io.StringIO()
        table.iloc[start:start + CSV_CHUNK_ROWS].to_csv(buffer, index=False, header=False, na_rep=NULL)
        yield buffer.getvalue().encode("utf-8")


def stage(cur: psycopg.Cursor, tables: Tables) -> int:
    """一時の表へ COPY する。送った大きさ（バイト）を返す。"""
    sent = 0
    for name, table in tables.items():
        cur.execute(f"create temp table stage_{name} on commit drop as select {', '.join(COLUMNS[name])} from public.{name} with no data")
        with cur.copy(f"copy stage_{name} from stdin with (format csv, null '{NULL}')") as copy:
            for chunk in csv_chunks(table):
                copy.write(chunk)
                sent += len(chunk)
    return sent


def swap(cur: psycopg.Cursor) -> None:
    """本物の表を、一時の表の中身に入れ替える。参照する表から消し、参照される表から入れる（`COLUMNS` は参照される表が先）。"""
    cur.execute(f"set local lock_timeout = '{LOCK_TIMEOUT}'")
    for name in reversed(COLUMNS):
        cur.execute(f"delete from public.{name}")
    for name, columns in COLUMNS.items():
        listed = ", ".join(columns)
        cur.execute(f"insert into public.{name} ({listed}) select {listed} from stage_{name} {ORDER_BY.get(name, '')}")


# --- 投入後の確認 ------------------------------------------------------------------------------------------


def text_columns(cur: psycopg.Cursor, name: str) -> set[str]:
    cur.execute("select column_name from information_schema.columns where table_schema = 'public' and table_name = %s and data_type = 'text'", (name,))
    return {column for (column,) in cur.fetchall()}


def expected_total(values: pd.Series, is_text: bool) -> float:
    """列の和。文字の列は、文字の数の和（途中で切れたり、文字が化けたりしていないかを見る）。"""
    return float(values.dropna().astype(str).str.len().sum()) if is_text else float(values.astype(float).sum())


def column_checks(cur: psycopg.Cursor, name: str, table: pd.DataFrame) -> list[Check]:
    """行の数・列ごとの値のある数・和（数の列は数の、文字の列は文字の数の）が、ファイルと同じ。"""
    texts = text_columns(cur, name)
    summed = [column for column in table.columns if column in texts or pd.api.types.is_numeric_dtype(table[column]) and not pd.api.types.is_bool_dtype(table[column])]
    counts = ", ".join(f"count({column})" for column in table.columns)
    totals = "".join(f", sum(length({column}))" if column in texts else f", sum({column}::double precision)" for column in summed)
    cur.execute(f"select count(*), {counts}{totals} from public.{name}")
    rows, *found = cur.fetchone()
    bad = [column for column, count in zip(table.columns, found, strict=False) if count != int(table[column].notna().sum())]
    bad += [f"{column}（和）" for column, total in zip(summed, found[len(table.columns):], strict=True)
            if not math.isclose(float(total or 0), expected_total(table[column], column in texts), rel_tol=SUM_RELATIVE_TOLERANCE, abs_tol=1e-6)]
    return [(f"{name}：行の数と、{len(table.columns)} 列の値のある数・和 ＝ ファイル", rows == len(table) and not bad, f"{rows:,} 行{bad[:3] or ''}")]


def kind_checks(cur: psycopg.Cursor, tables: Tables) -> list[Check]:
    """セルの分け方ごとの数が、ファイルと同じ（人の住むセルと、住んでいないセルに分けて）。"""
    cells = tables["transit_cells"]
    cur.execute("select kind, muni_code is not null, count(*) from public.transit_cells group by 1, 2")
    found = {(kind, inhabited): count for kind, inhabited, count in cur.fetchall()}
    expected = cells.groupby([cells["kind"], cells["muni_code"].notna()]).size().to_dict()
    return [("transit_cells：分け方ごとのセルの数 ＝ ファイル", found == expected, f"{len(found)} とおり")]


#: ほかの表とのつながり（外部キーを置いていないもの）：名前と、合わない行の数を数える SQL。
LINKS: tuple[tuple[str, str], ...] = (
    ("まちのコードが、行政区域の表にある", "select count(*) from public.transit_municipalities m where not exists (select 1 from public.areas a where a.key = 'muni:' || m.muni_code)"),
    ("国の一覧表のコードが、行政区域の表にある", "select count(*) from public.transit_official_list g where not exists (select 1 from public.areas a where a.key = 'muni:' || g.muni_code)"),
    ("列車の来ない駅が、駅の表にある", "select count(*) from public.transit_closed_stations c where not exists (select 1 from public.stations s where s.grp = c.grp and s.station_name = c.station_name)"),
    ("1 路線だけのセルに、その路線が来る",
     "select count(*) from public.transit_cells c where c.kind = 'one' and not exists (select 1 from public.transit_arrivals(c.arrivals) a where a.line_no = c.line_no and a.weekday is distinct from 0)"),
)


def link_checks(cur: psycopg.Cursor) -> list[Check]:
    checks = []
    for name, sql in LINKS:
        cur.execute(sql)
        (missing,) = cur.fetchone()
        checks.append((name, missing == 0, f"合わない {missing:,}"))
    return checks


def function_checks(cur: psycopg.Cursor, tables: Tables) -> list[Check]:
    """関数で読んだまち（人の多い順）の値・地区の数・セルの数が、ファイルと同じ。"""
    munis, districts, cells = (tables[name] for name in ("transit_municipalities", "transit_districts", "transit_cells"))
    wrong = []
    for row in munis.nlargest(CHECKED_TOWNS, "one").itertuples():
        cur.execute("select public.transit_municipality(%s)", (row.muni_code,))
        (found,) = cur.fetchone()
        shown = (found["one"], len(found["districts"]), len(found["lines"]), sum(len(keys) for keys in found["cells"].values()))
        if shown != (row.one, int((districts["muni_code"] == row.muni_code).sum()), row.lines, int((cells["muni_code"] == row.muni_code).sum())):
            wrong.append(f"{row.muni_code} {shown}")
    return [(f"関数 transit_municipality で読んだ値 ＝ ファイル（{CHECKED_TOWNS} まち）", not wrong, f"{wrong[:2]}")]


def run_post_load_checks(cur: psycopg.Cursor, tables: Tables) -> list[str]:
    checks = [check for name, table in tables.items() for check in column_checks(cur, name, table)]
    checks += [*kind_checks(cur, tables), *link_checks(cur), *function_checks(cur, tables)]
    for name, ok, detail in checks:
        print(f"  {'PASS' if ok else 'FAIL'}  {name}（{detail}）")
    return [name for name, ok, _ in checks if not ok]


# --- 本体 ------------------------------------------------------------------------------------------------


def load(cur: psycopg.Cursor, tables: Tables) -> list[str]:
    """一時の表へ送り、入れ替えて、投入後の確認をする（呼び出し側のトランザクションの中）。崩れた確認の名前を返す。"""
    cur.execute("set statement_timeout = 0")
    started = time.time()
    sent = stage(cur, tables)
    staged = time.time()
    swap(cur)
    print(f"一時の表へ送る {sent / 1024 / 1024:,.0f}MB・{staged - started:.0f} 秒／入れ替え {time.time() - staged:.0f} 秒")
    return run_post_load_checks(cur, tables)


def vacuum_and_report(dsn: str | None) -> None:
    """確定のあと：凍結と統計（トランザクションの外でしか流せない）・大きさ。"""
    with connect(dsn, autocommit=True) as conn, conn.cursor() as cur:
        cur.execute("set statement_timeout = 0")
        started = time.time()
        for name in COLUMNS:
            cur.execute(f"vacuum (freeze, analyze) public.{name}")
        print(f"  vacuum (freeze, analyze)：{time.time() - started:.0f} 秒")
        for name in COLUMNS:
            cur.execute("select pg_size_pretty(pg_relation_size(%s)), pg_size_pretty(pg_indexes_size(%s)), pg_size_pretty(pg_total_relation_size(%s))", (f"public.{name}",) * 3)
            heap, index, total = cur.fetchone()
            print(f"  public.{name}：表 {heap}・索引 {index}・合計 {total}")
        cur.execute("select pg_size_pretty(pg_database_size(current_database()))")
        print(f"  DB の大きさ：{cur.fetchone()[0]}")


def ready_tables(folder: Path) -> Tables:
    """ファイルを DB の形にし、つじつまを見る。崩れていれば止まる。"""
    tables = tables_of(read_outputs(folder))
    if problems := problems_of(tables):
        raise SystemExit("\n".join(["ファイルのつじつまが合わない（何もしていない）:", *problems]))
    print("ファイルのつじつま：" + "・".join(f"{name.removeprefix('transit_')} {len(table):,}" for name, table in tables.items()))
    return tables


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--dsn", help="既定は .env の SUPABASE_DB_URL（本番）。手元の PostgreSQL で試すときに渡す")
    parser.add_argument("--out", type=Path, default=OUT_DIR, help="数えた結果の場所（既定は data/derived/transit/）")
    parser.add_argument("--check-files", action="store_true", help="DB につながず、ファイルのつじつまだけを見る")
    args = parser.parse_args()
    tables = ready_tables(args.out)
    if args.check_files:
        return 0
    with connect(args.dsn) as conn:
        with conn.cursor() as cur:
            if problems := preflight_problems(cur):
                print("\n".join(["送る前の確かめが崩れた（何もしていない）:", *problems]))
                return 1
            failures = load(cur, tables)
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

"""住所（町丁目）の代表点の投入（2026-12-09・261208 PR-5）— towns.csv → Supabase（冪等・COPY・投入後の確認つき）。

`build_towns.ts` が書いた `data/derived/towns.csv` を `public.towns` へ入れる（migration `20261209063000_towns.sql` を先に当てる）。
作りは `load_mesh_cells.py` と同じ（2026-11-25 の事故の直し）：

1. 送る前に、表の列が決まりと同じかを見る（何も書かない）
2. 一時の表（トランザクションの終わりで消える）へ COPY する。本物の表はロックしない
3. 本物の表をサーバの中で入れ替える（truncate → insert … select・コードの順に）
4. 投入後の確認（件数・都道府県ごとの件数・鍵の照合・日吉本町三丁目・関数 4 つ）。1 つでも崩れたらロールバック（旧データのまま）
5. 確定のあと `vacuum (freeze, analyze)`

    npx -y tsx pipeline/build_towns.ts        # 先に作る（約 10 秒）
    python3 pipeline/load_towns.py            # 本番（.env の SUPABASE_DB_URL）。約 19MB を送る
    python3 pipeline/load_towns.py --dsn "host=127.0.0.1 port=5547 user=postgres dbname=towns"   # 手元で試す
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import sys
import time
from collections import Counter
from pathlib import Path

import psycopg

ROOT = Path(__file__).resolve().parents[1]
TOWNS_CSV = ROOT / "data" / "derived" / "towns.csv"

#: 表の列（`build_towns.ts` の TOWN_COLUMNS・migration の列と同じ並び・`towns_test.py` が 3 つを照合する）。
TOWN_COLUMNS: tuple[str, ...] = (
    "code", "pref_code", "pref_name", "muni_code", "muni_name", "name", "key", "kind", "lon", "lat",
)
#: 入れ替えの排他ロックを待つ上限（読み手が長く掴んでいたら待たずに落とす・`load_mesh_cells.py` と同じ）。
LOCK_TIMEOUT = "10s"
PREFECTURE_COUNT = 47
#: 確かめる 1 件（計画 付録 A）。
KNOWN_CODE = "141090030003"
KNOWN_ROW = ("日吉本町三丁目", "横浜市港北区", 139.637497, 35.549862)
#: 関数で確かめる前方一致（日吉本町は港北区に一〜六丁目）。
PREFIX_KEY = "日吉本町"
PREFIX_MUNI = "14109"
PREFIX_EXPECTED = 6

Check = tuple[str, bool, str]


def read_rows() -> list[dict[str, str]]:
    if not TOWNS_CSV.exists():
        raise SystemExit(f"{TOWNS_CSV.name} がありません。先に npx -y tsx pipeline/build_towns.ts を実行してください")
    with TOWNS_CSV.open(encoding="utf-8", newline="") as file:
        reader = csv.DictReader(file)
        if tuple(reader.fieldnames or ()) != TOWN_COLUMNS:
            raise SystemExit(f"{TOWNS_CSV.name} の列が決まりと違う（build_towns.ts を流し直す）")
        return list(reader)


def key_digest(pairs: list[tuple[str, str]]) -> str:
    """コード順の「コード 鍵」の並びの md5（ファイルと表で鍵が同じかを 1 つの値で比べる）。"""
    joined = "\n".join(f"{code} {key}" for code, key in sorted(pairs))
    return hashlib.md5(joined.encode("utf-8")).hexdigest()


def schema_problems(cur: psycopg.Cursor) -> list[str]:
    cur.execute("select column_name from information_schema.columns where table_schema = 'public' "
                "and table_name = 'towns' order by ordinal_position")
    columns = tuple(row[0] for row in cur.fetchall())
    if not columns:
        return ["public.towns が無い（migration 20261209063000 を先に当てる）"]
    return [] if columns == TOWN_COLUMNS else [f"public.towns の列が決まりと違う：{columns}"]


def stage(cur: psycopg.Cursor) -> int:
    """一時の表へ COPY する（本物の表はロックしない）。送った大きさ（バイト）を返す。"""
    cur.execute("create temp table stage_towns (like public.towns including defaults) on commit drop")
    body = TOWNS_CSV.read_bytes()
    columns = ", ".join(TOWN_COLUMNS)
    with cur.copy(f"copy stage_towns ({columns}) from stdin with (format csv, header true)") as copy:
        copy.write(body)
    return len(body)


def swap(cur: psycopg.Cursor) -> None:
    cur.execute(f"set local lock_timeout = '{LOCK_TIMEOUT}'")
    cur.execute("truncate public.towns")
    cur.execute("insert into public.towns select * from stage_towns order by code")


def count_checks(cur: psycopg.Cursor, rows: list[dict[str, str]]) -> list[Check]:
    cur.execute("select pref_code, count(*) from public.towns group by pref_code")
    in_table = dict(cur.fetchall())
    in_file = Counter(row["pref_code"] for row in rows)
    cur.execute("select code, key from public.towns")
    table_digest = key_digest(cur.fetchall())
    file_digest = key_digest([(row["code"], row["key"]) for row in rows])
    return [
        ("件数がファイルと同じ", sum(in_table.values()) == len(rows), f"{sum(in_table.values()):,} / {len(rows):,}"),
        ("都道府県が 47", len(in_table) == PREFECTURE_COUNT, f"{len(in_table)}"),
        ("都道府県ごとの件数がファイルと同じ", in_table == dict(in_file), f"違う都道府県 {sorted(set(in_table.items()) ^ set(in_file.items()))[:3]}"),
        ("鍵がファイルと同じ（コードと鍵の並びの md5）", table_digest == file_digest, f"{table_digest[:8]} / {file_digest[:8]}"),
    ]


def function_checks(cur: psycopg.Cursor) -> list[Check]:
    cur.execute("select name, muni_name, lon, lat from public.towns_by_codes(array[%s])", (KNOWN_CODE,))
    known = cur.fetchone()
    cur.execute("select count(*), min(name), max(name) from public.search_towns(%s, array[%s], null, null, null, 50)",
                (PREFIX_KEY, PREFIX_MUNI))
    prefix_count, first, last = cur.fetchone()
    cur.execute("select count(*) from public.towns_by_keys(array['日吉本町三丁目', '本町一丁目'])")
    by_keys = cur.fetchone()[0]
    cur.execute("select jsonb_array_length(public.town_municipalities())")
    munis = cur.fetchone()[0]
    return [
        ("日吉本町三丁目（コードで引く）", known == KNOWN_ROW, f"{known}"),
        ("日吉本町の前方一致（港北区で一〜六丁目）", prefix_count == PREFIX_EXPECTED, f"{prefix_count} 件（{first}〜{last}）"),
        ("鍵の完全一致（日吉本町三丁目 1・本町一丁目は複数）", by_keys > 2, f"{by_keys} 件"),
        ("市区町村の一覧", munis > 1500, f"{munis}"),
    ]


def run_post_load_checks(cur: psycopg.Cursor, rows: list[dict[str, str]]) -> list[str]:
    checks = [*count_checks(cur, rows), *function_checks(cur)]
    for name, ok, detail in checks:
        print(f"  {'PASS' if ok else 'FAIL'}  {name}（{detail}）")
    return [name for name, ok, _ in checks if not ok]


def connect(dsn: str | None, autocommit: bool = False) -> psycopg.Connection:
    """既定は本番（`load_to_supabase.db_params`）。dsn を渡すと手元の DB。"""
    if dsn is not None:
        return psycopg.connect(dsn, autocommit=autocommit)
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from load_to_supabase import db_params  # noqa: E402

    return psycopg.connect(**db_params(), autocommit=autocommit)


def vacuum_and_report(dsn: str | None) -> None:
    with connect(dsn, autocommit=True) as conn, conn.cursor() as cur:
        cur.execute("set statement_timeout = 0")
        cur.execute("vacuum (freeze, analyze) public.towns")
        cur.execute("select pg_size_pretty(pg_relation_size('public.towns')), "
                    "pg_size_pretty(pg_indexes_size('public.towns')), pg_size_pretty(pg_total_relation_size('public.towns'))")
        heap, index, total = cur.fetchone()
        print(f"  public.towns：表 {heap}・索引 {index}・合計 {total}")
        cur.execute("select pg_size_pretty(pg_database_size(current_database()))")
        print(f"  DB の大きさ：{cur.fetchone()[0]}")


def main() -> int:
    parser = argparse.ArgumentParser(description="町丁目の代表点を DB へ入れる（261208 PR-5）")
    parser.add_argument("--dsn", help="既定は .env の SUPABASE_DB_URL（本番）。手元の PostgreSQL で試すときに渡す")
    args = parser.parse_args()
    rows = read_rows()
    with connect(args.dsn) as conn:
        with conn.cursor() as cur:
            problems = schema_problems(cur)
            if problems:
                print("\n".join(["送る前の確かめが崩れた（何もしていない）:", *problems]))
                return 1
            cur.execute("set statement_timeout = 0")
            started = time.time()
            sent = stage(cur)
            staged = time.time()
            swap(cur)
            print(f"一時の表へ送る {sent / 1024 / 1024:,.1f}MB・{staged - started:.0f} 秒／入れ替え {time.time() - staged:.0f} 秒")
            failures = run_post_load_checks(cur, rows)
            if failures:
                conn.rollback()
                print(f"投入後の確認が崩れたのでロールバックした：{failures}")
                return 1
        conn.commit()
    print("コミットした")
    vacuum_and_report(args.dsn)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

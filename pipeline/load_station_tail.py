"""駅の値のうち、カタログの途中から後ろの列だけを、本番を止めずに入れ替える（2026-12-23・261222 PR-1・計画書 §7.3）。

駅の値（station_values）の列の番号（metric_columns.id）は、カタログの並びそのもの。カタログの途中に列を足すと、そこから後ろの列の
番号が全部ずれる。2025 年の人口の 48 列は中古マンションの 110 列の手前に入る（PR-2）ので、`load_to_supabase.py --append`（末尾に
足すだけ）は使えない。全部の入れ直し（`load_to_supabase.py`）は、表を空にしてから手元の Mac で数百万行を送るので、そのあいだ
アプリの読み手が全部待たされ、3 秒で打ち切られて失敗する。駅の水害の表（station_hazard）も空になる。

そこで、**DB とカタログの並びが初めて食い違う列から後ろだけ**を、1 つのトランザクションで入れ替える：

1. 確かめる（読むだけ）：入れ替えるのが、足した CSV の列（年齢・2025 年の人口・中古マンション）だけ・駅の並びが CSV と同じ
2. 送る：後ろの列の値を一時の表へ COPY する（生きた表には触らない）
3. 入れ替える：後ろの列の値と metric_columns の行を消し、カタログの並びで入れ直す。手前の列の meta がカタログと違えば直す
4. 確かめる（確定の前）：後ろの列ごとの行数と値の和が送ったものと同じ・手前の列ごとの行数と station_hazard の行数が変わらない・
   metric_columns がカタログと同じ。崩れたら取り消す → 確定 → vacuum

消すのは行だけ（表を空にしない）なので、読み手は確定まで前の値を読む。列の番号が変わっても、アプリは key で引くので困らない。

    python3 pipeline/load_station_tail.py --dry-run        # 送らずに、どこから入れ替えるかと送る数だけ見る
    python3 pipeline/load_station_tail.py                  # 本番（.env の SUPABASE_DB_URL。**了承をいただいてから**）
    python3 pipeline/load_station_tail.py --from condo70   # この列から後ろを入れ替える（並びが同じで、値だけ作り直したとき）
    python3 pipeline/load_station_tail.py --dsn "host=127.0.0.1 port=5546 dbname=trial user=postgres"   # 手元の DB

**戻すとき**：カタログと CSV を前のものに戻して、同じものを流す（DB の列がカタログより多くても、食い違う所から後ろを入れ直す）。
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from dataclasses import dataclass
from pathlib import Path

import pandas as pd
import psycopg

sys.path.insert(0, str(Path(__file__).resolve().parent))
from load_to_supabase import assert_stations_match, melt_values, numeric_value_keys, read_dataset  # noqa: E402
from station_columns import extra_columns  # noqa: E402
from station_values_swap import LOCK_TIMEOUT, LoadError, connect, finish, insert_staged, stage, value_problems  # noqa: E402

Entry = dict[str, object]


@dataclass(frozen=True)
class Swap:
    """入れ替えの中身。`first_id` から後ろの、DB の列を消して、カタログの項目と値を入れる。"""

    first_id: int
    entries: list[Entry]  # カタログの全部の項目（並びが列の番号）
    values: pd.DataFrame  # 送る値（column_id・station_id・value）
    dropped_columns: int  # 消す DB の列の数
    stale_meta: dict[int, Entry]  # 手前の列のうち、meta がカタログと違うもの

    @property
    def block(self) -> list[Entry]:
        """入れ直すカタログの項目。"""
        return self.entries[self.first_id - 1 :]

    @property
    def nothing_to_do(self) -> bool:
        return not self.block and self.dropped_columns == 0 and not self.stale_meta


# --- どこから入れ替えるか ---------------------------------------------------------------------


def movable_from(entries: list[Entry]) -> int:
    """入れ替えてよい最初の列の番号（足した CSV の最初の列）。手前はノートブックの列（約 600 万行）で、ここでは動かさない。"""
    extra = set(extra_columns())
    return next((number for number, entry in enumerate(entries, start=1) if entry["key"] in extra), len(entries) + 1)


def first_difference(stored: list[tuple[int, str]], entries: list[Entry]) -> int:
    """DB の列（id・key）とカタログの並びが、初めて食い違う列の番号（同じなら、最後の列の次）。"""
    wanted = [(number, str(entry["key"])) for number, entry in enumerate(entries, start=1)]
    same = next((at for at, (have, want) in enumerate(zip(stored, wanted)) if have != want), min(len(stored), len(wanted)))
    return same + 1


def first_column(stored: list[tuple[int, str]], entries: list[Entry], from_key: str | None) -> int:
    """入れ替える最初の列。`--from` を渡せば、その列（食い違いより後ろは不可）。"""
    different, movable = first_difference(stored, entries), movable_from(entries)
    if different < movable:
        raise LoadError(f"ノートブックの列（1〜{movable - 1}）が DB と違う（{different} 番目から）。後ろだけの入れ替えでは直せない")
    if from_key is None:
        return different
    chosen = next((number for number, entry in enumerate(entries, start=1) if entry["key"] == from_key), None)
    if chosen is None or not movable <= chosen <= different:
        raise LoadError(f"--from {from_key}：入れ替えられる列でない（{movable} 番目から、食い違いのある {different} 番目まで）")
    return chosen


# --- DB を読む -------------------------------------------------------------------------


def stored_columns(cur: psycopg.Cursor) -> list[tuple[int, str, Entry]]:
    cur.execute("select id, key, meta from public.metric_columns order by id")
    return cur.fetchall()


def column_counts(cur: psycopg.Cursor, below: int) -> dict[int, int]:
    """`below` より手前の列ごとの行数。"""
    cur.execute("select column_id, count(*) from public.station_values where column_id < %s group by column_id", (below,))
    return dict(cur.fetchall())


def hazard_rows(cur: psycopg.Cursor) -> int:
    cur.execute("select count(*) from public.station_hazard")
    return int(cur.fetchone()[0])


def plan(cur: psycopg.Cursor, from_key: str | None) -> Swap:
    """CSV・カタログ・DB から、入れ替えの中身を決める（読むだけ）。"""
    table, entries, id_of = read_dataset()
    stored = stored_columns(cur)
    first_id = first_column([(number, key) for number, key, _ in stored], entries, from_key)
    assert_stations_match(cur, table)
    keys = numeric_value_keys(table, [str(entry["key"]) for entry in entries[first_id - 1 :]])
    long, _ = melt_values(table, keys, entries, id_of)
    values = long.rename(columns={"__sid": "station_id"}).astype({"value": float}).sort_values(["column_id", "station_id"], ignore_index=True)
    stale = {number: entries[number - 1] for number, _, meta in stored if number < first_id and meta != entries[number - 1]}
    return Swap(first_id, entries, values, len(stored) - (first_id - 1), stale)


# --- 入れ替える ------------------------------------------------------------------------


def swap(cur: psycopg.Cursor, change: Swap) -> tuple[int, int]:
    """後ろの列を消して、カタログの並びで入れ直す（消した値・入れた値の行数）。手前の列は meta だけを直す。"""
    cur.execute(f"set local lock_timeout = '{LOCK_TIMEOUT}'")
    cur.execute("delete from public.station_values where column_id >= %s", (change.first_id,))
    deleted = cur.rowcount
    cur.execute("delete from public.metric_columns where id >= %s", (change.first_id,))
    with cur.copy("copy public.metric_columns (id, key, meta) from stdin") as copy:
        for number, entry in enumerate(change.block, start=change.first_id):
            copy.write_row([number, entry["key"], json.dumps(entry, ensure_ascii=False)])
    for number, entry in change.stale_meta.items():
        cur.execute("update public.metric_columns set meta = %s::jsonb where id = %s", (json.dumps(entry, ensure_ascii=False), number))
    return deleted, insert_staged(cur)


def problems_after(cur: psycopg.Cursor, change: Swap, head: dict[int, int], hazard: int) -> list[str]:
    """確定の前の確かめ。食い違いの言い方を返す（空なら合格）。"""
    problems = value_problems(cur, change.values, change.first_id)
    if column_counts(cur, change.first_id) != head:
        problems.append("手前の列の行数が変わった")
    if hazard_rows(cur) != hazard:
        problems.append("station_hazard の行数が変わった")
    if stored_columns(cur) != [(number, entry["key"], entry) for number, entry in enumerate(change.entries, start=1)]:
        problems.append("metric_columns がカタログと違う")
    return problems


def run(conn: psycopg.Connection, from_key: str | None, dry_run: bool) -> int:
    """確かめて、送って、入れ替える（1 つのトランザクション）。"""
    with conn.cursor() as cur:
        cur.execute("set statement_timeout = 0")
        change = plan(cur, from_key)
        print(f"{change.first_id} 番目から後ろ：DB の {change.dropped_columns} 列を消し、カタログの {len(change.block)} 列・{len(change.values):,} 行を入れる"
              f"（meta を直す手前の列 {len(change.stale_meta)}）")
        if change.nothing_to_do:
            print("  何も入れ替えない：DB の列はカタログと同じ。値だけ作り直したときは --from で最初の列を渡す（例 --from pop_2025_500m）")
            return 0
        if dry_run:
            print("  何もしていない（--dry-run）")
            return 0
        head, hazard = column_counts(cur, change.first_id), hazard_rows(cur)
        started = time.time()
        stage(cur, change.values)
        staged = time.time()
        deleted, inserted = swap(cur, change)
        problems = problems_after(cur, change, head, hazard)
    if problems:
        conn.rollback()
        raise LoadError("確定の前の確かめで食い違い（入れ替えは取り消した）: " + "・".join(problems))
    conn.commit()
    print(f"✓ 入れ替えた：送る {staged - started:.1f} 秒・入れ替えと確かめ {time.time() - staged:.1f} 秒・消した値 {deleted:,} 行・入れた値 {inserted:,} 行")
    print(f"  DB {finish(conn)}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--dsn", default=None, help="手元の DB に入れるときの接続（既定は .env の SUPABASE_DB_URL）")
    parser.add_argument("--from", dest="from_key", default=None, help="この key の列から後ろを入れ替える（既定は、DB とカタログが初めて食い違う列）")
    parser.add_argument("--dry-run", action="store_true", help="送らずに、入れ替えの中身だけ見る")
    args = parser.parse_args()
    try:
        with connect(args.dsn) as conn:
            return run(conn, args.from_key, args.dry_run)
    except (LoadError, psycopg.errors.LockNotAvailable) as error:
        print(f"止めました: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())

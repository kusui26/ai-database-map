"""中古マンションの列（カタログの condo の項目）を DB に入れる・入れ替える（2026-12-10・PR-2 指標・計画書 261210 §3.11・§9）。

四半期ごとの更新（D-10）で変わるのは、中古マンションの値と期間の言い方（カタログの meta）だけで、key は変わらない（年が進むと
推移の列が増える）。全体の入れ直し（`load_to_supabase.py`）は重く、`station_hazard` も空にする（11/25 の記録）ので、
**中古マンションの列だけを入れ替える**：

1. 確かめる：カタログの中古マンションの項目は末尾にある・DB の metric_columns のうち中古マンションでない行がカタログの同じ位置と
   (id, key) で一致する（ほかの id を動かさない）・stations の並びが `station_dataset.csv` と同じ（station_id の並び）
2. 送る：中古マンションの値（縦持ち・空とフラグの 0 は送らない）を**一時の表**へ COPY する。生きた表には触らない
   （生きた表を空にしてから手元から送ると、上りが遅いときに 2 分の上限で止まる・11/25 の教訓）
3. 入れ替える（同じトランザクション・数秒）：中古マンションの station_values を消す → metric_columns の中古マンションの行を消して、
   カタログの位置の id で入れ直す（meta はカタログの項目のまま）→ 一時の表から station_values へ
4. 確かめる（確定の前）：列ごとの行数と値の和が送ったものと同じ（値は real＝float4 に丸めて比べる）・ほかの列の行数が変わらない
   → 確定 → vacuum（analyze つき・入れ替えで消した行の場所を空ける）

入れ替えの間に生きた表を待たせないよう、消す前に `lock_timeout` を 10 秒にする（待つくらいなら止める・11/25 の教訓）。
消すのは行だけ（表を空にしない）なので、読む側は入れ替えの間も前の値を読める。

    python3 pipeline/load_condo_prices.py --dry-run                 # 送らずに、送る数と DB のいまの状態だけ見る
    python3 pipeline/load_condo_prices.py                           # 本番（.env の SUPABASE_DB_URL。**了承をいただいてから**）
    python3 pipeline/load_condo_prices.py --remove                  # 中古マンションの列を外す（戻すとき。**了承をいただいてから**）
    python3 pipeline/load_condo_prices.py --dsn "host=127.0.0.1 port=5546 dbname=condo user=postgres"   # 手元の DB
"""

from __future__ import annotations

import argparse
import io
import json
import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd
import psycopg

sys.path.insert(0, str(Path(__file__).resolve().parent))
from condo_rules import COLUMNS_CSV  # noqa: E402
from load_to_supabase import CATALOG_PATH, db_params  # noqa: E402
from station_columns import JOIN_KEY, STATION_DATASET_CSV  # noqa: E402

CATEGORY = "condo"
COPY_CHUNK = 100_000
#: 生きた表の行を消す前に待つ上限（待たせるくらいなら止める）。
LOCK_TIMEOUT = "10s"
#: 値の和を比べるときの相対の許し（float4 の値を float8 で足す順の違いだけ）。
SUM_RELATIVE_TOLERANCE = 1e-9


class LoadError(RuntimeError):
    """入れ替えの前提が崩れている（ほかの id が動く・駅の並びが違う・数が合わない）。"""


def condo_block(entries: list[dict[str, object]]) -> tuple[int, list[dict[str, object]]]:
    """カタログの中古マンションの項目（末尾に並んでいること）。（最初の id, 項目）を返す。"""
    first = next((i for i, entry in enumerate(entries) if entry["category"] == CATEGORY), None)
    if first is None:
        raise LoadError("カタログに中古マンションの項目が無い（先に python3 pipeline/build_catalog.py）")
    block = entries[first:]
    if any(entry["category"] != CATEGORY for entry in block):
        raise LoadError("中古マンションの項目がカタログの末尾にまとまっていない（ほかの id が動く）")
    return first + 1, block


def long_values(block: list[dict[str, object]], first_id: int) -> pd.DataFrame:
    """送る値（column_id, station_id, value）。station_id は `station_dataset.csv` の行の順。空とフラグの 0 は送らない。"""
    stations = pd.read_csv(STATION_DATASET_CSV, usecols=[JOIN_KEY])[JOIN_KEY]
    table = pd.read_csv(COLUMNS_CSV)
    keys = [str(entry["key"]) for entry in block]
    if list(table.columns) != [JOIN_KEY, *keys]:
        raise LoadError(f"{COLUMNS_CSV.name} の列がカタログと違う（作り直してください）")
    if table[JOIN_KEY].duplicated().any() or set(table[JOIN_KEY]) != set(stations):
        raise LoadError(f"{COLUMNS_CSV.name} の駅が {STATION_DATASET_CSV.name} と違う")
    station_id = pd.Series(np.arange(1, len(stations) + 1), index=stations)
    long = table.melt(id_vars=JOIN_KEY, var_name="key", value_name="value").dropna(subset=["value"])
    flags = {str(entry["key"]) for entry in block if entry["kind"] == "flag"}
    long = long[~(long["key"].isin(flags) & (long["value"] == 0))]
    column_id = {key: first_id + offset for offset, key in enumerate(keys)}
    return pd.DataFrame(
        {
            "column_id": long["key"].map(column_id).astype("int32"),
            "station_id": long[JOIN_KEY].map(station_id).astype("int32"),
            "value": long["value"].astype(float),
        }
    ).sort_values(["column_id", "station_id"], ignore_index=True)


def check_database(cur: psycopg.Cursor, entries: list[dict[str, object]], first_id: int) -> dict[str, int]:
    """DB の前提：中古マンションでない行がカタログの同じ位置と一致・駅の並びが CSV と同じ。いまの数も返す。"""
    cur.execute("select id, key, meta ->> 'category' from public.metric_columns order by id")
    rows = cur.fetchall()
    others = [(row[0], row[1]) for row in rows if row[2] != CATEGORY]
    want = [(i, str(entry["key"])) for i, entry in enumerate(entries[: first_id - 1], start=1)]
    if others != want:
        raise LoadError(f"DB の中古マンションでない列がカタログとずれている（db {len(others)} 行・catalog {len(want)} 行）")
    cur.execute("select id, grp from public.stations order by id")
    stations = [row[1] for row in cur.fetchall()]
    expected = pd.read_csv(STATION_DATASET_CSV, usecols=[JOIN_KEY])[JOIN_KEY].tolist()
    if stations != expected:
        raise LoadError("stations の並びが station_dataset.csv と違う（station_id がずれる）")
    cur.execute(
        "select count(*) filter (where column_id < %s), count(*) filter (where column_id >= %s) from public.station_values",
        (first_id, first_id),
    )
    other_values, condo_values = cur.fetchone()
    return {"condoColumns": len(rows) - len(others), "otherValues": int(other_values), "condoValues": int(condo_values)}


def stage(cur: psycopg.Cursor, long: pd.DataFrame) -> None:
    """一時の表へ送る（生きた表には触らない）。"""
    cur.execute("create temp table condo_values (column_id smallint, station_id smallint, value double precision) on commit drop")
    with cur.copy("copy condo_values (column_id, station_id, value) from stdin with (format csv)") as copy:
        for start in range(0, len(long), COPY_CHUNK):
            buffer = io.StringIO()
            long.iloc[start : start + COPY_CHUNK].to_csv(buffer, index=False, header=False)
            copy.write(buffer.getvalue())


def remove(cur: psycopg.Cursor) -> int:
    """中古マンションの列（値 → 列の行の順・外部キー）を消す。消した値の行数。"""
    cur.execute(f"set local lock_timeout = '{LOCK_TIMEOUT}'")
    cur.execute(
        "delete from public.station_values where column_id in "
        "(select id from public.metric_columns where meta ->> 'category' = %s)",
        (CATEGORY,),
    )
    deleted = cur.rowcount
    cur.execute("delete from public.metric_columns where meta ->> 'category' = %s", (CATEGORY,))
    return deleted


def swap(cur: psycopg.Cursor, block: list[dict[str, object]], first_id: int) -> tuple[int, int]:
    """中古マンションの列を入れ替える（消した値の行数・入れた値の行数）。"""
    deleted = remove(cur)
    with cur.copy("copy public.metric_columns (id, key, meta) from stdin") as copy:
        for offset, entry in enumerate(block):
            copy.write_row([first_id + offset, entry["key"], json.dumps(entry, ensure_ascii=False)])
    cur.execute("insert into public.station_values (column_id, station_id, value) select column_id, station_id, value from condo_values")
    return deleted, cur.rowcount


def stored_type(cur: psycopg.Cursor) -> str:
    cur.execute(
        "select format_type(atttypid, atttypmod) from pg_attribute "
        "where attrelid = 'public.station_values'::regclass and attname = 'value' and attnum > 0"
    )
    return str(cur.fetchone()[0])


def verify(cur: psycopg.Cursor, long: pd.DataFrame, before: dict[str, int], first_id: int) -> list[str]:
    """確定の前に：列ごとの行数と値の和が送ったものと同じ・ほかの列の行数が変わらない。食い違いの言い方を返す（空なら合格）。"""
    values = long["value"].astype("float32").astype(float) if stored_type(cur) == "real" else long["value"]
    expected = long.assign(value=values).groupby("column_id")["value"].agg(["size", "sum"])
    cur.execute(
        "select column_id, count(*), sum(value::float8) from public.station_values where column_id >= %s group by column_id",
        (first_id,),
    )
    got = pd.DataFrame(cur.fetchall(), columns=["column_id", "size", "sum"]).set_index("column_id")
    problems = []
    if set(got.index) != set(expected.index):
        problems.append(f"列の集合が違う（db {len(got)}・送った {len(expected)}）")
    joined = expected.join(got, rsuffix="_db", how="inner")
    bad_size = joined[joined["size"] != joined["size_db"]]
    bad_sum = joined[(joined["sum"] - joined["sum_db"]).abs() > SUM_RELATIVE_TOLERANCE * joined["sum"].abs().clip(lower=1)]
    if len(bad_size):
        problems.append(f"行数が違う列 {bad_size.index[:5].tolist()}")
    if len(bad_sum):
        problems.append(f"値の和が違う列 {bad_sum.index[:5].tolist()}")
    cur.execute("select count(*) from public.station_values where column_id < %s", (first_id,))
    if int(cur.fetchone()[0]) != before["otherValues"]:
        problems.append("ほかの列の行数が変わった")
    return problems


def connect(dsn: str | None) -> psycopg.Connection:
    return psycopg.connect(dsn) if dsn else psycopg.connect(**db_params())


def finish(conn: psycopg.Connection) -> str:
    """確定のあと：入れ替えで消した行の場所を空けて統計を取り直す（四半期ごと）。DB の大きさを返す。"""
    conn.autocommit = True
    with conn.cursor() as cur:
        cur.execute("vacuum (analyze) public.station_values")
        cur.execute("vacuum (analyze) public.metric_columns")
        cur.execute("select pg_size_pretty(pg_database_size(current_database()))")
        return str(cur.fetchone()[0])


def remove_block(conn: psycopg.Connection, before: dict[str, int]) -> int:
    """`--remove`：中古マンションの列を外す（ほかの列の行数が変わらないことを確かめてから確定）。"""
    with conn.cursor() as cur:
        deleted = remove(cur)
        cur.execute("select count(*) from public.station_values")
        if int(cur.fetchone()[0]) != before["otherValues"]:
            raise LoadError("外したあとの行数がほかの列の行数と合わない（取り消した）")
    conn.commit()
    print(f"✓ 外した：値 {deleted:,} 行・列 {before['condoColumns']}・DB {finish(conn)}")
    return 0


def first_condo_id(entries: list[dict[str, object]]) -> int:
    """中古マンションの最初の id（＝中古マンションでない項目の数 + 1）。カタログに中古マンションが無くても決まる（外すとき）。"""
    return 1 + sum(1 for entry in entries if entry["category"] != CATEGORY)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--dsn", default=None, help="手元の DB に入れるときの接続（既定は .env の SUPABASE_DB_URL）")
    parser.add_argument("--dry-run", action="store_true", help="送らずに、送る数と DB のいまの状態だけ見る")
    parser.add_argument("--remove", action="store_true", help="中古マンションの列を外す（戻すとき）")
    args = parser.parse_args()
    entries = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))["entries"]
    try:
        if args.remove:
            with connect(args.dsn) as conn:
                with conn.cursor() as cur:
                    cur.execute("set statement_timeout = 0")
                    before = check_database(cur, entries, first_condo_id(entries))
                return remove_block(conn, before)
        first_id, block = condo_block(entries)
        long = long_values(block, first_id)
        print(f"中古マンション {len(block)} 列（id {first_id}〜{first_id + len(block) - 1}）・送る値 {len(long):,} 行")
        with connect(args.dsn) as conn:
            with conn.cursor() as cur:
                cur.execute("set statement_timeout = 0")
                before = check_database(cur, entries, first_id)
                print(f"DB のいま：中古マンションの列 {before['condoColumns']}・その値 {before['condoValues']:,} 行・ほかの値 {before['otherValues']:,} 行")
                if args.dry_run:
                    return 0
            with conn.cursor() as cur:
                started = time.time()
                stage(cur, long)
                print(f"  一時の表へ {len(long):,} 行（{time.time() - started:.1f} 秒）")
                deleted, inserted = swap(cur, block, first_id)
                problems = verify(cur, long, before, first_id)
                if problems:
                    raise LoadError("確定の前の確かめで食い違い（入れ替えは取り消した）: " + "・".join(problems))
            conn.commit()
            size = finish(conn)
    except (LoadError, psycopg.errors.LockNotAvailable) as error:
        print(f"止めました: {error}", file=sys.stderr)
        return 1
    print(f"✓ 入れ替えた：消した値 {deleted:,} 行・入れた値 {inserted:,} 行・{time.time() - started:.1f} 秒・DB {size}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

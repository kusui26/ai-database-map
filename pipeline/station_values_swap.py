"""駅の値（station_values）の、カタログの後ろの列だけを入れ替える部品（2026-12-23・261222 PR-1）。

`load_condo_prices.py`（四半期ごとに中古マンションの列だけ）と `load_station_tail.py`（カタログの途中に列を足したときに、そこから
後ろの列ぜんぶ）が使う。どちらも、値を**一時の表**へ送り、行だけを消して入れる。生きた表を空にしない（truncate しない）ので、
アプリの読み手は確定まで前の値を読む。
"""

from __future__ import annotations

import io

import pandas as pd
import psycopg

from load_to_supabase import db_params

COPY_CHUNK = 100_000
#: 生きた表の行を消す前に待つ上限（待たせるくらいなら止める）。
LOCK_TIMEOUT = "10s"
#: 値の和を比べるときの相対の許し（float4 の値を float8 で足す順の違いだけ）。
SUM_RELATIVE_TOLERANCE = 1e-9
#: 送る値（column_id・station_id・value）を置く一時の表（トランザクションの終わりで消える）。
STAGE_TABLE = "stage_station_values"


class LoadError(RuntimeError):
    """入れ替えの前提が崩れている（ほかの id が動く・駅の並びが違う・数が合わない）。"""


def connect(dsn: str | None) -> psycopg.Connection:
    """既定は本番（`.env` の SUPABASE_DB_URL）。dsn を渡すと手元の DB（値を丸めずに受け取る設定は同じ）。"""
    if dsn is None:
        return psycopg.connect(**db_params())
    if not dsn.strip():
        raise LoadError("--dsn が空（変数の入れ忘れ）。本番に入れるときは --dsn を付けない")
    return psycopg.connect(dsn, options="-c extra_float_digits=3")


def stage(cur: psycopg.Cursor, long: pd.DataFrame) -> None:
    """一時の表へ送る（生きた表には触らない）。"""
    cur.execute(f"create temp table {STAGE_TABLE} (column_id smallint, station_id smallint, value double precision) on commit drop")
    with cur.copy(f"copy {STAGE_TABLE} (column_id, station_id, value) from stdin with (format csv)") as copy:
        for start in range(0, len(long), COPY_CHUNK):
            buffer = io.StringIO()
            long.iloc[start : start + COPY_CHUNK].to_csv(buffer, index=False, header=False)
            copy.write(buffer.getvalue())


def insert_staged(cur: psycopg.Cursor) -> int:
    """一時の表の値を station_values へ入れる（入れた行数）。"""
    cur.execute(f"insert into public.station_values (column_id, station_id, value) select column_id, station_id, value from {STAGE_TABLE}")
    return cur.rowcount


def stored_type(cur: psycopg.Cursor) -> str:
    cur.execute(
        "select format_type(atttypid, atttypmod) from pg_attribute "
        "where attrelid = 'public.station_values'::regclass and attname = 'value' and attnum > 0"
    )
    return str(cur.fetchone()[0])


def value_problems(cur: psycopg.Cursor, long: pd.DataFrame, first_id: int) -> list[str]:
    """`first_id` から後ろの列ごとの行数と値の和が、送ったものと同じ。食い違いの言い方を返す（空なら合格）。"""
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
    return problems


def finish(conn: psycopg.Connection) -> str:
    """確定のあと：入れ替えで消した行の場所を空けて統計を取り直す。DB の大きさを返す。"""
    conn.autocommit = True
    with conn.cursor() as cur:
        cur.execute("vacuum (analyze) public.station_values")
        cur.execute("vacuum (analyze) public.metric_columns")
        cur.execute("select pg_size_pretty(pg_database_size(current_database()))")
        return str(cur.fetchone()[0])

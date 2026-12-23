"""2025 年の人口の列の投入の黄金テスト（2026-12-23・261222 PR-2・計画書 §12・§13）。

`load_station_tail.py` が入れた 2025 年の人口の 48 列（人口 6・増減率 36・参考値の印 6）を、**全駅・全列・全セル**で
`station_pop_2025.csv` と照らし、アプリが使う関数（RPC）を通しても同じ値・同じ順位になるかを確かめる。

1. `metric_columns`：全部の行がカタログの位置（id）・key・meta と一致・48 列は年齢の後ろ（875〜922）
2. 値：48 列が CSV と 1 セル残らず一致（`station_values.value` が float4 なら float4 の値どうし・許容誤差なし）。印の 0 には行が無い
3. 駅の束（`station_bundle`・駅の画面）：計画書 §5.5 の駅の人口・増減率・印。いちばん行の多い駅でも、PostgREST の 1 回の上限（1,000 行）に収まる
4. 順位（`rank_by_column_page`）：「人口が増えた駅」の上位が CSV から並べたものと同じ。**参考値の印の付いた駅は順位から外れない**
   （印は注意だけ・D-10。母数の小さい駅だけが外れる）
5. 県内の位置（`station_profile_ranks`・駅の概要）：勝どきの人口と増減率の順位が、CSV から数えたものと同じ
6. REST（`--rest`・本番だけ）：anon の PostgREST から順位が同じ

地点の 2025 年は `golden_point_mesh_test.py`、沿線の 2025 年は `golden_area_values_test.py` が、駅の値と比べる。

    python3 pipeline/golden_pop_2025_test.py --dsn "host=127.0.0.1 port=5546 dbname=trial user=postgres"   # 手元の DB
    python3 pipeline/golden_pop_2025_test.py --rest                                                        # 本番（読むだけ・REST も）
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import psycopg

sys.path.insert(0, str(Path(__file__).resolve().parent))
from golden_condo_test import Checks, rest  # noqa: E402
from golden_station_age_test import column_problems, fetch_column_values  # noqa: E402
from load_to_supabase import CATALOG_PATH, value_column_type  # noqa: E402
from station_columns import JOIN_KEY, STATION_POP_2025_CSV, read_station_columns  # noqa: E402
from station_values_swap import connect  # noqa: E402
from validate_pop_2025 import KNOWN  # noqa: E402

FIRST_ID, LAST_ID = 875, 922
RADIUS_NAMES: tuple[str, ...] = ("500m", "1km", "2km")
GROWTH_KEY, LOWBASE_KEY, POOLED_KEY = "pop_gr_2025_2020_1km", "pop_lowbase_2020_1km", "pop_pooled_2025_1km"
RANK_LIMIT = 50
PROFILE_STATION = "勝どき#0"
STATEMENT_TIMEOUT = "180s"
#: PostgREST が 1 回に返す行の上限（Supabase の既定・`db-max-rows`）。`station_bundle` は 1 駅の値を 1 行ずつ返すので、超えた列は駅の画面から
#: 黙って消える。いまは最大 891 行。次に列を足すとき（駅の年齢 2025 など・計画書 §9.2）に気づけるよう、余裕を残して落とす。
POSTGREST_MAX_ROWS = 1000
BUNDLE_HEADROOM = 50


def check_columns(checks: Checks, cur: psycopg.Cursor, entries: list[dict], keys: list[str]) -> None:
    cur.execute("select id, key, meta from public.metric_columns order by id")
    rows = cur.fetchall()
    same = [(row[0], row[1], row[2]) for row in rows] == [(at, str(entry["key"]), entry) for at, entry in enumerate(entries, start=1)]
    checks.add(same, f"metric_columns：全 {len(entries):,} 行がカタログの位置（id）・key・meta と一致", f"DB {len(rows):,} 行")
    here = [entry["key"] for entry in entries[FIRST_ID - 1 : LAST_ID]]
    checks.add(here == keys, f"2025 年の人口の {len(keys)} 列は {FIRST_ID}〜{LAST_ID} 番目（CSV の並び）", f"{here[:2]} … {here[-1:]}")


def check_values(checks: Checks, cur: psycopg.Cursor, table: pd.DataFrame, keys: list[str]) -> None:
    value_type = value_column_type(cur)
    db = fetch_column_values(cur, FIRST_ID, LAST_ID)
    by_column = {number: part.set_index("grp")["value"] for number, part in db.groupby("column_id")}
    empty = pd.Series(dtype="float64")
    problems = [column_problems(key, table[key], by_column.get(FIRST_ID + at, empty), value_type, key.startswith("pop_pooled_"))
                for at, key in enumerate(keys)]
    problems = [problem for problem in problems if problem]
    checks.add(not problems and len(db) > 0, f"値：{len(keys)} 列 × {len(table):,} 駅の全セルが CSV と一致（{value_type}・許容誤差なし・{len(db):,} 行）", "; ".join(problems[:3]))


def check_bundle(checks: Checks, cur: psycopg.Cursor, table: pd.DataFrame) -> None:
    """駅の画面が読む束：計画書 §5.5 の駅の人口と、すべての列（空のセルと印の 0 は無い）。"""
    wrong = []
    for grp, people in KNOWN.items():
        cur.execute("select key, value from public.station_bundle(%s)", (grp,))
        got = {key: float(np.float32(value)) for key, value in cur.fetchall() if key in table.columns}
        want = {key: float(np.float32(value)) for key, value in table.loc[grp].items()
                if pd.notna(value) and not (key.startswith("pop_pooled_") and value == 0)}
        if got != want or tuple(int(got[f"pop_2025_{name}"]) for name in RADIUS_NAMES) != people:
            wrong.append(grp)
    checks.add(not wrong, f"駅の束（station_bundle）：計画書 §5.5 の {len(KNOWN)} 駅の人口と、2025 年の列の全部", f"違う {wrong}")


def check_bundle_size(checks: Checks, cur: psycopg.Cursor) -> None:
    """駅の束の行数：PostgREST は 1 回に返す行を黙って切る。列を足すたびに近づくので、余裕を残しているかを見る。"""
    cur.execute("select s.grp, count(*) from public.station_values v join public.stations s on s.id = v.station_id group by s.grp order by count(*) desc limit 1")
    grp, count = cur.fetchone()
    cur.execute("select count(*) from public.station_bundle(%s)", (grp,))
    rows = cur.fetchone()[0]
    checks.add(rows == count and rows <= POSTGREST_MAX_ROWS - BUNDLE_HEADROOM,
               f"駅の束：いちばん行の多い駅でも {POSTGREST_MAX_ROWS - BUNDLE_HEADROOM} 行まで（PostgREST は {POSTGREST_MAX_ROWS} 行で黙って切る）", f"{grp} {rows} 行")


def expected_ranking(table: pd.DataFrame, lowbase: pd.Series) -> pd.Series:
    """CSV から並べた「人口が増えた駅」（母数の小さい駅を外す。参考値の印では外さない・値の大きい順）。"""
    values = table[GROWTH_KEY].dropna()
    return values[lowbase.reindex(values.index) != 1].sort_values(ascending=False, kind="mergesort")


def check_ranking(checks: Checks, cur: psycopg.Cursor, table: pd.DataFrame, lowbase: pd.Series) -> None:
    cur.execute("select public.rank_by_column_page(column_key => %s, dir => 'desc', lim => %s, exclude_lown => true)", (GROWTH_KEY, RANK_LIMIT))
    page = cur.fetchone()[0]
    want = expected_ranking(table, lowbase)
    got = [round(float(row["value"]), 1) for row in page["rows"]]
    checks.add(got == [round(float(value), 1) for value in want.head(RANK_LIMIT)] and page["total"] == len(want),
               f"順位（rank_by_column_page）：{GROWTH_KEY}（母数の小さい駅を除く）の上位 {RANK_LIMIT} 駅と件数",
               f"件数 {page['total']:,}（CSV {len(want):,}）・1 位 {page['rows'][0]['grp']} {got[0]}")
    pooled = table[POOLED_KEY] == 1
    shown = [row["grp"] for row in page["rows"] if pooled[row["grp"]]]
    checks.add(len(shown) == int(pooled[want.head(RANK_LIMIT).index].sum()) and len(shown) > 0,
               "参考値の印の付いた駅は、順位から外れない（印は注意だけ）", f"上位 {RANK_LIMIT} に {len(shown)} 駅（{shown[:3]}）")


def check_profile_ranks(checks: Checks, cur: psycopg.Cursor, table: pd.DataFrame, prefecture: pd.Series) -> None:
    keys = ["pop_2025_1km", GROWTH_KEY]
    cur.execute("select key, pref_rank, pref_total from public.station_profile_ranks(%s, %s, null)", (PROFILE_STATION, keys))
    got = {key: (rank, total) for key, rank, total in cur.fetchall()}
    peers = table[prefecture.reindex(table.index) == prefecture[PROFILE_STATION]]
    want = {key: (1 + int((peers[key].dropna().astype("float32") > np.float32(peers.loc[PROFILE_STATION, key])).sum()), int(peers[key].notna().sum()))
            for key in keys}
    checks.add(got == want, f"県内の位置（station_profile_ranks）：{PROFILE_STATION} の人口と増減率", f"{got}")


def check_rest(checks: Checks, cur: psycopg.Cursor) -> None:
    arguments = {"column_key": GROWTH_KEY, "dir": "desc", "lim": 10, "exclude_lown": True}
    cur.execute("select public.rank_by_column_page(column_key => %(column_key)s, dir => %(dir)s, lim => %(lim)s, exclude_lown => %(exclude_lown)s)", arguments)
    direct = cur.fetchone()[0]
    checks.add(rest("rank_by_column_page", arguments) == direct, "REST（anon）：順位が直接の SQL と同じ", f"1 位 {direct['rows'][0]['grp']}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--dsn", default=None, help="手元の DB（既定は .env の SUPABASE_DB_URL＝本番・読むだけ）")
    parser.add_argument("--rest", action="store_true", help="anon の PostgREST でも確かめる（本番だけ）")
    args = parser.parse_args()
    entries = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))["entries"]
    table = pd.read_csv(STATION_POP_2025_CSV).set_index(JOIN_KEY)
    others = read_station_columns([LOWBASE_KEY, "prefecture"])
    checks = Checks()
    with connect(args.dsn) as conn, conn.cursor() as cur:
        cur.execute("set default_transaction_read_only = on")
        cur.execute(f"set statement_timeout = '{STATEMENT_TIMEOUT}'")
        conn.commit()
        check_columns(checks, cur, entries, list(table.columns))
        check_values(checks, cur, table, list(table.columns))
        check_bundle(checks, cur, table)
        check_bundle_size(checks, cur)
        check_ranking(checks, cur, table, others[LOWBASE_KEY])
        check_profile_ranks(checks, cur, table, others["prefecture"])
        if args.rest:
            check_rest(checks, cur)
    print(f"\n{checks.total - checks.failed}/{checks.total} PASS")
    return 1 if checks.failed else 0


if __name__ == "__main__":
    raise SystemExit(main())

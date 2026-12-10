"""中古マンションの列の投入の黄金テスト（2026-12-10・PR-2 指標・計画書 261210 §11・§12）。

`load_condo_prices.py` が入れた中古マンションの列を、**全駅・全列・全セル**で `station_condo_columns.csv` と照らし、
関数（RPC）を通しても同じ値・同じ順位になるかを確かめる。

1. `metric_columns`：中古マンションの行がカタログの末尾の項目と id・key・meta（期間の言い方まで）で一致・ほかの行もカタログの位置と一致
2. 値：中古マンションの列の値が CSV と 1 セル残らず一致（`station_values.value` が float4 なら float4 の値どうし・許容誤差なし）。
   空のセルとフラグの 0 には行が無い・フラグの行は 1 だけ
3. 駅の束（`station_bundle`）：日吉ほかの駅の中古マンションの値が CSV と同じ
4. 順位（`rank_by_column`）：東京都の 70㎡換算の上位 10 駅・⚠ を除いたときの件数・5 年の増減率の上位が、CSV から並べたものと同じ
5. 県内の位置（`station_profile_ranks`）：日吉の 70㎡換算の県内の順位と駅の数が、CSV から数えたものと同じ
6. REST（`--rest`・本番だけ）：anon の PostgREST から順位が同じ

    python3 pipeline/golden_condo_test.py --dsn "host=127.0.0.1 port=5546 dbname=condo user=postgres"   # 手元の DB
    python3 pipeline/golden_condo_test.py --rest                                                         # 本番（REST も）
"""

from __future__ import annotations

import argparse
import io
import json
import re
import sys
import urllib.request
from pathlib import Path

import numpy as np
import pandas as pd
import psycopg

sys.path.insert(0, str(Path(__file__).resolve().parent))
from condo_rules import COLUMNS_CSV  # noqa: E402
from load_to_supabase import CATALOG_PATH, db_params, value_column_type  # noqa: E402
from station_columns import JOIN_KEY, STATION_DATASET_CSV  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
BUNDLE_STATIONS = ("日吉#1", "武蔵小杉#0", "豊洲#0", "永田町#0", "江戸川台#0")
RANK_PREFECTURE = "東京都"
RANK_LIMIT = 10


class Checks:
    def __init__(self) -> None:
        self.failed = 0
        self.total = 0

    def add(self, ok: bool, name: str, detail: str = "") -> None:
        self.total += 1
        self.failed += 0 if ok else 1
        print(f"{'PASS' if ok else 'FAIL'}  {name}{'  ' + detail if detail else ''}")


def stored(values: pd.Series, value_type: str) -> pd.Series:
    """DB に入る精度の値（real なら float4 に丸めた値）。"""
    return values.astype("float32").astype(float) if value_type == "real" else values.astype(float)


def fetch_condo_values(cur: psycopg.Cursor, first_id: int) -> pd.DataFrame:
    sql = (
        "copy (select s.grp, v.column_id, v.value from public.station_values v join public.stations s on s.id = v.station_id "
        f"where v.column_id >= {int(first_id)}) to stdout with (format csv)"
    )
    buffer = io.BytesIO()
    with cur.copy(sql) as copy:
        for chunk in copy:
            buffer.write(chunk)
    buffer.seek(0)
    return pd.read_csv(buffer, names=["grp", "column_id", "value"], dtype={"grp": str})


def check_columns(checks: Checks, cur: psycopg.Cursor, entries: list[dict[str, object]]) -> int:
    cur.execute("select id, key, meta from public.metric_columns order by id")
    rows = cur.fetchall()
    first = next(i for i, entry in enumerate(entries) if entry["category"] == "condo") + 1
    same_ids = [(row[0], row[1]) for row in rows] == [(i, str(entry["key"])) for i, entry in enumerate(entries, start=1)]
    checks.add(same_ids, f"metric_columns：全 {len(entries)} 行がカタログの位置（id）と key で一致", f"DB {len(rows)} 行")
    condo_meta_ok = all(row[2] == entries[row[0] - 1] for row in rows if row[0] >= first)
    checks.add(condo_meta_ok, f"metric_columns：中古マンションの {len(entries) - first + 1} 行の meta がカタログの項目と同じ（期間の言い方まで）",
               f"id {first}〜{len(entries)}")
    return first


def check_values(checks: Checks, cur: psycopg.Cursor, entries: list[dict[str, object]], first: int) -> pd.DataFrame:
    """全セルの照合。CSV（grp × key）を返す。"""
    table = pd.read_csv(COLUMNS_CSV).set_index(JOIN_KEY)
    keys = [str(entry["key"]) for entry in entries[first - 1 :]]
    flags = {str(entry["key"]) for entry in entries[first - 1 :] if entry["kind"] == "flag"}
    value_type = value_column_type(cur)
    db = fetch_condo_values(cur, first)
    db["key"] = db["column_id"].map({first + i: key for i, key in enumerate(keys)})
    expected = table.reset_index().melt(id_vars=JOIN_KEY, var_name="key", value_name="value").dropna(subset=["value"])
    expected = expected[~(expected["key"].isin(flags) & (expected["value"] == 0))]
    expected["value"] = stored(expected["value"], value_type)
    merged = expected.merge(db[["grp", "key", "value"]], left_on=[JOIN_KEY, "key"], right_on=["grp", "key"], how="outer",
                            suffixes=("_csv", "_db"), indicator=True)
    missing = int((merged["_merge"] == "left_only").sum())
    extra = int((merged["_merge"] == "right_only").sum())
    both = merged[merged["_merge"] == "both"]
    # DB の文字の出力は float4 を短く書く（「6433.2」）ので、読み戻した値も float4 にしてから比べる（どちらも同じ float4 になるはず）
    different = int((stored(both["value_csv"], value_type) != stored(both["value_db"], value_type)).sum())
    checks.add(missing == 0 and extra == 0 and different == 0,
               f"値：中古マンションの全セル（{len(expected):,} 個）が CSV と一致（{value_type}・許容誤差なし）",
               f"足りない {missing}・余分 {extra}・違う {different}")
    flag_values = db[db["key"].isin(flags)]["value"]
    checks.add(bool((flag_values == 1).all()), "値：フラグの行は 1 だけ（0 は行を作らない）", f"{len(flag_values):,} 行")
    return table


def check_bundle(checks: Checks, cur: psycopg.Cursor, table: pd.DataFrame, value_type: str) -> None:
    wrong = []
    for grp in BUNDLE_STATIONS:
        cur.execute("select key, value from public.station_bundle(%s)", (grp,))
        # 関数は float4 を 15 桁の文字で返す（25.7000007629395）ので、両方を float4 にしてから比べる
        bundle = {key: float(np.float32(value)) if value_type == "real" else float(value)
                  for key, value in cur.fetchall() if key.startswith("condo")}
        row = table.loc[grp]
        expected = {key: float(np.float32(value)) if value_type == "real" else float(value)
                    for key, value in row.items() if pd.notna(value) and not ("_lown" in key and value == 0)}
        if bundle != expected:
            wrong.append(grp)
    checks.add(not wrong, f"駅の束（station_bundle）：{len(BUNDLE_STATIONS)} 駅の中古マンションの値が CSV と同じ", f"違う {wrong}" if wrong else "")


def expected_ranking(table: pd.DataFrame, key: str, flag: str, exclude: bool, stations: pd.DataFrame) -> pd.Series:
    """CSV から並べた順位（都道府県で絞り、⚠ を除くときは除き、値の大きい順・同じ値は grp の順）。"""
    values = table[key].dropna()
    values = values[values.index.isin(stations.index[stations["prefecture"] == RANK_PREFECTURE])]
    if exclude:
        values = values[table.loc[values.index, flag] != 1]
    return values.sort_values(ascending=False, kind="mergesort")


def check_ranking(checks: Checks, cur: psycopg.Cursor, table: pd.DataFrame, value_type: str) -> None:
    stations = pd.read_csv(STATION_DATASET_CSV, usecols=[JOIN_KEY, "prefecture"]).set_index(JOIN_KEY)
    for key, flag, exclude in (("condo70", "condo_lown", False), ("condo70", "condo_lown", True), ("condo70_gr_5y", "condo70_gr_lown_5y", True)):
        cur.execute("select grp, value, total from public.rank_by_column(%s, %s, 'desc', %s, 0, %s)",
                    (key, [RANK_PREFECTURE], RANK_LIMIT, exclude))
        rows = cur.fetchall()
        want = expected_ranking(table, key, flag, exclude, stations)
        got_values = [round(float(row[1]), 4) for row in rows]
        want_values = [round(float(np.float32(v)) if value_type == "real" else float(v), 4) for v in want.head(RANK_LIMIT)]
        total = rows[0][2] if rows else 0
        checks.add(got_values == want_values and total == len(want),
                   f"順位（rank_by_column）：{RANK_PREFECTURE}の {key}（⚠ を{'除く' if exclude else '含む'}）の上位 {RANK_LIMIT} 駅と件数",
                   f"件数 {total}（CSV {len(want)}）・1 位 {rows[0][0] if rows else '—'}")


def check_profile_rank(checks: Checks, cur: psycopg.Cursor, table: pd.DataFrame) -> None:
    stations = pd.read_csv(STATION_DATASET_CSV, usecols=[JOIN_KEY, "prefecture"]).set_index(JOIN_KEY)
    grp = BUNDLE_STATIONS[0]
    cur.execute("select pref_rank, pref_total from public.station_profile_ranks(%s, %s, null)", (grp, ["condo70"]))
    rank, total = cur.fetchone()
    peers = table["condo70"].dropna()
    peers = peers[peers.index.isin(stations.index[stations["prefecture"] == stations.loc[grp, "prefecture"]])]
    want_rank = 1 + int((peers.astype("float32") > np.float32(peers.loc[grp])).sum())
    checks.add((rank, total) == (want_rank, len(peers)), f"県内の位置（station_profile_ranks）：{grp} の 70㎡換算",
               f"{total} 駅中 {rank} 位（CSV {len(peers)} 駅中 {want_rank} 位）")


def rest(fn: str, args: dict[str, object]) -> object:
    env = (ROOT / ".env").read_text(encoding="utf-8")
    url = re.search(r"^SUPABASE_URL=(.*)$", env, re.M).group(1).strip().strip('"')
    key = re.search(r"^SUPABASE_ANON_KEY=(.*)$", env, re.M).group(1).strip().strip('"')
    request = urllib.request.Request(
        f"{url}/rest/v1/rpc/{fn}", data=json.dumps(args).encode(), method="POST",
        headers={"apikey": key, "Authorization": f"Bearer {key}", "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(request, timeout=60) as response:
        return json.load(response)


def check_rest(checks: Checks, cur: psycopg.Cursor) -> None:
    cur.execute("select grp, value from public.rank_by_column('condo70', %s, 'desc', 5, 0, true)", ([RANK_PREFECTURE],))
    direct = [(row[0], round(row[1], 4)) for row in cur.fetchall()]
    ranked = rest("rank_by_column", {"column_key": "condo70", "prefs": [RANK_PREFECTURE], "lim": 5, "exclude_lown": True})
    via_rest = [(row["grp"], round(row["value"], 4)) for row in ranked] if isinstance(ranked, list) else []
    checks.add(via_rest == direct, "REST（anon）：順位が直接の SQL と同じ", f"1 位 {via_rest[0][0] if via_rest else '—'}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--dsn", default=None, help="手元の DB（既定は .env の SUPABASE_DB_URL＝本番）")
    parser.add_argument("--rest", action="store_true", help="anon の PostgREST でも確かめる（本番だけ）")
    args = parser.parse_args()
    entries = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))["entries"]
    checks = Checks()
    with (psycopg.connect(args.dsn) if args.dsn else psycopg.connect(**db_params())) as conn, conn.cursor() as cur:
        cur.execute("set statement_timeout = '180s'")
        first = check_columns(checks, cur, entries)
        table = check_values(checks, cur, entries, first)
        value_type = value_column_type(cur)
        check_bundle(checks, cur, table, value_type)
        check_ranking(checks, cur, table, value_type)
        check_profile_rank(checks, cur, table)
        if args.rest:
            check_rest(checks, cur)
    print(f"\n{checks.total - checks.failed}/{checks.total} PASS")
    return 1 if checks.failed else 0


if __name__ == "__main__":
    raise SystemExit(main())

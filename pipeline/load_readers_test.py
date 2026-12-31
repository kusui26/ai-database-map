"""投入のあいだ、アプリの読み手が失敗しないことを、手元の DB で確かめる（2026-12-23・261222 PR-1・計画書 §7.3・§13）。

手元の DB（全 migration とデータを入れたもの）へ投入のスクリプトを流しながら、アプリと同じ役割（anon）と同じ上限（3 秒）で、
5 つの読み方を続ける。1 回でも失敗するか、**途中の中身**（投入の前とも後とも違うもの）を読んだら落とす。

- 駅の値：関数 `station_bundle`（駅の画面）
- 地点のカード：関数 `point_mesh_values`
- 区域の値：`area_values`（エリアの要約）
- まちのバスと、場所のバス：関数 `transit_municipality`・`transit_point`

    python3 pipeline/load_readers_test.py --dsn "host=127.0.0.1 port=5546 dbname=trial user=postgres"              # 4 つの投入を順に
    python3 pipeline/load_readers_test.py --dsn "…" --only tail   # tail（駅の値の後ろ）・mesh（セル）・area（区域と沿線）・transit（バスの路線）

本番では流さない（接続先が手元でなければ止まる）。表を空にしてから入れる投入（truncate）は、このテストで落ちる。
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path

import psycopg
from psycopg.conninfo import conninfo_to_dict

sys.path.insert(0, str(Path(__file__).resolve().parent))
from load_to_supabase import CATALOG_PATH  # noqa: E402

PIPELINE = Path(__file__).resolve().parent
LOCAL_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})
#: アプリの読み手（anon）の、1 つの文の上限。
STATEMENT_TIMEOUT = "3s"
#: 読む間隔（秒）と、投入の前後にも読み続ける時間（秒）。
READ_INTERVAL_S = 0.2
MARGIN_S = 2.0
#: いちばん待った読み手に許す時間（ミリ秒）。上限の 3 秒に近づくなら、作り方を見直す。
SLOWEST_MS = 1500.0
#: 読み手と、その SQL（1 行 1 列を返す。投入の前と後で変わってよいが、途中の中身は見えないこと）。
READERS: dict[str, str] = {
    "駅の値": "select count(*) || '/' || sum(value)::numeric(20,2) from public.station_bundle('勝どき#0')",
    "地点のカード": "select md5((public.point_mesh_values(139.77748, 35.65917, 2000) -> 'values')::text)",
    "区域の値": "select count(*) || '/' || sum(value)::numeric(20,2) from public.area_values",
    "まちのバス": "select md5(public.transit_municipality('22209')::text)",
    "場所のバス": "select md5(public.transit_point(132.95, 32.78)::text)",
}
#: 投入の種類 → スクリプト。
LOADERS: dict[str, str] = {"tail": "load_station_tail.py", "mesh": "load_mesh_cells.py", "area": "load_area_values.py", "transit": "load_transit.py"}
#: DB の列がカタログと同じとき（値だけの入れ替えを試すとき）に、tail が入れ替える最初の列。
TAIL_FROM = "condo70"
SEARCH_PATH = '"$user", public, extensions'


@dataclass
class Reading:
    """1 つの読み手の記録。"""

    seen: list[str] = field(default_factory=list)
    waits_ms: list[float] = field(default_factory=list)
    failures: list[str] = field(default_factory=list)


def connect(dsn: str) -> psycopg.Connection:
    """アプリと同じ役割と上限の接続（役割の設定は手元の DB に無いので、ここで付ける）。"""
    conn = psycopg.connect(dsn, autocommit=True, options=f"-c statement_timeout={STATEMENT_TIMEOUT}")
    conn.execute(f"set search_path = {SEARCH_PATH}")
    conn.execute("set role anon")
    return conn


def read_until(stop: threading.Event, dsn: str, sql: str, record: Reading) -> None:
    """止めるまで読み続ける。"""
    with connect(dsn) as conn:
        while not stop.is_set():
            started = time.perf_counter()
            try:
                record.seen.append(str(conn.execute(sql).fetchone()[0]))
            except psycopg.Error as error:
                record.failures.append(type(error).__name__)
            record.waits_ms.append((time.perf_counter() - started) * 1000)
            stop.wait(READ_INTERVAL_S)


def one_value(dsn: str, sql: str) -> str:
    """投入の前後の中身（上限なし）。"""
    with psycopg.connect(dsn, autocommit=True) as conn:
        conn.execute(f"set search_path = {SEARCH_PATH}")
        return str(conn.execute(sql).fetchone()[0])


def run_while_reading(dsn: str, command: list[str]) -> tuple[int, dict[str, Reading]]:
    """投入を流しながら、読み手を走らせる。投入の終了コードと、読み手の記録。"""
    stop, records = threading.Event(), {name: Reading() for name in READERS}
    threads = [threading.Thread(target=read_until, args=(stop, dsn, READERS[name], record)) for name, record in records.items()]
    for thread in threads:
        thread.start()
    time.sleep(MARGIN_S)
    code = subprocess.run(command, check=False).returncode
    time.sleep(MARGIN_S)
    stop.set()
    for thread in threads:
        thread.join()
    return code, records


def problems_of(name: str, record: Reading, allowed: set[str]) -> list[str]:
    """失敗・途中の中身・待ちすぎ。"""
    problems = [f"{name}：{len(record.failures)} 回失敗（{sorted(set(record.failures))}）"] if record.failures else []
    halfway = set(record.seen) - allowed
    if halfway:
        problems.append(f"{name}：途中の中身を読んだ {sorted(halfway)[:3]}")
    if max(record.waits_ms) > SLOWEST_MS:
        problems.append(f"{name}：いちばん待った読み手が {max(record.waits_ms):,.0f} ミリ秒")
    return problems


def tail_arguments(dsn: str) -> list[str]:
    """駅の値の後ろの入れ替えの引数。カタログに列を足したあとなら、食い違う列から（引数なし）。同じなら中古マンションから。"""
    entries = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))["entries"]
    stored = one_value(dsn, "select string_agg(key, ',' order by id) from public.metric_columns")
    return ["--from", TAIL_FROM] if stored == ",".join(entry["key"] for entry in entries) else []


def check_loader(dsn: str, kind: str) -> list[str]:
    script, arguments = LOADERS[kind], tail_arguments(dsn) if kind == "tail" else []
    print(f"\n[{kind}] {script} {' '.join(arguments)}")
    hazard = one_value(dsn, "select count(*) from public.station_hazard")
    before = {name: one_value(dsn, sql) for name, sql in READERS.items()}
    code, records = run_while_reading(dsn, [sys.executable, str(PIPELINE / script), *arguments, "--dsn", dsn])
    after = {name: one_value(dsn, sql) for name, sql in READERS.items()}
    problems = [] if code == 0 else [f"投入が失敗した（終了コード {code}）"]
    if one_value(dsn, "select count(*) from public.station_hazard") != hazard:
        problems.append("station_hazard の行数が変わった")
    for name, record in records.items():
        waits = sorted(record.waits_ms)
        print(f"  {name}：読めた {len(record.seen)} 回・失敗 {len(record.failures)} 回・中央 {waits[len(waits) // 2]:.0f} ミリ秒・いちばん待った {waits[-1]:.0f} ミリ秒")
        problems += problems_of(name, record, {before[name], after[name]})
    return [f"{kind}：{problem}" for problem in problems]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--dsn", required=True, help="手元の DB の接続（本番は不可）")
    parser.add_argument("--only", choices=tuple(LOADERS), help="この投入だけ")
    args = parser.parse_args()
    if conninfo_to_dict(args.dsn).get("host") not in LOCAL_HOSTS:
        raise SystemExit("手元の DB（host=127.0.0.1）だけで流せます")
    problems = [problem for kind in LOADERS if args.only in (None, kind) for problem in check_loader(args.dsn, kind)]
    print("\n" + ("\n".join(["FAIL", *problems]) if problems else "PASS  投入のあいだ、読み手の失敗 0・途中の中身なし"))
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main())

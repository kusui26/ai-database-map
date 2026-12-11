"""順位表の 1 ページの関数（rank_by_column_page）の黄金テスト（2026-12-11・不動産 PR-3・計画書 261210 §6・§11.1）。

新しい関数を、いまの関数（rank_by_column）と、Python で並べ直した答えの両方と照らす（DB を読むだけ）。

1. 範囲も近い順も無いとき、rank_by_column と同じ順位表（駅・順位・値・⚠・距離・総件数）。違ってよいのは、rank_by_column が決めて
   いなかった**同じ値の駅の並び**だけ（新しい関数は grp で決める）
2. 範囲（value_min 以上・value_below より小さい）：範囲の中の駅の数・範囲の外の駅の数・並びが、絞り込みの中の全部の駅を Python で
   絞って並べたものと同じ。範囲の中の駅が 0 でも数を返す
3. 近い順：起点からの距離の順（同じ距離は値の順・grp）。行の距離は rank_by_column と同じ
4. 境目：DB にある値そのもの（float8 の正確な値）を渡すと、value_min はその値の駅を入れ、value_below は外す
5. ページをつなぐと、駅が重ならず抜けない（同じ値の駅が多い指標で）
6. REST（anon・`--rest`・本番だけ）：PostgREST から同じ答え

    python3 pipeline/golden_rank_page_test.py --dsn "host=127.0.0.1 port=5546 dbname=condo user=postgres"   # 手元の DB
    python3 pipeline/golden_rank_page_test.py --rest                                                          # 本番（読むだけ）
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import time
import urllib.request
from pathlib import Path

import psycopg

sys.path.insert(0, str(Path(__file__).resolve().parent))
from load_to_supabase import db_params  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
#: 大手町（東京都・千代田区）の座標は DB から引く。
OTEMACHI = "大手町#1"
#: 表示の刻みで作る閾値（`src/domain/metrics/bounds.ts` と同じ式・万円は 10）。
MAN_YEN_STEP = 10


class Checks:
    def __init__(self) -> None:
        self.failed = 0
        self.total = 0

    def add(self, ok: bool, name: str, detail: str = "") -> None:
        self.total += 1
        self.failed += 0 if ok else 1
        print(f"{'PASS' if ok else 'FAIL'}  {name}{'  ' + detail if detail else ''}")


def named(case: dict[str, object]) -> str:
    return ", ".join(f"{name} => %({name})s" for name in case)


def old_rows(cur: psycopg.Cursor, case: dict[str, object]) -> tuple[int, list[tuple]]:
    cur.execute(f"select coalesce(json_agg(r order by r.rank), '[]')::text from public.rank_by_column({named(case)}) r", case)
    rows = json.loads(cur.fetchone()[0])
    total = rows[0]["total"] if rows else 0
    return total, [(r["grp"], r["rank"], r["value"], r["flag_value"], r["dist_m"]) for r in rows]


def new_page(cur: psycopg.Cursor, case: dict[str, object]) -> dict:
    cur.execute(f"select public.rank_by_column_page({named(case)})::text", case)
    return json.loads(cur.fetchone()[0])


def page_rows(page: dict) -> list[tuple]:
    return [(r["grp"], r["rank"], r["value"], r["flag_value"], r["dist_m"]) for r in page["rows"]]


def ties_only(old: list[tuple], new: list[tuple]) -> bool:
    """同じ値の駅の並びだけの違いか（値の並びが同じ・ページの端に切られない同じ値の組は駅も同じ）。"""
    if [r[2] for r in old] != [r[2] for r in new]:
        return False
    groups = lambda rows: {value: {(r[0], r[3], r[4]) for r in rows if r[2] == value} for value in {r[2] for r in rows}}  # noqa: E731
    edge = {old[0][2], old[-1][2]} if old else set()
    g_old, g_new = groups(old), groups(new)
    return all(g_old[value] == g_new.get(value) for value in g_old if value not in edge)


EQUIVALENCE = [
    dict(column_key="pop_gr_2020_2015_1km"),
    dict(column_key="pop_gr_2020_2015_1km", dir="asc", lim=100, off=0),
    dict(column_key="pop_gr_2020_2015_1km", lim=100, off=100),
    dict(column_key="pop_gr_2020_2015_1km", exclude_lown=True, prefs=["東京都"]),
    dict(column_key="rate_covid", prefs=["神奈川県"], exclude_lown=True),
    dict(column_key="lp_med_2026_1km", muni="横浜市", dir="asc"),
    dict(column_key="pax_2024", ops=["東京地下鉄"], lim=100),
    dict(column_key="pop_2020_1km", routes=["東海道線"], lim=100),
    dict(column_key="pop_2020_1km", line_cds=[11302], lim=100),
    dict(column_key="pop_2020_2km", west=139.5, south=35.4, east=139.8, north=35.8, lim=100),
    dict(column_key="condo70", prefs=["東京都"], exclude_lown=True, lim=100, off=400),
    dict(column_key="condo70_gr_5y", dir="asc", lim=100),
    dict(column_key="pop65_share_2020_1km", prefs=["秋田県"]),
    dict(column_key="sales_dest_2021_1km", lim=100),
    dict(column_key="bus_n_1km", lim=100),
]


def check_equivalence(checks: Checks, cur: psycopg.Cursor, near: dict[str, float]) -> None:
    cases = [*EQUIVALENCE, dict(column_key="condo70", lim=100, **near), dict(column_key="pop_2020_1km", lim=100, **near)]
    same = ties = bad = 0
    for case in cases:
        total, old = old_rows(cur, case)
        page = new_page(cur, case)
        new = page_rows(page)
        if total == page["total"] and page["out_of_bounds"] == 0 and old == new:
            same += 1
        elif total == page["total"] and page["out_of_bounds"] == 0 and ties_only(old, new):
            ties += 1
        else:
            bad += 1
            print(f"      違う：{json.dumps(case, ensure_ascii=False)}")
    checks.add(bad == 0, f"範囲も近い順も無いとき rank_by_column と同じ（{len(cases)} 通り）", f"同じ {same}・同じ値の並びだけ違う {ties}・違う {bad}")


def all_in_scope(cur: psycopg.Cursor, case: dict[str, object]) -> list[dict]:
    """絞り込みの中の全部の駅（rank_by_column を 1 万行で・値・⚠・距離）。"""
    cur.execute(f"select coalesce(json_agg(r), '[]')::text from public.rank_by_column({named({**case, 'lim': 10000})}) r", {**case, "lim": 10000})
    return json.loads(cur.fetchone()[0])


def expected_order(rows: list[dict], value_min: float | None, value_below: float | None, sort_by: str, direction: str) -> tuple[list[str], int]:
    """Python で絞って並べた答え（駅の並び・範囲の外の数）。"""
    def inside(row: dict) -> bool:
        return (value_min is None or row["value"] >= value_min) and (value_below is None or row["value"] < value_below)
    sign = 1 if direction == "asc" else -1
    kept = [row for row in rows if inside(row)]
    key = (lambda r: (r["dist_m"], sign * r["value"], r["grp"])) if sort_by == "distance" else (lambda r: (sign * r["value"], r["grp"]))
    return [row["grp"] for row in sorted(kept, key=key)], len(rows) - len(kept)


def check_bounds_and_distance(checks: Checks, cur: psycopg.Cursor, near: dict[str, float]) -> None:
    cases = [
        ("大手町から 30km・6,000 万円以下・近い順", dict(column_key="condo70", **near), None, 6000 + MAN_YEN_STEP / 2, "distance", "desc"),
        ("大手町から 30km・7,000 万円以下・近い順", dict(column_key="condo70", **near), None, 7000 + MAN_YEN_STEP / 2, "distance", "desc"),
        ("大手町から 30km・3,000〜6,000 万円・値の順", dict(column_key="condo70", **near), 3000 - MAN_YEN_STEP / 2, 6000 + MAN_YEN_STEP / 2, "value", "asc"),
        ("大手町から 30km・⚠ を除く・5,000 万円以下・近い順", dict(column_key="condo70", exclude_lown=True, **near), None, 5000 + MAN_YEN_STEP / 2, "distance", "desc"),
        ("全国・5 年の増減率 −5.0〜0.0%", dict(column_key="condo70_gr_5y"), -5.05, 0.05, "value", "desc"),
        ("大手町から 30km・人口の近い順（範囲なし）", dict(column_key="pop_2020_1km", **near), None, None, "distance", "desc"),
        ("大手町から 30km・1,000 万円以下（ごく少ない）", dict(column_key="condo70", **near), None, 1000 + MAN_YEN_STEP / 2, "distance", "desc"),
        ("大手町から 30km・500 万円以下（0 駅でも数を返す）", dict(column_key="condo70", **near), None, 500 + MAN_YEN_STEP / 2, "distance", "desc"),
    ]
    for name, case, value_min, value_below, sort_by, direction in cases:
        rows = all_in_scope(cur, {**case, "dir": direction})
        want, want_out = expected_order(rows, value_min, value_below, sort_by, direction)
        page = new_page(cur, {**case, "dir": direction, "lim": 100, "value_min": value_min, "value_below": value_below, "sort_by": sort_by})
        got = [row["grp"] for row in page["rows"]]
        ranks_ok = [row["rank"] for row in page["rows"]] == list(range(1, len(got) + 1))
        checks.add(
            page["total"] == len(want) and page["out_of_bounds"] == want_out and got == want[:100] and ranks_ok,
            f"範囲・並び：{name}",
            f"範囲の中 {page['total']}（Python {len(want)}）・外 {page['out_of_bounds']}（Python {want_out}）・先頭 {got[:1]}",
        )


def check_exact_edges(checks: Checks, cur: psycopg.Cursor, near: dict[str, float]) -> None:
    """DB にある値ちょうどを境目に渡す（以上・より小さいの向きを確かめる。ほかの検査の閾値は刻みの半分で、値ちょうどには当たらない）。"""
    case = dict(column_key="condo70", **near)
    grps = [row["grp"] for row in all_in_scope(cur, case)]
    # 値は float8 の正確な値で読む（extra_float_digits = 0 のままだと有効 15 桁に丸まり、DB の値ちょうどを渡せない）
    cur.execute("set extra_float_digits = 3")
    cur.execute(
        "select s.grp, v.value::double precision from public.station_values v"
        " join public.stations s on s.id = v.station_id"
        " where v.column_id = (select id from public.metric_columns where key = %s) and s.grp = any(%s)",
        ("condo70", grps),
    )
    exact = dict(cur.fetchall())
    cur.execute("set extra_float_digits = 0")
    pivot_grp, pivot = sorted(exact.items(), key=lambda item: (item[1], item[0]))[len(exact) // 2]
    below = new_page(cur, {**case, "lim": 10000, "value_below": pivot})
    at_least = new_page(cur, {**case, "lim": 10000, "value_min": pivot})
    n_below = sum(1 for value in exact.values() if value < pivot)
    below_grps = {row["grp"] for row in below["rows"]}
    at_least_grps = {row["grp"] for row in at_least["rows"]}
    checks.add(
        len(exact) == len(grps)
        and pivot_grp not in below_grps
        and pivot_grp in at_least_grps
        and below["total"] == n_below
        and at_least["total"] == len(exact) - n_below
        and below["total"] + below["out_of_bounds"] == len(exact),
        "境目：DB にある値ちょうど（value_min は入れ・value_below は外す）",
        f"{pivot_grp} {pivot!r}・より小さい {below['total']}（Python {n_below}）・以上 {at_least['total']}（Python {len(exact) - n_below}）",
    )


def check_pages(checks: Checks, cur: psycopg.Cursor) -> None:
    """同じ値の駅が多い指標（バス停の数）で、ページをつなぐと重ならず抜けない。"""
    case = dict(column_key="bus_n_1km", prefs=["東京都"])
    whole = new_page(cur, {**case, "lim": 1000})
    pages: list[str] = []
    for offset in range(0, whole["total"], 37):
        pages += [row["grp"] for row in new_page(cur, {**case, "lim": 37, "off": offset})["rows"]]
    checks.add(pages == [row["grp"] for row in whole["rows"]] and len(set(pages)) == len(pages) == whole["total"],
               "ページをつなぐと重ならず抜けない（東京都のバス停の数・同じ値が多い）", f"{len(pages)} 駅・37 駅ずつ")


def check_speed(checks: Checks, cur: psycopg.Cursor, near: dict[str, float]) -> None:
    timings = []
    for name, case in (
        ("全国・人口増減率", dict(column_key="pop_gr_2020_2015_1km")),
        ("大手町 30km・6,000 万円以下・近い順", dict(column_key="condo70", value_below=6005, sort_by="distance", **near)),
    ):
        started = time.perf_counter()
        for _ in range(3):
            new_page(cur, case)
        new_ms = (time.perf_counter() - started) / 3 * 1000
        started = time.perf_counter()
        for _ in range(3):
            old_rows(cur, {key: value for key, value in case.items() if key not in ("value_below", "sort_by")})
        old_ms = (time.perf_counter() - started) / 3 * 1000
        timings.append(f"{name} {new_ms:.0f}ms（rank_by_column {old_ms:.0f}ms）")
    checks.add(True, "速さ（3 回の平均・DB への往復を含む）", "・".join(timings))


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


def check_rest(checks: Checks, cur: psycopg.Cursor, near: dict[str, float]) -> None:
    case = dict(column_key="condo70", lim=5, value_below=6005, sort_by="distance", **near)
    direct = new_page(cur, case)
    via = rest("rank_by_column_page", case)
    same = isinstance(via, dict) and via.get("total") == direct["total"] and [r["grp"] for r in via.get("rows", [])] == [r["grp"] for r in direct["rows"]]
    checks.add(same, "REST（anon）：直接の SQL と同じ", f"範囲の中 {via.get('total') if isinstance(via, dict) else '—'}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--dsn", default=None, help="手元の DB（既定は .env の SUPABASE_DB_URL＝本番・読むだけ）")
    parser.add_argument("--rest", action="store_true", help="anon の PostgREST でも確かめる（本番だけ）")
    args = parser.parse_args()
    checks = Checks()
    with (psycopg.connect(args.dsn) if args.dsn else psycopg.connect(**db_params())) as conn, conn.cursor() as cur:
        cur.execute("set extra_float_digits = 0")  # Supabase の設定と同じ（PostgREST が表を書くときの数の書き方）
        cur.execute("set statement_timeout = '120s'")
        cur.execute("select lon, lat from public.stations where grp = %s", (OTEMACHI,))
        lon, lat = cur.fetchone()
        near = {"near_lon": lon, "near_lat": lat, "near_radius_m": 30000.0}
        check_equivalence(checks, cur, near)
        check_bounds_and_distance(checks, cur, near)
        check_exact_edges(checks, cur, near)
        check_pages(checks, cur)
        check_speed(checks, cur, near)
        if args.rest:
            check_rest(checks, cur, near)
    print(f"\n{checks.total - checks.failed}/{checks.total} PASS")
    return 1 if checks.failed else 0


if __name__ == "__main__":
    raise SystemExit(main())

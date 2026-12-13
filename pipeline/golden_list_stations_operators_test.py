"""駅の一覧（list_stations）が運営会社（operators）を返す（本物の DB・2026-12-13・プラグイン 0.8.26）。

migration `20261213120000_list_stations_operators.sql` を確かめる。build_dataset の CSV の識別列 `operators` は、
この一覧の行から作る（乗降客数は駅にある全社の合計なので、他社と共用の駅を CSV で見分けられるようにする）。

  1. 同じ駅・同じ並び・同じ値：20 通りの条件（golden_station_filter_test と同じ）と、駅の名指し（grps・build_dataset の
     grps と同じ呼び方）で、operators を除いた一覧が当てる前と 1 行・1 列も違わない（--trial のときだけ。当てる前の
     関数の結果と比べる）。名指しは、名指しした駅だけが乗降の多い順に返る
  2. operators：どの条件でも、返る各行の operators が stations.operators と同じ。
     東急東横線の 21 駅では、他社と共用の駅（渋谷・横浜・武蔵小杉・中目黒・日吉・菊名）だけが 2 社以上
  3. 形：引数は以前のまま（15 個）・返り値は以前の列の n_op のすぐ後に operators・security invoker・search_path 空・
     stable な SQL・anon と authenticated が実行できる
  4. PostgREST（anon）からも operators が返る（当てたあとだけ）

    python3 pipeline/golden_list_stations_operators_test.py           # 当てたあと：全 PASS で exit 0
    python3 pipeline/golden_list_stations_operators_test.py --trial   # 当てる前：トランザクションの中で当てて確かめ、ロールバック
"""

from __future__ import annotations

import sys
from pathlib import Path

import psycopg

sys.path.insert(0, str(Path(__file__).resolve().parent))
from golden_station_filter_test import CASES, Case, Checks, origin, rest, rpc_args  # noqa: E402
from load_to_supabase import ROOT, db_params  # noqa: E402

MIGRATION = ROOT / "supabase" / "migrations" / "20261213120000_list_stations_operators.sql"
FUNCTION = "list_stations"
#: 引数の型（以前のまま・drop → create で変えない）。
IDENTITY_ARGS = (
    "prefs text[], muni text, ops text[], routes_in text[], route_types integer[], line_cds integer[], "
    "west double precision, south double precision, east double precision, north double precision, "
    "near_lon double precision, near_lat double precision, near_radius_m double precision, "
    "grps text[], lim integer"
)
#: 当てる前の返り値の列（この順）。当てたあとは n_op のすぐ後に operators が入る。
COLUMNS_BEFORE = (
    "grp", "station_name", "label", "prefecture", "municipality", "municipality_code",
    "lon", "lat", "n_op", "pax_latest", "dist_m",
)
COLUMNS_AFTER = (*COLUMNS_BEFORE[:9], "operators", *COLUMNS_BEFORE[9:])
TOYOKO = "路線（東急東横線）"
#: 東急東横線で他社と共用の駅（stations.operators に 2 社以上）。乗降客数がその路線だけの需要ではない駅。
TOYOKO_SHARED = {"渋谷#0", "横浜#0", "武蔵小杉#0", "中目黒#0", "日吉#1", "菊名#0"}
LIST_LIMIT = 2000
EXPLICIT = "駅の名指し（grps）"
#: build_dataset の grps と同じ呼び方（ほかの絞り込みは無し）。乗降の少ない駅を先に書く＝並べ替えを確かめる。
EXPLICIT_GRPS = ("祐天寺#0", "渋谷#0", "中目黒#0", "菊名#0")


def rows_of(cur: psycopg.Cursor, args: dict[str, object]) -> list[dict[str, object]]:
    """一覧の行（列名つき・関数の並びのまま）。"""
    placeholders = ", ".join(f"{name} => %({name})s" for name in args)
    cur.execute(f"select * from public.{FUNCTION}({placeholders})", args)
    names = [column.name for column in cur.description]
    return [dict(zip(names, row, strict=True)) for row in cur.fetchall()]


def listed(cur: psycopg.Cursor, case: Case, lon_lat: tuple[float, float]) -> list[dict[str, object]]:
    return rows_of(cur, {**rpc_args(case, lon_lat, "routes_in"), "lim": LIST_LIMIT})


def without_operators(rows: list[dict[str, object]]) -> list[tuple[object, ...]]:
    return [tuple(row[name] for name in COLUMNS_BEFORE) for row in rows]


def operators_by_grp(cur: psycopg.Cursor) -> dict[str, str | None]:
    cur.execute("select grp, operators from public.stations")
    return dict(cur.fetchall())


def check_same_as_before(checks: Checks, before: dict[str, list[dict[str, object]]], after: dict[str, list[dict[str, object]]]) -> None:
    for label, rows in after.items():
        same = without_operators(rows) == without_operators(before[label])
        checks.add(same, f"以前と同じ駅・並び・値（operators を除く）：{label}", f"{len(rows)} 駅")


def check_operators(checks: Checks, cur: psycopg.Cursor, after: dict[str, list[dict[str, object]]]) -> None:
    truth = operators_by_grp(cur)
    for label, rows in after.items():
        wrong = [row["grp"] for row in rows if row.get("operators", "（列が無い）") != truth[row["grp"]]]
        checks.add(not wrong, f"operators が stations.operators と同じ：{label}", f"違う駅 {wrong[:5]}" if wrong else "")
    explicit = after[EXPLICIT]
    paxes = [row["pax_latest"] or 0 for row in explicit]
    checks.add(
        {row["grp"] for row in explicit} == set(EXPLICIT_GRPS) and len(explicit) == len(EXPLICIT_GRPS) and paxes == sorted(paxes, reverse=True),
        "駅の名指し：名指しした 4 駅だけが、乗降の多い順に返る",
        f"{[row['grp'] for row in explicit][:6]}",
    )
    toyoko = after[TOYOKO]
    shared = {row["grp"] for row in toyoko if len(str(row.get("operators") or "").split("・")) >= 2}
    checks.add(
        len(toyoko) == 21 and shared == TOYOKO_SHARED,
        "東急東横線の 21 駅：他社と共用（2 社以上）は 渋谷・横浜・武蔵小杉・中目黒・日吉・菊名 だけ",
        f"{len(toyoko)} 駅・共用 {sorted(shared)}",
    )


def check_shape(checks: Checks, cur: psycopg.Cursor) -> None:
    cur.execute(
        "select pg_get_function_identity_arguments(p.oid), p.proconfig, p.prosecdef, p.provolatile, l.lanname, "
        "p.proargnames[16:], p.oid from pg_proc p join pg_language l on l.oid = p.prolang "
        "join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = %s",
        (FUNCTION,),
    )
    rows = cur.fetchall()
    checks.add(len(rows) == 1, "一覧の関数は 1 つ（同名の多重定義を残さない・PostgREST が選べる）", f"{len(rows)}")
    identity, config, definer, volatile, language, out_names, oid = rows[0]
    checks.add(identity == IDENTITY_ARGS, "引数は以前のまま（15 個・名前と型）", identity if identity != IDENTITY_ARGS else "")
    checks.add(tuple(out_names or ()) == COLUMNS_AFTER, "返り値の列：以前の列の n_op のすぐ後に operators", f"{out_names}")
    checks.add(
        config == ['search_path=""'] and not definer and volatile == "s" and language == "sql",
        "設定は以前のまま（search_path 空・security invoker・stable・SQL）",
        f"{config} definer={definer} volatile={volatile} {language}",
    )
    cur.execute(
        "select has_function_privilege('anon', %s, 'execute'), has_function_privilege('authenticated', %s, 'execute')",
        (oid, oid),
    )
    anon, authenticated = cur.fetchone()
    checks.add(anon and authenticated, "anon と authenticated が実行できる（grant を付け直した）", "")


def check_rest(checks: Checks, cur: psycopg.Cursor) -> None:
    """PostgREST（anon）から：東急東横線の一覧に operators が載り、値が DB と同じ。"""
    truth = operators_by_grp(cur)
    case = next(case for case in CASES if case.label == TOYOKO)
    args = {key: value for key, value in rpc_args(case, origin(cur), "routes_in").items() if value is not None}
    rows = rest(FUNCTION, {**args, "lim": LIST_LIMIT})
    ok = isinstance(rows, list) and len(rows) == 21 and all(
        "operators" in row and row["operators"] == truth[row["grp"]] for row in rows
    )
    checks.add(ok, "REST（anon）：東急東横線の一覧に operators が載り、DB と同じ", f"{len(rows) if isinstance(rows, list) else rows}")


def outputs(cur: psycopg.Cursor) -> dict[str, list[dict[str, object]]]:
    lon_lat = origin(cur)
    by_case = {case.label: listed(cur, case, lon_lat) for case in CASES}
    return {**by_case, EXPLICIT: rows_of(cur, {"grps": list(EXPLICIT_GRPS), "lim": LIST_LIMIT})}


def main() -> int:
    trial = "--trial" in sys.argv
    checks = Checks()
    with psycopg.connect(**db_params()) as conn:
        with conn.cursor() as cur:
            before = None
            if trial:
                before = outputs(cur)
                columns = tuple(before["絞らない"][0]) if before["絞らない"] else ()
                checks.add(columns == COLUMNS_BEFORE, "当てる前の返り値の列（operators は無い）", f"{columns}")
                cur.execute(MIGRATION.read_text(encoding="utf-8"))
                print("（試し：migration をトランザクションの中で当てた。最後にロールバックする）")
            after = outputs(cur)
            if before is not None:
                check_same_as_before(checks, before, after)
            check_operators(checks, cur, after)
            check_shape(checks, cur)
            if not trial:
                check_rest(checks, cur)
        if trial:
            conn.rollback()
    print(f"\n{checks.total - checks.failed} / {checks.total} PASS")
    return 0 if checks.failed == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())

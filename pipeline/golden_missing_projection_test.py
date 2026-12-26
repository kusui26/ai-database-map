"""推計の無い駅の将来推計が、値の無い駅として返る（本物の DB・2026-12-26・`docs/261222_PLAN_population_2025_update.md` §21）。

もとの国勢調査の年（R6 推計は 2020 年・H30 推計は 2015 年）に人のいなかった駅には、推計が無い。以前は 0 で入っていて、「福島県で 2050 年の人口が
少ない駅」の 1 位・2 位が、2025 年に 194 人・138 人いる双葉・大野だった（migration 20261226140000 で消した）。

  1. 値の表：将来推計人口と H30 推計の誤差の全部の列（120 列）で、ある行と値が、ノートブックの CSV から数えたものと 1 つ残らず同じ
     ——もとの年が 0 の駅だけに行が無い（消しすぎ・消し残しが無い）。CSV から数える決まりは、取り込み（`projection_rules.py`）とは別に書く
  2. 0 人になる推計（土合：2 人 → 0 人）は残っている
  3. 順位・散布・エリアの分布に入らず、地図の色では値の無い駅、CSV の値と駅の詳細には出ない（半径 5km のように推計のある半径は、今までどおり）
  4. REST（anon）からも同じ（当てたあとだけ）
  5. --trial だけ：ほかの列の行と値は変わらない・もう一度当てても何も消さない・想定と違う表では何も消さずに止まる・戻す道具で、消す前と同じ表に戻る

    python3 pipeline/golden_missing_projection_test.py            # 当てたあと：全 PASS で exit 0（1 分ほど）
    python3 pipeline/golden_missing_projection_test.py --trial    # 当てる前：トランザクションの中で当てて確かめ、取り消す（3 分ほど）
"""

from __future__ import annotations

import io
import re
import sys
from pathlib import Path

import pandas as pd
import psycopg

sys.path.insert(0, str(Path(__file__).resolve().parent))
from golden_station_filter_test import Checks, rest  # noqa: E402
from load_to_supabase import ROOT, db_params  # noqa: E402
from restore_missing_projections import restore  # noqa: E402
from station_columns import JOIN_KEY, STATION_DATASET_CSV  # noqa: E402

MIGRATION = ROOT / "supabase" / "migrations" / "20261226140000_drop_missing_projections.sql"
#: 推計の版 → もとの国勢調査の年。
BASE_YEARS = {"2024": "2020", "2018": "2015"}
PROJECTION_COLUMN = re.compile(r"pop_pred_(\d{4})_\d{4}_(\w+)")
ERROR_COLUMN = re.compile(r"pop_err_2020_pred_(\d{4})_(\w+)")
RADII = ("500m", "1km", "2km", "5km", "10km", "20km")
#: 推計の無い駅の数（版 → 半径ごと）。アプリの駅の画面が「将来推計人口は無い」と言う駅と同じ。
MISSING_STATIONS = {"2024": (77, 43, 22, 0, 0, 0), "2018": (61, 35, 17, 5, 2, 0)}
#: 消した行の数。
DROPPED_ROWS = 2_555
#: 2050 年に 0 人になる推計の駅の数（推計のある駅のうち・500m・1km・2km）。
PROJECTED_ZERO = {"500m": 64, "1km": 45, "2km": 23}
KEY = "pop_pred_2024_2050_1km"
#: 福島県の駅の数と、1km の推計の無い駅。
FUKUSHIMA = 188
FUKUSHIMA_MISSING = {"双葉#0", "大野#0", "田子倉#0"}


# --- CSV から数える -------------------------------------------------------------------------


def base_column(column: str) -> str | None:
    """その列の推計の、もとの年の人数の列（推計と誤差でなければ None）。"""
    found = PROJECTION_COLUMN.fullmatch(column) or ERROR_COLUMN.fullmatch(column)
    if found is None:
        return None
    edition, radius = found.groups()
    return f"pop_pred_{edition}_{BASE_YEARS[edition]}_{radius}"


def expected_values() -> pd.Series:
    """あるべき行（grp・key → 値）：もとの年が 0 でない駅の、空でない値。"""
    header = pd.read_csv(STATION_DATASET_CSV, nrows=0).columns
    bases = {column: base for column in header if (base := base_column(column)) is not None}
    table = pd.read_csv(STATION_DATASET_CSV, usecols=[JOIN_KEY, *bases]).set_index(JOIN_KEY)
    kept = {column: table.loc[table[base] != 0, column].dropna() for column, base in bases.items()}
    return pd.concat(kept, names=["key"]).swaplevel().astype("float32").sort_index()


# --- DB から読む ----------------------------------------------------------------------------


def stored_values(cur: psycopg.Cursor) -> pd.Series:
    """将来推計人口と誤差の、いまある行（grp・key → 値）。"""
    query = (
        "copy (select s.grp, m.key, v.value from public.station_values v join public.metric_columns m on m.id = v.column_id "
        "join public.stations s on s.id = v.station_id where m.key like 'pop\\_pred\\_%' or m.key like 'pop\\_err\\_%') to stdout with csv"
    )
    buffer = io.BytesIO()
    with cur.copy(query) as copy:
        for block in copy:
            buffer.write(block)
    buffer.seek(0)
    rows = pd.read_csv(buffer, names=[JOIN_KEY, "key", "value"], dtype={"value": "float32"})
    return rows.set_index([JOIN_KEY, "key"])["value"].sort_index()


def column_totals(cur: psycopg.Cursor) -> dict[str, tuple[int, float]]:
    """列ごとの行の数と値の和。"""
    cur.execute(
        "select m.key, count(*), sum(v.value::double precision) from public.station_values v "
        "join public.metric_columns m on m.id = v.column_id group by m.key"
    )
    return {key: (count, total) for key, count, total in cur.fetchall()}


def one(cur: psycopg.Cursor, query: str, args: tuple[object, ...] = ()) -> object:
    cur.execute(query, args)
    return cur.fetchone()[0]


# --- 確かめる -------------------------------------------------------------------------------


def check_values(checks: Checks, stored: pd.Series, expected: pd.Series) -> None:
    extra, lost = stored.index.difference(expected.index), expected.index.difference(stored.index)
    checks.add(len(extra) == 0, "推計の無い駅の行が、1 つも残っていない", f"残り {len(extra)} {list(extra[:3])}")
    checks.add(len(lost) == 0, "推計のある駅の行が、1 つも欠けていない", f"欠け {len(lost)} {list(lost[:3])}")
    common = stored.index.intersection(expected.index)
    different = int((stored.loc[common] != expected.loc[common]).sum())
    checks.add(different == 0 and len(common) > 1_000_000, f"値は、CSV と 1 つ残らず同じ（{len(common):,} 行）", f"違う {different}")


def check_counts(checks: Checks, stored: pd.Series, stations: int) -> None:
    """推計の無い駅の数（版 × 半径）と、残した 0。"""
    counts = stored.groupby(level="key").size()
    for edition, base_year in BASE_YEARS.items():
        missing = tuple(stations - int(counts.get(f"pop_pred_{edition}_{base_year}_{radius}", 0)) for radius in RADII)
        checks.add(missing == MISSING_STATIONS[edition], f"推計の無い駅の数（{edition} 年の推計・500m〜20km）", f"{missing}")
    zeros = {radius: int((stored.xs(f"pop_pred_2024_2050_{radius}", level="key") == 0).sum()) for radius in PROJECTED_ZERO}
    checks.add(zeros == PROJECTED_ZERO, "0 人になる推計（2050 年）は残っている", f"{zeros}")
    kept = stored.get(("土合#0", KEY))
    checks.add(kept == 0, "土合の 1km（2 人 → 0 人）は 0 のまま", f"{kept}")


def ranked(page: dict[str, object]) -> list[tuple[str, float]]:
    return [(row["grp"], row["value"]) for row in page["rows"]]


def check_ranking(checks: Checks, page: dict[str, object], where: str) -> None:
    """福島県で 2050 年の人口が少ない順（以前は、双葉・大野・田子倉が 0 人で先頭だった）。"""
    rows = ranked(page)
    ok = rows[:1] == [("赤岩#0", 4)] and not FUKUSHIMA_MISSING & {grp for grp, _ in rows} and page["total"] == FUKUSHIMA - len(FUKUSHIMA_MISSING)
    checks.add(ok, f"{where}福島県の少ない順は、赤岩（4 人）が先頭で、推計の無い 3 駅は入らない", f"{rows[:2]}・{page['total']} 駅")


def check_functions(checks: Checks, cur: psycopg.Cursor) -> None:
    fukushima = ["福島県"]
    check_ranking(checks, one(cur, "select public.rank_by_column_page(%s, prefs => %s, dir => 'asc', lim => 500)", (KEY, fukushima)), "順位：")
    everywhere = one(cur, "select public.rank_by_column_page(%s, dir => 'asc', lim => 1)", (KEY,))
    checks.add(everywhere["total"] == 9273 - 43, "順位：全国は、推計のある 9,230 駅", f"{everywhere['total']}")
    points = one(cur, "select public.scatter_points(%s, 'pop_2025_1km', prefs => %s)", (KEY, fukushima))
    grps = {point["grp"] for point in points}
    checks.add(len(grps) == FUKUSHIMA - 3 and not FUKUSHIMA_MISSING & grps, "散布：推計の無い 3 駅は入らない", f"{len(grps)} 駅")
    colored = one(cur, "select public.station_metric_values(%s, prefs => %s)", (KEY, fukushima))["values"]
    empty = {grp for grp, value, _ in colored if value is None}
    checks.add(len(colored) == FUKUSHIMA and empty == FUKUSHIMA_MISSING, "地図の色：福島県の 188 駅のうち、3 駅が値の無い駅", f"{sorted(empty)}")
    stats = one(cur, "select public.area_station_stats(array[%s], prefs => %s)", (KEY, fukushima))["stats"][0]
    bottom = [row["label"] for row in stats["bottom"]]
    checks.add(stats["n"] == FUKUSHIMA - 3 and bottom[:1] == ["赤岩"], "エリアの分布：185 駅で、下位の先頭は赤岩", f"{stats['n']}・{bottom}")
    check_station(checks, cur)


def check_station(checks: Checks, cur: psycopg.Cursor) -> None:
    """双葉：1km には推計が無く、5km にはある（2025 年の人数は、どちらにもある）。"""
    wide = "pop_pred_2024_2050_5km"
    cur.execute("select key, value from public.station_bundle('双葉#0')")
    bundle = dict(cur.fetchall())
    near = [key for key in bundle if key.startswith("pop_pred_2024_") and key.endswith("_1km")]
    checks.add(near == [] and bundle.get(wide) == 548 and bundle.get("pop_2025_1km") == 194, "駅の詳細：双葉の 1km に推計は無く、5km にはある", f"{near}・{bundle.get(wide)}")
    rows = one(cur, "select public.dataset_rows(array['双葉#0', '土合#0'], array[%s, %s])", (KEY, wide))
    checks.add(rows == {"双葉#0": {wide: 548}, "土合#0": {KEY: 0, wide: 309}}, "CSV の値：双葉の 1km は無く、土合の 0 はある", f"{rows}")


def check_rest(checks: Checks) -> None:
    page = rest("rank_by_column_page", {"column_key": KEY, "prefs": ["福島県"], "dir": "asc", "lim": 500})
    if isinstance(page, dict):
        check_ranking(checks, page, "REST（anon）：")
    else:
        checks.add(False, "REST（anon）：福島県の少ない順", f"{page}")


# --- 試しに当てる ---------------------------------------------------------------------------


def total_rows(totals: dict[str, tuple[int, float]]) -> int:
    return sum(count for count, _ in totals.values())


def check_applied(checks: Checks, cur: psycopg.Cursor, before: dict[str, tuple[int, float]]) -> None:
    """当てた直後：消えたのは 2,555 行だけで、ほかの列は変わらない。もう一度当てても何も消さない。"""
    after = column_totals(cur)
    checks.add(total_rows(before) - total_rows(after) == DROPPED_ROWS, "消えたのは 2,555 行", f"{total_rows(before) - total_rows(after)}")
    others = {key for key in before if base_column(key) is None}
    changed = [key for key in others if before[key] != after.get(key)]
    checks.add(changed == [] and len(others) > 800, f"ほかの {len(others)} 列は、行の数も値の和も変わらない", f"{changed[:3]}")
    cur.execute(MIGRATION.read_text(encoding="utf-8"))
    checks.add(column_totals(cur) == after, "もう一度当てても、何も消さない", "")


def check_refuses(checks: Checks, cur: psycopg.Cursor) -> None:
    """消す数が想定と違う表（もとの年が 0 の駅が 1 つだけある）では、何も消さずに止まる。"""
    cur.execute("savepoint tampered")
    cur.execute(
        "update public.station_values v set value = 0 from public.metric_columns m, public.stations s "
        "where m.id = v.column_id and s.id = v.station_id and m.key = 'pop_pred_2024_2020_1km' and s.grp = '東京#0'"
    )
    try:
        cur.execute(MIGRATION.read_text(encoding="utf-8"))
        stopped = False
    except psycopg.errors.RaiseException:
        stopped = True
    cur.execute("rollback to savepoint tampered")
    checks.add(stopped, "消す数が 2,555 でも 0 でもなければ、止まる", "")


def main() -> int:
    trial = "--trial" in sys.argv
    checks, expected = Checks(), expected_values()
    with psycopg.connect(**db_params()) as conn, conn.cursor() as cur:
        cur.execute("set statement_timeout = '110s'")
        before = column_totals(cur) if trial else {}
        original = stored_values(cur) if trial else None
        if trial:
            cur.execute(MIGRATION.read_text(encoding="utf-8"))
            print("（試し：トランザクションの中で当てた。最後に取り消す）")
            check_applied(checks, cur, before)
        stored = stored_values(cur)
        check_values(checks, stored, expected)
        check_counts(checks, stored, int(str(one(cur, "select count(*) from public.stations"))))
        check_functions(checks, cur)
        if original is not None:
            check_refuses(checks, cur)
            restored = restore(cur)
            checks.add(restored == DROPPED_ROWS and stored_values(cur).equals(original), "戻す道具で、消す前と同じ行と値に戻る", f"{restored:,} 行")
        else:
            check_rest(checks)
        conn.rollback()
    print(f"\n{checks.total - checks.failed} / {checks.total} PASS")
    return 0 if checks.failed == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())

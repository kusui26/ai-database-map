"""地点のまわりを数える関数の黄金テスト（2026-12-08・261208 PR-1・計画書 `docs/261208_PLAN_point_area.md` §12）。

関数 `point_mesh_values`（migration `20261208230000_point_mesh_cells.sql`・2025 年の人口を足した `20261223203000_mesh_cells_pop_2025.sql`）と、
セルの表（`load_mesh_cells.py` が入れる）を確かめる。

1. 守り：3 つの表は RLS が有効で anon は SELECT だけ・関数は SECURITY INVOKER・search_path は空・extra_float_digits = 3・
   anon と authenticated が実行できる・正積図法の SRID は登録した定義のままで、pg_dump に含まれる
2. 入力：範囲の外・空・NaN・無限大は 22023 のエラー。範囲の端（経度 122・154、緯度 20・46、半径 100・20,000m）は通る
3. 形：values の key は表の値の列（54）と同じ・どの値も 0 以上・セルの無い海の上はセル 0・値 0・2020 年より後に人が住んだ所は、
   2025 年の人口だけがあり、区画の数は 0
4. **駅の値と同じ**（本丸）：駅の代表点 × 6 半径で関数を呼び、駅の値と同じ決まりで整数にして、駅の値（CSV）と比べる。
   許す差は国勢調査 2015・2020 年の人口・事業所・従業者 0、2025 年の人口・推計・年齢・年齢不詳 ±1 人（`point_mesh_parity.py`）。
   既定は抜き取り、`--all` で全駅
5. **別の道で数え直す**：駅でない地点と 6 段でない半径（日本の端・海辺を含む）で、セルの全件から Python（pyproj・shapely）で
   同じ決まりの和を作り、関数の実数と比べる（候補の範囲の取りこぼしと、決まりの写し違いを見つける）
6. 速さ（往復の時間を引いたサーバの時間・データに触れるほかの確かめより先に）：冷えた状態の 1 回目（まだ触っていない所の
   20km 4 か所・2km 別の 4 か所）は 1 秒以内。温めたあと（4 か所 × 6 半径・3 回の中央値）は 2km までは 100ms・20km は 1 秒
7. 本番だけ：駅の値の CSV ＝ 本番の DB の駅の値（抜き取り）・REST（anon）からも同じ値・誤りは 400・anon は書き込めない

    python3 pipeline/golden_point_mesh_test.py --trial   # 表の無い DB だけ（はじめて当てる前）：migration と一部のセルをトランザクションの中で入れ、確かめてロールバック
    python3 pipeline/golden_point_mesh_test.py           # 当てて入れたあと（抜き取り 300 駅）
    python3 pipeline/golden_point_mesh_test.py --all     # 全 9,273 駅 × 6 半径
    python3 pipeline/golden_point_mesh_test.py --dsn "host=127.0.0.1 port=5546 user=postgres dbname=pointmesh" --all   # 手元の DB
"""

from __future__ import annotations

import argparse
import json
import math
import re
import statistics
import sys
import time
import urllib.error
import urllib.request
from collections.abc import Sequence
from pathlib import Path

import numpy as np
import pandas as pd
import psycopg
import shapely

sys.path.insert(0, str(Path(__file__).resolve().parent))
from area_mesh import ALBERS_PROJ, BUFFER_QUAD_SEGS, to_albers  # noqa: E402
from load_mesh_cells import connect, read_grids, read_tables  # noqa: E402
from mesh_cells_common import ALBERS_SRID, GRIDS, ROOT, MeshGrid, table_columns, value_columns  # noqa: E402
from point_mesh_parity import TOTAL_KEYS, StationValues, Tally, integers, read_station_values  # noqa: E402
from station_radii import RADII_M, RADIUS_NAMES  # noqa: E402

MIGRATIONS = tuple(ROOT / "supabase" / "migrations" / name
                   for name in ("20261208230000_point_mesh_cells.sql", "20261223203000_mesh_cells_pop_2025.sql"))
TABLES: tuple[str, ...] = ("mesh_grids", *(grid.table for grid in GRIDS))
#: 抜き取りの駅の数と乱数の種。名前で選ぶ駅（都心・郊外・地方・日本の端）は必ず入れる。
SAMPLE_STATIONS = 300
SEED = 20261208
NAMED_GRPS: tuple[str, ...] = ("東京#0", "新宿#0", "日吉#1", "武蔵小杉#0", "旭川#0", "那覇空港#0", "稚内#0", "東根室#0")
#: 一度に関数を呼ぶ駅の数（1 回の問い合わせ＝駅 × 6 半径）。
STATIONS_PER_QUERY = 50
#: --trial で入れるセル：この駅から 21km 以内（20km の円と帯 H を覆う）。
TRIAL_GRPS: tuple[str, ...] = ("東京#0", "旭川#0", "那覇空港#0")
TRIAL_REACH_M = 21_000
#: 円にかかるセルが 1 つも無い所（潮岬の南約 160km の太平洋）。
SEA_POINT: tuple[float, float] = (135.8, 32.0)
#: 2020 年より後に人が住んだ所（晴海の、東京 2020 大会の選手村だった街区）。500m の円に、2020 年までに人のいたセルは無い。
NEW_TOWN_POINT: tuple[float, float] = (139.77656, 35.64688)
#: 範囲の外・空・NaN・無限大（経度・緯度・半径）。どれも 22023 のエラーになること。
BAD_INPUTS: tuple[tuple[float | None, float | None, float | None], ...] = (
    (121.999, 35.0, 1000), (154.001, 35.0, 1000), (139.0, 19.999, 1000), (139.0, 46.001, 1000),
    (139.0, 35.0, 99.999), (139.0, 35.0, 20000.001), (None, 35.0, 1000), (139.0, None, 1000), (139.0, 35.0, None),
    (float("nan"), 35.0, 1000), (139.0, 35.0, float("inf")),
)
#: 範囲の端（通ること）。
EDGE_INPUTS: tuple[tuple[float, float, float], ...] = (
    (122.0, 24.0, 100), (154.0, 24.0, 100), (139.0, 20.0, 100), (139.0, 46.0, 20000), (139.7671, 35.6812, 20000),
)
#: 別の道で数え直す地点（日本の端・島・海辺・山の中）。ほかに乱数で選んだ人の住むセルの近くを足す。
EDGE_POINTS: tuple[tuple[str, float, float], ...] = (
    ("与那国島", 122.9967, 24.4676), ("波照間島", 123.7856, 24.0603), ("南大東島", 131.2378, 25.8464),
    ("父島", 142.1951, 27.0942), ("稚内", 141.6773, 45.4158), ("根室", 145.5820, 43.3300), ("礼文島", 141.0330, 45.3000),
    ("八丈島の南の海", 139.80, 32.50), ("富士山頂", 138.7274, 35.3606), ("東京駅", 139.7671, 35.6812),
)
RANDOM_POINTS = 30
#: 数え直した和と関数の和の許し（足し算の順番の違いだけ）。
RECOUNT_RELATIVE_TOLERANCE = 1e-9
RECOUNT_ABSOLUTE_TOLERANCE = 1e-6
#: 速さを測る所と、サーバの時間の目安（ms・計画書 §11 の受け入れの条件：2km までは 100ms・20km は冷えた状態でも 1 秒）。
#: 冷えた状態は、まだ触っていない所の 1 回目で測る（20km はこの 4 か所、2km は COLD_SMALL_PLACES の別の 4 か所）。
#: 冷えた状態の目安は半径によらず 1 秒（読み出しの待ちが主で、2km でも 100ms 前後になる・本番で 46〜100ms）。
SPEED_PLACES: tuple[tuple[str, float, float], ...] = (
    ("東京駅", 139.7671, 35.6812), ("日吉の南西", 139.642, 35.55), ("旭川", 142.3577, 43.7629), ("那覇", 127.6795, 26.2145),
)
COLD_SMALL_PLACES: tuple[tuple[str, float, float], ...] = (
    ("札幌", 141.3508, 43.0686), ("名古屋", 136.8815, 35.1709), ("大阪", 135.4959, 34.7025), ("博多", 130.4207, 33.5902),
)
COLD_SMALL_RADIUS_M = 2000
COLD_LARGE_RADIUS_M = 20000
COLD_LIMIT_MS = 1000
FAST_MS: dict[int, float] = {500: 100, 1000: 100, 2000: 100, 20000: 1000}
WARM_REPEATS = 3
#: 本番の DB の駅の値と CSV を比べる駅の数（抜き取り）。
DB_SAMPLE_STATIONS = 300

Check = tuple[bool, str, str]


# --- 1〜3. 守り・入力・形 ----------------------------------------------------------------


def table_guard_checks(cur: psycopg.Cursor) -> list[Check]:
    """3 つの表：RLS が有効・anon は SELECT だけ。"""
    checks: list[Check] = []
    for table in TABLES:
        cur.execute("select relrowsecurity from pg_class where oid = %s::regclass", (f"public.{table}",))
        (rls,) = cur.fetchone()
        cur.execute("select array_agg(distinct privilege_type::text order by privilege_type::text) "
                    "from information_schema.role_table_grants "
                    "where table_schema = 'public' and table_name = %s and grantee = 'anon'", (table,))
        (privileges,) = cur.fetchone()
        checks.append((bool(rls) and privileges == ["SELECT"], f"{table}：RLS が有効・anon は SELECT だけ", f"{rls} {privileges}"))
    return checks


def function_guard_checks(cur: psycopg.Cursor) -> list[Check]:
    """関数：SECURITY INVOKER・search_path は空・extra_float_digits = 3・STABLE・anon と authenticated が実行できる。"""
    cur.execute("select p.prosecdef, p.proconfig, p.provolatile, l.lanname, has_function_privilege('anon', p.oid, 'execute'), "
                "has_function_privilege('authenticated', p.oid, 'execute') from pg_proc p "
                "join pg_language l on l.oid = p.prolang where p.proname = 'point_mesh_values'")
    definer, config, volatile, language, anon, authenticated = cur.fetchone()
    return [
        (not definer and sorted(config) == sorted(['search_path=""', "extra_float_digits=3"]) and volatile == "s",
         "関数は SECURITY INVOKER・search_path は空・extra_float_digits = 3・STABLE", f"{definer} {config} {volatile} {language}"),
        (bool(anon and authenticated), "anon と authenticated が関数を実行できる", f"{anon} {authenticated}"),
    ]


def srid_checks(cur: psycopg.Cursor) -> list[Check]:
    """正積図法の SRID：登録した定義のまま・PostGIS の extcondition（pg_dump で除く条件）に当たらない＝バックアップに入る。"""
    cur.execute("select proj4text from extensions.spatial_ref_sys where srid = %s", (ALBERS_SRID,))
    srs = cur.fetchone()
    cur.execute("select cond from pg_extension e, unnest(e.extconfig, e.extcondition) as u(cfg, cond) "
                "where e.extname = 'postgis' and u.cfg = 'extensions.spatial_ref_sys'::regclass")
    condition = cur.fetchone()
    dumped = None
    if condition is not None:
        cur.execute(f"select exists (select 1 from (select {ALBERS_SRID} as srid) t {condition[0]})")
        (dumped,) = cur.fetchone()
    return [(srs is not None and srs[0] == ALBERS_PROJ and bool(dumped),
             f"SRID {ALBERS_SRID} は正積図法のまま・pg_dump に含まれる（PostGIS の extcondition）", f"{srs} {dumped}")]


def guard_checks(cur: psycopg.Cursor) -> list[Check]:
    return [*table_guard_checks(cur), *function_guard_checks(cur), *srid_checks(cur)]


def sqlstate_of(cur: psycopg.Cursor, args: Sequence[float | None]) -> str | None:
    """関数を呼んで、誤りの SQLSTATE（誤りでなければ None）。トランザクションを壊さないよう SAVEPOINT の中で。"""
    cur.execute("savepoint input_check")
    try:
        cur.execute("select public.point_mesh_values(%s, %s, %s)", tuple(args))
        cur.fetchone()
        state = None
    except psycopg.Error as error:
        state = error.sqlstate
    cur.execute("rollback to savepoint input_check")
    return state


def input_checks(cur: psycopg.Cursor) -> list[Check]:
    bad = {args: sqlstate_of(cur, args) for args in BAD_INPUTS}
    edges = {args: sqlstate_of(cur, args) for args in EDGE_INPUTS}
    wrong_bad = {str(args): state for args, state in bad.items() if state != "22023"}
    wrong_edges = {str(args): state for args, state in edges.items() if state is not None}
    return [
        (not wrong_bad, f"範囲の外・空・NaN・無限大は 22023 のエラー（{len(BAD_INPUTS)} 通り）", f"{wrong_bad}"),
        (not wrong_edges, f"範囲の端は通る（{len(EDGE_INPUTS)} 通り）", f"{wrong_edges}"),
    ]


def call(cur: psycopg.Cursor, lon: float, lat: float, radius_m: float) -> dict:
    cur.execute("select public.point_mesh_values(%s, %s, %s)", (lon, lat, radius_m))
    return cur.fetchone()[0]


def shape_checks(cur: psycopg.Cursor) -> list[Check]:
    expected_keys = sorted(key for grid in GRIDS for key in value_columns(grid))
    result = call(cur, 139.7671, 35.6812, 1000)
    keys_ok = sorted(result["values"]) == expected_keys and sorted(result) == ["cells_250", "cells_500", "values"]
    negative = [key for key, value in result["values"].items() if not value >= 0]
    sea = call(cur, *SEA_POINT, 20000)
    sea_ok = sea["cells_250"] == 0 and sea["cells_500"] == 0 and all(value == 0 for value in sea["values"].values())
    new_town = call(cur, *NEW_TOWN_POINT, 500)
    residential = {key: value for key, value in new_town["values"].items() if not key.startswith(("estab_n_", "emp_n_"))}
    before = {key: value for key, value in residential.items() if key != "pop_2025" and value != 0}
    return [
        (keys_ok and not negative and result["cells_250"] > 0, f"values の key ＝ 表の値の列（{len(expected_keys)}）・どれも 0 以上",
         f"{len(result['values'])} key・負 {negative}"),
        (sea_ok, f"セルの無い海の上（{SEA_POINT}・20km）はセル 0・値 0", f"{sea['cells_250']}・{sea['cells_500']}"),
        (new_town["cells_250"] == 0 and residential["pop_2025"] > 1000 and not before,
         "2020 年より後に人が住んだ所（晴海・500m）は、2025 年の人口だけがあり、区画の数は 0（推計と年齢は無い＝0 人ではない）",
         f"区画 {new_town['cells_250']}・2025 年 {residential['pop_2025']:,.0f} 人・ほかの値 {before}"),
    ]


# --- 4. 駅の値と同じ ---------------------------------------------------------------------


def sample_grps(stations: StationValues, count: int | None) -> list[str]:
    """名前で選ぶ駅 ＋ 乱数で選ぶ駅（count が None なら全駅）。"""
    every = list(stations.dataset.index)
    if count is None:
        return every
    rng = np.random.default_rng(SEED)
    picked = rng.choice(len(every), size=min(count, len(every)), replace=False)
    return list(dict.fromkeys([*NAMED_GRPS, *(every[i] for i in sorted(picked))]))


def parity_tally(cur: psycopg.Cursor, stations: StationValues, grps: list[str], radii: Sequence[int]) -> Tally:
    """駅 × 半径で関数を呼び（STATIONS_PER_QUERY 駅ずつ 1 回の問い合わせ）、駅の値と比べる。"""
    tally, started = Tally(), time.time()
    for start in range(0, len(grps), STATIONS_PER_QUERY):
        chunk = grps[start:start + STATIONS_PER_QUERY]
        lon_lat = [stations.lon_lat(grp) for grp in chunk]
        cur.execute(
            "select s.grp, r.radius_m, public.point_mesh_values(s.lon, s.lat, r.radius_m) "
            "from unnest(%s::text[], %s::float8[], %s::float8[]) as s(grp, lon, lat) "
            "cross join unnest(%s::int[]) as r(radius_m)",
            (chunk, [p[0] for p in lon_lat], [p[1] for p in lon_lat], list(radii)),
        )
        for grp, radius_m, result in cur.fetchall():
            tally.add(f"{grp} {radius_m}m", integers(result["values"]), stations.expected(grp, radius_m))
        done = start + len(chunk)
        if done % (STATIONS_PER_QUERY * 20) == 0 or done == len(grps):
            print(f"  [駅の値] {done:,}/{len(grps):,} 駅（{time.time() - started:.0f} 秒）", flush=True)
    return tally


def parity_checks(tally: Tally, label: str) -> list[Check]:
    return [(not tally.breaches and tally.compared > 0, f"駅の代表点で数えた値 ＝ 駅の値（{label}・許す差の内）",
             f"{tally.summary()}・超えた {tally.breaches[:5]}")]


# --- 5. 別の道で数え直す ------------------------------------------------------------------


def recount(tables: dict[int, pd.DataFrame], margins: dict[int, float], lon: float, lat: float,
            radius_m: float) -> tuple[dict[str, int], dict[str, float]]:
    """セルの全件から、駅の値と同じ決まりの和を Python で作る（候補の範囲を使わない）。戻り値はセルの数と値の和。"""
    x0, y0 = (float(v[0]) for v in to_albers(np.array([lon]), np.array([lat])))
    circle = shapely.Point(x0, y0).buffer(radius_m, quad_segs=BUFFER_QUAD_SEGS)
    cells, sums = {}, {}
    for grid in GRIDS:
        table, margin = tables[grid.cell_m], margins[grid.cell_m]
        dist = np.hypot(table["cx"].to_numpy() - x0, table["cy"].to_numpy() - y0)
        near = np.flatnonzero(dist <= radius_m + margin)
        weight = np.where(dist[near] <= radius_m - margin, 1.0, 0.0)
        band = dist[near] > radius_m - margin
        if band.any():
            polygons = cell_polygons(table.iloc[near[band]], grid)
            weight[band] = shapely.area(shapely.intersection(polygons, circle)) / shapely.area(polygons)
        cells[f"cells_{grid.cell_m}"] = int(((weight > 0) & counted_cells(table, grid)[near]).sum())
        for column in value_columns(grid):
            values = table[column].to_numpy(dtype=np.float64)[near]
            sums[column] = float(np.nansum(values * weight))
    return cells, sums


def counted_cells(table: pd.DataFrame, grid: MeshGrid) -> np.ndarray:
    """区画として数えるセル：250m は 2020 年までの国勢調査か R6 のあるもの（2025 年にだけ人のいるセルは数えない）・500m は全部。"""
    if grid.cell_m != 250:
        return np.ones(len(table), dtype=bool)
    return table[[c for c in value_columns(grid) if c != "pop_2025"]].notna().any(axis=1).to_numpy()


def cell_polygons(rows: pd.DataFrame, grid: MeshGrid) -> np.ndarray:
    """行・列 → 正積図法の矩形（4 隅を投影して結ぶ・駅の値と同じ）。"""
    south = rows["row"].to_numpy(dtype=np.float64) / grid.rows_per_deg
    west = 100 + rows["col"].to_numpy(dtype=np.float64) / grid.cols_per_deg
    north = (rows["row"].to_numpy(dtype=np.float64) + 1) / grid.rows_per_deg
    east = 100 + (rows["col"].to_numpy(dtype=np.float64) + 1) / grid.cols_per_deg
    corners = [to_albers(lon, lat) for lon, lat in ((west, south), (east, south), (east, north), (west, north))]
    rings = np.stack([np.column_stack(corners[i]) for i in (0, 1, 2, 3, 0)], axis=1)
    return shapely.polygons(rings)


def recount_points(tables: dict[int, pd.DataFrame], count: int) -> list[tuple[str, float, float, float]]:
    """数え直す地点：日本の端など（EDGE_POINTS）と、乱数で選んだ人の住むセルの近く。半径は乱数（100〜20,000m・6 段でない）。"""
    rng = np.random.default_rng(SEED + 1)
    radii = [100.0, 20000.0, *rng.uniform(100, 20000, size=len(EDGE_POINTS) + count - 2).round(1)]
    cells = tables[250]
    picked = cells.iloc[rng.choice(len(cells), size=count, replace=False)]
    points = [(name, lon, lat) for name, lon, lat in EDGE_POINTS]
    for row in picked.itertuples(index=False):
        lon = 100 + (row.col + rng.uniform()) / 320
        lat = (row.row + rng.uniform()) / 480
        points.append((f"乱数の地点 {lon:.4f},{lat:.4f}", float(lon), float(lat)))
    return [(name, lon, lat, float(radius)) for (name, lon, lat), radius in zip(points, radii, strict=True)]


def recount_checks(cur: psycopg.Cursor, tables: dict[int, pd.DataFrame], margins: dict[int, float],
                   points: list[tuple[str, float, float, float]]) -> list[Check]:
    worst, off = 0.0, []
    for name, lon, lat, radius_m in points:
        result = call(cur, lon, lat, radius_m)
        cells, sums = recount(tables, margins, lon, lat, radius_m)
        if any(result[key] != value for key, value in cells.items()):
            off.append(f"{name} {radius_m}m のセルの数 {result['cells_250']}/{cells['cells_250']}")
        for key, want in sums.items():
            got = result["values"][key]
            if not math.isclose(got, want, rel_tol=RECOUNT_RELATIVE_TOLERANCE, abs_tol=RECOUNT_ABSOLUTE_TOLERANCE):
                off.append(f"{name} {radius_m}m {key} {got} ≠ {want}")
            if want:
                worst = max(worst, abs(got - want) / abs(want))
    return [(not off, f"駅でない地点・6 段でない半径で、セルの全件から数え直した和 ＝ 関数（{len(points)} 地点・端と海辺を含む）",
             f"相対の最大のずれ {worst:.2e}・違う {off[:5]}")]


# --- 6. 速さ -------------------------------------------------------------------------


def server_ms(cur: psycopg.Cursor, lon: float, lat: float, radius_m: int, rtt_ms: float) -> float:
    started = time.perf_counter()
    call(cur, lon, lat, radius_m)
    return max((time.perf_counter() - started) * 1000 - rtt_ms, 0.0)


def round_trip_ms(cur: psycopg.Cursor) -> float:
    times = []
    for _ in range(5):
        started = time.perf_counter()
        cur.execute("select 1")
        cur.fetchone()
        times.append((time.perf_counter() - started) * 1000)
    return statistics.median(times)


def cold_ms(cur: psycopg.Cursor, places: Sequence[tuple[str, float, float]], radius_m: int, rtt: float) -> dict[str, float]:
    """まだ触っていない所の 1 回目（冷えた状態）。"""
    return {name: server_ms(cur, lon, lat, radius_m, rtt) for name, lon, lat in places}


def warm_line(cur: psycopg.Cursor, name: str, lon: float, lat: float, rtt: float) -> tuple[str, list[str]]:
    """1 か所の 6 半径の、温めたあとの中央値（ms）と、目安を超えた半径。"""
    times = {r: statistics.median(server_ms(cur, lon, lat, r, rtt) for _ in range(WARM_REPEATS)) for r in RADII_M}
    slow = [f"{name} {RADIUS_NAMES[r]} {ms:.0f}ms" for r, ms in times.items() if ms > FAST_MS.get(r, math.inf)]
    return f"{name}：" + "・".join(f"{RADIUS_NAMES[r]} {ms:.0f}" for r, ms in times.items()), slow


def speed_checks(cur: psycopg.Cursor) -> list[Check]:
    """駅の値の照合より先に測る（照合で触ったページが温まる前）。往復の時間を引いたサーバの時間。"""
    rtt = round_trip_ms(cur)
    call(cur, 140.87, 38.26, 500)  # 接続の最初の 1 回（座標の変換の準備）を測る所の外で済ませる
    cold_large = cold_ms(cur, SPEED_PLACES, COLD_LARGE_RADIUS_M, rtt)
    cold_small = cold_ms(cur, COLD_SMALL_PLACES, COLD_SMALL_RADIUS_M, rtt)
    warm = [warm_line(cur, name, lon, lat, rtt) for name, lon, lat in SPEED_PLACES]
    print(f"  速さ（ms・往復 {rtt:.0f}ms を引いたサーバの時間）")
    print("    冷えた状態の 1 回目 20km：" + "・".join(f"{name} {ms:.0f}" for name, ms in cold_large.items()))
    print("    冷えた状態の 1 回目 2km：" + "・".join(f"{name} {ms:.0f}" for name, ms in cold_small.items()))
    for line, _ in warm:
        print(f"    温めたあと（{WARM_REPEATS} 回の中央値）{line}")
    slow_cold = [f"{name} 20km {ms:.0f}ms" for name, ms in cold_large.items() if ms > COLD_LIMIT_MS]
    slow_cold += [f"{name} 2km {ms:.0f}ms" for name, ms in cold_small.items() if ms > COLD_LIMIT_MS]
    slow_warm = [item for _, slow in warm for item in slow]
    return [
        (not slow_cold, "冷えた状態の 1 回目は 1 秒以内（20km 4 か所・2km 別の 4 か所）", f"{slow_cold}"),
        (not slow_warm, "温めたあと：2km までは 100ms・20km は 1 秒以内（4 か所 × 6 半径）", f"{slow_warm}"),
    ]


# --- 7. 本番だけ：駅の値の CSV ＝ DB・REST ----------------------------------------------------


def stored_value(row: pd.Series, key: str) -> float | None:
    """DB にあるべき駅の値。推計の無い駅（もとの 2020 年が 0 人）の推計は、CSV では 0 だが、DB には行が無い（`projection_rules.py`）。"""
    projected = re.fullmatch(r"pop_pred_2024_\d{4}_(\w+)", key)
    if projected is not None and row[f"pop_pred_2024_2020_{projected[1]}"] == 0:
        return None
    return float(row[key])


def db_station_checks(cur: psycopg.Cursor, stations: StationValues, grps: list[str]) -> list[Check]:
    """比べた駅の値の CSV が、本番の DB の駅の値（station_values・station_age_profile）と同じ（抜き取り）。"""
    keys = [f"{key}_{name}" for key in TOTAL_KEYS if not key.startswith("age_unknown") for name in RADIUS_NAMES.values()]
    cur.execute("select s.grp, mc.key, v.value::double precision from public.station_values v "
                "join public.stations s on s.id = v.station_id join public.metric_columns mc on mc.id = v.column_id "
                "where mc.key = any(%s) and s.grp = any(%s)", (keys, grps))
    db_values = {(grp, key): value for grp, key, value in cur.fetchall()}
    cur.execute("select s.grp, a.radius_m, a.year, a.age0_14, a.age15_64, a.age65_74, a.age75plus, a.age_unknown "
                "from public.stations s cross join lateral public.station_age_profile(s.grp) a where s.grp = any(%s)", (grps,))
    db_ages = {(row[0], row[1], row[2]): row[3:] for row in cur.fetchall()}
    off = []
    for grp in grps:
        row = stations.dataset.loc[grp]
        off += [f"{grp} {key}" for key in keys if db_values.get((grp, key)) != stored_value(row, key)]
        for (radius_m, year), profile in stations.profiles.loc[grp].iterrows():
            want = (*(int(profile[c]) for c in ("age0_14", "age15_64", "age65_74", "age75plus")),
                    None if pd.isna(profile["age_unknown"]) else int(profile["age_unknown"]))
            if db_ages.get((grp, radius_m, year)) != want:
                off.append(f"{grp} {radius_m}m {year} 年の年齢")
    return [(not off, f"比べた駅の値の CSV ＝ 本番の DB の駅の値（{len(grps)} 駅・総数 {len(keys)} 列と年齢の表）", f"{off[:5]}")]


def env_value(name: str) -> str:
    match = re.search(rf"^{name}=(.*)$", (ROOT / ".env").read_text(encoding="utf-8"), re.M)
    if match is None:
        raise SystemExit(f".env に {name} がありません")
    return match.group(1).strip().strip('"').strip("'")


def rest(path: str, body: object | None) -> tuple[int, object]:
    """PostgREST を anon で呼ぶ（URL と鍵は出さない）。body が None なら GET。"""
    key = env_value("SUPABASE_ANON_KEY")
    request = urllib.request.Request(
        f"{env_value('SUPABASE_URL')}/rest/v1/{path}", method="GET" if body is None else "POST",
        data=None if body is None else json.dumps(body).encode(),
        headers={"apikey": key, "Authorization": f"Bearer {key}", "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            return response.status, json.load(response)
    except urllib.error.HTTPError as error:
        return error.code, None


def rest_checks(cur: psycopg.Cursor) -> list[Check]:
    args = {"in_lon": 139.642, "in_lat": 35.55, "in_radius_m": 20000}
    status, over_rest = rest("rpc/point_mesh_values", args)
    direct = call(cur, args["in_lon"], args["in_lat"], args["in_radius_m"])
    bad_status, _ = rest("rpc/point_mesh_values", {**args, "in_radius_m": 50})
    grids_status, grids = rest("mesh_grids?select=cell_m", None)
    write_status, _ = rest("mesh_cells_500", {"cx": 0, "cy": 0, "row": 1, "col": 1})
    return [
        (status == 200 and over_rest == direct, "REST（anon・名前つき引数）からも同じ値（実数を丸めない）",
         f"HTTP {status}・人口 2020 {isinstance(over_rest, dict) and over_rest['values']['pop_2020']}"),
        (bad_status == 400, "REST：半径が範囲の外なら 400", f"HTTP {bad_status}"),
        (grids_status == 200 and isinstance(grids, list) and len(grids) == len(GRIDS), "REST：anon は表を読める", f"HTTP {grids_status}"),
        (write_status in (401, 403), "REST：anon は書き込めない", f"HTTP {write_status}"),
    ]


# --- --trial：本番に当てる前 ---------------------------------------------------------------


def trial_load(cur: psycopg.Cursor, tables: dict[int, pd.DataFrame], grids: pd.DataFrame, stations: StationValues) -> int:
    """migration を当て、試しの駅から 21km 以内のセルだけを入れる（呼び出し側がロールバックする）。入れたセルの数を返す。"""
    for migration in MIGRATIONS:
        cur.execute(migration.read_text(encoding="utf-8"))
    with cur.copy("copy public.mesh_grids (cell_m, rows_per_deg, cols_per_deg, margin_m) from stdin") as copy:
        for row in grids.itertuples(index=False):
            copy.write_row([int(row.cell_m), int(row.rows_per_deg), int(row.cols_per_deg), float(row.margin_m)])
    centers = [to_albers(np.array([lon]), np.array([lat])) for lon, lat in map(stations.lon_lat, TRIAL_GRPS)]
    inserted = 0
    for grid in GRIDS:
        table = tables[grid.cell_m]
        near = np.zeros(len(table), dtype=bool)
        for x, y in centers:
            near |= np.hypot(table["cx"].to_numpy() - float(x[0]), table["cy"].to_numpy() - float(y[0])) <= TRIAL_REACH_M
        part = table[near]
        with cur.copy(f"copy public.{grid.table} ({', '.join(table_columns(grid))}) from stdin") as copy:
            for row in part.itertuples(index=False):
                copy.write_row([None if isinstance(v, float) and math.isnan(v) else v for v in row])
        inserted += len(part)
    return inserted


# --- 本体 ----------------------------------------------------------------------------


def margins_of(grids: pd.DataFrame) -> dict[int, float]:
    return {int(row.cell_m): float(row.margin_m) for row in grids.itertuples(index=False)}


def run_trial(cur: psycopg.Cursor, tables: dict[int, pd.DataFrame], grids: pd.DataFrame) -> list[Check]:
    """--trial：migration と一部のセルを入れ、守り・入力・形・駅の値・数え直しを見る（速さ・REST は見ない）。"""
    stations = read_station_values(list(TRIAL_GRPS))
    inserted = trial_load(cur, tables, grids, stations)
    print(f"（試し：migration と {inserted:,} セルをトランザクションの中で入れた。最後にロールバックする）")
    offsets = zip(TRIAL_GRPS, map(stations.lon_lat, TRIAL_GRPS), (800.0, 3300.0, 19000.0), strict=True)
    near_trial = [(f"{grp} の 1km 先", lon + 0.01, lat - 0.005, radius) for grp, (lon, lat), radius in offsets]
    checks = [*guard_checks(cur), *input_checks(cur), *shape_checks(cur)]
    checks += parity_checks(parity_tally(cur, stations, list(TRIAL_GRPS), RADII_M), f"{len(TRIAL_GRPS)} 駅 × 6 半径")
    return checks + recount_checks(cur, tables, margins_of(grids), near_trial)


def run_loaded(cur: psycopg.Cursor, args: argparse.Namespace, tables: dict[int, pd.DataFrame], grids: pd.DataFrame) -> list[Check]:
    """入れたあと：守り・入力・形・駅の値（抜き取りか全駅）・数え直し・速さ。本番なら DB の駅の値と REST も。"""
    stations = read_station_values()
    grps = sample_grps(stations, None if args.all else args.stations)
    # 速さは、データに触れる確かめ（入力の端・形・駅の値）より先に測る（冷えた状態の 1 回目を残すため）。
    checks = [*guard_checks(cur), *speed_checks(cur), *input_checks(cur), *shape_checks(cur)]
    checks += parity_checks(parity_tally(cur, stations, grps, RADII_M), f"{len(grps):,} 駅 × 6 半径")
    checks += recount_checks(cur, tables, margins_of(grids), recount_points(tables, RANDOM_POINTS))
    if args.dsn is None:
        checks += db_station_checks(cur, stations, sample_grps(stations, DB_SAMPLE_STATIONS)) + rest_checks(cur)
    return checks


def main() -> int:
    parser = argparse.ArgumentParser(description="地点のまわりを数える関数の黄金テスト（261208 PR-1）")
    parser.add_argument("--trial", action="store_true", help="本番に当てる前：トランザクションの中で当てて確かめ、ロールバック")
    parser.add_argument("--all", action="store_true", help="全駅 × 6 半径を比べる")
    parser.add_argument("--stations", type=int, default=SAMPLE_STATIONS, help="抜き取りの駅の数")
    parser.add_argument("--dsn", help="手元の DB（既定は本番）。REST と本番の駅の値は見ない")
    args = parser.parse_args()
    tables, grids = read_tables(), read_grids()
    started = time.time()
    with connect(args.dsn) as conn:
        with conn.cursor() as cur:
            cur.execute("set statement_timeout = 0")
            checks = run_trial(cur, tables, grids) if args.trial else run_loaded(cur, args, tables, grids)
        conn.rollback()
    passed = sum(1 for ok, _, _ in checks if ok)
    print(f"\n地点のまわりを数える関数の黄金テスト — {passed}/{len(checks)}（{time.time() - started:.0f} 秒）\n")
    for ok, name, detail in checks:
        print(f"  {'✓' if ok else '✗ FAIL'}  {name}  [{detail}]")
    print("\n" + ("✅ ALL PASS" if passed == len(checks) else "❌ FAILED"))
    return 0 if passed == len(checks) else 1


if __name__ == "__main__":
    raise SystemExit(main())

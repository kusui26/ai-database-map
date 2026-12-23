"""共通 API の「地点から N m」の統合スモーク（2026-12-09・`docs/261208_PLAN_point_area.md` §5・PR-2）——本物のサーバと本物の DB。

    BASE=http://localhost:3300 REF=https://ai-database-map.vercel.app python3 tests/api-area-point.smoke.py

前提：BASE はこの枝のサーバ（`pnpm build && pnpm start -p 3300`・`.env` の SUPABASE_*）。REF は main のサーバ（本番）で、地点の無い
要約を比べる相手（省略なら比べない）。DB は `.env` の SUPABASE_DB_URL を**読むだけ**（default_transaction_read_only）。

1. **地点の要約の値 ＝ 本番の関数の返り値を Python の決まり（駅の値と照合した決まり・`pipeline/point_mesh_parity.integers`）で
   整数にした値**（人口・推計・生産年齢人口・事業所・従業者の年ごとの値と、高齢化率）。地点は 9 つ（ふつうの街・大きな円・6 段で
   ない半径・南の端・人の住む区画が無い円・海の上・人口が 1 人に満たない円・2020 年より後に人が住んだ所＝人口だけ・2026-12-23）
2. **地点の無い要約は REF（main）と同じ**（行政区域・比べる・沿線・駅から N m・範囲・都道府県・全国と、色分け）。`/api/areas` の
   書き方の一覧は同じ（REF が #228 の前なら、地点が 1 行増えるだけ）。REF が 2025 年の人口（2026-12-23・261222 PR-2）の前なら、沿線・
   駅から N m・駅の周りの分布は違う（2020 → 2025 年）ので、この比べは同じ版どうしで使う
3. 誤り：日本の外・半径の外・壊れた形は 400。色分けは地点の座標で絞る。回数の上限（1 分 30 回・31 回目は 429）
4. 速さ（往復込み）：地点の要約 1km・20km
"""

from __future__ import annotations

import json
import os
import re
import statistics
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

import psycopg

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "pipeline"))
from load_to_supabase import db_params  # noqa: E402
from point_mesh_parity import integers  # noqa: E402

BASE = os.environ.get("BASE", "http://localhost:3300").rstrip("/")
REF = os.environ.get("REF", "").rstrip("/")
TIMEOUT_S = 60
#: （名前・経度・緯度・半径 m）。`pipeline/point_mesh_fixture.py` と同じ地点。
POINTS: tuple[tuple[str, float, float, int], ...] = (
    ("#225 の評価の地点", 139.642, 35.55, 1000),
    ("日吉本町三丁目の代表点", 139.6375, 35.54986, 1000),
    ("東京駅 20km", 139.7671, 35.6812, 20000),
    ("旭川 800m", 142.3577, 43.7629, 800),
    ("波照間島", 123.7856, 24.0603, 2000),
    ("羽田空港 300m", 139.7811, 35.5494, 300),
    ("潮岬の南の海", 135.8, 32.0, 20000),
    ("関西国際空港", 135.244, 34.432, 500),
    ("晴海（2020 年より後に人が住んだ所）", 139.77656, 35.64688, 500),
)
#: 地点の無い要約（REF＝main と同じであること）。
UNCHANGED_QUERIES: tuple[str, ...] = (
    "/api/areas/summary?area=muni:14100",
    "/api/areas/summary?area=muni:14100&area=muni:14130",
    "/api/areas/summary?area=muni:14109&area=muni:14100&radiusM=2000",
    "/api/areas/summary?area=line:11302@1000",
    "/api/areas/summary?area=near:竹橋%230@5000",
    "/api/areas/summary?area=near:竹橋%230@3000&colorBy=none",
    "/api/areas/summary?area=bbox:139.55,35.4,139.72,35.53",
    "/api/areas/summary?area=pref:13&radiusM=2000&colorBy=pop_2020_2km",
    "/api/areas/summary?area=jp&colorBy=none",
    "/api/stations/classes?metric=pop_gr_2020_2015_1km&area=muni:14100",
)
#: 壊れた地点（400 で理由を返す）。
BAD_POINTS: tuple[tuple[str, str], ...] = (
    ("point:121.9,35@1000", "日本の範囲"),
    ("point:139.6,35.5@99", "100〜20000"),
    ("point:139.6,35.5@20001", "100〜20000"),
    ("point:139.6,35.5@1e3", "経度,緯度＠m"),
)
#: 地点の要約の 1 分あたりの上限（`src/app/api/areas/summary/route.ts`）。
POINT_SUMMARY_PER_MINUTE = 30


class Checks:
    def __init__(self) -> None:
        self.passed = 0
        self.failed = 0

    def add(self, ok: bool, name: str, detail: str = "") -> None:
        self.passed += ok
        self.failed += not ok
        print(f"  {'✓' if ok else '✗ FAIL'}  {name}" + ("" if ok else f"  [{detail}]"), flush=True)


def get(base: str, path: str, headers: dict[str, str] | None = None) -> tuple[int, object, str]:
    """GET（日本語は百分率符号化して送る・もう符号化してある「%23」はそのまま）。"""
    request = urllib.request.Request(base + urllib.parse.quote(path, safe="/?&=:,@%"), headers=headers or {})
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_S) as response:
            text = response.read().decode("utf-8")
            return response.status, json.loads(text), text
    except urllib.error.HTTPError as error:
        text = error.read().decode("utf-8")
        return error.code, json.loads(text) if text else None, text


def summary_path(lon: float, lat: float, radius_m: int, extra: str = "&colorBy=none") -> str:
    ref = urllib.parse.quote(f"point:{lon},{lat}@{radius_m}", safe=":,@")
    return f"/api/areas/summary?area={ref}{extra}"


def expected_integers() -> dict[str, dict[str, int]]:
    """本番の関数の返り値を Python の決まりで整数にした値（地点ごと）。DB は読むだけ。"""
    params = db_params()
    params["options"] = f"{params['options']} -c default_transaction_read_only=on"
    out = {}
    with psycopg.connect(**params) as conn:
        for name, lon, lat, radius_m in POINTS:
            (result,) = conn.execute("select public.point_mesh_values(%s, %s, %s)", (lon, lat, radius_m)).fetchone()
            out[name] = {**integers(result["values"]), "cells_250": result["cells_250"], "cells_500": result["cells_500"]}
    return out


def api_values(area: dict) -> dict[str, float]:
    """要約の区域の値 → 区域の指標の key と値（年ごとの点から・高齢化率は割合）。"""
    keys = {"population": "pop_{}", "populationFuture": "pop_pred_2024_{}", "establishments": "estab_n_{}",
            "employees": "emp_n_{}"}
    out: dict[str, float] = {}
    for total in area["totals"]:
        for point in total["points"]:
            if total["id"] in keys:
                out[keys[total["id"]].format(point["year"])] = point["value"]
            elif total["id"] == "workingAge":
                year = point["year"]
                out[f"pop15_64_{year}" if year in (2015, 2020) else f"pop15_64_pred_2024_{year}"] = point["value"]
            elif total["id"] == "agingRate":
                out[f"aging_{point['year']}"] = point["value"]
    return out


def aging_of(expected: dict[str, int], year: int) -> float | None:
    suffix = str(year) if year in (2015, 2020) else f"pred_2024_{year}"
    bands = [expected[f"{base}_{suffix}"] for base in ("pop0_14", "pop15_64", "pop65_74", "pop75")]
    total = sum(bands)
    return None if total <= 0 else (bands[2] + bands[3]) / total * 100


def check_values(checks: Checks, expected: dict[str, dict[str, int]]) -> None:
    print("1. 地点の要約の値 ＝ 本番の関数を Python の決まりで整数にした値")
    for name, lon, lat, radius_m in POINTS:
        status, body, _ = get(BASE, summary_path(lon, lat, radius_m))
        area = body["areas"][0] if status == 200 and isinstance(body, dict) else None
        if area is None:
            checks.add(False, name, f"HTTP {status}")
            continue
        values = api_values(area)
        want = expected[name]
        wrong = [key for key, value in values.items()
                 if not key.startswith("aging_") and value != want[key]]
        for key, value in values.items():
            aging = aging_of(want, int(key[6:])) if key.startswith("aging_") else None
            if key.startswith("aging_") and (aging is None or abs(value - aging) > 1e-9):
                wrong.append(key)
        # 出す系統：人の住む区画か 2025 年の人口があれば人口、2020 年に人がいれば推計・年齢、事業所のある区画があれば事業所・従業者
        # （無ければ「0 人」と言わずに、出さない理由を言う）
        shown = {"人口": any(re.fullmatch(r"pop_\d{4}", key) for key in values),
                 "推計・年齢": any(key.startswith(("pop_pred", "pop15_64", "aging")) for key in values),
                 "事業所": any(key.startswith(("estab", "emp")) for key in values)}
        want_shown = {"人口": want["cells_250"] > 0 or want["pop_2025"] > 0,
                      "推計・年齢": want["pop_2020"] > 0 and want["pop_pred_2024_2020"] > 0,
                      "事業所": want["cells_500"] > 0}
        checks.add(not wrong and shown == want_shown,
                   f"{name}：{len(values)} 値が同じ（区画 {want['cells_250']}・{want['cells_500']}・人口 2020 年 {want['pop_2020']:,} → 2025 年 {want['pop_2025']:,}）",
                   f"違う {wrong[:5]}・出した系統 {shown}・出すはず {want_shown}")


def comparable(path: str, body: object) -> object:
    """比べる形（`/api/areas` は書き方の一覧を除く——地点が 1 行増えるのは意図した違い）。"""
    if path == "/api/areas" and isinstance(body, dict):
        return {key: value for key, value in body.items() if key != "refFormatsJa"}
    return body


def check_unchanged(checks: Checks) -> None:
    if not REF:
        print("2. （REF が無いので、地点の無い要約の比べは飛ばした）")
        return
    print(f"2. 地点の無い要約は REF（{REF}）と同じ")
    for path in (*UNCHANGED_QUERIES, "/api/areas"):
        mine, theirs = get(BASE, path), get(REF, path)
        same = mine[0] == theirs[0] == 200 and comparable(path, mine[1]) == comparable(path, theirs[1])
        checks.add(same, f"{path}（HTTP {mine[0]}・{len(mine[2]):,} 文字）", f"REF HTTP {theirs[0]}")
    _, base_areas, _ = get(BASE, "/api/areas")
    _, ref_areas, _ = get(REF, "/api/areas")
    added = [f for f in base_areas["refFormatsJa"] if f not in ref_areas["refFormatsJa"]]
    removed = [f for f in ref_areas["refFormatsJa"] if f not in base_areas["refFormatsJa"]]
    # REF が #228 の前（地点の書き方が無い）なら地点が 1 行増える。町丁目（town:・PR-5）も、REF に無ければ 1 行増える
    ref_has_point = any(f.startswith("point:") for f in ref_areas["refFormatsJa"])
    ref_has_town = any(f.startswith("town:") for f in ref_areas["refFormatsJa"])
    expected_added = (0 if ref_has_point else 1) + (0 if ref_has_town else 1)
    checks.add(not removed and len(added) == expected_added and all(f.startswith(("point:", "town:")) for f in added),
               "/api/areas の書き方の一覧は同じ（REF に地点・町丁目が無ければ、その行が増えるだけ）", f"足した {added}・消えた {removed}")


def check_errors_and_classes(checks: Checks) -> None:
    print("3. 誤り・色分け・回数の上限")
    for ref, why in BAD_POINTS:
        status, body, _ = get(BASE, f"/api/areas/summary?area={urllib.parse.quote(ref, safe=':,@')}")
        message = body["error"]["message"] if isinstance(body, dict) and "error" in body else ""
        checks.add(status == 400 and why in message, f"{ref} は 400（{why}）", f"HTTP {status} {message[:80]}")
    status, body, _ = get(BASE, "/api/stations/classes?metric=pop_gr_2020_2015_1km&area=point:139.642,35.55@2000")
    checks.add(status == 200 and body["areaLabelsJa"] == ["選んだ地点から 2km"],
               "色分け：地点の座標で絞り、名前は「選んだ地点から 2km」", f"HTTP {status}")
    ip = f"198.51.100.{uuid.uuid4().int % 250 + 1}-{uuid.uuid4().hex[:6]}"
    statuses = [get(BASE, summary_path(139.642, 35.55, 1000 + index), {"x-real-ip": ip})[0]
                for index in range(POINT_SUMMARY_PER_MINUTE + 1)]
    checks.add(statuses[:-1] == [200] * POINT_SUMMARY_PER_MINUTE and statuses[-1] == 429,
               f"同じ IP の地点の要約は 1 分 {POINT_SUMMARY_PER_MINUTE} 回まで（31 回目は 429）", f"{statuses}")


def check_speed(checks: Checks) -> None:
    print("4. 速さ（往復込み・3 回の中央値・2 回目から）")
    for name, lon, lat, radius_m in (("#225 の評価の地点 1km", 139.642, 35.55, 1000), ("東京駅 20km", 139.7671, 35.6812, 20000)):
        times = []
        for index in range(4):
            started = time.perf_counter()
            status, _, _ = get(BASE, summary_path(lon, lat, radius_m, f"&colorBy=none&_={uuid.uuid4().hex}"),
                               {"x-real-ip": f"speed-{index}"})
            times.append((time.perf_counter() - started) * 1000)
        print(f"    {name}：1 回目 {times[0]:.0f}ms・中央値 {statistics.median(times[1:]):.0f}ms（HTTP {status}）")
        checks.add(status == 200, f"{name} が返る")


def main() -> int:
    checks = Checks()
    print(f"BASE={BASE}  REF={REF or '（なし）'}")
    check_values(checks, expected_integers())
    check_unchanged(checks)
    check_errors_and_classes(checks)
    check_speed(checks)
    print(f"\n{checks.passed} / {checks.passed + checks.failed} PASS")
    return 0 if checks.failed == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())

"""地点の円の値の固定データを作る（2026-12-09・261208 PR-2）— 本番の DB を読むだけ。

`tests/fixtures/point-mesh.ts` を書く：本番の関数 `point_mesh_values` の返り値（実数のまま）と、それを **Python の決まり**
（`point_mesh_parity.integers`＝駅の値と照合した決まり）で整数にした値。TypeScript の共通 API（`domain/area-summary/point-values.ts`）
が同じ整数を作ることを、`tests/domain-area-point.test.ts` が 1 人単位で確かめる——Python と TypeScript で決まりがずれないように。

地点は、ふつうの街（#225 の評価の地点・日吉本町三丁目の代表点）・大きな円（東京駅 20km）・6 段でない半径（旭川 800m）・
日本の南の端（波照間島）・人の住む区画が無く事業所だけある円（羽田空港 300m）・どちらも無い円（海の上）・人口が 1 人に満たない円（関空）。

    python3 pipeline/point_mesh_fixture.py   # 読むだけ（default_transaction_read_only）
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import psycopg

sys.path.insert(0, str(Path(__file__).resolve().parent))
from load_to_supabase import db_params  # noqa: E402
from point_mesh_parity import integers  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
FIXTURE = ROOT / "tests" / "fixtures" / "point-mesh.ts"
#: （名前・経度・緯度・半径 m）。経度・緯度は小数 5 桁（エリアの文字列と同じ桁）。
CASES: tuple[tuple[str, float, float, int], ...] = (
    ("#225 の評価の地点（日吉駅の南西 610m）", 139.642, 35.55, 1000),
    ("日吉本町三丁目の代表点", 139.6375, 35.54986, 1000),
    ("東京駅（大きな円）", 139.7671, 35.6812, 20000),
    ("旭川（6 段でない半径）", 142.3577, 43.7629, 800),
    ("波照間島（日本の南の端）", 123.7856, 24.0603, 2000),
    ("羽田空港（人の住む区画が無く、事業所だけ）", 139.7811, 35.5494, 300),
    ("潮岬の南の海（区画が無い）", 135.8, 32.0, 20000),
    ("関西国際空港（人口が 1 人に満たない）", 135.244, 34.432, 500),
)


def read_cases() -> list[dict[str, object]]:
    params = db_params()
    params["options"] = f"{params['options']} -c default_transaction_read_only=on"
    rows = []
    with psycopg.connect(**params) as conn:
        for name, lon, lat, radius_m in CASES:
            (result,) = conn.execute("select public.point_mesh_values(%s, %s, %s)", (lon, lat, radius_m)).fetchone()
            expected = integers(result["values"])
            rows.append({"name": name, "lon": lon, "lat": lat, "radiusM": radius_m,
                         "cells250": result["cells_250"], "cells500": result["cells_500"],
                         "values": result["values"], "expected": expected})
    return rows


def render(rows: list[dict[str, object]]) -> str:
    body = json.dumps(rows, ensure_ascii=False, indent=2)
    return "\n".join([
        "/**",
        " * 地点の円の値の固定データ（`pipeline/point_mesh_fixture.py` が本番の DB を読んで書く・手で直さない）。",
        " *",
        " * `values` は関数 `point_mesh_values` の返り値（実数のまま）、`expected` はそれを Python の決まり",
        " * （`pipeline/point_mesh_parity.integers`＝駅の値と照合した決まり）で整数にした値。年齢不詳（`age_unknown_*`）も入る。",
        " */",
        "",
        "export type PointMeshCase = {",
        "  readonly name: string",
        "  readonly lon: number",
        "  readonly lat: number",
        "  readonly radiusM: number",
        "  readonly cells250: number",
        "  readonly cells500: number",
        "  readonly values: Readonly<Record<string, number>>",
        "  readonly expected: Readonly<Record<string, number>>",
        "}",
        "",
        f"export const POINT_MESH_CASES: readonly PointMeshCase[] = {body}",
        "",
    ])


def main() -> int:
    rows = read_cases()
    FIXTURE.write_text(render(rows), encoding="utf-8")
    print(f"{FIXTURE.relative_to(ROOT)}：{len(rows)} 地点")
    for row in rows:
        print(f"  {row['name']}：区画 {row['cells250']}・{row['cells500']}・人口 2020 年 {row['expected']['pop_2020']:,}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

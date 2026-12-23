"""地点の円の値の固定データを作る（2026-12-09・261208 PR-2）— DB を読むだけ。

`tests/fixtures/point-mesh.ts` を書く：関数 `point_mesh_values` の返り値（実数のまま）と、それを **Python の決まり**
（`point_mesh_parity.integers`＝駅の値と照合した決まり）で整数にした値。TypeScript の共通 API（`domain/area-summary/point-values.ts`）
が同じ整数を作ることを、`tests/domain-area-point.test.ts` が 1 人単位で確かめる——Python と TypeScript で決まりがずれないように。

地点は、ふつうの街（#225 の評価の地点・日吉本町三丁目の代表点）・大きな円（東京駅 20km）・6 段でない半径（旭川 800m）・
日本の南の端（波照間島）・人の住む区画が無く事業所だけある円（羽田空港 300m）・どちらも無い円（海の上）・人口が 1 人に満たない円（関空）・
2020 年より後に人が住んだ所（晴海 500m：2025 年の人口だけがある）と、その外側（晴海 700m：2020 年の人口の 13 倍）。

    python3 pipeline/point_mesh_fixture.py   # 本番を読むだけ（default_transaction_read_only）。書いたあとに prettier をかける
    python3 pipeline/point_mesh_fixture.py --dsn "host=127.0.0.1 port=5546 dbname=trial user=postgres"   # 列を足したとき、本番に当てる前に
    python3 pipeline/point_mesh_fixture.py --check   # 書かずに、本番の返り値が今の固定データと同じか（整数は 1 人も違わず、実数は誤差の内）を見る
"""

from __future__ import annotations

import argparse
import json
import math
import re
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
    ("晴海（2020 年より後に人が住んだ所）", 139.77656, 35.64688, 500),
    ("晴海の外側（2020 年から大きく増えた所）", 139.77656, 35.64688, 700),
)


#: 固定データと比べるとき、1 つも違ってはいけない欄（地点・区画の数・整数にした値）。
EXACT_FIELDS: tuple[str, ...] = ("name", "lon", "lat", "radiusM", "cells250", "cells500", "expected")
#: 固定データと比べるときの、実数の許し（相対・PostGIS の版の違いで最後の桁が動く）。
CHECK_TOLERANCE = 1e-9


def connect(dsn: str | None) -> psycopg.Connection:
    """読むだけの接続（`--dsn` を付けなければ本番。空の `--dsn` は変数の入れ忘れなので、本番につながずに止める）。"""
    if dsn is not None and not dsn.strip():
        raise SystemExit("--dsn が空です（変数の入れ忘れ？）。本番を読むなら --dsn を付けない")
    read_only = "-c extra_float_digits=3 -c default_transaction_read_only=on"
    return psycopg.connect(dsn, options=read_only) if dsn else psycopg.connect(**{**db_params(), "options": read_only})


def read_cases(dsn: str | None) -> list[dict[str, object]]:
    rows = []
    with connect(dsn) as conn:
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
        " * 地点の円の値の固定データ（`pipeline/point_mesh_fixture.py` が DB を読んで書く・手で直さない）。",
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


def written_cases() -> list[dict[str, object]]:
    """いまの固定データ（prettier が整えた TypeScript の中の表）。"""
    body = re.search(r"readonly PointMeshCase\[\] = (\[.*\])\s*$", FIXTURE.read_text(encoding="utf-8"), re.S)
    if body is None:
        raise SystemExit(f"{FIXTURE.name} の形が違う（書き直してください）")
    text = re.sub(r"^(\s*)(\w+):", r'\1"\2":', body.group(1), flags=re.M)
    text = re.sub(r"'((?:[^'\\]|\\.)*)'", lambda match: json.dumps(match.group(1), ensure_ascii=False), text)
    return json.loads(re.sub(r",(\s*[}\]])", r"\1", text))


def check(rows: list[dict[str, object]]) -> int:
    """固定データと比べる：地点・区画の数・整数は 1 つも違わない・実数は誤差の内・値の名前が同じ。"""
    problems = []
    for row, written in zip(rows, written_cases(), strict=True):
        different = [key for key in EXACT_FIELDS if row[key] != written[key]]
        if different:
            problems.append(f"{row['name']}：{'・'.join(different)} が違う")
        if set(row["values"]) != set(written["values"]) or any(
            not math.isclose(value, written["values"][key], rel_tol=CHECK_TOLERANCE, abs_tol=1e-6) for key, value in row["values"].items()
        ):
            problems.append(f"{row['name']}：実数が違う")
    print("\n".join(["FAIL", *problems]) if problems else f"PASS  {len(rows)} 地点の返り値が、固定データと同じ")
    return 1 if problems else 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--dsn", default=None, help="手元の DB（既定は .env の SUPABASE_DB_URL＝本番）")
    parser.add_argument("--check", action="store_true", help="書かずに、今の固定データと比べる")
    args = parser.parse_args()
    rows = read_cases(args.dsn)
    if args.check:
        return check(rows)
    FIXTURE.write_text(render(rows), encoding="utf-8")
    print(f"{FIXTURE.relative_to(ROOT)}：{len(rows)} 地点")
    for row in rows:
        print(f"  {row['name']}：区画 {row['cells250']}・{row['cells500']}・人口 2020 年 {row['expected']['pop_2020']:,} → 2025 年 {row['expected']['pop_2025']:,}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

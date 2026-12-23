"""エリアの区域の値（B5a・2026-10-10）の投入 — CSV → Supabase（冪等・COPY）。

build_area_values.py・build_line_corridors.py が書いた CSV と、区域の指標のカタログ
（`src/shared/catalog/area-catalog.json`）を、`public.area_metrics`・`areas`・`area_values` へ入れる。

冪等性：一時の表へ COPY → 本物の 3 つの表をサーバの中で入れ替え（**delete** → insert … select）→ 投入後の確認を
**単一トランザクション**で行い、確認が 1 つでも崩れたらロールバック（旧データを保持）。

読む人（エリアの要約）を待たせない：手元から送る COPY は一時の表へ行い、本物の表は空にしない（truncate しない）ので、読む人は
確定まで前の値を読む。
- 2026-11-25：以前は本物の表を truncate してから COPY していて、送りが遅い間に既定の statement_timeout 2 分に当たって失敗し、
  それまで約 15 分、区域の表を排他ロックしていた → 送り先を一時の表にした
- 2026-12-23（261222 PR-1）：それでも入れ替えと確認の数秒は truncate の排他ロックで待たせ、読む人が 3 秒で打ち切られて失敗した
  → 行を消す（delete）ように変えた。消した行の場所は、確定のあとの vacuum で空ける
areas は stations を参照しないので、全量投入（load_to_supabase.py）の truncate では消えない。路線や駅を作り直したときは
build_line_corridors.py → このスクリプトの順に回す（沿線が全路線 × 3 幅そろうことは投入後の確認が見る）。

    python3 pipeline/build_area_values.py && python3 pipeline/build_line_corridors.py
    python3 pipeline/validate_area_values.py
    python3 pipeline/load_area_values.py
    python3 pipeline/load_area_values.py --dsn "host=127.0.0.1 port=5546 dbname=trial user=postgres"   # 手元の DB
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import psycopg

sys.path.insert(0, str(Path(__file__).resolve().parent))
from area_common import (  # noqa: E402
    AREA_CATALOG_JSON,
    AREA_UNITS_CSV,
    AREA_VALUES_CSV,
    KINDS,
    LINE_CORRIDOR_VALUES_CSV,
    LINE_CORRIDORS_CSV,
    read_csv,
)
from area_rules import AGE_KEY_PREFIXES, ANCHORS, LINE_WIDTHS_M, area_metrics  # noqa: E402

#: 沿線 1 つが持つ値の数（人口 3・推計 11・事業所 3・従業者 3・年齢 32＝区域の指標のうち沿線でも作るもの）。
LINE_METRIC_COUNT = sum(1 for metric in area_metrics() if metric.line is not None)
#: 2020 年の年齢の 4 区分（行政区域の和＝人口の照合に使う）。
AGE_KEYS_2020 = tuple(f"{prefix}_2020" for prefix in AGE_KEY_PREFIXES.values())
#: 入れ替える 3 つの表（入れる順＝参照される側が先）。
TABLES: tuple[str, ...] = ("area_metrics", "areas", "area_values")
#: 入れ替えのロックを待つ上限。ほかの投入と重なったら待たずに落とす（旧データのまま）。
LOCK_TIMEOUT = "10s"

AREA_COLUMNS = [
    "id", "key", "kind", "code", "line_cd", "width_m", "name_ja", "label_ja", "prefecture", "parent_key", "group_key",
    "station_count", "area_km2", "missing",
]


def _none(text: str) -> str | None:
    return text if text != "" else None


def area_rows() -> list[list[object]]:
    """行政区域（種類の順・コードの順）→ 沿線（路線コード・幅の順）。id は 1 から。"""
    units = read_csv(AREA_UNITS_CSV)
    corridors = read_csv(LINE_CORRIDORS_CSV)
    units.sort(key=lambda u: (KINDS.index(u["kind"]), u["code"]))
    corridors.sort(key=lambda c: (int(c["line_cd"]), int(c["width_m"])))
    rows: list[list[object]] = []
    for unit in units:
        rows.append([
            None, unit["key"], unit["kind"], _none(unit["code"]), None, None, unit["name"], unit["label"],
            _none(unit["prefecture"]), _none(unit["parent_key"]), _none(unit["group_key"]), None,
            float(unit["area_km2"]), unit["missing"],
        ])
    for corridor in corridors:
        rows.append([
            None, corridor["key"], "line", None, int(corridor["line_cd"]), int(corridor["width_m"]), corridor["name"],
            corridor["label"], None, None, None, int(corridor["station_count"]), float(corridor["area_km2"]), "[]",
        ])
    for number, row in enumerate(rows, start=1):
        row[0] = number
    return rows


def _stage(cur: psycopg.Cursor, catalog: dict[str, list[dict[str, object]]], areas: list[list[object]],
           values: list[dict[str, str]]) -> None:
    """一時の表（`stage_*`・トランザクションの終わりで消える）へ COPY する。本物の表はロックしない（読み手を止めない）。"""
    metric_id = {metric["key"]: number for number, metric in enumerate(catalog["metrics"], start=1)}
    area_id = {row[1]: row[0] for row in areas}
    for table in TABLES:
        cur.execute(f"create temp table stage_{table} (like public.{table} including defaults) on commit drop")
    with cur.copy("copy stage_area_metrics (id, key, meta) from stdin") as copy:
        for metric in catalog["metrics"]:
            copy.write_row([metric_id[str(metric["key"])], metric["key"], json.dumps(metric, ensure_ascii=False)])
    with cur.copy(f"copy stage_areas ({','.join(AREA_COLUMNS)}) from stdin") as copy:
        for row in areas:
            copy.write_row(row)
    with cur.copy("copy stage_area_values (area_id, metric_id, value) from stdin") as copy:
        for value in values:
            copy.write_row([area_id[value["area_key"]], metric_id[value["metric_key"]], float(value["value"])])


def _swap(cur: psycopg.Cursor) -> None:
    """本物の 3 つの表を一時の表の中身に入れ替える（サーバの中だけ。行を消すだけなので、読み手は確定まで前の値を読む）。"""
    cur.execute(f"set local lock_timeout = '{LOCK_TIMEOUT}'")
    for table in reversed(TABLES):  # 参照する側から消す
        cur.execute(f"delete from public.{table}")
    columns = {"area_metrics": "id, key, meta", "areas": ", ".join(AREA_COLUMNS), "area_values": "area_id, metric_id, value"}
    for table in TABLES:
        cur.execute(f"insert into public.{table} ({columns[table]}) select {columns[table]} from stage_{table}")


def copy_area_values(cur: psycopg.Cursor) -> tuple[int, int, int]:
    """カタログと CSV を一時の表へ COPY し、本物の 3 つの表を入れ替える（呼び出し側のトランザクション内で実行）。"""
    catalog = json.loads(AREA_CATALOG_JSON.read_text(encoding="utf-8"))
    metric_keys = {metric["key"] for metric in catalog["metrics"]}
    areas = area_rows()
    values = read_csv(AREA_VALUES_CSV) + read_csv(LINE_CORRIDOR_VALUES_CSV)
    stray = sorted({v["area_key"] for v in values} - {row[1] for row in areas}) + sorted({v["metric_key"] for v in values} - metric_keys)
    if stray:
        raise SystemExit(f"区域・指標に無い鍵の値がある（CSV とカタログがずれている）: {stray[:5]}")
    # 送りの COPY は一時の表へ（遅くても本物の表を止めない）。ほかの投入（load_to_supabase.py・load_station_age.py）と同じく
    # 既定の statement_timeout（2 分）を外す——20 万行の送りはネットワーク次第で 2 分を超えうる
    cur.execute("set statement_timeout = 0")
    started = time.time()
    _stage(cur, catalog, areas, values)
    staged = time.time()
    _swap(cur)
    print(f"一時の表へ送る {staged - started:.1f} 秒・入れ替え {time.time() - staged:.1f} 秒")
    return len(catalog["metrics"]), len(areas), len(values)


def _value_sql(area_key: str, metric_key: str) -> str:
    return (
        "select round(v.value) from public.area_values v join public.areas a on a.id = v.area_id "
        "join public.area_metrics m on m.id = v.metric_id "
        f"where a.key = '{area_key}' and m.key = '{metric_key}'"
    )


#: 投入後の確認（SQL・期待値）。崩れたらロールバックする。
POST_LOAD_CHECKS: tuple[tuple[str, str, object], ...] = (
    *(
        (f"固定値 {key} {metric}", _value_sql(key, metric), want)
        for (key, metric), want in ANCHORS.items()
    ),
    (
        "どの路線にも 3 幅の沿線がある（lines と areas がずれていない）",
        "select count(*) from public.lines l where (select count(*) from public.areas a where a.line_cd = l.line_cd) "
        f"<> {len(LINE_WIDTHS_M)}",
        0,
    ),
    (
        "沿線の駅の数が lines の駅の数と合う",
        "select count(*) from public.areas a join public.lines l using (line_cd) where a.station_count <> l.station_count",
        0,
    ),
    (
        f"沿線にはどれも {LINE_METRIC_COUNT} の値がある（人口 3・推計 11・事業所 3・従業者 3・年齢 32）",
        "select count(*) from public.areas a where a.kind = 'line' and "
        f"(select count(*) from public.area_values v where v.area_id = a.id) <> {LINE_METRIC_COUNT}",
        0,
    ),
    (
        "行政区域の 2020 年の年齢の 4 区分の和＝人口（年齢のある区域すべて）",
        "select count(*) from public.areas a "
        "join public.area_values t on t.area_id = a.id join public.area_metrics tm on tm.id = t.metric_id "
        "and tm.key = 'pop_2020' where a.kind <> 'line' and abs(t.value - ("
        "select sum(v.value) from public.area_values v join public.area_metrics m on m.id = v.metric_id "
        f"where v.area_id = a.id and m.key in ({', '.join(repr(key) for key in AGE_KEYS_2020)}))) > 0.5",
        0,
    ),
    (
        "どの行政区域にも 2025 年の人口がある",
        "select count(*) from public.areas a where a.kind <> 'line' and not exists ("
        "select 1 from public.area_values v join public.area_metrics m on m.id = v.metric_id "
        "where v.area_id = a.id and m.key = 'pop_2025')",
        0,
    ),
    (
        "政令市の区の 2025 年の人口の和＝市（20 市）",
        "select count(*) from public.areas c where c.kind = 'city' and abs(("
        "select v.value from public.area_values v join public.area_metrics m on m.id = v.metric_id "
        "where v.area_id = c.id and m.key = 'pop_2025') - ("
        "select sum(v.value) from public.areas w join public.area_values v on v.area_id = w.id "
        "join public.area_metrics m on m.id = v.metric_id where w.parent_key = c.key and m.key = 'pop_2025')) > 0.5",
        0,
    ),
)


def run_post_load_checks(cur: psycopg.Cursor) -> list[str]:
    failures = []
    for name, sql, expected in POST_LOAD_CHECKS:
        cur.execute(sql)
        row = cur.fetchone()
        actual = None if row is None or row[0] is None else (int(row[0]) if isinstance(expected, int) else row[0])
        status = "PASS" if actual == expected else "FAIL"
        print(f"  {status}  {name}（{actual}）")
        if actual != expected:
            failures.append(name)
    return failures


def connect(dsn: str | None) -> psycopg.Connection:
    """既定は本番（`load_to_supabase.db_params`）。dsn を渡すと手元の DB。"""
    if dsn is not None:
        return psycopg.connect(dsn, options="-c extra_float_digits=3")
    from load_to_supabase import db_params

    return psycopg.connect(**db_params())


def vacuum(conn: psycopg.Connection) -> None:
    """確定のあと：消した行の場所を空けて、統計を取り直す（トランザクションの外でしか流せない）。"""
    conn.autocommit = True
    with conn.cursor() as cur:
        for table in TABLES:
            cur.execute(f"vacuum (analyze) public.{table}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--dsn", help="手元の DB に入れるときの接続（既定は .env の SUPABASE_DB_URL＝本番）")
    args = parser.parse_args()
    with connect(args.dsn) as conn:
        with conn.cursor() as cur:
            metrics, areas, values = copy_area_values(cur)
            swapped = time.time()
            print(f"投入：指標 {metrics}・区域 {areas:,}・値 {values:,}")
            failures = run_post_load_checks(cur)
            if failures:
                conn.rollback()
                print(f"投入後の確認が崩れたのでロールバックした：{failures}")
                return 1
        conn.commit()
        print(f"コミットした（入れ替えのあと確定まで {time.time() - swapped:.1f} 秒）")
        vacuum(conn)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

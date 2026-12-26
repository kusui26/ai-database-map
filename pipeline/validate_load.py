"""P2b — 投入の全数検証（独立照合・監査レポート生成）。

CSV を独立に読み、DB（Supabase）の投入結果と照合する：
  (a) station_values 件数 = CSV 非NaN セル数（数値列）− フラグ列の 0（推計の無い駅の将来推計も、CSV の 0 を空とみなして数えない・
      `projection_rules.py`）
  (b) 列ごとの件数一致（列数は CSV から導出）
  (c) 無作為 300 セルの値一致
  (d) 全国計（sum）一致：代表列
  (e) DB サイズ実測（Supabase Pro のディスク 8GB に対する基準・2026-11-24 に無料枠の 475MB から上げた）
  (f) フラグ列に値 0 の行が無い（「行が無い＝0」の規約・260816 の容量対策）
  ＋ stations/metric_columns 件数・lp_near_use・pax_latest の健全性

`station_values.value` が `real`（float4）の DB では、**期待値の側を float4 に丸めてから
厳密比較する**（許容誤差は緩めない）。こうすると「丸めが正しく行われたこと」まで検証できる。

    python3 pipeline/validate_load.py   # 全 PASS で exit 0、docs/p2b_load_report.md を出力
"""

from __future__ import annotations

import json
import math
import random
import sys
from pathlib import Path

import pandas as pd
import psycopg

sys.path.insert(0, str(Path(__file__).resolve().parent))
from station_columns import read_dataset_frame  # noqa: E402  （station_dataset.csv ＋ 年齢の列・2026-11-24）
from projection_rules import blank_missing_projections  # noqa: E402
from load_to_supabase import (  # noqa: E402
    PAX_DESC,
    db_params,
    read_catalog,
    round_to_stored,
    value_column_type,
)

ROOT = Path(__file__).resolve().parents[1]
REPORT = ROOT / "docs" / "p2b_load_report.md"
CATALOG_PATH = ROOT / "src" / "shared" / "catalog" / "catalog.json"
SAMPLE_N = 300
SEED = 42
#: DB の大きさの基準（MB）。本番は Supabase Pro（ディスク 8GB・Spend Cap がオンだと 8GB より広がらず、ディスクの 95% で
#: 読み取り専用になる）。フルロード（truncate → COPY を 1 つのトランザクションで）はコミットまで旧と新の値の表が同時にあり、
#: WAL も 1GB 前後使うので、DB が 2GB でもピークは約 4.8GB——読み取り専用の線まで余裕がある大きさの、ディスクの 4 分の 1。
#: 以前は無料枠の 500MB の 95%（475MB）だった（計画書 docs/261122_PLAN_population_improvement.md §4.3）。
DB_SIZE_GATE_MB = 2048
#: 指標ではない駅属性（`docs/dataset.md` §2.1）。値列数はここから導出するので、
#: データセットに列が増えても検証値を書き換えなくてよい（かつて 488 で固定していて陳腐化した）。
IDENTITY_COLUMNS = {
    "grp", "station_name", "label", "search_label", "prefecture",
    "lon", "lat", "n_op", "operators", "level_complete",
}
SPOT_COLUMNS = [
    "pax_2024", "pop_2020_1km", "pop_gr_2020_2015_2km",
    "lp_med_1km", "bus_n_1km", "estab_n_2021_1km", "emp_n_2021_1km",
    "inc_total_2025_1km", "sales_dest_2021_1km",
]


def flag_keys() -> set[str]:
    """信頼性フラグの列（kind='flag'）。**0 は格納しない**ので期待行数から差し引く。"""
    entries = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))["entries"]
    return {e["key"] for e in entries if e["kind"] == "flag"}


def main() -> int:
    df = blank_missing_projections(read_dataset_frame(low_memory=False), read_catalog())
    n = len(df)
    checks: list[tuple[bool, str, str]] = []
    facts: dict[str, str] = {}

    def check(ok: bool, name: str, detail: str = "") -> None:
        checks.append((ok, name, detail))

    with psycopg.connect(**db_params()) as conn, conn.cursor() as cur:
        cur.execute("select key, id from public.metric_columns")
        colid: dict[str, int] = dict(cur.fetchall())
        value_keys = [k for k in df.columns if k in colid]
        numeric_keys = [k for k in value_keys if k != "lp_near_use"]

        # 期待値を DB の保存精度（float8 / float4）に合わせる。以降の (a)〜(d) はそのまま厳密比較。
        vtype = value_column_type(cur)
        round_to_stored(df, numeric_keys, vtype)
        facts["value_type"] = vtype

        # metric_columns / stations 件数
        cur.execute("select count(*) from public.metric_columns")
        db_metrics = cur.fetchone()[0]
        want_metrics = len([c for c in df.columns if c not in IDENTITY_COLUMNS])
        check(db_metrics == want_metrics, f"metric_columns 件数 = CSV 値列数 = {want_metrics}",
              f"db={db_metrics}")

        cur.execute("select count(*) from public.stations")
        db_stations = cur.fetchone()[0]
        facts["stations"] = f"{db_stations:,}"
        check(db_stations == n == 9273, "stations 件数 = CSV 行数 = 9273", f"db={db_stations} csv={n}")

        # (a) 総件数 = CSV 非NaN セル数 − フラグ列の 0（「行が無い＝0」の規約）
        flags = flag_keys()

        def want_rows(key: str) -> int:
            n = int(df[key].notna().sum())
            return n - int((df[key] == 0).sum()) if key in flags else n

        csv_cells = int(df[numeric_keys].notna().to_numpy().sum())
        csv_rows = sum(want_rows(k) for k in numeric_keys)
        facts["flag_zeros"] = f"{csv_cells - csv_rows:,}"
        cur.execute("select count(*) from public.station_values")
        db_values = cur.fetchone()[0]
        facts["station_values"] = f"{db_values:,}"
        check(db_values == csv_rows,
              f"(a) station_values 件数 = CSV 非NaN セル数 − フラグの 0（{len(numeric_keys)}列）",
              f"db={db_values:,} csv={csv_rows:,}（非NaN {csv_cells:,} − フラグの0 {csv_cells - csv_rows:,}）")

        # (b) 列ごとの件数一致
        cur.execute("select column_id, count(*) from public.station_values group by column_id")
        db_percol = {cid: c for cid, c in cur.fetchall()}
        col_mismatch = [
            (k, want_rows(k), db_percol.get(colid[k], 0))
            for k in numeric_keys
            if want_rows(k) != db_percol.get(colid[k], 0)
        ]
        check(not col_mismatch, f"(b) 列ごとの件数一致（{len(numeric_keys)}列）", f"{col_mismatch[:3]}")

        # (c) 無作為 300 セルの値一致
        rng = random.Random(SEED)
        samples: list[tuple[int, int, float, str]] = []
        while len(samples) < SAMPLE_N:
            ri = rng.randrange(n)
            k = numeric_keys[rng.randrange(len(numeric_keys))]
            val = df.iat[ri, df.columns.get_loc(k)]
            # 格納しないフラグの 0 は標本から外す（(f) で「無いこと」を別に検証する）。
            if pd.notna(val) and not (k in flags and float(val) == 0):
                samples.append((colid[k], ri + 1, float(val), k))
        cids = [s[0] for s in samples]
        sids = [s[1] for s in samples]
        # value は float8 に拡張して受け取る。`real` のテキスト表現は「float4 として最短で
        # 往復する 10 進数」（float4 の 397.100006… は "397.1"）なので、そのまま float64 に
        # 読むと期待値（float32 を float64 に広げた値）と一致しない。拡張してから比較する。
        cur.execute(
            "select sv.column_id, sv.station_id, sv.value::double precision "
            "from unnest(%s::int[], %s::int[]) "
            "as u(column_id, station_id) join public.station_values sv using (column_id, station_id)",
            (cids, sids),
        )
        dbmap = {(cid, sid): v for cid, sid, v in cur.fetchall()}
        cell_bad = [
            (k, sid, csvval, dbmap.get((cid, sid)))
            for cid, sid, csvval, k in samples
            if dbmap.get((cid, sid)) is None
            or not math.isclose(dbmap[(cid, sid)], csvval, rel_tol=1e-9, abs_tol=1e-6)
        ]
        check(not cell_bad, f"(c) 無作為 {SAMPLE_N} セルの値一致", f"{cell_bad[:3]}")

        # (d) 全国計（sum）一致
        sum_bad = []
        for k in SPOT_COLUMNS:
            if k not in colid:
                continue
            csv_sum = float(df[k].sum())
            # sum(real) は real を返し 9,273 行の加算で誤差が積もるため、float8 にしてから足す。
            cur.execute("select sum(value::double precision) from public.station_values "
                        "where column_id=%s", (colid[k],))
            db_sum = float(cur.fetchone()[0])
            if not math.isclose(db_sum, csv_sum, rel_tol=1e-6):
                sum_bad.append((k, csv_sum, db_sum))
        check(not sum_bad, f"(d) 全国計（sum）一致：{len(SPOT_COLUMNS)}列", f"{sum_bad[:3]}")

        # lp_near_use（stations）
        cur.execute("select count(lp_near_use) from public.stations")
        db_use = cur.fetchone()[0]
        csv_use = int(df["lp_near_use"].notna().sum())
        check(db_use == csv_use, "lp_near_use（stations）非null件数一致", f"db={db_use} csv={csv_use}")

        # pax_latest 健全性（抜取）
        expected_pax = df[PAX_DESC].bfill(axis=1).iloc[:, 0]
        cur.execute("select id, pax_latest from public.stations")
        db_pax = dict(cur.fetchall())
        idxs = [0, n // 2, n - 1] + [rng.randrange(n) for _ in range(20)]
        pax_bad = []
        for ri in idxs:
            exp = expected_pax.iloc[ri]
            exp_i = None if pd.isna(exp) else int(round(exp))
            if db_pax.get(ri + 1) != exp_i:
                pax_bad.append((ri + 1, exp_i, db_pax.get(ri + 1)))
        check(not pax_bad, "pax_latest = 最新非NaN乗降客数（抜取23件）", f"{pax_bad[:3]}")

        # (e) DB サイズ
        cur.execute("select pg_database_size(current_database())")
        db_bytes = cur.fetchone()[0]
        cur.execute(
            "select sum(pg_total_relation_size(c)) from "
            "(values ('public.stations'::regclass),('public.metric_columns'),('public.station_values')) t(c)"
        )
        tables_bytes = cur.fetchone()[0]
        db_mb = db_bytes / 1024 / 1024
        facts["db_size"] = f"{db_mb:.0f} MB"
        facts["tables_size"] = f"{tables_bytes / 1024 / 1024:.0f} MB"
        # 基準は DB_SIZE_GATE_MB（Pro のディスク 8GB の 4 分の 1）。経緯：当初は 400MB（当時の実測 348MB ＋ 余裕）、
        # 無料枠の時期は 500MB の 95%（475MB）。260816：売上 126 列（+約 111 万行）を足すと対策なしでは 514MB で**超過**し、
        # フラグ列の 0 を格納しない対策（`drop_flag_zeros`・約 87 万行 ≒ 62MB）で収めた（docs/260816_sales.md §12.4）。
        # 2026-11-24：人口の年齢 78 列（約 40MB）で約 480MB になり、無料枠の基準を越えるので Pro の基準に上げた。
        check(db_mb < DB_SIZE_GATE_MB, f"(e) DB サイズ < {DB_SIZE_GATE_MB:,}MB（Pro のディスク 8GB の 4 分の 1）",
              f"{db_mb:.0f} MB")

        # (f) フラグ列に値 0 の行が無い（対策 A が効いていること・意味は「行が無い＝0」）
        cur.execute(
            "select count(*) from public.station_values sv "
            "join public.metric_columns mc on mc.id = sv.column_id "
            "where mc.meta ->> 'kind' = 'flag' and sv.value = 0"
        )
        zero_rows = cur.fetchone()[0]
        check(zero_rows == 0, "(f) フラグ列に値 0 の行が無い（行が無い＝0 の規約）", f"{zero_rows:,} 行")

    passed = sum(1 for ok, _, _ in checks if ok)
    all_ok = passed == len(checks)

    lines = [
        "# P2b 投入検証レポート（自動生成）",
        "",
        f"`pipeline/validate_load.py` が CSV と Supabase を独立照合。**{passed}/{len(checks)} PASS**"
        + ("（✅ ALL PASS）" if all_ok else "（❌ FAILED）"),
        "",
        "## 実測値",
        "",
        f"- stations: **{facts['stations']}** 行",
        f"- station_values: **{facts['station_values']}** 行"
        f"（フラグの 0 は格納しない規約で {facts['flag_zeros']} 行を省略）",
        f"- DB サイズ: **{facts['db_size']}**（うち 3テーブル {facts['tables_size']}）",
        f"- `station_values.value` の型: **{facts['value_type']}**"
        + ("（期待値も float4 に丸めて厳密比較）" if facts["value_type"] == "real" else ""),
        "",
        "## チェック結果",
        "",
    ]
    for ok, name, detail in checks:
        lines.append(f"- [{'PASS' if ok else 'FAIL'}] {name}" + ("" if ok else f" → {detail}"))
    lines.append("")
    REPORT.write_text("\n".join(lines) + "\n", encoding="utf-8")

    print("\n".join(lines))
    print(f"\n→ {REPORT.relative_to(ROOT)}")
    return 0 if all_ok else 1


if __name__ == "__main__":
    raise SystemExit(main())

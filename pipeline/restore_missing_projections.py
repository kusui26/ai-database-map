"""推計の無い駅の将来推計を、消す前の値（ほとんどが 0・誤差は −100）で入れ直す（2026-12-26・計画書 261222 §21）。

**戻すときだけ使う**：migration 20261226140000 が消した行を、手元の `station_dataset.csv`（ノートブックの表）から入れ直す。順位・散布・地図の色・
CSV は、消す前と同じ（推計の無い駅が「0 人」と出る）に戻る。もうある行には触れない（何度流しても同じ）。入れる行が、消した数（2,555）でも
0（もう戻した表）でもなければ、何も入れずに止まる。

    python3 pipeline/restore_missing_projections.py --dry-run   # 入れてみて、数を見て、取り消す
    python3 pipeline/restore_missing_projections.py             # 本番（.env の SUPABASE_DB_URL。**了承をいただいてから**）
"""

from __future__ import annotations

import sys
from pathlib import Path

import pandas as pd
import psycopg

sys.path.insert(0, str(Path(__file__).resolve().parent))
from load_to_supabase import db_params, read_catalog  # noqa: E402
from projection_rules import projection_editions  # noqa: E402
from station_columns import JOIN_KEY, read_dataset_frame  # noqa: E402

#: migration 20261226140000 が消した行の数。
DROPPED_ROWS = 2_555


def missing_values() -> pd.DataFrame:
    """消した値（grp・key・value）：もとの年の人数が 0 の駅の、その版 × 半径の推計と誤差。"""
    table = read_dataset_frame(low_memory=False).set_index(JOIN_KEY)
    parts = [
        table.loc[table[edition.base] == 0, list(edition.keys)].stack().dropna()
        for edition in projection_editions(read_catalog())
    ]
    return pd.concat(parts).rename("value").rename_axis([JOIN_KEY, "key"]).reset_index()


def restore(cur: psycopg.Cursor) -> int:
    """消した値を入れ直して、入れた行の数を返す。"""
    values = missing_values()
    cur.execute(
        "insert into public.station_values (column_id, station_id, value) "
        "select m.id, s.id, r.value from unnest(%s::text[], %s::text[], %s::real[]) r(grp, key, value) "
        "join public.stations s on s.grp = r.grp join public.metric_columns m on m.key = r.key "
        "on conflict (column_id, station_id) do nothing",
        (values[JOIN_KEY].tolist(), values["key"].tolist(), values["value"].astype(float).tolist()),
    )
    return cur.rowcount


def main() -> int:
    dry_run = "--dry-run" in sys.argv
    with psycopg.connect(**db_params()) as conn, conn.cursor() as cur:
        rows = restore(cur)
        if rows not in (0, DROPPED_ROWS):
            conn.rollback()
            raise SystemExit(f"入れる行が {DROPPED_ROWS:,} でない（{rows:,}）。値の表が想定と違うので、何も入れない")
        if dry_run:
            conn.rollback()
    print(f"{'（試し・取り消した）' if dry_run else 'OK '}{rows:,} 行を入れ直{'す' if dry_run else 'した'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

"""駅名の読みを Supabase の stations.reading へ入れる（駅名の検索用・2026-12-25・`docs/261001_fix_user_feedback_ui.md` §6.9.4）。

`load_municipality.py` と同じ流儀（別 CSV・冪等・`load_to_supabase.py` の全量投入からも呼ぶ・欠けたら**失敗**）。欠けたまま通ると、
「しんじゅく」と打っても駅が出ないことに、だれも気づけない。

    python3 pipeline/build_station_readings.py    # data/derived/station_readings.csv を作る
    python3 pipeline/load_station_readings.py     # 既存 DB へ単独適用（フルロード不要・数秒・読み取りは止まらない）

読みの鍵（reading_key・検索が比べる形）は、DB のトリガーが入れる（migration 20261225200100）。
"""

from __future__ import annotations

import csv
from pathlib import Path

import psycopg

ROOT = Path(__file__).resolve().parents[1]
READINGS_CSV = ROOT / "data" / "derived" / "station_readings.csv"
READING_COLUMNS = ["grp", "reading"]


def read_readings(csv_path: Path) -> list[tuple[str, str]]:
    if not csv_path.exists():
        raise SystemExit(f"{csv_path} がありません。build_station_readings.py を先に実行してください")
    with csv_path.open(newline="", encoding="utf-8") as handle:
        reader = csv.DictReader(handle)
        if list(reader.fieldnames or []) != READING_COLUMNS:
            raise SystemExit(f"{csv_path.name} の列が想定と違います: {reader.fieldnames}")
        return [(row["grp"], row["reading"]) for row in reader]


def apply_station_readings(cur: psycopg.Cursor, csv_path: Path = READINGS_CSV) -> int:
    """一時テーブルへ COPY → 読みが変わる駅だけ UPDATE。全駅に付いたことまで検証して、変えた件数を返す。"""
    cur.execute("create temp table _reading (grp text primary key, reading text not null) on commit drop")
    with cur.copy("copy _reading (grp, reading) from stdin") as copy:
        for row in read_readings(csv_path):
            copy.write_row(row)

    cur.execute("select r.grp from _reading r left join public.stations s on s.grp = r.grp where s.id is null limit 5")
    orphans = [row[0] for row in cur.fetchall()]
    if orphans:
        raise SystemExit(f"CSV にだけ存在する grp: {orphans} — build_station_readings.py を実行し直してください")

    cur.execute(
        "update public.stations s set reading = r.reading "
        "from _reading r where r.grp = s.grp and s.reading is distinct from r.reading"
    )
    updated = cur.rowcount

    cur.execute("select grp from public.stations where coalesce(reading_key, '') = '' limit 5")
    missing = [row[0] for row in cur.fetchall()]
    if missing:
        raise SystemExit(f"読みが付かない駅: {missing} — 駅マスタが変わっています。build_station_readings.py を実行し直してください")
    return updated


def main() -> int:
    import sys

    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from load_to_supabase import db_params

    with psycopg.connect(**db_params()) as conn:
        with conn.cursor() as cur:
            updated = apply_station_readings(cur)
            cur.execute("select station_name from public.search_stations('しんじゅく')")
            first = cur.fetchone()
        conn.commit()
    print(f"OK stations {updated:,} 駅の読みを更新（「しんじゅく」の先頭は {first[0] if first else '無し'}）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

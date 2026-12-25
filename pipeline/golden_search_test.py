"""駅名の検索（search_stations）が、「ヶ」の書き方の違いをそろえる（本物の DB・2026-12-25）。

migration `20261225090000_search_stations_fold_ke.sql` を確かめる。駅名は原典の書き方のまま持つ（霞ヶ関・自由が丘・泉ケ丘）。
以前の検索は打った言葉をそのまま比べていたので、「霞が関」でも「霞ケ関」でも 1 駅も出なかった。

  1. どの書き方でも見つかる：名前に「ヶ」の字（ヶ・ヵ・ケ・が・ガ）のある全駅で、5 通りのどれで書いても同じ駅が出て、その駅が入る。
     書き方だけが違う別の駅（3 組）は、書いたとおりの駅が先頭
  2. 計算どおり：言葉ごと（上の 5 通り・打っている途中の形・「ヶ」の字の無い言葉）に、stations の表から Python で数えた答え
     （そろえた駅名か検索名に含む・書いたとおりの駅名で当たる駅が先・乗降の多い順・10 件まで）と、駅も並びも一致する
  3. ほかは変えない：「ヶ」の字の無い言葉は、当てる前の関数と 1 行・1 列も違わない（--trial のときだけ）
  4. 形：そろえる字は 4 つ・fold_ke は展開されて新しい索引で引く・前の索引は無い・引数と返り値・設定・権限は以前のまま
  5. PostgREST（anon）からも「霞が関」で霞ヶ関が 2 駅（当てたあとだけ）

    python3 pipeline/golden_search_test.py           # 当てたあと：全 PASS で exit 0
    python3 pipeline/golden_search_test.py --trial   # 当てる前：トランザクションの中で当てて確かめ、ロールバック

⚠ --trial は、前の索引を落とす所だけを飛ばす。drop index は表の読み取りも止めるロックを取り、確かめの 1 分のあいだ離さない。
"""

from __future__ import annotations

import sys
from dataclasses import dataclass
from pathlib import Path

import psycopg

sys.path.insert(0, str(Path(__file__).resolve().parent))
from golden_station_filter_test import Checks, body_plan, rest  # noqa: E402
from load_to_supabase import ROOT, db_params  # noqa: E402

MIGRATION = ROOT / "supabase" / "migrations" / "20261225090000_search_stations_fold_ke.sql"
FUNCTION = "search_stations"
#: 「ヶ」の書き方。検索は最後の 1 つ（ケ）にそろえる。
SPELLINGS = "ヶヵがガケ"
FOLD = str.maketrans("ヶヵがガ", "ケケケケ")
MAX_ROWS = 10
#: 書き方だけが違う別の駅（全国でこれだけ）。
PAIRS = (("自由が丘", "自由ヶ丘"), ("ひばりヶ丘", "ひばりが丘"), ("三国ヶ丘", "三国が丘"))
#: 「ヶ」の字の無い言葉は、駅をこの間隔で抜き、名前の頭から 1 文字ずつ伸ばした形（打っている途中の形）で見る。
PLAIN_STEP = 40
COLUMNS = ("grp", "station_name", "label", "search_label", "prefecture", "municipality", "lon", "lat", "pax_latest")
NEW_INDEXES = {"stations_name_fold_trgm", "stations_search_fold_trgm"}
OLD_INDEXES = {"stations_name_trgm", "stations_search_trgm"}


def folded(text: str) -> str:
    """「ヶ」の書き方をそろえ、大文字と小文字も区別しない形（ilike と同じ）。"""
    return text.translate(FOLD).lower()


@dataclass(frozen=True)
class Station:
    grp: str
    name: str
    name_key: str
    label_key: str
    pax: int | None


def has_ke(text: str) -> bool:
    return any(char in SPELLINGS for char in text)


def spelled(text: str) -> list[str]:
    """「ヶ」の字を、5 通りの書き方のそれぞれに替えた形。"""
    return [text.translate(str.maketrans(SPELLINGS, char * len(SPELLINGS))) for char in SPELLINGS]


def prefixes(name: str) -> list[str]:
    return [name[:length] for length in range(1, len(name) + 1)]


def all_stations(cur: psycopg.Cursor) -> list[Station]:
    cur.execute("select grp, station_name, search_label, pax_latest from public.stations order by id")
    return [Station(grp, name, folded(name), folded(label), pax) for grp, name, label, pax in cur.fetchall()]


def answers(cur: psycopg.Cursor, words: list[str]) -> dict[str, list[tuple[object, ...]]]:
    """言葉ごとの関数の答え（関数の並びのまま・全部の列）。"""
    cur.execute(
        f"select w.word, r.* from unnest(%s::text[]) with ordinality w(word, i) "
        f"cross join lateral public.{FUNCTION}(w.word) with ordinality r({', '.join(COLUMNS)}, o) order by w.i, r.o",
        (words,),
    )
    found: dict[str, list[tuple[object, ...]]] = {word: [] for word in words}
    for word, *columns in cur.fetchall():
        found[word].append(tuple(columns[: len(COLUMNS)]))
    return found


def rank_of(station: Station, word: str, key: str) -> tuple[int, int] | None:
    """並びの鍵（書いたとおりの駅名で当たる駅が先・乗降の多い順・乗降の無い駅は最後）。当たらなければ None。"""
    if key not in station.name_key and key not in station.label_key:
        return None
    return (0 if word.lower() in station.name.lower() else 1, -(station.pax if station.pax is not None else -1))


def differs(stations: list[Station], word: str, rows: list[tuple[object, ...]]) -> bool:
    """関数の答えが、表から数えた答えと違うか（乗降が同じ駅どうしの並びは問わない）。"""
    key = folded(word)
    ranks = {station.grp: rank for station in stations if (rank := rank_of(station, word, key)) is not None}
    return [ranks.get(str(row[0])) for row in rows] != sorted(ranks.values())[:MAX_ROWS]


def check_spellings(checks: Checks, cur: psycopg.Cursor, stations: list[Station]) -> None:
    targets = [station for station in stations if has_ke(station.name)]
    found = answers(cur, sorted({word for station in targets for word in spelled(station.name)}))
    split = [s.name for s in targets if len({frozenset(found[word]) for word in spelled(s.name)}) != 1]
    checks.add(len(targets) > 150 and not split, "5 通りのどれで書いても、出る駅は同じ", f"{len(targets)} 駅・違う駅 {split[:5]}")
    missing = [s.grp for s in targets if s.grp not in {row[0] for row in found[s.name]}]
    checks.add(not missing, "駅名を書けば、その駅が出る", f"出ない駅 {missing[:5]}" if missing else "")
    tops = {name: [row[0] for row in rows] for name, rows in answers(cur, [name for pair in PAIRS for name in pair]).items()}
    expected = {name: [f"{name}#0", f"{other}#0"] for a, b in PAIRS for name, other in ((a, b), (b, a))}
    checks.add(tops == expected, "書き方だけが違う別の駅（3 組）は、書いたとおりの駅が先頭で、もう 1 駅が次", "" if tops == expected else f"{tops}")
    kasumi = [row[3] for row in answers(cur, ["霞が関"])["霞が関"]]
    checks.add(kasumi == ["霞ヶ関（東京地下鉄・東京都）", "霞ヶ関（東武鉄道・埼玉県）"], "「霞が関」→ 霞ヶ関が 2 駅", f"{kasumi}")


def check_calculated(checks: Checks, cur: psycopg.Cursor, stations: list[Station], plain: list[str]) -> None:
    typed = {word for s in stations if has_ke(s.name) for prefix in prefixes(s.name) for word in spelled(prefix)}
    words = sorted(typed | set(plain))
    found = answers(cur, words)
    wrong = [word for word in words if differs(stations, word, found[word])]
    checks.add(not wrong, "表から数えた答えと、駅も並びも同じ", f"{len(words)} 通り・違う言葉 {wrong[:5]}")


def plain_words(stations: list[Station]) -> list[str]:
    """「ヶ」の字の無い言葉：抜いた駅の、打っている途中の形と、英字の入る駅名の小文字（ilike は大文字と小文字を区別しない）。"""
    typed = {word for s in stations[::PLAIN_STEP] for word in prefixes(s.name)}
    lower = {word.lower() for s in stations if any(char.isascii() and char.isalpha() for char in s.name) for word in prefixes(s.name)}
    return sorted(word for word in typed | lower if not has_ke(word))


def check_unchanged(checks: Checks, cur: psycopg.Cursor, before: dict[str, list[tuple[object, ...]]]) -> None:
    after = answers(cur, list(before))
    changed = [word for word, rows in before.items() if after[word] != rows]
    checks.add(not changed, "「ヶ」の字の無い言葉は、当てる前と 1 行・1 列も違わない", f"{len(before)} 通り・違う言葉 {changed[:5]}")


def check_folded_characters(checks: Checks, cur: psycopg.Cursor) -> None:
    """そろえる字（基本多言語面の全部の字で見る。アプリと同じ字かは tests/station-spelling.test.ts）。"""
    cur.execute(
        "select string_agg(chr(i), '' order by i), string_agg(distinct public.fold_ke(chr(i)), '') "
        "from generate_series(1, 65535) i where i not between 55296 and 57343 and public.fold_ke(chr(i)) <> chr(i)"
    )
    source, target = cur.fetchone()
    checks.add(set(source) == set("ヶヵがガ") and target == "ケ", "そろえる字は ヶ・ヵ・が・ガ の 4 つで、どれも ケ になる", f"{source} → {target}")


def check_index(checks: Checks, cur: psycopg.Cursor, trial: bool) -> None:
    cur.execute("select indexname from pg_indexes where schemaname = 'public' and tablename = 'stations'")
    names = {name for (name,) in cur.fetchall()}
    checks.add(names >= NEW_INDEXES, "そろえた名前の索引が 2 つある", f"{sorted(names & NEW_INDEXES)}")
    if not trial:
        checks.add(not names & OLD_INDEXES, "そろえる前の索引は無い", f"{sorted(names & OLD_INDEXES)}")
    cur.execute("set local plan_cache_mode = force_generic_plan")
    cur.execute("set local enable_seqscan = off")
    plan = body_plan(cur, FUNCTION, {"q": "霞が関"})
    cur.execute("reset enable_seqscan")
    cur.execute("reset plan_cache_mode")
    used = {name for name in NEW_INDEXES if f"Bitmap Index Scan on {name}" in plan}
    checks.add(used == NEW_INDEXES and "fold_ke" not in plan, "fold_ke は展開され、関数の中の問い合わせは索引 2 つで引ける", f"{sorted(used)}")


def can_search(cur: psycopg.Cursor, role: str) -> bool:
    """その役で「霞が関」を探せるか（検索か fold_ke を実行する権限が無ければ False）。"""
    try:
        with cur.connection.transaction():
            cur.execute(f"set local role {role}")
            cur.execute(f"select count(*) from public.{FUNCTION}('霞が関')")
            count = cur.fetchone()[0]
            cur.execute("reset role")
            return count == 2
    except psycopg.errors.InsufficientPrivilege:
        return False


def check_shape(checks: Checks, cur: psycopg.Cursor) -> None:
    cur.execute(
        "select pg_get_function_identity_arguments(p.oid), p.proargnames[2:], p.proconfig, p.prosecdef, p.provolatile, l.lanname "
        "from pg_proc p join pg_language l on l.oid = p.prolang join pg_namespace n on n.oid = p.pronamespace "
        "where n.nspname = 'public' and p.proname = %s",
        (FUNCTION,),
    )
    rows = cur.fetchall()
    expected = ("q text", list(COLUMNS), ['search_path=""'], False, "s", "sql")
    checks.add(rows == [expected], "引数・返り値の列・設定は以前のまま（search_path 空・security invoker・stable・SQL・1 つだけ）", "" if rows == [expected] else f"{rows}")
    for role in ("anon", "authenticated"):
        checks.add(can_search(cur, role), f"{role} が検索できる（fold_ke も実行できる）", "")


def check_rest(checks: Checks) -> None:
    rows = rest(FUNCTION, {"q": "霞が関"})
    grps = [row["grp"] for row in rows] if isinstance(rows, list) else rows
    checks.add(grps == ["霞ヶ関#0", "霞ヶ関#1"], "REST（anon）：「霞が関」→ 霞ヶ関が 2 駅", f"{grps}")


def trial_sql() -> str:
    """試しに当てる SQL：migration から、前の索引を落とす行だけを除いたもの。"""
    lines = MIGRATION.read_text(encoding="utf-8").splitlines()
    kept = [line for line in lines if not line.startswith("drop index ")]
    if len(lines) - len(kept) != len(OLD_INDEXES):
        raise SystemExit("migration の drop index の行が 2 つではない（--trial の飛ばし方を直す）")
    return "\n".join(kept)


def main() -> int:
    trial = "--trial" in sys.argv
    checks = Checks()
    with psycopg.connect(**db_params()) as conn, conn.cursor() as cur:
        stations = all_stations(cur)
        plain = plain_words(stations)
        before = answers(cur, plain) if trial else None
        if trial:
            checks.add(answers(cur, ["霞が関"])["霞が関"] == [], "当てる前は「霞が関」で 1 駅も出ない", "")
            cur.execute(trial_sql())
            print("（試し：migration をトランザクションの中で当てた。前の索引は落としていない。最後にロールバックする）")
        check_spellings(checks, cur, stations)
        check_calculated(checks, cur, stations, plain)
        if before is not None:
            check_unchanged(checks, cur, before)
        check_folded_characters(checks, cur)
        check_index(checks, cur, trial)
        check_shape(checks, cur)
        if not trial:
            check_rest(checks)
        conn.rollback()
    print(f"\n{checks.total - checks.failed} / {checks.total} PASS")
    return 0 if checks.failed == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())

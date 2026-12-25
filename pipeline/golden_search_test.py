"""駅名の検索（search_stations）が、人がふつうに書く形から駅を見つける（本物の DB・2026-12-25）。

migration `20261225122000_search_stations_as_written.sql` を確かめる（「ヶ」の書き方をそろえた 20261225090000 の確かめも兼ねる）。
駅名は原典の書き方のまま持つ（霞ヶ関・虎ノ門・新宿三丁目・西11丁目）。以前の検索は「東京駅」「虎の門」「新宿３丁目」で 1 駅も出ず、
「津」と正しく打っても津が一覧（10 件）に入らなかった。

  1. 打つ言葉の例（`FIRST`）で、先頭に出る駅が、人が思う駅（決まりから計算したものではなく、1 つずつ人が決めた答え）
  2. どう書いても見つかる：全駅で、名前どおり・「駅」つき・書き方を替えた形（`written_ways`）のどれで打っても、その駅が、一覧の先頭の
     「同じ名前の駅」のまとまりに出る（頭に会社名や地名の付いた、乗降の多い 1 駅だけは、その前にあってよい：立石 → 京成立石・立石）
  3. 計算どおり：2 の言葉（抜いたもの）と打っている途中の形で、stations の表から Python で数えた答え（`expected_ranks`）と、駅も並びも一致する
  4. 前に出ていた駅は、前と同じ順で残る：前の関数の答えが、先頭に入った駅のあとに残る（10 件からあふれたぶんは除く。--trial のときだけ）。
     並びが変わるので除く言葉：「ヶ」「ケ」のあるもの（この 2 字を区別しなくなった）・括弧のあるもの（中を場所として読むようになった）
  5. 1〜99 の数を、漢数字と算用数字のどちらにも書き替えられる（いまの登録名に無い数も）
  6. 形：列の鍵は、いまの関数の値と同じで、駅を入れても名前を変えてもトリガーが入れる・前の索引は無い・引数と返り値・設定・権限は以前のまま
  7. PostgREST（anon）からも「東京駅」「虎の門」「新宿３丁目」で駅が出る（当てたあとだけ）

    python3 pipeline/golden_search_test.py           # 当てたあと：全 PASS で exit 0
    python3 pipeline/golden_search_test.py --trial   # 当てる前：駅の表の写しに当てて確かめ、ロールバック

⚠ --trial は、駅の表の**写し**（一時の表）に当てる。本物の表に当てると、列を足すロックを確かめのあいだ離さず、読み手が全部待つ。
"""

from __future__ import annotations

import re
import sys
import unicodedata
from dataclasses import dataclass
from pathlib import Path

import psycopg

sys.path.insert(0, str(Path(__file__).resolve().parent))
from golden_station_filter_test import Checks, rest  # noqa: E402
from load_to_supabase import ROOT, db_params  # noqa: E402

MIGRATION = ROOT / "supabase" / "migrations" / "20261225122000_search_stations_as_written.sql"
FUNCTION = "search_stations"
MAX_ROWS = 10
COLUMNS = ("grp", "station_name", "label", "search_label", "prefecture", "municipality", "lon", "lat", "pax_latest")
OLD_INDEXES = {"stations_name_fold_trgm", "stations_search_fold_trgm"}
#: 鍵を入れるトリガー（定義と、有効の印）。
TRIGGER = (
    "CREATE TRIGGER stations_fill_search_keys BEFORE INSERT OR UPDATE OF station_name, search_label ON … "
    "FOR EACH ROW EXECUTE FUNCTION fill_station_search_keys()",
    "O",
)

#: 同じとみる字のまとまり（先頭の字にそろえる）と、比べるときに無いものとみる字（後ろの 3 つは like の記号で、駅名には無い）。
SAME_CHARS = ("ヶヵケがガ", "ノの之", "ツつっッ", "お御", "アァ", "イィ", "ウゥ", "エェ", "オォ", "ヤャ", "ユュ", "ヨョ")
FOLD = {char: group[0] for group in SAME_CHARS for char in group}
IGNORED = " ・%_\\"
#: 名前の全体で比べるときは、あってもなくても同じとみる字（漢字にはさまれたものだけ：四谷と四ツ谷・一関と一ノ関）。
OMISSIBLE = re.compile("(?<=[^ぁ-ヿ])[ヶヵケがガノの之ツつっッ](?=[^ぁ-ヿ])")
KANJI_DIGITS = "〇一二三四五六七八九"
#: 書き方だけが違う別の駅の名前（全国でこれだけ）。
PAIRS = (("自由が丘", "自由ヶ丘"), ("ひばりヶ丘", "ひばりが丘"), ("三国ヶ丘", "三国が丘"), ("丸の内", "丸ノ内"), ("中の島", "中之島"))
#: 打つ言葉 → 先頭に出る駅（検索名）。人が思う駅を 1 つずつ決めたもの。
FIRST = {
    # 「駅」まで打つ
    "東京駅": "東京（東京都）", "津駅": "津（三重県）", "富山駅": "富山（富山県）", "東京 駅": "東京（東京都）",
    # 字の書き方
    "虎の門": "虎ノ門（東京都）", "虎の門駅": "虎ノ門（東京都）", "お茶の水": "御茶ノ水（東京都）", "三の宮": "三ノ宮（兵庫県）",
    "三ッ境": "三ツ境（神奈川県）", "元町中華街": "元町・中華街（神奈川県）", "霞が関": "霞ヶ関（東京地下鉄・東京都）",
    "笹\u585a": "笹\ufa10（東京都）", "ＪＲ三山木": "JR三山木（京都府）", "富士フィルム前": "富士フイルム前（神奈川県）",
    "自由ケ丘": "自由ヶ丘（愛知県）", "自由ヶ丘 駅": "自由ヶ丘（愛知県）", "自由が丘駅": "自由が丘（東京都）",
    # 数
    "新宿３丁目": "新宿三丁目（東京都）", "新宿　三丁目": "新宿三丁目（東京都）", "西十一丁目": "西11丁目（北海道）",
    "北二十四条駅": "北24条（北海道）", "空港第二ビル": "空港第2ビル（千葉県）", "麻布10番": "麻布十番（東京都）",
    # 「ノ・ヶ・ツ」を付ける・省く（名前の一部だけでも）
    "四谷駅": "四ツ谷（東京都）", "一関": "一ノ関（岩手県）", "姪の浜": "姪浜（福岡県）", "蛍ヶ池": "蛍池（大阪府）", "祖師谷": "祖師ヶ谷大蔵（東京都）",
    # 打ったとおりの字を含む駅を、「ノ・ヶ・ツ」の無い別の駅より先に
    "三ツ沢": "三ツ沢上町（神奈川県）", "一ノ宮": "上総一ノ宮（千葉県）", "仲町": "門前仲町（東京都）",
    # 名前どおりの駅が、乗降の多いほかの駅より先
    "津": "津（三重県）", "原": "原（名古屋市・愛知県）", "船橋": "船橋（千葉県）", "飯田": "飯田（長野県）", "新庄": "新庄（山形県）", "津田": "津田（大阪府）", "国道": "国道（神奈川県）",
    "田沼": "田沼（栃木県）", "稲田": "稲田（茨城県）", "原町駅": "原町（福岡県）", "神谷": "神谷（静岡県）", "青山": "青山（名古屋鉄道・愛知県）",
    # 頭の会社名や地名を省いて打つ、乗降の多い駅
    "上本町": "大阪上本町（大阪府）", "立石駅": "京成立石（東京都）", "福岡": "西鉄福岡（天神・福岡県）", "小杉": "武蔵小杉（神奈川県）",
    # 括弧の中の県や会社（この一覧の文字・乗換案内の書き方）
    "船橋（千葉県）": "船橋（千葉県）", "厄神（兵庫県）": "厄神（兵庫県）", "府中(東京都)": "府中（京王電鉄・東京都）", "府中駅(広島県)": "府中（西日本旅客鉄道・広島県）", "西鉄福岡 (天神) 駅": "西鉄福岡（天神・福岡県）",
}
#: 頭に会社名や地名の付いた駅を先頭に出すのは、1 日の乗降が何人以上で、同じ名前の駅の何倍より多いときか。
FAMOUS_PAX = 10_000
FAMOUS_RATIO = 10
#: 計算と比べる言葉・前の答えと比べる言葉は、駅をこの間隔で抜いて作る（書き方のゆれる名前は、別に細かく抜く）。
SAMPLE_STEP = 40
VARIED_STEP = 6
LABEL_STEP = 9
#: 1 回の問い合わせで探す言葉の数（役の statement_timeout に届かないように分ける）。
CHUNK = 2000


# --- 決まりを Python で書いたもの（SQL とは別の書き方） -------------------------------------


def tidy(text: str) -> str:
    """全角・半角、文字コードの違い、大文字・小文字、空白だけをそろえた形。"""
    return "".join(unicodedata.normalize("NFKC", text).lower().split())


def key_of(text: str) -> str:
    """書き方の違いを消した形。"""
    return "".join(FOLD.get(char, char) for char in tidy(text) if char not in IGNORED)


def core_of(name: str) -> str:
    """漢字にはさまれた「ノ・ヶ・ツ」を省いた形。"""
    return OMISSIBLE.sub("", name)


def kanji_number(number: int) -> str:
    tens, ones = divmod(number, 10)
    return ("" if tens == 0 else "十" if tens == 1 else f"{KANJI_DIGITS[tens]}十") + ("" if ones == 0 else KANJI_DIGITS[ones])


NUMBERS = {kanji_number(number): str(number) for number in range(1, 100)}
KANJI_NUMBER = re.compile("|".join(sorted(NUMBERS, key=len, reverse=True)))


def with_kanji_numbers(text: str) -> str:
    return re.sub(r"[1-9]\d?", lambda found: kanji_number(int(found[0])), text)


def with_arabic_numbers(text: str) -> str:
    return KANJI_NUMBER.sub(lambda found: NUMBERS[found[0]], text)


def words_of(text: str) -> set[str]:
    key = key_of(text)
    return {key, with_kanji_numbers(key), with_arabic_numbers(key)} - {""}


def without_eki(text: str) -> str:
    return text.removesuffix("駅")


@dataclass(frozen=True)
class Station:
    grp: str
    name: str
    name_key: str
    label_key: str
    pax: int | None


@dataclass(frozen=True)
class Typed:
    """打った言葉の読み方：「府中駅(東京都)」→ name 府中（末尾の「駅」を外したもの）・place 東京都。"""

    name: str
    place: str
    names: frozenset[str]
    same: frozenset[str]
    wholes: frozenset[str]


def typed_as(word: str) -> Typed:
    whole = tidy(word)
    head, _, rest = whole.partition("(")
    name = without_eki(head)
    names = frozenset(words_of(name))
    return Typed(name, key_of(rest.partition("(")[0].partition(")")[0]), names, names | words_of(head), frozenset(words_of(whole)))


def has_as_typed(name: str, word: str) -> bool:
    """登録名が、打ったとおりの字を含むか（「ヶ」と「ケ」は区別しない）。"""
    return word.replace("ヶ", "ケ") in name.lower().replace("ヶ", "ケ")


def closeness(station: Station, typed: Typed) -> int | None:
    """名前の近さ（小さいほど近い）。当たらなければ None。"""
    key, core = station.name_key, core_of(station.name_key)
    cores = {core_of(word) for word in typed.names}
    in_name = any(word in key for word in typed.names) or any(word in core for word in cores)
    if not (in_name and typed.place in station.label_key) and not any(word in station.label_key for word in typed.wholes):
        return None
    if key in typed.same:
        return 1 if has_as_typed(station.name, typed.name) else 2
    if has_as_typed(station.name, typed.name) or core in cores:
        return 3
    return 4 if in_name else 5


def has_prefix(name: str, typed: Typed, known: set[str]) -> bool:
    """打った言葉の頭に、会社名や地名が付いただけの名前か（立石 → 京成立石）。場所まで打ったときと、1 文字の言葉では見ない。

    前の 1 文字も足すと駅の名前になるなら違う（新庄と上新庄・原町と京都＋河原町）。
    """
    base, typed_name = re.sub("（.*", "", name).lower().replace("ヶ", "ケ"), typed.name.replace("ヶ", "ケ")
    prefix = base.removesuffix(typed_name)
    return typed.place == "" and len(typed_name) >= 2 and prefix not in ("", base) and key_of(prefix[-1] + typed_name) not in known


def expected_ranks(stations: list[Station], word: str, known: set[str] | None = None) -> dict[str, tuple[int, int]]:
    """当たる駅 → 並びの鍵（名前の近さ・乗降の多い順・乗降の無い駅は最後）。先頭に出す、頭に会社名や地名の付いた 1 駅は、近さ 0。

    `known` は、全部の駅名の鍵（`stations` が当たりそうな駅だけのときに渡す）。
    """
    typed = typed_as(word)
    near = {station: rank for station in stations if (rank := closeness(station, typed)) is not None}
    same = [station.pax or 0 for station, rank in near.items() if rank <= 2]
    first = max((station for station, rank in near.items() if rank == 3), key=lambda station: station.pax or 0, default=None)
    famous = (
        first is not None and same and (first.pax or 0) >= FAMOUS_PAX and (first.pax or 0) > FAMOUS_RATIO * max(same)
        and has_prefix(first.name, typed, known if known is not None else {station.name_key for station in stations})
    )
    return {s.grp: (0 if famous and s is first else rank, -(s.pax if s.pax is not None else -1)) for s, rank in near.items()}


# --- 打つ言葉 -------------------------------------------------------------------------------


def replaced(name: str, group: str, char: str) -> str:
    return "".join(char if each in group else each for each in name)


def full_width(text: str) -> str:
    return "".join(chr(ord(char) + 0xFEE0) if "!" <= char <= "~" else char for char in text)


def number_ways(name: str) -> set[str]:
    """数を書き替えた形（元に戻せるものだけ：「東犀川三四郎」の三四は 34 ではない。括弧つきの名前は除く）。"""
    if "（" in name:
        return set()
    arabic, kanji = with_arabic_numbers(name), with_kanji_numbers(name)
    return {form for form, back in ((arabic, with_kanji_numbers(arabic)), (kanji, with_arabic_numbers(kanji))) if back == name}


def written_ways(name: str) -> set[str]:
    """人の書く形：同じとみる字のどれか・「・」なし・全角・数の書き方（それぞれ「駅」つきも）。"""
    swapped = {replaced(name, group, char) for group in SAME_CHARS if set(group) & set(name) for char in group}
    forms = {name, *swapped, name.replace("・", "").replace("･", ""), full_width(name), *number_ways(name)}
    return {form + eki for form in forms if form for eki in ("", "駅")}


def prefixes(name: str) -> list[str]:
    return [name[:length] for length in range(1, len(name) + 1)]


def varied(name: str) -> bool:
    """書き方のゆれる字か数が名前にある。"""
    return key_of(name) != name or with_kanji_numbers(name) != name or with_arabic_numbers(name) != name


# --- DB を読む ------------------------------------------------------------------------------


def all_stations(cur: psycopg.Cursor) -> list[Station]:
    cur.execute("select grp, station_name, search_label, pax_latest from public.stations order by id")
    return [Station(grp, name, key_of(name), key_of(label), pax) for grp, name, label, pax in cur.fetchall()]


def answers(cur: psycopg.Cursor, words: list[str]) -> dict[str, list[tuple[object, ...]]]:
    """言葉ごとの関数の答え（関数の並びのまま・全部の列）。"""
    found: dict[str, list[tuple[object, ...]]] = {word: [] for word in words}
    for start in range(0, len(words), CHUNK):
        cur.execute(
            f"select w.word, r.* from unnest(%s::text[]) with ordinality w(word, i) "
            f"cross join lateral public.{FUNCTION}(w.word) with ordinality r({', '.join(COLUMNS)}, o) order by w.i, r.o",
            (words[start:start + CHUNK],),
        )
        for word, *columns in cur.fetchall():
            found[word].append(tuple(columns[: len(COLUMNS)]))
    return found


# --- 確かめ ---------------------------------------------------------------------------------


def same_name(station: Station) -> str:
    """「同じ名前の駅」かを比べる形（登録名の末尾の「駅」は、あってもなくても同じ：富山と停留場の「富山駅」）。"""
    return without_eki(core_of(station.name_key))


def leads(grps: list[str], station: Station, word: str, by_grp: dict[str, Station], known: set[str]) -> bool:
    """その駅より前にあるのは、同じ名前の駅だけか（打った言葉の頭に会社名や地名の付いた 1 駅は、いちばん先頭にあってよい）。"""
    if station.grp not in grps:
        return False
    before = [by_grp[grp] for grp in grps[: grps.index(station.grp)]]
    others = [each for each in before if same_name(each) != same_name(station)]
    return not others or (others == before[:1] and has_prefix(before[0].name, typed_as(word), known))


def check_every_way(checks: Checks, cur: psycopg.Cursor, stations: list[Station]) -> None:
    ways = {station.grp: written_ways(station.name) for station in stations}
    found = answers(cur, sorted(set().union(*ways.values())))
    by_grp, known = {station.grp: station for station in stations}, {station.name_key for station in stations}
    missing = [(word, s.grp) for s in stations for word in ways[s.grp] if not leads([str(row[0]) for row in found[word]], s, word, by_grp, known)]
    checks.add(not missing, "全駅で、どう書いても、その駅が先頭の「同じ名前の駅」に出る", f"{len(stations)} 駅・{len(found)} 通り・出ない {missing[:5]}")


def check_first(checks: Checks, cur: psycopg.Cursor) -> None:
    found = answers(cur, [*FIRST, "東京"])
    tops = {word: found[word][0][3] if found[word] else None for word in FIRST}
    wrong = {word: tops[word] for word, label in FIRST.items() if tops[word] != label}
    checks.add(not wrong, "打つ言葉の例で、先頭が、人の思う駅", f"{len(FIRST)} 例・違う {wrong}")
    checks.add(all("東京" in str(row[1]) for row in found["東京駅"]) and any("東京" not in str(row[1]) for row in found["東京"]),
               "「東京駅」は、駅名に東京を含む駅だけ（「東京」は、これまでどおり東京都の駅も）", f"{[row[1] for row in found['東京駅']]}")
    names = [name for pair in PAIRS for name in pair]
    pairs = {name: [str(row[1]) for row in rows] for name, rows in answers(cur, names).items()}
    swapped = [name for a, b in PAIRS for name, other in ((a, b), (b, a)) if pairs[name][0] != name or other not in pairs[name]]
    checks.add(not swapped, "書き方だけが違う別の駅（5 組）は、打ったとおりの駅が先頭で、もう 1 つの名前の駅も出る", f"{swapped}")
    kana = {word: [str(row[1]) for row in rows] for word, rows in answers(cur, ["きわ", "ヶ原"]).items()}
    checks.add("つきのわ" not in kana["きわ"] and "原" not in kana["ヶ原"], "かなに続く「ノ・ヶ・ツ」は省かない（「きわ」で つきのわ、「ヶ原」で 原 を出さない）", "")


def check_calculated(checks: Checks, cur: psycopg.Cursor, stations: list[Station]) -> None:
    names = {s.name for s in (*stations[::SAMPLE_STEP], *[s for s in stations if varied(s.name)][::VARIED_STEP])}
    typed = {word for name in names for word in (*written_ways(name), *prefixes(name), core_of(name))}
    others = {*FIRST, "%", "_", "\\", "・", " ", "駅", "駅駅", "東京%", "･駅", "元町・", "横川駅", "王子駅", "新駅", "溝の駅", "東京都", "大阪府", "10", "二十", "の", "ヶ",
              "（東京都）", "(", "府中(", "府中()", "日本橋（大阪", "尼崎（阪神", "尼崎(阪神電気鉄道・兵庫県)", "神田（交通局前）", "西鉄福岡(天神)", "三輪", "市ノ川", "昭和"}
    words = sorted(typed | others)
    found = answers(cur, words)
    wrong = []
    for word in words:
        ranks = expected_ranks(stations, word)
        if [ranks.get(str(row[0])) for row in found[word]] != sorted(ranks.values())[:MAX_ROWS]:
            wrong.append(word)
    checks.add(not wrong, "表から数えた答えと、駅も並びも同じ", f"{len(words)} 通り・違う言葉 {wrong[:5]}")


def check_labels(checks: Checks, cur: psycopg.Cursor) -> None:
    """この一覧の文字（検索名：船橋（千葉県））を貼り付けると、その駅が先頭に出る。

    「富山駅（富山県）」のように、名前に「駅」が付く停留場は除く（乗換案内では、JR の富山駅もこう書く）。
    """
    cur.execute("select search_label, grp from public.stations where station_name not like '%駅' order by id")
    labels = dict(cur.fetchall()[::LABEL_STEP])
    found = answers(cur, list(labels))
    wrong = [label for label, grp in labels.items() if not found[label] or found[label][0][0] != grp]
    checks.add(not wrong, "検索名をそのまま打つと、その駅が先頭", f"{len(labels)} 通り・違う {wrong[:5]}")


def plain_words(cur: psycopg.Cursor, stations: list[Station]) -> list[str]:
    """打っている途中の形と、検索名（会社・都道府県つき）の後ろの部分（「ヶ」「ケ」と括弧の無いもの）。"""
    cur.execute("select distinct search_label from public.stations")
    labels = [label for (label,) in cur.fetchall()]
    endings = {label[start:] for label in sorted(labels)[::SAMPLE_STEP] for start in range(len(label))}
    words = {word for s in stations[::SAMPLE_STEP] for word in prefixes(s.name)} | endings
    return sorted(word for word in words if not set("ヶケ（") & set(word))


def keeps(before: list[str], after: list[str], ranks: dict[str, tuple[int, int]]) -> bool:
    """前の答えが、先頭に入った同じ名前の駅（近さ 0〜2）を除いて、前と同じ順で残っているか（10 件からあふれたぶんは除く）。"""
    if not ranks.keys() >= set(before):
        return False
    moved = [grp for grp in before if ranks[grp][0] > 2]
    room = [grp for grp in after if grp in moved]
    added = [grp for grp in after if grp not in before]
    return room == moved[: len(room)] and len(before) + len(added) - len(after) == len(moved) - len(room)


def check_kept(checks: Checks, cur: psycopg.Cursor, stations: list[Station], before: dict[str, list[tuple[object, ...]]]) -> None:
    after = answers(cur, list(before))
    lost = []
    for word, rows in before.items():
        ranks = expected_ranks(stations, word)
        if not keeps([str(row[0]) for row in rows], [str(row[0]) for row in after[word]], ranks):
            lost.append(word)
    same = sum(after[word] == rows for word, rows in before.items())
    checks.add(not lost, "前に出ていた駅は、先頭に入った同じ名前の駅のあとに、前と同じ順で残る", f"{len(before)} 通り（まったく同じ {same}）・違う言葉 {lost[:5]}")


def check_numbers(checks: Checks, cur: psycopg.Cursor) -> None:
    """数の書き方：1〜99 を、漢数字と算用数字のどちらにも書き替えられる（いまの登録名に無い数も）。"""
    cur.execute(
        "select k, a, public.with_arabic_numbers('北' || k || '条'), public.with_kanji_numbers('北' || a || '条') from unnest(%s::text[], %s::text[]) n(k, a)",
        (list(NUMBERS), list(NUMBERS.values())),
    )
    wrong = [(k, a) for k, a, arabic, kanji in cur.fetchall() if (arabic, kanji) != (f"北{a}条", f"北{k}条")]
    checks.add(not wrong, "1〜99 の数を、漢数字（二十四）と算用数字（24）のどちらにも書き替えられる", f"違う {wrong[:5]}")


def check_shape(checks: Checks, cur: psycopg.Cursor, trial: bool) -> None:
    table = "pg_temp.stations_trial" if trial else "public.stations"
    cur.execute(
        f"select count(*) from {table} where name_key is distinct from public.station_name_key(station_name) "
        "or name_core is distinct from public.station_name_core(station_name) or search_key is distinct from public.station_name_key(search_label)"
    )
    checks.add(cur.fetchone()[0] == 0, "列の鍵は、どの駅も、いまの関数の値と同じ", "")
    cur.execute("select pg_get_triggerdef(oid), tgenabled from pg_trigger where tgrelid = to_regclass(%s) and not tgisinternal", (table,))
    triggers = [(re.sub(r" ON \S+ ", " ON … ", definition), enabled) for definition, enabled in cur.fetchall()]
    checks.add(triggers == [TRIGGER], "駅を入れるときと、名前を変えるときに、トリガーが鍵を入れる", "" if triggers == [TRIGGER] else f"{triggers}")
    if not trial:
        cur.execute("select indexname from pg_indexes where schemaname = 'public' and tablename = 'stations'")
        left = {name for (name,) in cur.fetchall()} & OLD_INDEXES
        checks.add(not left, "前の索引は無い", f"{sorted(left)}")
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
        checks.add(can_search(cur, role), f"{role} が検索できる（足した関数も実行できる）", "")


def can_search(cur: psycopg.Cursor, role: str) -> bool:
    """その役で「虎の門」を探せるか（検索か、その中で使う関数を実行する権限が無ければ False）。"""
    try:
        with cur.connection.transaction():
            cur.execute(f"set local role {role}")
            cur.execute(f"select count(*) from public.{FUNCTION}('虎の門')")
            count = cur.fetchone()[0]
            cur.execute("reset role")
            return count == 2
    except psycopg.errors.InsufficientPrivilege:
        return False


def check_rest(checks: Checks) -> None:
    for word in ("東京駅", "虎の門", "新宿３丁目"):
        rows = rest(FUNCTION, {"q": word})
        top = rows[0]["search_label"] if isinstance(rows, list) and rows else rows
        checks.add(top == FIRST[word], f"REST（anon）：「{word}」→ {FIRST[word]}", f"{top}")


def trial_sql() -> str:
    """試しに当てる SQL：駅の表を写しに読み替え、前の索引を落とす行を除く。"""
    lines = MIGRATION.read_text(encoding="utf-8").splitlines()
    kept = [line for line in lines if not line.startswith("drop index ")]
    dropped = {line.removeprefix("drop index public.").rstrip(";") for line in lines if line not in kept}
    if dropped != OLD_INDEXES:
        raise SystemExit(f"migration が落とす索引が、前の索引 2 つではない：{sorted(dropped)}")
    return re.sub(r"public\.stations\b(?!_)", "pg_temp.stations_trial", "\n".join(kept))


def main() -> int:
    trial = "--trial" in sys.argv
    checks = Checks()
    with psycopg.connect(**db_params()) as conn, conn.cursor() as cur:
        stations = all_stations(cur)
        before = answers(cur, plain_words(cur, stations)) if trial else None
        if trial:
            checks.add(not any(answers(cur, ["東京駅", "虎の門", "新宿３丁目"]).values()), "当てる前は「東京駅」「虎の門」「新宿３丁目」で 1 駅も出ない", "")
            cur.execute("create temp table stations_trial as table public.stations")
            cur.execute("grant select on stations_trial to anon, authenticated")
            cur.execute(trial_sql())
            print("（試し：駅の表の写しに当てた。最後にロールバックする）")
        check_first(checks, cur)
        check_every_way(checks, cur, stations)
        check_calculated(checks, cur, stations)
        check_labels(checks, cur)
        check_numbers(checks, cur)
        if before is not None:
            check_kept(checks, cur, stations, before)
        check_shape(checks, cur, trial)
        if not trial:
            check_rest(checks)
        conn.rollback()
    print(f"\n{checks.total - checks.failed} / {checks.total} PASS")
    return 0 if checks.failed == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())

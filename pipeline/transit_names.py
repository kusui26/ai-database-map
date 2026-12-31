"""会社・路線・停留所の名前のそろえ方と比べ方（2026-12-27・PR-1 データ）。純粋な関数だけ。

時刻表（GTFS）と国のバス停データは、会社の書き方が違う（「京王電鉄バス株式会社」と「京王バス」、「仙台市交通局」と「仙台市」）。
両方を結ぶ番号は無いので、書き方の違いだけをそろえて名前で比べる。名前では結べないが同じと分かっている組は `transit_operator_links.csv`。
"""

from __future__ import annotations

import hashlib
import re
import unicodedata
from collections.abc import Iterable
from functools import lru_cache

from transit_rules import BRANCH_SUFFIX, BUNDLED_LINES, BUS_BUREAU, CITY_BUSES, PUBLIC_BODY

#: 会社名から外すもの：かっこ書き・会社の種類・「交通局」など市町村の部署・「:」から後ろ（営業所など）。
COMPANY_NOISE = re.compile(r"\(.*?\)|株式会社|有限会社|合同会社|㈱|㈲|:.*$|交通局$|交通部$|企業局.*$")
#: 会社の種類のかっこ書き（先に外す。「(株)都バス」の「(…)」と一緒に中身まで消さないため）。
COMPANY_KIND = re.compile(r"\((?:株|有|資|同)\)")
#: 1 つの欄に会社をいくつも並べる区切りと、並んだ 1 つ 1 つが会社の名前だと分かる印（会社の種類。市町村は名前で分かる）。
COMPANY_SEPARATORS = re.compile(r"[・、,/]")
WHOLE_COMPANY = re.compile(r"\((?:株|有|資|同)\)|株式会社|有限会社|合同会社|㈱|㈲")
#: 会社名として比べる、いちばん短い長さ。片方がもう片方を含むときは 3 文字から（「東急」と「東急バス」のような短い名前は偶然そろう）。
MIN_COMPANY_CHARS = 2
MIN_CONTAINED_CHARS = 3
#: 停留所の名前から外すもの：かっこ書きを外し、そのあとの末尾の「バス停」「前」を外す（「高松駅前(東口)」と「高松駅」）。
STOP_NOTE = re.compile(r"\(.*?\)|\[.*?\]|【.*?】|〔.*?〕|<.*?>")
#: 停留所の名前の頭に付いた、止まる順の番号（「１番　草加市立病院」。「1番街」「6番通り」は、番号の後ろに空白が無い）。
STOP_ORDER = re.compile(r"^\s*\d+番\s+")
STOP_ENDING = re.compile(r"(?:バス停|停留所|前)$")
#: 路線名を比べるときに外すもの（記号と、どの路線名にも付く言葉）。
LINE_NOISE = re.compile(r"[\s\-‐－―ー〜~・()\[\]【】「」〔〕:：→⇔⇒]|系統|路線|線|ルート|コース|号|便|バス|方面|行き|循環")
#: 路線名のかっこ書き（中にもう 1 段のかっこがあってもよい）と、その中身・後ろに付く言葉のうち、同じ路線の向き・区間・経由・時間帯・時期の違いを表すもの。
LINE_NOTE = re.compile(r"\([^()]*(?:\([^()]*\)[^()]*)*\)|【[^【】]*】|\[[^\[\]]*\]|<[^<>]*>")
SAME_LINE_NOTE = re.compile(
    r"[-‐－〜~→⇔⇒↔]|(?:発|行|行き|方面|本線)$|経由|(?:回|廻|まわ)り|上り|下り|往路|復路|直行|急行|臨時|[登下]校|通[勤学]"
    r"|早朝|モーニング|日中|朝夕|深夜|[冬夏][期季]|平日|土・?日|土曜|休日|祝日|\d便")
SAME_LINE_ENDING = re.compile(
    r"(?:[左右内外東西南北](?:回|廻|まわ)り|上り|下り|往路|復路|深夜便?|平日|土日祝?|休日|:?[冬夏][期季]|(?<=線):?[^線]{1,15}経由)$")
#: 路線名に両端が書いてあるときの、区切り（「A〜B〜C」。無ければ「A発B」）と、頭に付く番号。
LINE_ENDS, DEPARTS = re.compile(r"[〜~→⇒⇔↔]"), "発"
LEADING_NUMBER = re.compile(r"^[0-9A-Z・/-]+(?=\D)")
JAPANESE = re.compile(r"[ぁ-んァ-ヶ一-鿿]")
#: 親路線をまとめた路線の鍵の頭（`gtfs_counts.read_lines`）。
PARENT_PREFIX = "親:"
#: 路線の番号に使う、鍵のハッシュのバイト数（16 進で 10 桁）。取り直しても、名前が同じなら番号は変わらない。
LINE_CODE_BYTES = 5
#: 路線名が似ているとみなす、含まれる側のいちばん短い長さ。
MIN_LINE_CHARS = 2
#: 1 つにまとめた路線の名前を、いくつまで並べて書くか。
SHOWN_NAMES = 2


def squash(text: str | None) -> str:
    """全角と半角をそろえ、空白を取る。"""
    return re.sub(r"\s", "", unicodedata.normalize("NFKC", text or ""))


# --- 会社 ----------------------------------------------------------------------------------------


def company_key(text: str | None) -> str:
    """会社名の、比べるための形（「仙台市交通局」→「仙台市」）。"""
    return COMPANY_NOISE.sub("", COMPANY_KIND.sub("", squash(text)))


def company_parts(text: str | None) -> list[str]:
    """1 つの欄に並んだ会社（「A バス（株）・（株）B 交通」）を分ける。

    分けるのは、並んだ 1 つ 1 つが会社か市町村の名前だと分かるときだけ（「ジェイ・アール北海道バス（株）」は 1 社）。
    """
    whole = squash(text)
    parts = [part for part in COMPANY_SEPARATORS.split(whole) if part]
    return parts if all(WHOLE_COMPANY.search(part) or PUBLIC_BODY.search(part) for part in parts) else [whole]


def company_keys(text: str | None) -> tuple[str, ...]:
    """1 つの欄に並んだ会社の、比べるための形。"""
    return tuple(dict.fromkeys(key for part in company_parts(text) if len(key := company_key(part)) >= MIN_COMPANY_CHARS))


def same_company(a: str, b: str) -> bool:
    """同じ会社の名前か：同じか、片方がもう片方を含む（「三重交通(志摩営業所)」と「三重交通」）。"""
    if a == b:
        return True
    return min(len(a), len(b)) >= MIN_CONTAINED_CHARS and (a in b or b in a)


def is_public(name: str, city_buses: frozenset[str] = CITY_BUSES) -> bool:
    """市町村など、自分では走らせずに会社へ任せるところの名前か（「丸亀市」「北設楽郡公共交通活性化協議会」「熊谷市ゆうゆうバス」）。

    市営バスを自分で走らせる市（`city_buses`）は、会社と同じに扱う。
    """
    key = company_key(name)
    return bool(PUBLIC_BODY.search(key)) and not BUS_BUREAU.search(squash(name)) and key not in city_buses


def runners(text: str | None) -> tuple[str, ...]:
    """国のデータの会社の欄 → バスを走らせている会社。

    会社がいくつも並ぶのは共同運行なので、会社ごとに 1 路線と数える。親会社と子会社（「神奈川中央交通・神奈川中央交通東」）は 1 つとみる。
    会社と並んだ市町村は外し、市町村だけが並ぶ欄は 1 つの名前とみる。
    """
    names = tuple(dict.fromkeys(company_key(part) for part in company_parts(text) if not is_public(part)))
    if not names:
        return ("・".join(company_keys(text)),)
    return tuple(name for name in names if not any(other != name and same_company(other, name) and len(other) < len(name) for other in names))


# --- 路線 ----------------------------------------------------------------------------------------


def tidy(text: str | None) -> str:
    """表に出す名前：書いてあるとおりで、続いた空白だけ 1 つにする。"""
    return " ".join((text or "").split())


def line_label(long_name: str | None, short_name: str | None) -> str:
    """路線の名前：長い名前があればそれ、無ければ番号や短い名前。"""
    return tidy(long_name) or tidy(short_name)


def parent_label(line_id: str, label: str) -> str:
    """表に出す路線の名前。親路線 ID が言葉（「七城線」）ならそれ、番号（「100」）なら、いちばん便の多い路線の名前。"""
    parent = line_id.removeprefix(PARENT_PREFIX)
    return parent if line_id.startswith(PARENT_PREFIX) and JAPANESE.search(parent) else label


def line_code(key: str) -> str:
    """路線の番号：鍵（会社｜路線名）のハッシュ。URL に使う。"""
    return hashlib.blake2b(key.encode("utf-8"), digest_size=LINE_CODE_BYTES).hexdigest()


def line_key(text: str | None) -> str:
    """路線名の、比べるための形（「市民バス 千代線」→「市民千代」）。"""
    return LINE_NOISE.sub("", squash(text)).lower()


def contains_line(long: str, short: str) -> bool:
    """路線名 `long` が `short` を含むか。数字の途中では切らない（「112」は「12」を含まない）。"""
    if short not in long:
        return False
    before, after = r"(?<!\d)" if short[0].isdigit() else "", r"(?!\d)" if short[-1].isdigit() else ""
    return re.search(before + re.escape(short) + after, long) is not None


def similar_lines(a: str, b: str) -> bool:
    """比べる形にした路線名が、同じか、片方がもう片方を含む。"""
    short, long = sorted((a, b), key=len)
    return bool(short) and (a == b or (len(short) >= MIN_LINE_CHARS and contains_line(long, short)))


@lru_cache(maxsize=None)
def line_base(text: str | None) -> str:
    """路線名から、向き・区間・経由・時間帯・時期だけを書いたかっこと言葉を取る（「山本線（春日野－広島駅）」→「山本線」、「み04深夜」→「み04」）。

    「市民バス（東コース）」のように、別の路線を表すかっこは残す。
    """
    plain = LINE_NOTE.sub(lambda note: "" if SAME_LINE_NOTE.search(note.group(0)[1:-1]) else note.group(0), squash(text))
    return SAME_LINE_ENDING.sub("", plain)


@lru_cache(maxsize=None)
def line_ends(text: str) -> tuple[str, str] | None:
    """路線名に書いてある両端（「30宮田本郷発一宮駅(西浅井経由)」→ 宮田本郷・一宮駅）。書いていないか、同じ所へ戻る路線なら None。"""
    plain = LINE_NOTE.sub("", squash(text).removeprefix(PARENT_PREFIX))
    parts = [LEADING_NUMBER.sub("", part) for part in (LINE_ENDS.split(plain) if LINE_ENDS.search(plain) else plain.split(DEPARTS)) if part]
    return (parts[0], parts[-1]) if len(parts) > 1 and parts[0] != parts[-1] else None


def is_return(a: str, b: str) -> bool:
    """行きと帰りの名前か：両端が逆（「A発B」と「B発A」）。"""
    ends = line_ends(a)
    return ends is not None and line_ends(b) == ends[::-1]


def without_branch(text: str | None) -> str:
    """国のデータの路線名から、後ろの枝番を取る（「中日_1」→「中日」）。"""
    return BRANCH_SUFFIX.sub("", squash(text))


def is_bundle(name: str) -> bool:
    """いくつもの系統をまとめた路線名か（「8・51・58」「全系統」）。"""
    return bool(BUNDLED_LINES.search(squash(name)))


def joined_names(names: Iterable[str]) -> str:
    """1 つにまとめた路線の、表に出す名前（「くるくるバス みどりコース／くるくるバス あおコース」）。3 つ目からは数だけ書く。"""
    unique = list(dict.fromkeys(names))
    more = [f"ほか {len(unique) - SHOWN_NAMES}"] if len(unique) > SHOWN_NAMES else []
    return "／".join([*unique[:SHOWN_NAMES], *more])


def stop_key(text: str | None) -> str:
    """停留所の名前の、比べるための形（「高松駅前」→「高松駅」）。"""
    return STOP_ENDING.sub("", STOP_NOTE.sub("", squash(STOP_ORDER.sub("", text or ""))))

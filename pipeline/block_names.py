"""町名のそろえ方と比べ方（2026-12-23・261222 PR-1・計画書 付録 E の 0）。純粋な関数だけ。

国勢調査の町名は、年によって書き方が違う（「１丁目」と「一丁目」、「一五区」と「十五区」、「宮ケ丘」と「宮ヶ丘」、「大字」の有無）。
番号の変わった町を名前でつなぐために、書き方の違いだけをそろえる。町の名前そのもの（「上狛」と「上狛北部」）は変えない。
"""

from __future__ import annotations

import re
import unicodedata
from difflib import SequenceMatcher

NUMERALS = "〇一二三四五六七八九"
#: 末尾の丁目（「城西一丁目」の「一丁目」）。
CHOME_AT_END = re.compile(rf"[{NUMERALS}十百]+丁目$")
#: 位ごとに並べた漢数字（「一五区」・「一〇二」）。
POSITIONAL_NUMBER = re.compile(rf"[{NUMERALS}]{{2,3}}")
ARABIC_CHOME = re.compile(r"(\d+)丁目")
LEADING_AZA = re.compile(r"^(大字|字)")
#: 意味の無い文字（空白・横棒・長音。「-」は町名の無い所にも入っている）。
IGNORED = str.maketrans("", "", " -ー")
#: 同じ字とみなす字の形。
VARIANTS = str.maketrans({
    "ヶ": "ケ", "ヵ": "カ", "ノ": "の", "之": "の", "ッ": "ツ", "澤": "沢", "邊": "辺", "邉": "辺", "﨑": "崎", "濱": "浜",
    "髙": "高", "槇": "槙", "靍": "鶴", "條": "条", "壽": "寿", "廣": "広", "眞": "真", "靜": "静", "龍": "竜", "國": "国",
    "櫻": "桜", "瀨": "瀬", "德": "徳", "檜": "桧", "藪": "薮", "諌": "諫", "祗": "祇", "曾": "曽", "埜": "野", "渕": "淵",
    "嶋": "島",
})


def kanji_number(value: int) -> str:
    """1〜99 を位のある漢数字に（15 → 十五）。それより大きい数は算用数字のまま（どちらの年も同じ形になればよい）。"""
    if not 1 <= value <= 99:
        return str(value)
    tens, ones = divmod(value, 10)
    head = "" if tens == 0 else ("" if tens == 1 else NUMERALS[tens]) + "十"
    return head + (NUMERALS[ones] if ones else "")


def _positional(match: re.Match[str]) -> str:
    return kanji_number(int("".join(str(NUMERALS.index(char)) for char in match.group(0))))


def normalize(text: str) -> str:
    """町名（または丁目・字の名前）1 つの書き方をそろえる。空と「-」は空の文字。"""
    plain = unicodedata.normalize("NFKC", text).translate(IGNORED)
    chome = ARABIC_CHOME.sub(lambda match: kanji_number(int(match.group(1))) + "丁目", plain)
    numbers = POSITIONAL_NUMBER.sub(_positional, chome)
    return LEADING_AZA.sub("", numbers).translate(VARIANTS)


def place_key(name: str) -> str:
    """位置参照情報の町と比べる鍵：途中の「大字」「字」も外す（1 つの文字列に町名と字が続けて入っているため）。"""
    return name.replace("大字", "").replace("字", "")


def without_chome(name: str) -> str:
    """末尾の丁目を外した名前（「城西一丁目」→「城西」）。"""
    return CHOME_AT_END.sub("", name)


def without_cho(name: str) -> str:
    """丁目の前の「町」を外した名前（「沢野南町三丁目」→「沢野南三丁目」。町の有無だけ違う書き方をつなぐ）。"""
    chome = CHOME_AT_END.search(name)
    if chome is None:
        return name
    return name[: chome.start()].removesuffix("町") + chome.group(0)


def finest_part(town: str, name: str) -> str:
    """いちばん細かい名前：町名の下の字・丁目。無ければ町名（`name` は町名と字をつないだもの）。"""
    return name[len(town):] or town


def contains(a: str, b: str) -> bool:
    """片方の町名が、もう一方を含む（「上狛北部」と「上狛」）。"""
    return a in b or b in a


def shared_length(a: str, b: str) -> int:
    """2 つの名前に共通する、続いた文字のいちばん長い長さ。"""
    return SequenceMatcher(None, a, b, autojunk=False).find_longest_match().size

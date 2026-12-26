"""駅名の検索の決まりを、SQL とは別に Python で書いたもの（`golden_search_test.py` が、SQL の答えと比べる・2026-12-25）。

決まりの本体は migration `20261225200200_search_company_stations.sql`（その前は 20261225122000）。同じ式を写さず、別の
書き方で書く——写すと、SQL の書き違い（置き換え表の 1 字のずれなど）が、両方で同じ誤りになって見つからない。
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass
from functools import cached_property

#: 同じとみる字のまとまり（先頭の字にそろえる）と、比べるときに無いものとみる字（後ろの 3 つは like の記号で、駅名には無い）。
SAME_CHARS = ("ヶヵケがガ", "ノの之", "ツつっッ", "お御", "アァ", "イィ", "ウゥ", "エェ", "オォ", "ヤャ", "ユュ", "ヨョ")
#: 同じ字の別の形：旧字体・異体字と、地名で書き分けが揺れる字・書き違えやすい字（先頭が、そろえる字）。
SAME_KANJI = (
    "万萬 与與 両兩 並竝 乗乘 乱亂 亀龜 予豫 亘亙 仏佛 会會 伝傳 体體 余餘 兎兔 児兒 内內 円圓 剣劍 "
    "労勞 勅敕 区區 医醫 厳嚴 参參 双雙 台臺 呉吳 団團 図圖 国國 圏圈 塩鹽 増增 売賣 奥奧 姉姊 姫姬 学學 "
    "宝寶 実實 寝寢 寿壽 専專 将將 属屬 岳嶽 峡峽 峰峯 巣巢 巻卷 帯帶 庁廳 広廣 庄莊荘 床牀 弁辨辯瓣 "
    "弥彌 当當 彦彥 徳德 応應 恋戀 恒恆 恵惠 戦戰 戸戶 才纔 払拂 抜拔 拝拜 挙擧舉 挟挾 挿插 摂攝 "
    "斎齊齋斉 旧舊 晩晚 暁曉 暦曆 曽曾 条條 来來 栄榮 桜櫻 桝枡 桟棧 桧檜 検檢 楡榆 楼樓 楽樂 様樣 槙槇 "
    "権權 横橫 歓歡 歩步 歳歲 気氣 氷冰 沢澤 浄淨 浅淺 浜濱濵 涙淚 渋澁澀 渓溪 温溫 湿濕溼 満滿 滝瀧 "
    "潜潛 瀬瀨 点點 為爲 焼燒 状狀 独獨 狭狹 猫貓 産產 畳疊 発發 県縣 真眞 研硏 礼禮 禄祿 禅禪 稜棱 "
    "稲稻 穂穗 竜龍 糸絲 経經 縦縱 絵繪 続續 総總 緑綠 緒緖 縄繩 繋繫 群羣 臓臟 舎舍 芦蘆 芸藝 蔵藏 薬藥 "
    "虫蟲 蚕蠶 蛍螢 衛衞 覇霸 覚覺 観觀 誉譽 読讀 豊豐 軽輕 辺邊邉 連聯 遥遙 郎郞 郷鄕鄉 釈釋 鉄鐵 銭錢 "
    "関關 雑雜 霊靈 静靜 頴穎 顔顏 餅餠 駅驛 騒騷 験驗 髪髮 鶏鷄雞 麦麥 黄黃 黒黑 諫諌 壺壷 淵渕渊 館舘 "
    "藪薮 籠篭 祇祗 倶俱 麹麴 鶯鴬 釜竃竈 箪簞 屏屛 萌萠 蘂蕊 鼓皷 櫟檪 櫨枦 岩巖巌 邇迩 船舩舟 "
    "崎嵜﨑埼碕 柳栁 高髙 吉𠮷 島嶋嶌 富冨 野埜 騨驒 祢禰 砺礪 莱萊 頚頸 鯵鰺 潴瀦 沖冲 雁鴈 曳曵 刈苅 "
    "柏栢 園薗 坂阪 州洲 付附 湧涌 個箇 跡蹟 址趾 楠樟 祈祁 阻岨 盤磐 己巳已"
).split()
FOLD = {char: group[0] for group in SAME_CHARS for char in group}
KANJI_FOLD = {char: group[0] for group in SAME_KANJI for char in group}
#: 駅と、史跡・町・区とで書き方の違う地名（どちらで打っても同じ）。
SAME_PLACES = (("大宰府", "太宰府"), ("大刀洗", "太刀洗"), ("阿部野", "阿倍野"))
#: 登録名には無い送りがな（打った言葉から外しても探す：大通り → 大通・勝ちどき → 勝どき）。
OKURIGANA = (("通り", "通"), ("勝ちどき", "勝どき"))
IGNORED = " ・%_\\"
#: 名前の全体で比べるときは、あってもなくても同じとみる字（漢字にはさまれたものだけ：四谷と四ツ谷・一関と一ノ関）。
OMISSIBLE = re.compile("(?<=[^ぁ-ヿ])[ヶヵケがガノの之ツつっッ](?=[^ぁ-ヿ])")
KANJI_DIGITS = "〇一二三四五六七八九"

#: よく使われる駅を、同じ名前の駅より先頭に出すのは、1 日の乗降が何人以上で、同じ名前の駅の何倍より多いときか。倍率は、頭の会社名や地名を省いた形
#: （立石）・かなの駅名を打っている途中（ひばり）と、漢字に変換する前の、ほかの駅名を打っている途中（しもきた → 下北沢）とで変える。
FAMOUS_PAX = 10_000
FAMOUS_RATIO = 10
CONTINUED_RATIO = 100
#: 同じ読みの別の書き方（札幌とさっぽろ）を、同じ駅の別の会社の呼び名とみる近さ（緯度・経度の差・約 2km）。
SAME_PLACE_DEG = 0.02


# --- 名前 -----------------------------------------------------------------------------------


def tidy(text: str) -> str:
    """全角・半角、文字コードの違い、大文字・小文字、空白だけをそろえた形。"""
    return "".join(unicodedata.normalize("NFKC", text).lower().split())


def key_of(text: str) -> str:
    """書き方の違い（かな・記号・全角）を消した形。漢字の違いは残す。"""
    return "".join(FOLD.get(char, char) for char in tidy(text) if char not in IGNORED)


def without_okurigana(name: str) -> str:
    """打った名前の送りがなを外した形（大通り → 大通）。"""
    for other, plain in OKURIGANA:
        name = name.replace(other, plain)
    return name


def kanji_of(key: str) -> str:
    """旧字・異体字の違いも消した形。"""
    folded = "".join(KANJI_FOLD.get(char, char) for char in key)
    for other, name in SAME_PLACES:
        folded = folded.replace(other, name)
    return folded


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
    return text[:-1] if text[-1:] in ("駅", "驛") else text


#: 変換する前の「えき」と、その打ちかけ（渋谷えき・多摩センターえ・渋谷えk）。漢字の混ざった名前のあとだけ。
EKI_IN_KANA = re.compile("(えき|えk|え)$")
HAS_KANJI = re.compile("[㐀-鿿々]")


def typed_name(head: str) -> str:
    """打った名前（末尾の「駅」を外したもの）。"""
    name = without_eki(head)
    return EKI_IN_KANA.sub("", head) if name == head and HAS_KANJI.search(head) else name


# --- 読み -----------------------------------------------------------------------------------

#: かなの書き方の違い（小さい字・づ・ぢ・を・古いかな）。
SAME_KANA = dict(zip("ぁぃぅぇぉっゃゅょゎゕゖぢづをゐゑゔ", "あいうえおつやゆよわかけじずおいえぶ"))
#: 読みに混ざった数の印。
NUMBER = "#"
#: 「う」が続くと「お」と読む字（おおさき・おうさき）。
O_ROW = frozenset("おこそとのほもよろごぞどぼぽ")


def hiragana(text: str) -> str:
    """カタカナをひらがなに（空白と「・」は除く）。"""
    return "".join(chr(ord(char) - 0x60) if "ァ" <= char <= "ヶ" else char for char in tidy(text) if char != "・")


def kana_readings(typed: str) -> tuple[str, ...]:
    """かなだけの言葉の読み（打ったとおりと、末尾の「えき」を外した形）。かなだけでなければ空。

    数字は混ざっていてよい（「しんじゅく3ちょうめ」→ しんじゅく#ちょうめ）。後ろの英小文字は、変換の途中の字なので除く。「ヶ・ヵ」は、
    かなとしては読まない（駅名の「ヶ」は「が」と読む）。
    """
    head = "".join(unicodedata.normalize("NFKC", typed).split()).partition("(")[0]
    kana = "".join(chr(ord(char) - 0x60) if "ァ" <= char <= "ヶ" else char for char in without_eki(head) if char != "・")
    kana = kana.rstrip("abcdefghijklmnopqrstuvwxyz")
    if not any("ぁ" <= char <= "ゔ" for char in kana) or any(not ("ぁ" <= char <= "ゔ" or char in "ー0123456789") for char in kana):
        return ()
    kana = re.sub("[0-9]+", NUMBER, kana)
    return tuple(dict.fromkeys(form for form in (kana, kana.removesuffix("えき")) if form))


def sound_of(reading: str) -> str:
    """読みの、かなの書き方の違いを消した形。"""
    plain = [SAME_KANA.get(char, char) for char in reading]
    return "".join("お" if char == "う" and before in O_ROW else char for before, char in zip(["", *plain], plain))


#: 濁点・半濁点をあとから打つ字（スマホのかな入力）→ 付けた字。続けて押すと ほ → ぼ → ぽ・つ → っ → づ と変わるものもある。
VOICED = {**{char: chr(ord(char) + 1) for char in "かきくけこさしすせそたちつてとはひふへほ"}, "っ": "づ"}
HALF_VOICED = dict(zip("はひふへほばびぶべぼ", "ぱぴぷぺぽぱぴぷぺぽ"))


def starts(sound: str, kana: str) -> bool:
    """読みが `kana` で始まるか。数の印は、読み方が決まらない（24 は「にじゅうよ」）ので、何とでも合う。"""
    return sound.startswith(kana) if NUMBER not in kana else re.match(pattern_of(kana), sound) is not None


def ends(sound: str, kana: str) -> bool:
    return sound.endswith(kana) if NUMBER not in kana else re.search(pattern_of(kana) + "$", sound) is not None


def holds(sound: str, kana: str) -> bool:
    return kana in sound if NUMBER not in kana else re.search(pattern_of(kana), sound) is not None


def pattern_of(kana: str) -> str:
    return ".*".join(re.escape(part) for part in kana.split(NUMBER))


# --- 駅と、打った言葉 -----------------------------------------------------------------------


@dataclass(frozen=True)
class Station:
    grp: str
    name: str
    pax: int | None
    prefecture: str
    operators: frozenset[str]
    lon: float
    lat: float
    reading: str
    name_key: str
    name_core: str
    kanji_key: str
    kanji_core: str
    label_key: str
    spoken: str
    """読み（後ろの別名は除く：「にしてつふくおか(てんじん)」→ にしてつふくおか）。"""
    sound: str
    """読みの、かなの書き方の違いを消した形（別名も入れる）。別名があれば、続けて読んだ形も後ろに足す（…(てんじん)(にしてつふくおかてんじん）。"""


def station_of(
    grp: str, name: str, label: str, pax: int | None, reading: str | None, prefecture: str, operators: str | None, lon: float, lat: float
) -> Station:
    key, text = key_of(name), reading or ""
    joined = re.sub("[()]", "", text)
    sound = sound_of(text) if joined == text else f"{sound_of(text)}({sound_of(joined)}"
    return Station(
        grp, name, pax, prefecture, frozenset((operators or "").split("・")) - {""}, lon, lat, text,
        key, core_of(key), kanji_of(re.sub("[()]", "", key)), kanji_of(core_of(key)), key_of(label), text.partition("(")[0], sound,
    )


@dataclass(frozen=True)
class Typed:
    """打った言葉の読み方：「府中駅(東京都)」→ name 府中（末尾の「駅」を外したもの）・place 東京都。"""

    name: str
    place: str
    names: frozenset[str]
    same: frozenset[str]
    wholes: frozenset[str]
    readings: tuple[str, ...]
    """かなで打った言葉の読み（1 つ目は打ったとおり。会社の中では、会社の呼び名の読みを付けた形も：けいせいうえの）。"""
    numbers: tuple[tuple[str, bool], ...]
    """かなに混ざった数と、それが打っている途中の末尾か（しんじゅく3ちょうめ → 3・途中ではない）。駅名にある数と比べる。"""
    finished: bool
    """名前を打ち終わっているか（「駅」「えき」まで打ってある）。"""

    @cached_property
    def as_written(self) -> bool:
        """字のままの駅を先にする言葉か：かなだけでない言葉と、ひらがなとカタカナを打ち分けた言葉（よみうりランド）。"""
        mixed = re.search("[ぁ-ゖ]", self.name) and re.search("[ァ-ヺ]", self.name)
        return not self.readings or mixed is not None

    @cached_property
    def guesses(self) -> tuple[set[str], set[str]]:
        """打っている途中の、続きの読み：濁点を付けた形で始まるもの（いけふ → いけぶ…）と、「え」を外した形そのもの（しぶやえ → しぶや）。"""
        going = [] if self.finished else self.readings
        voiced = {sound_of(kana[:-1] + table[kana[-1]]) for kana in going for table in (VOICED, HALF_VOICED) if kana[-1] in table}
        return voiced, {sound_of(kana[:-1]) for kana in going if len(kana) >= 2 and kana[-1] == "え"}

    @cached_property
    def kanji(self) -> set[str]:
        return {kanji_of(name) for name in self.same}

    @cached_property
    def parts(self) -> tuple[str, ...]:
        """名前の一部としても探す読み：打ったとおりと、「えき」を外して 2 字以上残る形（「うえき」の「う」では探さない）。"""
        return tuple(reading for i, reading in enumerate(self.readings) if i == 0 or len(reading) >= 2)


def typed_as(word: str, spoken: tuple[str, ...] = ()) -> Typed:
    """`spoken` は、会社の中から探すときの、会社の呼び名の読み（けいせい）。"""
    whole = tidy(word)
    head, _, rest = whole.partition("(")
    name = typed_name(head)
    names = frozenset(words_of(name))
    same = names | words_of(head) | {without_okurigana(each) for each in names}
    place = key_of(rest.partition("(")[0].partition(")")[0])
    kana = kana_readings(word)
    numbers = tuple((found[0], found.end() == len(head)) for found in re.finditer("[0-9]+", head)) if kana else ()
    readings = (*kana, *(company + each for company in spoken for each in kana))
    return Typed(name, place, names, same, frozenset(words_of(whole)), readings, numbers, finished=head != name or len(kana) == 2)


def written(name: str) -> str:
    """登録名の、後ろの（天神）などを除いた形（「ヶ」と「ケ」は区別しない）。"""
    return re.sub("（.*", "", name).lower().replace("ヶ", "ケ")


def has_as_typed(name: str, word: str) -> bool:
    """登録名が、打ったとおりの字を含むか（「ヶ」と「ケ」は区別しない）。"""
    return word.replace("ヶ", "ケ") in name.lower().replace("ヶ", "ケ")


def is_same(station: Station, typed: Typed) -> bool:
    """同じ名前か（書き方・旧字の違いは見ない。かなで打ったら、読みが同じか）。"""
    return station.name_key in typed.same or station.kanji_key in typed.kanji or station.spoken in typed.readings


def is_part(station: Station, typed: Typed, in_company: bool = False) -> bool:
    """打った言葉を名前か読みに含むか（旧字の違いをそろえた形でも）。"""
    return holds_name(station, typed, in_company) or sounds_like(station, typed, in_company) or is_part_in_kanji(station, typed, in_company)


def within(text: str, word: str, in_company: bool) -> bool:
    """`word` を含むか。会社の中の 1 文字は、頭だけ（「JR新」→ 新宿・「JRし」→ 渋谷）。"""
    return starts(text, word) if in_company and len(word) == 1 else holds(text, word)


def holds_name(station: Station, typed: Typed, in_company: bool = False) -> bool:
    """名前に含むか（旧字の違いは区別する）。"""
    return any(within(station.name_key, name, in_company) or within(station.name_core, core_of(name), in_company) for name in typed.names)


def is_part_in_kanji(station: Station, typed: Typed, in_company: bool) -> bool:
    """旧字の違いをそろえた形で含むか。名前の頭か終わりだけ（会社の中なら途中も）。"""
    key = station.kanji_key
    if any(within(key, word, True) if in_company else key.startswith(word) or key.endswith(word) for word in typed.kanji):
        return True
    return station.kanji_core in {kanji_of(core_of(name)) for name in typed.names}


def has_numbers(station: Station, typed: Typed) -> bool:
    """かなに混ざった数が、駅名にもあるか（3 と 13 は違う数。打っている途中の末尾の数は、続きがあってよい：きた2 → 北24条）。"""
    if not typed.numbers:
        return True
    numbers = re.findall("[0-9]+", with_arabic_numbers(station.name_key))
    return all(any(each.startswith(typing) if is_last else each == typing for each in numbers) for typing, is_last in typed.numbers)


def sounds_like(station: Station, typed: Typed, in_company: bool) -> bool:
    """読みに含むか。頭か終わり（後ろの別名があれば、その前と、別名の頭も）だけ。会社の中なら途中も。

    数で終わる言葉（しんじゅく3）は、続きの読みが決まらないので、頭だけ。
    """
    sound = station.sound
    if not has_numbers(station, typed):
        return False
    words = [sound_of(part) for part in typed.parts]
    if in_company:
        return any(within(sound, word, True) for word in words)
    closed = [word for word in words if not word.endswith(NUMBER)]
    return any(starts(sound, word) for word in words) or any(ends(sound, word) or holds(sound, f"{word}(") or holds(sound, f"({word}") for word in closed)


def is_near_head(station: Station, typed: Typed) -> bool:
    """読みの頭に近いか：かなの書き方だけが違う頭（おつ → 追浜〔おっぱま〕）か、打っている途中の続き（いけふ → 池袋・しぶやえ → 渋谷）。"""
    voiced, before_eki = typed.guesses
    voiced = voiced | {sound_of(part) for part in typed.parts}
    if not has_numbers(station, typed):
        return False
    readings = station.sound.split("(") # 読み・別名・続けて読んだ形
    return any(starts(station.sound, kana) for kana in voiced) or any(re.fullmatch(pattern_of(kana), each) for kana in before_eki for each in (readings[0], *(part[:-1] for part in readings[1:2])))


# --- 会社を問わない検索 ---------------------------------------------------------------------


def closeness(station: Station, typed: Typed) -> int | None:
    """名前の近さ（小さいほど近い）。当たらなければ None。"""
    in_place = typed.place in station.label_key
    if in_place and (is_same(station, typed) or is_part(station, typed) or is_near_head(station, typed)):
        return nearness(station, typed)
    # 県や会社の名前（検索名）だけで当たる駅。検索名に含む字が、駅名の近さの決まりにも当たることがある（「駅」だけを打ったときなど）
    return nearness(station, typed) if any(word in station.label_key for word in typed.wholes) else None


def nearness(station: Station, typed: Typed) -> int:
    """1 打ったとおりの名前／2 書き方だけが違う同じ名前・同じ読み／3 字のまま含む・読みの頭／4 旧字だけが違う同じ名前／5 読みの頭に近い・

    同じかなを名前に含む（おおたか → 流山おおたかの森）／6 ほかの形で含む・読みの終わり／7 県や会社の名前だけ。
    """
    if station.name_key in typed.same:
        return 1 if has_as_typed(station.name, typed.name) else 2
    if station.spoken in typed.readings:
        return 2
    if is_close(station, typed):
        return 3
    if is_same(station, typed):
        return 4
    if is_near_head(station, typed) or (typed.readings and holds_name(station, typed)):
        return 5
    return 6 if is_part(station, typed) else 7


def is_close(station: Station, typed: Typed) -> bool:
    """打ったとおりの字を含むか、読みの頭か、「ノ・ヶ・ツ」・かなの書き方だけの違いか。"""
    if typed.as_written and has_as_typed(station.name, typed.name):
        return True
    if station.name_core in {core_of(name) for name in typed.names} or station.sound in {sound_of(reading) for reading in typed.readings}:
        return True
    return is_continued(station, typed)


def has_prefix(name: str, called: str, known: set[str]) -> bool:
    """打った名前の頭に、会社名や地名が付いただけの名前か（立石 → 京成立石）。1 文字の名前では見ない。

    前の 1 文字も足すと駅の名前になるなら違う（新庄と上新庄・原町と京都＋河原町）。
    """
    base, short = written(name), called.replace("ヶ", "ケ")
    prefix = base.removesuffix(short)
    return len(short) >= 2 and prefix not in ("", base) and key_of(prefix[-1] + short) not in known


#: 並びの鍵：名前の近さ・乗降の多い順（乗降の無い駅は最後）・駅の番号。
Rank = tuple[int, int, str]


def rank_of(station: Station, near: int) -> Rank:
    return (near, -(station.pax if station.pax is not None else -1), station.grp)


def is_famous(first: Station, near: dict[Station, int], typed: Typed, known: set[str] | None) -> bool:
    """当たる駅のうち、いちばん乗降の多い駅を、同じ名前の駅より先に出すか（`known` は全部の駅名の鍵。会社の中では None）。"""
    same = [station.pax or 0 for station, rank in near.items() if rank <= 2]
    ratio = famous_ratio(first, near, typed, known)
    return not typed.place and bool(same) and ratio is not None and (first.pax or 0) >= FAMOUS_PAX and (first.pax or 0) > ratio * max(same)


def famous_ratio(first: Station, near: dict[Station, int], typed: Typed, known: set[str] | None) -> int | None:
    """同じ名前の駅の何倍より多ければ先に出すか（その駅のつもりで打ったとみえなければ None）。

    頭を省いた形（立石 → 京成立石）は、会社の中では見ない（「JR本郷」は、広島県の本郷。幕張本郷ではない）。
    """
    called = [written(station.name) for station in near if station.spoken in typed.readings] if typed.readings else [typed.name]
    if known is not None and any(has_prefix(first.name, name, known) for name in called):
        return FAMOUS_RATIO
    if typed.finished or not typed.readings:
        return None
    if written(first.name).startswith(typed.name):
        return FAMOUS_RATIO
    return CONTINUED_RATIO if is_continued(first, typed) and not is_settled(near) else None


def is_continued(station: Station, typed: Typed) -> bool:
    """打ったかなに、続きのある駅か（しもきた → 下北沢）。別名や 2 つ目の読み（こわた）の頭も。ひらがなとカタカナを打ち分けた言葉では見ない。"""
    return not typed.as_written and any(starts(station.reading, part) or holds(station.reading, f"({part}") for part in typed.parts)


def is_settled(near: dict[Station, int]) -> bool:
    """同じ名前（読み）の駅に、打ったかながそのまま駅名の駅（しんざ）か、乗降の数が分からず比べられない駅があるか。"""
    return any(rank == 1 or (rank == 2 and station.pax is None) for station, rank in near.items())


def expected_ranks(stations: list[Station], word: str, known: set[str] | None = None) -> dict[str, Rank]:
    """当たる駅 → 並びの鍵。先頭に出す、よく使われる 1 駅は、近さ 0。

    `known` は、全部の駅名の鍵（`stations` が当たりそうな駅だけのときに渡す）。
    """
    typed = typed_as(word)
    near = {station: rank for station in stations if (rank := closeness(station, typed)) is not None}
    known = known if known is not None else {station.name_key for station in stations}
    famous = busiest([station for station in busiest_holding(near, typed) if is_famous(station, near, typed, known)])
    return {s.grp: rank_of(s, 0 if s is famous else rank) for s, rank in near.items()}


def busiest(stations: list[Station]) -> Station | None:
    return max(stations, key=lambda station: station.pax or 0, default=None)


def busiest_holding(near: dict[Station, int], typed: Typed) -> list[Station]:
    """打ったとおりの字を含む駅で、いちばん乗降の多い駅。かなは、読みに含む駅で、続きのある駅（はし → 橋本）と、ほかの駅（新橋）から 1 つずつ。"""
    holding = [station for station, rank in near.items() if rank == 3 or (typed.readings and rank in (4, 6))]
    groups = ([s for s in holding if is_continued(s, typed)], [s for s in holding if not is_continued(s, typed)])
    return [first for group in groups if (first := busiest(group)) is not None]


# --- 会社の駅の中からの検索 -----------------------------------------------------------------


@dataclass(frozen=True)
class CompanyAnswer:
    """会社の駅の中から探した答え：並びの鍵と、同じ名前か・その会社の駅か。"""

    rank: Rank
    same_name: bool
    of_company: bool


def is_alike(station: Station, typed: Typed, namesakes: list[Station]) -> bool:
    """会社の中では同じ名前とみる駅：「市」「駅」を付けた名前（阪急の茨木 → 茨木市・広電の広島 → 広島駅）と、すぐそばの、同じ読みの別の書き方

    （地下鉄の札幌 → さっぽろ）。`namesakes` は、打った名前の駅（どの会社でも）。
    """
    return is_suffixed(station, typed) or any(is_same_place(station, each) and station.spoken == each.spoken != "" for each in namesakes)


def is_suffixed(station: Station, typed: Typed) -> bool:
    suffix = {"市": "し", "駅": "えき"}.get(station.kanji_key[-1:])
    return suffix is not None and len(typed.name) > 1 and (station.kanji_key[:-1] in typed.kanji or station.spoken.removesuffix(suffix) in typed.readings)


def is_same_place(a: Station, b: Station) -> bool:
    return abs(a.lon - b.lon) < SAME_PLACE_DEG and abs(a.lat - b.lat) < SAME_PLACE_DEG


def has_longer_name(station: Station, typed: Typed) -> bool:
    """打ったとおりの字の頭に、何かが付いた名前か（本荘 → 羽後本荘）。"""
    name = typed.name.replace("ヶ", "ケ")
    return written(station.name) != name and written(station.name).endswith(name)


def nearness_in_company(station: Station, typed: Typed, same: bool) -> int | None:
    """会社の中での近さ：1・2 同じ名前／3 名前に含む（かなは、読みの頭）／5 かなで、読みの頭に近い・名前に含む／6 旧字の違いをそろえれば含む・

    読みに含む。

    当たらなければ None。
    """
    if same:
        return 1 if station.name_key in typed.same and has_as_typed(station.name, typed.name) else 2
    named = holds_name(station, typed, in_company=True)
    if not is_part(station, typed, in_company=True) and not is_near_head(station, typed):
        return None
    if is_close(station, typed) or (named and not typed.readings):
        return 3
    return 5 if named or is_near_head(station, typed) else 6


def expected_in_company(stations: list[Station], word: str, companies: set[str], spoken: tuple[str, ...] = ()) -> dict[str, CompanyAnswer]:
    """会社の駅の中から、駅名だけで探した答え（県や会社の名前には当てない。よく使われる駅を先頭に出すのは、かなを打っている途中だけ）。

    同じ名前の駅のあとは、名前に含む駅を、乗降の多い順に。同じ名前の駅が無ければ、ほかの会社の同じ名前の駅（その会社の駅がある都道府県の中）を最後に足す。
    字の違う駅（本荘と本庄）を同じ名前とみるのは、打ったとおりの字の頭に何かが付いた駅（羽後本荘）が、その会社に無いときだけ。
    """
    typed = typed_as(word, spoken)
    placed = [station for station in stations if typed.place in station.label_key]
    own = [station for station in placed if station.operators & companies]
    kanji = set() if len(typed.name) > 1 and any(has_longer_name(station, typed) for station in own) else typed.kanji

    def named(station: Station) -> bool:
        return station.name_key in typed.same or station.kanji_key in kanji

    def sounds_same(station: Station) -> bool:
        return station.spoken in typed.readings

    namesakes = [station for station in stations if named(station)]
    same = {station: named(station) or sounds_same(station) or is_alike(station, typed, namesakes) for station in own}
    near = {station: rank for station in own if (rank := nearness_in_company(station, typed, same[station])) is not None}
    famous = busiest([station for station in busiest_holding(near, typed) if is_famous(station, near, typed, None)])
    found = {s.grp: CompanyAnswer(rank_of(s, 0 if s is famous else rank), same[s], True) for s, rank in near.items()}
    if any(answer.same_name for answer in found.values()):
        return found
    area = {station.prefecture for station in stations if station.operators & companies}
    others = [s for s in placed if not s.operators & companies and s.prefecture in area and (named(s) or sounds_same(s))]
    return found | {station.grp: CompanyAnswer(rank_of(station, 8), True, False) for station in others}

"""駅名の検索（search_stations・search_company_stations）が、人がふつうに打つ形から駅を見つける（本物の DB・2026-12-25）。

駅名は原典の書き方のまま持つ（霞ヶ関・虎ノ門・新宿三丁目・獨協大学前）。以前は「東京駅」「虎の門」「新宿３丁目」（migration 20261225122000）、
「JR東京」「独協大学前」「しんじゅく」（20261225200000〜20261225200200）で 1 駅も出なかった。

  1. 打つ言葉の例（`FIRST`・`COMPANY_FIRST`）で、先頭に出る駅が、人が思う駅（決まりから計算したものではなく、1 つずつ人が決めた答え）
  2. どう打っても見つかる：全駅で、名前どおり・「駅」つき・書き方を替えた形（`written_ways`）・読み（`spoken_ways`）・会社名つきのどれで打っても、
     その駅が、一覧の先頭の「同じ名前（同じ読み）の駅」のまとまりに出る。その前にあってよいのは、乗降の多い 1 駅だけ：頭に会社名や地名の
     付いた駅（立石 → 京成立石・立石）と、かなでは、続きのある駅（しもきた → 下北沢・下北）。旧字・異体字で打ったとき（`kanji_ways`）は、
     打ったとおりの字を含む駅のあとでもよい（龍ケ崎 → 龍ケ崎市・竜ヶ崎）
  3. 打ち進めても一覧が空にならず、「えき」の途中（しぶやえ・渋谷えk）や、数字を混ぜたかな（しんじゅく3ちょうめ）でも、その駅が出る
  4. 計算どおり：2・3 の言葉（抜いたもの）と打っている途中の形で、stations の表から Python で数えた答え（`golden_search_model.py`・SQL とは別の
     書き方）と、駅も並びも一致する
  5. 前に出ていた駅は、前と同じ順で残る：前の関数の答えの順が変わらない（新しく当たる駅が、間に入ってよい。10 件からあふれたぶんは除く。
     --trial のときだけ）。打ったとおりの字の駅が先頭だったら、いまも先頭。かなだけの言葉は、読みで並べ直すので、前の駅が当たる駅の中に残る
     ことだけを見る
  6. 1〜99 の数を、漢数字と算用数字のどちらにも書き替えられる（いまの登録名に無い数も）
  7. 形：全駅に読みがあり、列の鍵は、いまの関数の値と同じで、駅を入れても名前や読みを変えてもトリガーが入れる・引数と返り値・設定・権限
  8. アプリの会社の言い方の表（`src/ai/routes/aliases.ts`）が指す会社が、全部データにある
  9. PostgREST（anon）からも、新しい打ち方で駅が出る（当てたあとだけ）

    python3 pipeline/golden_search_test.py            # 当てたあと：全 PASS で exit 0（全駅・手元で 35 分ほど）
    python3 pipeline/golden_search_test.py --quick    # 2〜4 の駅を抜いて減らす（7 分ほど・本番で当てたあとの確かめ用）
    python3 pipeline/golden_search_test.py --trial    # 当てる前：駅の表の写しに当てて確かめ、ロールバック（--quick も付けられる）

⚠ --trial は、駅の表の**写し**（一時の表）に当てる。本物の表に当てると、列を足すロックを確かめのあいだ離さず、読み手が全部待つ。
"""

from __future__ import annotations

import csv
import re
import sys
from dataclasses import dataclass
from pathlib import Path

import psycopg

sys.path.insert(0, str(Path(__file__).resolve().parent))
from golden_search_model import (  # noqa: E402
    CONTINUED_RATIO, FAMOUS_RATIO, HALF_VOICED, NUMBERS, SAME_CHARS, SAME_KANJI, VOICED, Rank, Station, core_of, expected_in_company, expected_ranks, has_as_typed, has_prefix, hiragana, kanji_of,
    key_of, sound_of, station_of, typed_as, with_arabic_numbers, with_kanji_numbers, without_eki, written,
)
from golden_station_filter_test import Checks, rest  # noqa: E402
from load_station_readings import READINGS_CSV  # noqa: E402
from load_to_supabase import ROOT, db_params  # noqa: E402

#: 検索を変える migration（当てる順）。
MIGRATIONS = tuple(
    ROOT / "supabase" / "migrations" / name
    for name in ("20261225200000_station_search_columns.sql", "20261225200100_station_kanji_and_reading_keys.sql", "20261225200200_search_company_stations.sql")
)
FUNCTION = "search_stations"
COMPANY_FUNCTION = "search_company_stations"
MAX_ROWS = 10
COLUMNS = ("grp", "station_name", "label", "search_label", "prefecture", "municipality", "lon", "lat", "pax_latest")
COMPANY_COLUMNS = (*COLUMNS, "same_name", "of_company")
#: アプリの会社の言い方の表。
ALIASES_TS = ROOT / "src" / "ai" / "routes" / "aliases.ts"
#: 鍵を入れるトリガー（定義と、有効の印）。
TRIGGER = (
    "CREATE TRIGGER stations_fill_search_keys BEFORE INSERT OR UPDATE OF station_name, search_label, reading ON … "
    "FOR EACH ROW EXECUTE FUNCTION fill_station_search_keys()",
    "O",
)

#: 書き方だけが違う別の駅の名前（全国でこれだけ）。
PAIRS = (
    ("自由が丘", "自由ヶ丘"), ("ひばりヶ丘", "ひばりが丘"), ("三国ヶ丘", "三国が丘"), ("丸の内", "丸ノ内"), ("中の島", "中之島"),
    ("余部", "餘部"), ("御岳山", "御嶽山"), ("宮の坂", "宮之阪"), ("本庄", "本荘"), ("船戸", "舟戸"),
)
#: 打つ言葉 → 先頭に出る駅（検索名）。人が思う駅を 1 つずつ決めたもの。
FIRST = {
    # 「駅」まで打つ
    "東京駅": "東京（東京都）", "津駅": "津（三重県）", "富山駅": "富山（富山県）", "東京 駅": "東京（東京都）",
    # 字の書き方
    "虎の門": "虎ノ門（東京都）", "虎の門駅": "虎ノ門（東京都）", "お茶の水": "御茶ノ水（東京都）", "三の宮": "三ノ宮（兵庫県）",
    "三ッ境": "三ツ境（神奈川県）", "元町中華街": "元町・中華街（神奈川県）", "霞が関": "霞ヶ関（東京地下鉄・東京都）",
    "笹塚": "笹塚（東京都）", "ＪＲ三山木": "JR三山木（京都府）", "富士フィルム前": "富士フイルム前（神奈川県）",
    "自由ケ丘": "自由ヶ丘（愛知県）", "自由ヶ丘 駅": "自由ヶ丘（愛知県）", "自由が丘駅": "自由が丘（東京都）",
    # 旧字・異体字
    "独協大学前": "獨協大学前（埼玉県）", "獨協大學前駅": "獨協大学前（埼玉県）", "四條畷": "四条畷（大阪府）", "渕野辺": "淵野辺（神奈川県）",
    "澁谷": "渋谷（東京都）", "横濱": "横浜（神奈川県）", "櫻木町": "桜木町（神奈川県）", "髙田馬場": "高田馬場（東京都）", "函舘": "函館（北海道）",
    "篭原": "籠原（埼玉県）", "鴬谷": "鶯谷（東京都）", "麴町": "麹町（東京都）", "祗園四条": "祇園四条（京都府）", "蛍田": "螢田（神奈川県）",
    "飛驒古川": "飛騨古川（岐阜県）", "竜ヶ崎市": "龍ケ崎市（茨城県）", "御岳": "御岳山（東京都）", "駒澤大学": "駒沢大学（東京都）", "壷阪山": "壺阪山（奈良県）",
    "鹽尻": "塩尻（長野県）", "東京驛": "東京（東京都）",
    # 地名で書き分けが揺れる字
    "大坂": "大阪（大阪府）", "松坂": "松阪（三重県）", "心斉橋駅": "心斎橋（大阪府）", "中州川端": "中洲川端（福岡県）", "聖跡桜ヶ丘": "聖蹟桜ヶ丘（東京都）",
    "武庫之庄": "武庫之荘（兵庫県）", "本塩竈": "本塩釜（宮城県）", "楠葉": "樟葉（大阪府）", "大宰府": "太宰府（福岡県）", "大刀洗": "太刀洗（福岡県）", "曳船": "曳舟（東京都）", "阿倍野橋": "大阪阿部野橋（大阪府）",
    "常磐平": "常盤平（千葉県）", "辰己": "辰巳（東京都）",
    # 送りがな（登録名は 大通・久屋大通・勝どき。日本大通りより、大通が先）・別名の括弧を付けない形
    "大通り": "大通（北海道）", "久屋大通り": "久屋大通（愛知県）", "勝ちどき": "勝どき（東京都）", "西鉄福岡天神": "西鉄福岡（天神・福岡県）", "にしてつふくおかてんじん": "西鉄福岡（天神・福岡県）",
    # 打ったとおりの漢字の駅が、旧字や書き分けの揺れで当たる駅より先
    "宮ノ坂": "宮の坂（東京都）", "宮ノ阪": "宮之阪（大阪府）", "宮坂": "宮の坂（東京都）", "庄原": "備後庄原（広島県）", "神崎": "神崎川（大阪府）", "龍ケ崎": "龍ケ崎市（茨城県）",
    # かな（読み）
    "しんじゅく": "新宿（東京都）", "シンジュク": "新宿（東京都）", "ｼﾝｼﾞｭｸ": "新宿（東京都）", "しんじゅくえき": "新宿（東京都）", "しんじゅ": "新宿（東京都）",
    "しんj": "新宿（東京都）", "し": "渋谷（東京都）", "とうきょう": "東京（東京都）", "うめだ": "梅田（大阪府）", "おおさかうめだ": "大阪梅田（大阪府）",
    "きたせんじゅ": "北千住（東京都）", "はなてん": "放出（大阪府）", "じゅうそう": "十三（大阪府）", "つ": "津（三重県）", "たていし": "京成立石（東京都）",
    "おおどうり": "大通（北海道）", "あいずわかまつ": "会津若松（福島県）", "はうすてんぼす": "ハウステンボス（長崎県）", "ハママツチョウ駅": "浜松町（東京都）", "しんじゅく駅": "新宿（東京都）",
    "おうじ": "王子（東京都）", "きの": "木野（京都府）", "なかまち": "中町（西町北・富山県）", "さっぽろ": "さっぽろ（北海道）", "サッポロ": "札幌（北海道）",
    "うえき": "植木（熊本県）", "つえき": "津（三重県）", "たていしえき": "京成立石（東京都）", "しんじゅく驛": "新宿（東京都）",
    "さかもと": "比叡山坂本（滋賀県）", "たま": "多磨（東京都）", "たまぷ": "たまプラーザ（神奈川県）",
    "こわた": "木幡（京都府）", # 京阪の読み（JR は「こはた」）
    # 打っている途中：「えき」の途中（漢字の混ざった名前のあとでも）・濁点をあとから打つ前（スマホ。ほ → ぼ → ぽ、つ → っ → づ の順に変わるものも）
    "しぶやえ": "渋谷（東京都）", "渋谷えk": "渋谷（東京都）", "渋谷えき": "渋谷（東京都）", "多摩センターえき": "多摩センター（東京都）", "さいえ": "西院（京都府）",
    "いけふ": "池袋（東京都）", "にっほ": "日暮里（東京都）", "ろっぼ": "六本木（東京都）", "ぬまっ": "沼津（静岡県）",
    # 続きを推し量って当たる駅は、読みの終わりだけで当たる駅（西府・豊後竹田）より先。読みの頭で当たる駅（入江岡）よりはあと。かなの書き方だけが違う頭
    # （追浜〔おっぱま〕）や、同じかなを名前に含む駅とは、乗降の多い順（小月〔おづき〕・太田川〔おおたがわ〕は次）
    "しふ": "渋谷（東京都）", "たけた": "竹田（京都府）", "いりえ": "入江岡（静岡県）", "おつ": "追浜（神奈川県）", "おおたか": "流山おおたかの森（千葉県）",
    # かなに混ざった数字（駅名にある数で確かめる。3 と 34・8 と 18 は違う数）
    "しんじゅく3ちょうめ": "新宿三丁目（東京都）", "きた24じょう": "北24条（北海道）", "くうこうだい2びる": "空港第2ビル（千葉県）", "にし11": "西11丁目（北海道）", "しんじゅく5ちょうめ": "西新宿五丁目（東京都）",
    "きた3じょう": "北三条（新潟県）", "にし8ちょうめ": "西8丁目（北海道）", "きた2": "北24条（北海道）",
    # ひらがなとカタカナを打ち分けた言葉は、字のままの駅が先（読売ランド前ではない）
    "よみうりランド": "京王よみうりランド（東京都）",
    # かなの駅名を打っている途中（同じ読みの、使う人の少ない駅より先）
    "ひばり": "ひばりヶ丘（東京都）", "あざみ": "あざみ野（神奈川県）", "みずほ": "みずほ台（埼玉県）", "みなと": "みなとみらい（神奈川県）",
    # （10 倍より多くなければ、同じ読みの駅が先：アイランドセンターは、姶良の 9 倍）
    "アイラ": "姶良（鹿児島県）",
    # 漢字に変換する前の、ほかの駅名を打っている途中（同じ読みの駅の 100 倍より多く使われているとき）
    "しもきた": "下北沢（東京都）", "えびs": "恵比寿（東京都）", "なごy": "名古屋（愛知県）", "あおば": "青葉台（神奈川県）", "はし": "橋本（神奈川県）", "あおやま": "青山（名古屋鉄道・愛知県）",
    # 続きのある駅（大野城・神谷町）も、頭の地名を省いた形の駅（相模大野・王子神谷）もあれば、乗降の多いほうだけを先頭に
    "おおの": "相模大野（神奈川県）", "かみや": "神谷町（東京都）",
    # 「駅」「えき」まで打ってあるとき・打ったかながそのまま駅名のとき・同じ読みの駅の乗降の数が分からないときは、打ったとおりの読みの駅
    "いいだえき": "飯田（長野県）", "しもきた駅": "下北（青森県）", "ひばり駅": "陽羽里（石川県）", "しんざ": "しんざ（新潟県）", "いたや": "板谷（山形県）",
    "もとまちちゅうかがい": "元町・中華街（神奈川県）", "ふちゅう(東京都)": "府中（京王電鉄・東京都）", "つくば": "つくば（茨城県）",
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
JR = ("東日本旅客鉄道", "東海旅客鉄道", "西日本旅客鉄道", "九州旅客鉄道", "北海道旅客鉄道", "四国旅客鉄道")
#: 会社の呼び名の読み（アプリは `aliases.ts` の COMPANY_READINGS から渡す）。駅名の頭に会社名が入っている駅を、かなで打った残りから探すのに使う。
SPOKEN = {
    "東日本旅客鉄道": "じぇいあーる", "西日本旅客鉄道": "じぇいあーる", "京成電鉄": "けいせい", "近畿日本鉄道": "きんてつ", "西日本鉄道": "にしてつ",
    "京浜急行電鉄": "けいきゅう", "京王電鉄": "けいおう", "東武鉄道": "とうぶ", "西武鉄道": "せいぶ", "名古屋鉄道": "めいてつ", "広島電鉄": "ひろでん",
}
#: 会社と駅名 → 先頭に出る駅（検索名）と、その会社の駅か。会社名を読み分けるのはアプリ（`src/ai/routes/station-company.ts`）。
COMPANY_FIRST = {
    (JR, "東京"): ("東京（東京都）", True), (JR, "東京駅"): ("東京（東京都）", True), (JR, "小倉"): ("小倉（福岡県）", True), (JR, "しんじゅく"): ("新宿（東京都）", True),
    (JR, "本郷"): ("本郷（西日本旅客鉄道・広島県）", True), (JR, "宇治"): ("宇治（京都府）", True), (JR, "難波"): ("JR難波（大阪府）", True), (JR, "四條畷"): ("四条畷（大阪府）", True),
    (JR, "溝の口"): ("武蔵溝ノ口（神奈川県）", True),
    # 打ったとおりの字の頭に何かが付いた駅があれば、字の違う駅（本庄・荘原・神埼）より先。無ければ、字の違う同じ名前の駅が先（岩根橋・御岳堂ではない）
    (JR, "本荘"): ("羽後本荘（秋田県）", True), (JR, "庄原"): ("備後庄原（広島県）", True), (JR, "神崎"): ("下総神崎（千葉県）", True),
    (JR, "岩根"): ("巌根（千葉県）", True), (JR, "御岳"): ("御嶽（東京都）", True), (JR, "阪"): ("坂（広島県）", True), (JR, "本荘（埼玉県）"): ("本庄（埼玉県）", True),
    (JR, "余部"): ("余部（兵庫県）", True), (JR, "餘部"): ("餘部（兵庫県）", True),
    # 1 文字：同じ名前の駅と、その字・その読みで始まる駅（名前の途中には当てない）。その会社に無ければ、ほかの会社の駅
    (JR, "津驛"): ("津（三重県）", True), (JR, "新"): ("新宿（東京都）", True), (JR, "柳"): ("柳井（山口県）", True), (("近畿日本鉄道",), "原"): ("原（名古屋市・愛知県）", False),
    (("名古屋鉄道",), "栄（愛知県）"): ("栄町（名古屋鉄道・愛知県）", True), (JR, "し"): ("渋谷（東京都）", True), (JR, "しn"): ("渋谷（東京都）", True),
    # 駅名の頭に会社名が入っている駅も、かなで打った残りから（1 文字め・「えき」の途中・濁点を付ける前も）
    (("京成電鉄",), "う"): ("京成上野（東京都）", True), (("京成電鉄",), "うえのえ"): ("京成上野（東京都）", True), (("京成電鉄",), "たかさこ"): ("京成高砂（東京都）", True),
    (("京成電鉄",), "まくはり"): ("京成幕張（千葉県）", True), (("名古屋鉄道",), "な"): ("名鉄名古屋（愛知県）", True), (("京浜急行電鉄",), "かわさき"): ("京急川崎（神奈川県）", True),
    (JR, "なんば"): ("JR難波（大阪府）", True),
    # 読みが同じだけの、離れた駅（長田と千葉県の永田・朝霞と大阪府の浅香・調布と山口県の長府）は、別の駅
    (JR, "長田"): ("新長田（兵庫県）", True), (JR, "朝霞"): ("北朝霞（埼玉県）", True), (JR, "秋津"): ("新秋津（東京都）", True), (JR, "神奈川"): ("東神奈川（神奈川県）", True),
    (JR, "調布"): ("調布（東京都）", False), (JR, "美川"): ("美川（石川県）", False),
    # かなは、その読みで始まる駅が先（有楽町〔ゆうらくちょう〕・品川〔しながわ〕・門前仲町ではない）。続きのある、ずっとよく使われる駅も先（宍道ではない）
    (JR, "うら"): ("浦和（埼玉県）", True), (JR, "なが"): ("長津田（神奈川県）", True), (("東京都",), "かち"): ("勝どき（東京都）", True), (JR, "しんじ"): ("新宿（東京都）", True),
    (("京阪電気鉄道",), "こわた"): ("木幡（京都府）", True),
    # 会社の中では、「市」「駅」を付けた名前と、すぐそばの、同じ読みの別の書き方も、同じ名前
    (("広島電鉄",), "広島"): ("広島駅（広島県）", True), (("広島電鉄",), "ひろしま"): ("広島駅（広島県）", True),
    (("阪急電鉄",), "茨木"): ("茨木市（大阪府）", True), (("阪急電鉄",), "いばらき"): ("茨木市（大阪府）", True), (("東京地下鉄", "札幌市"), "札幌"): ("さっぽろ（北海道）", True),
    (("札幌市",), "新札幌駅"): ("新さっぽろ（北海道）", True), (("島原鉄道",), "諌早"): ("諫早（雲仙・島原口・長崎県）", True), (("近畿日本鉄道",), "阿倍野"): ("大阪阿部野橋（大阪府）", True), (("近畿日本鉄道",), "八木"): ("大和八木（奈良県）", True),
    (("阪急電鉄",), "梅田"): ("大阪梅田（大阪府）", True), (("阪急電鉄",), "中山"): ("中山観音（兵庫県）", True), (("阪神電気鉄道",), "尼崎"): ("尼崎（阪神電気鉄道・兵庫県）", True),
    (("京王電鉄",), "府中"): ("府中（京王電鉄・東京都）", True), (("西日本鉄道",), "天神"): ("西鉄福岡（天神・福岡県）", True), (("東京都",), "大塚"): ("大塚駅前（東京都）", True),
    (("近畿日本鉄道",), "西大寺"): ("大和西大寺（奈良県）", True), (("東京地下鉄",), "銀座"): ("銀座（東京都）", True), (("京浜急行電鉄",), "神奈川"): ("神奈川（神奈川県）", True),
    # その会社の駅ではない（会社が変わった駅・いまの会社名で打った駅）
    (JR, "武生"): ("武生（福井県）", False), (("京成電鉄",), "八柱"): ("八柱（千葉県）", False), (("南海電気鉄道",), "和泉中央"): ("和泉中央（大阪府）", False),
}
#: 計算と比べる言葉・前の答えと比べる言葉は、駅をこの間隔で抜いて作る（書き方のゆれる名前は、別に細かく抜く）。
SAMPLE_STEP = 40
VARIED_STEP = 6
LABEL_STEP = 9
#: 打っている途中の形は、駅をこの間隔で抜いて作る。
TYPING_STEP = 8
#: --quick のとき、全駅の確かめ（2・3）をこの間隔で抜く。
QUICK_STEP = 12
#: 1 回の問い合わせで探す言葉の数（役の statement_timeout に届かないように分ける）。
CHUNK = 2000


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
    """人の書く形：同じとみるかなの書き方のどれか・「・」なし・全角・数の書き方（それぞれ「駅」つきも）。"""
    swapped = {replaced(name, group, char) for group in SAME_CHARS if set(group) & set(name) for char in group}
    forms = {name, *swapped, name.replace("・", "").replace("･", ""), full_width(name), *number_ways(name)}
    return {form + eki for form in forms if form for eki in ("", "駅")}


def kanji_ways(name: str) -> set[str]:
    """旧字・異体字で書いた形（登録名と違うものだけ。後ろの括弧の中の別名は、打つ人がいないので替えない）。"""
    base, mark, alias = name.partition("（")
    return {replaced(base, group, char) + mark + alias for group in SAME_KANJI if set(group) & set(base) for char in group} - {name}


def katakana(reading: str) -> str:
    return "".join(chr(ord(char) + 0x60) if "ぁ" <= char <= "ゖ" else char for char in reading)


def spoken_ways(reading: str) -> set[str]:
    """読みで打つ形：ひらがな・カタカナ・「えき」つき（後ろの別名〔てんじん〕は打たない）。"""
    kana = reading.partition("(")[0]
    return {kana, katakana(kana), f"{kana}えき"}


def prefixes(name: str) -> list[str]:
    return [name[:length] for length in range(1, len(name) + 1)]


#: 濁点・半濁点の付いた字 → 付ける前の字（ぽ → ほ・ぼ）。
PLAIN = {voiced: [plain for table in (VOICED, HALF_VOICED) for plain, each in table.items() if each == voiced] for table in (VOICED, HALF_VOICED) for voiced in table.values()}
#: 数のあとの字の読み。
COUNTERS = {"丁目": "ちょうめ", "条": "じょう"}


def half_typed(kana: str) -> set[str]:
    """読みを 1 字ずつ打つあいだの形（濁点を付ける前も）。"""
    parts = prefixes(kana)
    return {*parts, *(part[:-1] + plain for part in parts for plain in PLAIN.get(part[-1], []))}


def eki_typed(names: set[str]) -> set[str]:
    """打ち終わって「えき」を打つあいだの形。"""
    return {name + eki for name in names for eki in ("え", "えk", "えき")}


def called_names(station: Station) -> set[str]:
    """駅を呼ぶ名前：読み（別名・2 つ目の読みも）と、漢字の混ざった登録名（後ろの別名は除く）。"""
    readings = {kana for kana in re.split("[()]", station.reading) if kana}
    return readings | ({written(station.name)} if re.search("[一-龠々]", written(station.name)) else set())


def numbered_ways(station: Station, readings: dict[str, str]) -> set[str]:
    """かなに数字を混ぜて打つ形：「しんじゅく3ちょうめ」（数の前の名前が駅の名前にもあって、読みが同じものだけ。清水五条〔きよみず〕は除く）。"""
    found = re.fullmatch(r"(\D+)(\d+)(丁目|条)", with_arabic_numbers(station.name))
    base = readings.get(found[1]) if found else None
    if found is None or base is None or not station.spoken.startswith(base):
        return set()
    return {base + found[2], base + found[2] + COUNTERS[found[3]]}


def varied(name: str) -> bool:
    """書き方のゆれる字か数が名前にある。"""
    return key_of(name) != name or with_kanji_numbers(name) != name or with_arabic_numbers(name) != name


# --- DB を読む ------------------------------------------------------------------------------


def all_stations(cur: psycopg.Cursor, table: str) -> list[Station]:
    cur.execute(f"select grp, station_name, search_label, pax_latest, reading, prefecture, operators, lon, lat from {table} order by id")
    return [station_of(*row) for row in cur.fetchall()]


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


CompanyWord = tuple[tuple[str, ...], str]


def spoken_of(companies: tuple[str, ...]) -> tuple[str, ...]:
    """その会社の呼び名の読み（表にあるもの）。"""
    return tuple(dict.fromkeys(SPOKEN[company] for company in companies if company in SPOKEN))


def company_answers(cur: psycopg.Cursor, asked: list[CompanyWord]) -> dict[CompanyWord, list[dict[str, object]]]:
    """会社と言葉ごとの、会社の駅の中から探した答え。"""
    found: dict[CompanyWord, list[dict[str, object]]] = {each: [] for each in asked}
    for start in range(0, len(asked), CHUNK):
        chunk = asked[start:start + CHUNK]
        cur.execute(
            f"select w.i, r.* from unnest(%s::text[], %s::text[], %s::text[]) with ordinality w(companies, spoken, word, i) "
            f"cross join lateral public.{COMPANY_FUNCTION}(w.word, string_to_array(w.companies, '・'), string_to_array(w.spoken, '・')) with ordinality "
            f"r({', '.join(COMPANY_COLUMNS)}, o) order by w.i, r.o",
            (["・".join(companies) for companies, _ in chunk], ["・".join(spoken_of(companies)) for companies, _ in chunk], [word for _, word in chunk]),
        )
        for i, *columns in cur.fetchall():
            found[chunk[i - 1]].append(dict(zip(COMPANY_COLUMNS, columns)))
    return found


# --- 確かめ：例 -----------------------------------------------------------------------------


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
    checks.add(not swapped, f"書き方だけが違う別の駅（{len(PAIRS)} 組）は、打ったとおりの駅が先頭で、もう 1 つの名前の駅も出る", f"{swapped}")
    apart = {word: [str(row[1]) for row in rows] for word, rows in answers(cur, ["きわ", "ヶ原", "大田", "太平", "うえき", "さえき"]).items()}
    checks.add("つきのわ" not in apart["きわ"] and "原" not in apart["ヶ原"], "かなに続く「ノ・ヶ・ツ」は省かない（「きわ」で つきのわ、「ヶ原」で 原 を出さない）", "")
    checks.add("太田" not in apart["大田"] and "大平" not in apart["太平"], "「大」と「太」は区別する（「大田」で 太田 を出さない）", "")
    towns = {word: [str(row[1]) for row in rows] for word, rows in answers(cur, ["坂石", "道崎", "南海神", "いせの", "みむら"]).items()}
    checks.add(not any(towns.values()), "町の名前に、旧字のそろえや読みの途中で、関係の無い駅を当てない（坂石で京阪石山、いせので向瀬上を出さない）", f"{towns}")
    checks.add(set(apart["うえき"]) == {"植木", "筑前植木"} and set(apart["さえき"]) == {"佐伯区役所前"},
               "読みが「えき」で終わる駅を打ったとき、「えき」を外した 1 字で、ほかの駅を並べない（「うえき」の「う」）", f"{apart['うえき']}・{apart['さえき']}")


def check_company_first(checks: Checks, cur: psycopg.Cursor) -> None:
    found = company_answers(cur, list(COMPANY_FIRST))
    tops = {each: (rows[0]["search_label"], rows[0]["of_company"]) if rows else None for each, rows in found.items()}
    wrong = {word: tops[companies, word] for (companies, word), first in COMPANY_FIRST.items() if tops[companies, word] != first}
    checks.add(not wrong, "会社と駅名の例で、先頭が、人の思う駅", f"{len(COMPANY_FIRST)} 例・違う {wrong}")
    # 後ろの 2 つは、読みが同じで、東西か南北の片方だけが近い、別の駅（兵庫県の御崎公園と大阪府のみさき公園・三重県の日永と愛知県の日長）
    absent = company_answers(cur, [(JR, "和泉中央"), (("阪急電鉄",), "渋谷"), (("東京都",), "渋谷区"), (JR, "神奈川県"), (("京浜急行電鉄",), "電鉄神奈川"),
                                   (("南海電気鉄道",), "神"), (("阪急電鉄",), "えk"), (("南海電気鉄道",), "御崎公園"), (("名古屋鉄道",), "日永")])
    lied = [word for (_, word), rows in absent.items() if any(row["of_company"] for row in rows)]
    checks.add(not lied, "その会社に無い駅や、県・会社の名前だけの一致を、その会社の駅として出さない", f"{lied}")


def check_company_words(checks: Checks, cur: psycopg.Cursor, stations: list[Station]) -> None:
    """アプリの会社の言い方の表（`aliases.ts`）の行き先が、データにある会社か（書き違えると、その言い方では 1 駅も見つからない）。"""
    text = ALIASES_TS.read_text(encoding="utf-8")
    table = {name: re.search(rf"const {name}\b.*?\n[}}\]]\n", text, re.S)[0] for name in ("JR_OPERATORS", "OPERATOR_ALIASES", "CITY_SUBWAYS", "STATION_COMPANY_WORDS", "MERGED_COMPANIES", "COMPANY_READINGS")}
    written_in = {name: set(re.findall(r"'([^']+)'", body)) for name, body in table.items()}
    companies = set().union(*(names for name, names in written_in.items() if name != "COMPANY_READINGS"))
    unknown = companies - {operator for station in stations for operator in station.operators}
    cur.execute("select company_name, company_short from public.line_names()")
    words = {name for row in cur.fetchall() for name in row}.union(*(re.findall(r"^  ([^\s:.]+):", table[name], re.M) for name in ("OPERATOR_ALIASES", "STATION_COMPANY_WORDS")))
    unread = written_in["COMPANY_READINGS"] - words
    checks.add(not unknown and not unread, "アプリの会社の言い方の表が指す会社は、全部データにある", f"会社 {len(companies)}・かな {len(written_in['COMPANY_READINGS'])}・無い {sorted(unknown | unread)}")


# --- 確かめ：全駅 ---------------------------------------------------------------------------


def same_name(station: Station) -> str:
    """「同じ名前の駅」かを比べる形（登録名の末尾の「駅」は、あってもなくても同じ：富山と停留場の「富山駅」）。"""
    return without_eki(core_of(station.name_key))


@dataclass(frozen=True)
class Index:
    """駅の引き方：番号から・同じ読みの駅・全部の駅名の鍵。"""

    by_grp: dict[str, Station]
    by_reading: dict[str, list[Station]]
    known: set[str]


def indexed(stations: list[Station]) -> Index:
    by_reading: dict[str, list[Station]] = {}
    for station in stations:
        by_reading.setdefault(main_reading(station), []).append(station)
    return Index({station.grp: station for station in stations}, by_reading, {station.name_key for station in stations})


def leads(grps: list[str], station: Station, called: str, index: Index) -> bool:
    """その駅より前にあるのは、同じ名前の駅だけか（`called` の頭に会社名や地名の付いた 1 駅は、いちばん先頭にあってよい）。"""
    if station.grp not in grps:
        return False
    before = [index.by_grp[grp] for grp in grps[: grps.index(station.grp)]]
    others = [each for each in before if same_name(each) != same_name(station)]
    return not others or (others == before[:1] and has_prefix(before[0].name, called, index.known))


def main_reading(station: Station) -> str:
    """「同じ読みの駅」かを比べる形（後ろの別名と、末尾の「えき」は見ない：富山と停留場の「富山駅」）。"""
    return station.spoken.removesuffix("えき")


def spoken_first(word: str, grps: list[str], station: Station, index: Index) -> bool:
    """かなで打つと、その駅より前にあるのは、同じ読みか、打ったかなと同じ名前の駅だけか（同じ読みの駅が 10 より多ければ、一覧がその駅で埋まる）。

    いちばん先頭には、よく使われる 1 駅があってよい：同じ読みのどれかの駅の、頭に会社名や地名の付いた駅（やながわ → 西鉄柳川・梁川・柳川）か、
    （「駅」「えき」まで打っていなければ）打ったかなに続きのある、よく使われる駅（しもきた → 下北沢・下北、ときわ → ときわ台・常盤）。
    """
    kana, same = main_reading(station), index.by_reading[main_reading(station)]
    listed = [index.by_grp[grp] for grp in grps]
    before = listed[: grps.index(station.grp)] if station in listed else listed
    others = [s for s in before if s not in same and s.name_key not in {key_of(kana), key_of(katakana(kana))}]
    famous = bool(others) and others == before[:1] and leads_same_reading(others[0], word, same, index)
    return (not others or famous) and (station in listed or len(listed) == MAX_ROWS)


def leads_same_reading(first: Station, word: str, same: list[Station], index: Index) -> bool:
    """同じ読みの駅（`same`）より先頭にあってよい駅か：頭を省いた形・かなの駅名の途中（ときわ → ときわ台）・ずっと多く使われる、続きのある駅。"""
    if any(has_prefix(first.name, written(station.name), index.known) for station in same):
        return True
    pax, known = first.pax or 0, [station.pax for station in same if station.pax is not None]
    if typed_as(word).finished or not first.reading.startswith(hiragana(word)):
        return False
    if first.name.startswith(word):
        return pax > FAMOUS_RATIO * max(known, default=0)
    return len(known) == len(same) and pax > CONTINUED_RATIO * max(known)


def check_every_way(checks: Checks, cur: psycopg.Cursor, stations: list[Station], step: int) -> None:
    chosen, index = stations[::step], indexed(stations)
    ways = {station.grp: written_ways(station.name) for station in chosen}
    found = answers(cur, sorted(set().union(*ways.values())))

    def first(word: str, station: Station) -> bool:
        typed, grps = typed_as(word), [str(row[0]) for row in found[word]]
        return leads(grps, station, typed.name, index) or (bool(typed.readings) and spoken_first(word, grps, station, index))

    missing = [(word, s.grp) for s in chosen for word in ways[s.grp] if not first(word, s)]
    checks.add(not missing, "どの駅も、どう書いても、先頭の「同じ名前の駅」（かなだけの名前は、同じ読みの駅も）に出る", f"{len(chosen)} 駅・{len(found)} 通り・出ない {missing[:5]}")


def check_every_kanji(checks: Checks, cur: psycopg.Cursor, stations: list[Station], step: int) -> None:
    """旧字・異体字で打つと、その駅の前にあるのは、同じ名前の駅か、打ったとおりの字を含む駅だけ。"""
    chosen, index = stations[::step], indexed(stations)
    ways = {station.grp: kanji_ways(station.name) for station in chosen}
    found = answers(cur, sorted(set().union(*ways.values())))

    def listed(word: str, station: Station) -> bool:
        shown = [index.by_grp[str(row[0])] for row in found[word]]
        before = shown[: shown.index(station)] if station in shown else shown
        kanji = kanji_of(same_name(station))
        allowed = all(kanji_of(same_name(each)) == kanji or has_as_typed(each.name, typed_as(word).name) for each in before)
        return allowed and (station in shown or len(shown) == MAX_ROWS) # 打ったとおりの字の駅で 10 件が埋まることもある（「阪」→ 大阪…。坂は入らない）

    missing = [(word, s.grp) for s in chosen for word in ways[s.grp] if not listed(word, s)]
    checks.add(not missing, "どの駅も、旧字・異体字で打って見つかる（前にあるのは、打ったとおりの字の駅だけ）", f"{len(chosen)} 駅・{len(found)} 通り・出ない {missing[:5]}")


def check_every_reading(checks: Checks, cur: psycopg.Cursor, stations: list[Station], step: int) -> None:
    chosen, index = stations[::step], indexed(stations)
    ways = {station.grp: spoken_ways(station.reading) for station in chosen}
    found = answers(cur, sorted(set().union(*ways.values())))
    missing = [(word, s.grp) for s in chosen for word in ways[s.grp] if not spoken_first(word, [str(row[0]) for row in found[word]], s, index)]
    checks.add(not missing, "どの駅も、読み（ひらがな・カタカナ・「えき」つき）で打って、先頭の「同じ読みの駅」に出る", f"{len(chosen)} 駅・{len(found)} 通り・出ない {missing[:5]}")


def check_every_step(checks: Checks, cur: psycopg.Cursor, stations: list[Station], step: int) -> None:
    """打ち進めるあいだ、一覧が空にならない。打ち終わりの「え」「えk」「えき」や、数字を混ぜた形でも、その駅が一覧にある（消えると、無い駅に見える）。"""
    chosen, names = stations[::step * TYPING_STEP], {station.name: station.spoken for station in stations}
    halves, wholes = {s.grp: half_typed(s.spoken) for s in chosen}, {s.grp: eki_typed(called_names(s)) for s in chosen}
    wholes |= {s.grp: wholes.get(s.grp, set()) | ways for s in stations if (ways := numbered_ways(s, names))}
    found = answers(cur, sorted(set().union(*halves.values(), *wholes.values())))
    empty = sorted(word for words in halves.values() for word in words if not found[word])
    gone = sorted((word, grp) for grp, words in wholes.items() for word in words if grp not in (listed := [str(row[0]) for row in found[word]]) and len(listed) < MAX_ROWS)
    checks.add(not empty and not gone, "打ち進めても一覧が空にならず、「えき」の途中や、数字を混ぜたかなでも、その駅が出る", f"{len(chosen)} 駅・{len(found)} 通り・空 {empty[:5]}・消える {gone[:5]}")


def check_every_company_step(checks: Checks, cur: psycopg.Cursor, stations: list[Station], step: int) -> None:
    """会社名のあとを、かなで打ち進めるあいだも、駅名の頭に会社名が入っている駅（京成上野）が消えない。"""
    named = [(company, s) for s in stations[::step] for company in sorted(s.operators) if company in SPOKEN and s.spoken.startswith(SPOKEN[company])]
    asked: dict[CompanyWord, set[str]] = {}
    for company, station in named:
        rest = station.spoken.removeprefix(SPOKEN[company])
        for part in {*half_typed(rest), *eki_typed({rest})} if rest else ():
            asked.setdefault(((company,), part), set()).add(station.grp)
    found = {each: {str(row["grp"]) for row in rows} for each, rows in company_answers(cur, sorted(asked)).items()}
    gone = [each for each, grps in found.items() if not asked[each] <= grps and len(grps) < MAX_ROWS]
    checks.add(not gone, "会社名のあとをかなで打ち進めても、名前に会社名の入った駅（京成上野）が消えない", f"{len(named)} 駅・{len(asked)} 通り・消える {gone[:5]}")


def check_every_company(checks: Checks, cur: psycopg.Cursor, stations: list[Station], step: int) -> None:
    chosen, index = [(station, operator) for station in stations[::step] for operator in sorted(station.operators)], indexed(stations)
    found = company_answers(cur, sorted({((operator,), station.name) for station, operator in chosen}))
    wrong = []
    for station, operator in chosen:
        rows = found[(operator,), station.name]
        led = leads([str(row["grp"]) for row in rows], station, typed_as(station.name).name, index)
        if not led or not all(row["of_company"] and operator in index.by_grp[str(row["grp"])].operators for row in rows):
            wrong.append((operator, station.name))
    checks.add(not wrong, "どの駅も、その駅の会社の中から探すと、先頭の「同じ名前の駅」に出て、ほかの会社の駅は混ざらない", f"{len(chosen)} 組・違う {wrong[:5]}")


# --- 確かめ：計算 ---------------------------------------------------------------------------


def sampled(stations: list[Station]) -> list[Station]:
    names = {s.name: s for s in (*stations[::SAMPLE_STEP], *[s for s in stations if varied(s.name)][::VARIED_STEP])}
    return list(names.values())


def check_calculated(checks: Checks, cur: psycopg.Cursor, stations: list[Station], step: int) -> None:
    chosen = sampled(stations)[::step]
    typed = {word for s in chosen for word in (*written_ways(s.name), *kanji_ways(s.name), *prefixes(s.name), core_of(s.name), *spoken_ways(s.reading), *prefixes(s.reading))}
    others = {*FIRST, *(word for s in chosen for word in (*half_typed(s.spoken), *eki_typed(called_names(s)))), "しんじゅく3", "きた8じょう", "きた8し", "たに2", "3ちょうめ", "24えき", "しんじゅく3ちょうめ5", "3", "あまがさきJR", "あまがさきjr",
              "大通り", "勝ち", "てんじ", "こわ", "にしてつふくおかて", "にしてつふくおかえ", "ひばりヶ", "%", "_", "\\", "・", " ", "駅", "駅駅", "東京%", "･駅", "元町・", "横川駅", "王子駅", "新駅", "溝の駅", "東京都", "大阪府", "10", "二十", "の", "ヶ",
              "（東京都）", "(", "府中(", "府中()", "日本橋（大阪", "尼崎（阪神", "尼崎(阪神電気鉄道・兵庫県)", "神田（交通局前）", "西鉄福岡(天神)", "三輪", "市ノ川", "昭和",
              "えき", "とやまえき", "うえき", "いえき", "ながえき", "つえき駅", "驛", "しn", "しんじゅくeki", "a", "jr", "ー", "しん・じゅく", "ふちゅう（とうきょう）", "おう", "おうみ", "とうの", "ツ", "しんじょう", "大", "沢", "龍", "鐵", "大坂上", "坂石", "道崎", "ひばり", "阿倍野", "龍ケ崎", "舩戸", "祗園", "中州", "姪の濱",
              "てんじん", "ふくおか", "にしてつふくおか", "いせの", "うめ", "こい", "うじな"}
    words = sorted(typed | others)
    found = answers(cur, words)
    wrong = []
    for word in words:
        ranks = expected_ranks(stations, word)
        if [ranks.get(str(row[0])) for row in found[word]] != sorted(ranks.values())[:MAX_ROWS]:
            wrong.append(word)
    checks.add(not wrong, "表から数えた答えと、駅も並びも同じ", f"{len(words)} 通り・違う言葉 {wrong[:5]}")


def check_calculated_company(checks: Checks, cur: psycopg.Cursor, stations: list[Station], step: int) -> None:
    """会社の駅の中から探した答え：駅の会社・ほかの会社・JR の全社で、名前・途中の形・読みを打つ。"""
    everyone = sorted({operator for station in stations for operator in station.operators})
    asked: set[CompanyWord] = {*COMPANY_FIRST, (JR, ""), (JR, "駅"), (JR, "%"), (JR, "東京都"), (("京成電鉄", "西武鉄道"), "しんじゅく"), (("存在しない会社",), "東京"), (("東京都",), "新宿(東京都)")}
    for i, station in enumerate(sampled(stations)[::step]):
        own, other = sorted(station.operators) or [everyone[0]], everyone[i * 7 % len(everyone)]
        kana = station.reading
        words = (station.name, *sorted(kanji_ways(station.name))[:2], station.name[:1], station.name[-2:], f"{station.name}駅", kana, kana[:1], kana[:2], f"{kana}え")
        words += tuple(kana.removeprefix(each)[:length] for each in spoken_of(own) for length in (1, 3, 20) if kana.startswith(each) and kana != each)
        asked |= {(companies, word) for companies in ((own[0],), (other,), JR) for word in words}
    found = company_answers(cur, sorted(asked))
    wrong = []
    for companies, word in sorted(asked):
        expected = expected_in_company(stations, word, set(companies), spoken_of(companies))
        listed = [(expected[str(r["grp"])].rank, r["same_name"], r["of_company"]) if str(r["grp"]) in expected else None for r in found[companies, word]]
        if listed != sorted((each.rank, each.same_name, each.of_company) for each in expected.values())[:MAX_ROWS]:
            wrong.append((companies[0], word))
    checks.add(not wrong, "会社の駅の中から探した答えも、表から数えた答えと同じ（同じ名前か・その会社の駅かも）", f"{len(asked)} 通り・違う {wrong[:5]}")


def check_labels(checks: Checks, cur: psycopg.Cursor) -> None:
    """この一覧の文字（検索名：船橋（千葉県））を貼り付けると、その駅が先頭に出る。

    「富山駅（富山県）」のように、名前に「駅」が付く停留場は除く（乗換案内では、JR の富山駅もこう書く）。
    """
    cur.execute("select search_label, grp from public.stations where station_name not like '%駅' order by id")
    labels = dict(cur.fetchall()[::LABEL_STEP])
    found = answers(cur, list(labels))
    wrong = [label for label, grp in labels.items() if not found[label] or found[label][0][0] != grp]
    checks.add(not wrong, "検索名をそのまま打つと、その駅が先頭", f"{len(labels)} 通り・違う {wrong[:5]}")


# --- 確かめ：前の答え -----------------------------------------------------------------------


def plain_words(cur: psycopg.Cursor) -> list[str]:
    """打っている途中の形と、検索名（会社・都道府県つき）の後ろの部分。"""
    cur.execute("select station_name, search_label from public.stations order by id")
    names, labels = zip(*cur.fetchall()[::SAMPLE_STEP])
    endings = {label[start:] for label in labels for start in range(len(label))}
    return sorted({word for name in names for word in prefixes(name)} | endings)


def keeps(before: list[str], after: list[str], ranks: dict[str, Rank]) -> bool:
    """前の答えが、前と同じ順で残っているか（10 件からあふれたぶんは除く）。

    前の先頭が、打ったとおりの字の駅（近さ 3 まで）なら、いまも先頭か（新しく見つかった同じ名前の駅だけは、その前に来てよい：大通り → 大通）。
    乗降の数が同じ（数の無い）駅どうしの順は、前は決まっていなかったので、並びの鍵で比べる。
    """
    leads = ranks[after[0]][:2] == ranks[before[0]][:2] or (after[0] not in before and ranks[after[0]][0] <= 2) if before else True
    if before and ranks[before[0]][0] <= 3 and not leads:
        return False
    moved = [grp for grp in before if ranks[grp][0] > 2]
    room = [grp for grp in after if grp in moved]
    added = [grp for grp in after if grp not in before]
    in_order = [ranks[grp][:2] for grp in room] == [ranks[grp][:2] for grp in moved][: len(room)]
    return in_order and len(before) + len(added) - len(after) == len(moved) - len(room)


def check_kept(checks: Checks, cur: psycopg.Cursor, stations: list[Station], before: dict[str, list[tuple[object, ...]]]) -> None:
    after = answers(cur, list(before))
    lost = []
    for word, rows in before.items():
        ranks, old = expected_ranks(stations, word), [str(row[0]) for row in rows]
        if not ranks.keys() >= set(old) or not (typed_as(word).readings or keeps(old, [str(row[0]) for row in after[word]], ranks)):
            lost.append(word)
    same = sum(after[word] == rows for word, rows in before.items())
    checks.add(not lost, "前に出ていた駅は、先頭に入った同じ名前の駅のあとに、前と同じ順で残る", f"{len(before)} 通り（まったく同じ {same}）・違う言葉 {lost[:5]}")


# --- 確かめ：形 -----------------------------------------------------------------------------


def check_numbers(checks: Checks, cur: psycopg.Cursor) -> None:
    """数の書き方：1〜99 を、漢数字と算用数字のどちらにも書き替えられる（いまの登録名に無い数も）。"""
    cur.execute(
        "select k, a, public.with_arabic_numbers('北' || k || '条'), public.with_kanji_numbers('北' || a || '条') from unnest(%s::text[], %s::text[]) n(k, a)",
        (list(NUMBERS), list(NUMBERS.values())),
    )
    wrong = [(k, a) for k, a, arabic, kanji in cur.fetchall() if (arabic, kanji) != (f"北{a}条", f"北{k}条")]
    checks.add(not wrong, "1〜99 の数を、漢数字（二十四）と算用数字（24）のどちらにも書き替えられる", f"違う {wrong[:5]}")


def check_characters(checks: Checks, cur: psycopg.Cursor) -> None:
    """1 字ずつ：同じとみる字のまとまりは同じ鍵、違うまとまりは違う鍵。かなは、書き方の違いだけが同じ鍵。"""
    chars = [(group[0], char) for group in (*SAME_CHARS, *SAME_KANJI) for char in group]
    cur.execute("select char, public.fold_old_kanji(public.station_name_key(char)) from unnest(%s::text[]) char", ([char for _, char in chars],))
    keys = dict(cur.fetchall())
    groups: dict[str, set[str]] = {}
    for first, char in chars:
        groups.setdefault(first, set()).add(keys[char])
    split = [first for first, found in groups.items() if len(found) != 1]
    mixed = len({key for found in groups.values() for key in found}) != len(groups)
    checks.add(not split and not mixed, "旧字・異体字・かなの書き方：同じまとまりの字は同じ鍵で、まとまりどうしは違う鍵", f"{len(chars)} 字・{len(groups)} まとまり・割れた {split[:5]}")
    kana = [chr(code) for code in range(ord("ぁ"), ord("ゖ") + 1)]
    cur.execute("select k, public.to_hiragana(k), public.station_reading_key(k) from unnest(%s::text[]) k", ([*kana, *map(katakana, kana), "ー"],))
    wrong = [k for k, hira, sound in cur.fetchall() if (hira, sound) != (hiragana(k), sound_of(hiragana(k)))]
    checks.add(not wrong, "かな 1 字ずつ：カタカナはひらがなに、小さい字・づ・ぢは、読みの鍵で同じ字に", f"違う {wrong[:5]}")


def count_stale_keys(cur: psycopg.Cursor, table: str) -> int:
    """列の鍵が、いまの関数の値と違う駅の数。"""
    cur.execute(
        f"select count(*) from {table} where name_key is distinct from public.station_name_key(station_name) "
        "or name_core is distinct from public.station_name_core(station_name) or search_key is distinct from public.station_name_key(search_label) "
        "or kanji_key is distinct from public.fold_old_kanji(translate(name_key, '()', '')) or kanji_core is distinct from public.fold_old_kanji(name_core) "
        "or reading_key is distinct from public.station_reading_key(reading)"
    )
    return cur.fetchone()[0]


def check_shape(checks: Checks, cur: psycopg.Cursor, table: str) -> None:
    cur.execute(f"select count(*) from {table} where reading is null or reading !~ '^[ぁ-ゖー]+(\\([ぁ-ゖー]+\\))?$'")
    checks.add(cur.fetchone()[0] == 0, "全駅に、ひらがなの読みがある", "")
    checks.add(count_stale_keys(cur, table) == 0, "列の鍵は、どの駅も、いまの関数の値と同じ", "")
    cur.execute("select pg_get_triggerdef(oid), tgenabled from pg_trigger where tgrelid = to_regclass(%s) and not tgisinternal", (table,))
    triggers = [(re.sub(r" ON \S+ ", " ON … ", definition), enabled) for definition, enabled in cur.fetchall()]
    checks.add(triggers == [TRIGGER], "駅を入れるときと、名前・読みを変えるときに、トリガーが鍵を入れる", "" if triggers == [TRIGGER] else f"{triggers}")
    for function, arguments, columns in ((FUNCTION, "q text", COLUMNS), (COMPANY_FUNCTION, "q text, companies text[], spoken text[]", COMPANY_COLUMNS)):
        cur.execute(
            "select pg_get_function_identity_arguments(p.oid), p.proargnames[p.pronargs + 1:], p.proconfig, p.prosecdef, p.provolatile, l.lanname "
            "from pg_proc p join pg_language l on l.oid = p.prolang join pg_namespace n on n.oid = p.pronamespace "
            "where n.nspname = 'public' and p.proname = %s",
            (function,),
        )
        rows = cur.fetchall()
        expected = (arguments, list(columns), ['search_path=""'], False, "s", "sql")
        checks.add(rows == [expected], f"{function} の引数・返り値の列・設定（search_path 空・security invoker・stable・SQL・1 つだけ）", "" if rows == [expected] else f"{rows}")
    for role in ("anon", "authenticated"):
        checks.add(can_search(cur, role), f"{role} が検索できる（中で使う関数も実行できる）", "")


def can_search(cur: psycopg.Cursor, role: str) -> bool:
    """その役で検索できるか（検索か、その中で使う関数を実行する権限が無ければ False）。"""
    try:
        with cur.connection.transaction():
            cur.execute(f"set local role {role}")
            cur.execute(f"select count(*), (select count(*) from public.{COMPANY_FUNCTION}('ぎんざ', array['東京地下鉄'])) from public.{FUNCTION}('虎の門')")
            counts = cur.fetchone()
            cur.execute("reset role")
            return counts == (2, 3)
    except psycopg.errors.InsufficientPrivilege:
        return False


def check_rest(checks: Checks) -> None:
    for word in ("東京駅", "新宿３丁目", "独協大学前", "しんじゅく"):
        rows = rest(FUNCTION, {"q": word})
        top = rows[0]["search_label"] if isinstance(rows, list) and rows else rows
        checks.add(top == FIRST[word], f"REST（anon）：「{word}」→ {FIRST[word]}", f"{top}")
    rows = rest(COMPANY_FUNCTION, {"q": "梅田", "companies": ["阪急電鉄"]})
    top = (rows[0]["search_label"], rows[0]["of_company"]) if isinstance(rows, list) and rows else rows
    checks.add(top == ("大阪梅田（大阪府）", True), "REST（anon）：阪急の「梅田」→ 大阪梅田", f"{top}")


# --- 試しに当てる ---------------------------------------------------------------------------

TRIAL_TABLE = "pg_temp.stations_trial"


def apply_to_copy(checks: Checks, cur: psycopg.Cursor) -> None:
    """駅の表の写し（一時の表）に、いまのトリガー・migration・読みを、本番と同じ順で当てる。

    読みを入れると鍵も計算し直されるので、migration だけを当てたところ（本番で、読みを入れるまでの状態）も確かめる。
    """
    cur.execute("create temp table stations_trial as table public.stations")
    cur.execute("grant select on stations_trial to anon, authenticated")
    cur.execute(
        "create trigger stations_fill_search_keys before insert or update of station_name, search_label on pg_temp.stations_trial "
        "for each row execute function public.fill_station_search_keys()"
    )
    for migration in MIGRATIONS:
        cur.execute(re.sub(r"public\.stations\b(?!_)", TRIAL_TABLE, migration.read_text(encoding="utf-8")))
    checks.add(count_stale_keys(cur, TRIAL_TABLE) == 0, "migration を当てただけ（読みを入れる前）でも、列の鍵は、どの駅も、いまの関数の値と同じ", "")
    before_readings = answers(cur, ["独協大学前", "しんじゅく"])
    checks.add(len(before_readings["独協大学前"]) == 1 and before_readings["しんじゅく"] == [],
               "読みを入れる前は、旧字の違いでは見つかり、かなは以前のまま（誤りにならず 0 駅）", "")
    with READINGS_CSV.open(encoding="utf-8", newline="") as handle:
        rows = [(row["grp"], row["reading"]) for row in csv.DictReader(handle)]
    cur.execute(
        f"update {TRIAL_TABLE} s set reading = r.reading from unnest(%s::text[], %s::text[]) r(grp, reading) where r.grp = s.grp",
        ([grp for grp, _ in rows], [reading for _, reading in rows]),
    )


def check_other_ridership(checks: Checks, cur: psycopg.Cursor) -> None:
    """乗降の数が変わっても、漢字で打った言葉の先頭は、打ったとおりの字の駅から選ぶ（写しの表だけで、上総一ノ宮の数を増やしてみる）。"""
    cur.execute(f"update {TRIAL_TABLE} set pax_latest = 300000 where station_name = '上総一ノ宮'")
    changed, names = cur.rowcount, [str(row[1]) for row in answers(cur, ["一宮"])["一宮"]]
    checks.add(changed == 1 and names[0] == "尾張一宮" and "上総一ノ宮" in names,
               "書き方の違う駅（上総一ノ宮）が、ずっと多く使われるようになっても、「一宮」の先頭は尾張一宮", f"{names[:3]}")


def main() -> int:
    trial, step = "--trial" in sys.argv, QUICK_STEP if "--quick" in sys.argv else 1
    table = TRIAL_TABLE if trial else "public.stations"
    checks = Checks()
    with psycopg.connect(**db_params()) as conn, conn.cursor() as cur:
        before = answers(cur, plain_words(cur)) if trial else None
        if trial:
            checks.add(not any(answers(cur, ["独協大学前", "しんじゅく"]).values()), "当てる前は「独協大学前」「しんじゅく」で 1 駅も出ない", "")
            apply_to_copy(checks, cur)
            print("（試し：駅の表の写しに当てた。最後にロールバックする）")
        stations = all_stations(cur, table)
        check_first(checks, cur)
        check_company_first(checks, cur)
        check_company_words(checks, cur, stations)
        check_characters(checks, cur)
        check_every_way(checks, cur, stations, step)
        check_every_kanji(checks, cur, stations, step)
        check_every_reading(checks, cur, stations, step)
        check_every_step(checks, cur, stations, step)
        check_every_company(checks, cur, stations, step)
        check_every_company_step(checks, cur, stations, min(step, 4))
        check_calculated(checks, cur, stations, min(step, 4))
        check_calculated_company(checks, cur, stations, min(step, 4))
        check_labels(checks, cur)
        check_numbers(checks, cur)
        if before is not None:
            check_kept(checks, cur, stations, before)
        check_shape(checks, cur, table)
        if trial:
            check_other_ridership(checks, cur)
        else:
            check_rest(checks)
        conn.rollback()
    print(f"\n{checks.total - checks.failed} / {checks.total} PASS")
    return 0 if checks.failed == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())

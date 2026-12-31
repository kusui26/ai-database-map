"""バスの時刻表と国のバス停データから、まちごとに「来る路線の数」と人を数える決まり（2026-12-27・PR-1 データ）— **手で編集するのはここだけ**。

データの説明・数え方・わかっている限界は `docs/transit_data.md`。fetch_transit_feeds.py・gtfs_*.py・transit_*.py・build_transit.py・
backtest_transit.py・validate_transit.py が読む。

全国を 250m のセルに分け、セルの中心から歩いて行ける（直線の）公共交通で、住む人を 5 つに分ける：

1. いま列車の来る駅が 1km 以内（`rail`）
2. 駅は遠く、500m 以内に来る定時のバスが 2 路線以上（`many`）
3. 駅は遠く、定時のバスは 1 路線か 0 で、1km 以内に予約制の交通の乗り場か船の港がある（`booked`）
4. 駅は遠く、500m 以内に来る定時のバスが **1 路線だけ**（`one`。予約制の乗り場や船の港が近くにあると、公開データで分かる所は除く）
5. どれも見つからない（`none`）

路線の名前は、時刻表（GTFS）があれば時刻表から、無ければ国のバス停データ（国土数値情報 P11・2022 年度）から取る。

言葉（コードの名前）：

- **フィード**（feed）：GTFS の zip 1 つ。**行**（row）：停留所 × 路線
- **路線**（line）：事業者 × 路線名。事業者が書いた親路線（`jp_parent_route_id`）があれば、それでまとめる。名前が違っても、同じ事業者で、止まる
  停留所がほとんど同じか、向き・区間・経由・時期の書き方だけが違えば、1 つと数える（右回りと左回り・上りと下り・「（駅前発）」・「（病院前経由）」・深夜便など）
- **国の停留所**（national stop）：P11 の停留所
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = ROOT / "data"
DERIVED_DIR = DATA_DIR / "derived"

# --- 置き場所（data/ は gitignore） ----------------------------------------------------------

#: 取った時刻表。取った日ごとのフォルダ（`20261227/`）に、一覧（`registry/`）・zip（`feeds/`）・記録（`manifest.json`）を置く。
RAW_DIR = DATA_DIR / "transit_raw"
#: 4 年前の時刻表（いま無い停留所が無くなったのかを見分ける・昔と比べる）。
PAST_DIR = RAW_DIR / "past"
#: 作った表。
OUT_DIR = DERIVED_DIR / "transit"
#: 国のバス停（P11）の 2 時点と、バスルート（N07・平日と土日の本数が入っている）。
NATIONAL_STOPS_2022_ZIP = DATA_DIR / "バス停留所データ" / "2022" / "P11-22_SHP.zip"
NATIONAL_STOPS_2010_DIR = DATA_DIR / "バス停留所データ" / "2010"
NATIONAL_ROUTES_2011_ZIP = DATA_DIR / "バスルートデータ" / "N07-11_GML.zip"
#: 国の停留所の会社と、時刻表の事業者が、名前は違うが同じ（またはそこへ運行を任せている）と、案内で確かめた組。
OPERATOR_LINKS_CSV = Path(__file__).resolve().parent / "transit_operator_links.csv"
#: 国のデータにだけある路線が、いまも走っているかを調べた結果（わけと、確かめた所と日つき）。
CHECKED_LINES_CSV = Path(__file__).resolve().parent / "transit_lines_checked.csv"
#: 駅の一覧（廃止された駅もふくむ）・営業中の路線の駅（`build_lines.py`）と、そのあと列車の来なくなった駅。
STATION_DATASET_CSV = DERIVED_DIR / "station_dataset.csv"
LINE_STATIONS_CSV = DERIVED_DIR / "line_stations.csv"
RAIL_CHANGES_CSV = Path(__file__).resolve().parent / "transit_rail_changes.csv"

# --- 取得 -----------------------------------------------------------------------------------

#: GTFS データリポジトリ（`target_date` の日に有効なファイルの一覧）と、フィードの一覧（許諾・メモ）。
GTFS_REPOSITORY_FILES_URL = "https://api.gtfs-data.jp/v2/files"
GTFS_REPOSITORY_FEEDS_URL = "https://api.gtfs-data.jp/v2/feeds"
#: 有効なファイルが無くなったフィードの、最後のファイルと、そのページ。
GTFS_REPOSITORY_LAST_FILE_URL = "https://api.gtfs-data.jp/v2/organizations/{organization}/feeds/{feed}/files/feed.zip?rid=prev_1"
GTFS_REPOSITORY_PAGE = "https://gtfs-data.jp/search?target_feed={organization}*{feed}"
#: 公共交通オープンデータセンター（ODPT）のデータの一覧。許諾の種類も入っている。
ODPT_RESOURCES_URL = "https://members-portal.odpt.org/api/v1/resources"
#: ODPT の登録の要るデータの鍵（`.env`）。**鍵と、鍵の入った URL は出さない**。
ODPT_TOKEN_NAME = "ODPT_ACCESS_TOKEN"
ODPT_TOKEN_PARAM = "acl:consumerKey"
#: 国のバスルート（N07・2011 年度）。バス停（P11）は手元にある（駅の値と同じもの）。
NATIONAL_ROUTES_2011_URL = "https://nlftp.mlit.go.jp/ksj/gml/data/N07/N07-11/N07-11_GML.zip"
#: 国の「交通空白」等リストアップ一覧表（地域の足・市区町村の届けを国土交通省がまとめた PDF）と、集計の日・行政区域と違う字の市区町村名。
OFFICIAL_LIST_URL = "https://www.mlit.go.jp/sogoseisaku/transport/content/002005736.pdf"
OFFICIAL_LIST_AS_OF = date(2026, 5, 15)
OFFICIAL_NAMES: dict[tuple[str, str], str] = {("高知県", "梼原町"): "檮原町"}


@dataclass(frozen=True)
class License:
    """使ってよい許諾。`credit` は出典を書く義務があるか、`redistribute` は停留所の一覧を元に戻せる形で出してよいか。"""

    name: str
    url: str
    credit: bool
    redistribute: bool


ODPT_BASIC = "公共交通オープンデータ基本ライセンス"
#: **ここに無い許諾のフィードは取らない**（利用に条件を付ける独自の許諾があるため）。左は一覧に書いてある文字。公共データ利用規約は、CC BY 4.0 に
#: 従って使うことも許している（規約の本文）。
ALLOWED_LICENSES: dict[str, License] = {
    "CC BY 4.0": License("CC BY 4.0", "https://creativecommons.org/licenses/by/4.0/deed.ja", True, True),
    "CC BY 2.1 JP": License("CC BY 2.1 JP", "https://creativecommons.org/licenses/by/2.1/jp/", True, True),
    "CC-BY": License("CC BY", "https://creativecommons.org/licenses/by/4.0/deed.ja", True, True),
    "CC0 1.0": License("CC0 1.0", "https://creativecommons.org/publicdomain/zero/1.0/deed.ja", False, True),
    "CC0": License("CC0 1.0", "https://creativecommons.org/publicdomain/zero/1.0/deed.ja", False, True),
    "PDL1.0": License("公共データ利用規約（第1.0版）", "https://www.digital.go.jp/resources/open_data/public_data_license_v1.0", True, True),
    "ODPT基本": License(ODPT_BASIC, "https://developer.odpt.org/terms/data_basic_license.html", True, False),
}
#: 2 つの置き場に無く、市町村・県・協会・会社のサイトで配っているフィードと、予約制の交通（GTFS-Flex）。許諾は 1 件ずつ、公式のページで確かめて書く。
SITE_FEEDS_CSV = Path(__file__).resolve().parent / "transit_site_feeds.csv"
#: 一覧にあっても使わないデータ（理由つき）：同じものの別の版と、乗れる人が限られるもの。
SKIPPED_DATASETS: dict[str, str] = {
    "odpt__KyotoMunicipalTransportation__Kyoto_City_Subway_GTFS": "地下鉄（鉄道は駅のデータで見る）。期間を限って公開しているもの",
    "odpt__KyotoBus__AllLinesAnotherversion": "「AllLines」の別の版（同じ路線）",
    "repo__yaesetown__yaese-town-bus": "乗れるのが、町内の 65 歳以上の人などに限られている（作者のメモ）",
    "repo__rokkashovillage__rokkasho-sharedtaxi": "いまは運休中（作者のメモ）",
    "repo__nagadenbus__obuse-romango": "走るのは春から秋だけ（2026 年は 11 月 23 日まで）",
}

# --- 代表の週 -------------------------------------------------------------------------------

#: 本数を数える期間（両端を含む）。年末年始・大型連休・学校の長い休みを避ける。取り直しても同じ期間で数える。
WINDOW: tuple[date, date] = (date(2027, 1, 13), date(2027, 2, 24))
#: 有効期間が WINDOW に重ならないフィードは、終わり（始まり）に近いこの日数の中から選ぶ。
FALLBACK_DAYS = 56
#: 取った日より、この日数より前に終わったフィードは「いまの時刻表」とみなさない（国のデータを使う）。
STALE_AFTER_DAYS = 365
#: 4 年前の本数を数える期間。いまの期間（WINDOW）と同じ季節にそろえる。GTFS データリポジトリに残っている過去の版は、このころから増える。
PAST_WINDOW: tuple[date, date] = (date(2023, 1, 18), date(2023, 2, 28))

# --- 歩いて行ける距離（直線・m） -----------------------------------------------------------------

#: 駅 1km・バス停 500m は、国の手順書「国土数値情報と QGIS を活用した交通空白地の抽出と人口分析」（2025-04）と同じ。
STATION_WALK_M = 1000.0
STOP_WALK_M = 500.0
#: 予約制は、公開データに代表の乗り場しか無いことが多い（家の近くまで来る区域もある）。
BOOKED_WALK_M = 1000.0
FERRY_WALK_M = 1000.0

# --- 路線の見分け -----------------------------------------------------------------------------

#: GTFS の `route_type`。バスとして数えるもの（路面電車・トロリーバス・乗合タクシーをふくむ）と、船。鉄道は駅のデータで見る。
BUS_ROUTE_TYPES: frozenset[str] = frozenset({"0", "3", "11", "1501"})
FERRY_ROUTE_TYPE = "4"
#: 親路線の欄に、路線ではなく行き先の向き（「小千谷・十日町方面」）を書いている事業者がある。その印。
DIRECTION_ENDING = "方面"
#: 親路線の欄に、別々の路線をまとめて書いているもの：（フィード, 親路線）→ 路線名のうち、1 つの路線を表す所。
#: 合志市のコミュニティバス（「北ルート　辻久保→…」）と、八代市の循環バス（「R1：…右回」と「L1：…左回」で 1 路線）。
BROAD_PARENTS: dict[tuple[str, str], re.Pattern[str]] = {
    ("repo__kumamotodentetsu__kumamotodentetsu-bus", "合志市コミュニティ"): re.compile(r"^(\S+ルート)"),
    ("repo__sankobus__sankobus", "118"): re.compile(r"^[RL](\d)"),
}
#: 1 つの路線を、向きや区間ごとに分けて路線名の欄に書いているフィード → 路線名のうち、1 つの路線を表す所。
#: 一宮市（「160 i-バス 尾西南コース 尾西庁舎行」）・菊川市（「倉沢・富田1」〜「倉沢・富田4」）・名取市（「愛島１０ 愛島線」）・佐野市（「田沼葛生線[4041]」）・
#: 豊川市（「御津線：国府駅方面：あかね児童館～御津支所」）。
LINE_PARTS: dict[str, re.Pattern[str]] = {
    "site__ichinomiya": re.compile(r"^(\d+ i-バス \S+?コース)"),
    "site__kikugawa": re.compile(r"^(\D+)"),
    "site__natori": re.compile(r" (\S+線)$"),
    "site__sano": re.compile(r"^([^\[]+)"),
    "site__toyokawa": re.compile(r"^([^：]+)"),
}
#: 予約制の印：`pickup_type`＝2（電話で予約）か、予約の決まりの番号があり、その割合がこれを超える停留所 × 路線。
BOOKED_PICKUP_TYPE = "2"
BOOKED_SHARE = 0.5
#: 乗れない停留所（降車専用）。
NO_PICKUP_TYPE = "1"
#: 路線名で予約制と分かる言葉。国のデータの「乗合タクシー」は、予約制かどうかが分からないので、定時の路線とみる。
BOOKED_WORDS = re.compile("デマンド|予約")


@dataclass(frozen=True)
class BookedFeed:
    """予約の印（`pickup_type`）は無いが、予約のあった便だけが走るフィード。`basis` はそう書いてある所、`fixed` は予約の要らない路線の名前。"""

    basis: str
    fixed: re.Pattern[str] | None = None


#: 市町村のフィードの全部（2026-12-27）について、公式のページの「予約」の書き方を見て足した。
BOOKED_FEEDS: dict[str, BookedFeed] = {
    "repo__tozawavillage__tozawavillagebus": BookedFeed("便の説明（jp_trip_desc）が、全部「予約運行」"),
    "repo__tsugarucity__tsugarucity_localtransportation": BookedFeed("作者のメモに「予約制乗り合いタクシー」"),
    "repo__hirosakicity__hokusei-noriai": BookedFeed(
        "https://www.city.hirosaki.aomori.jp/kurashi/kotsu/2021-1202-1254-450.html", re.compile("堀越地区")),
    "repo__ishikariwanshinko__on-demandtransit_itsumo": BookedFeed("https://www.city.ishikari.hokkaido.jp/kurashi/doro/1001842/1006542.html"),
    "repo__kitakyushucity__tashiro-kawachi": BookedFeed("https://www.city.kitakyushu.lg.jp/contents/08000009.html"),
    "site__akita_yuzawa_senshu": BookedFeed("https://www.city-yuzawa.jp/soshiki/31/385.html"),
    "site__akita_yuzawa_shinsei": BookedFeed("https://www.city-yuzawa.jp/soshiki/31/385.html"),
    "site__akita_yuzawa_yuzawa": BookedFeed("https://www.city-yuzawa.jp/soshiki/31/385.html"),
}
#: 国の停留所の種別（P11 の BusClassCd）でデマンドバスのもの（2022 年度のデータには 1 つも無い）。
NATIONAL_BOOKED_KIND = "4"
#: **高速バスと空港の直行バスは数えない**（毎日の通院や買い物に使う足ではなく、国の 2022 年度のデータも高速バスを外している）。
#: 時刻表では形で見分ける：隣の停留所までが、いちばん長い所で 15km 以上あり、8km 以上の区間が道のりの半分以上を占める。停留所の少ない
#: 地方の路線（根室の中標津空港線・田沢湖の新玉川線など）は、長い区間があっても、ほかの所では細かく止まるので残る。
LONG_HAUL_GAP_M = 15_000.0
LONG_LEG_M = 8_000.0
LONG_LEG_SHARE = 0.5
#: 国のデータには便の止まる順番が無いので、停留所を最短でつないだ線で見る。停留所がこの数より多い路線には当てない（離れた 2 つのまちに同じ番号の
#: 路線があると、間が長い区間に見える）。
EXPRESS_STOPS = 12
#: 停留所がそれより多くても、名前がこれなら当てる（「羽田空港⇔君津」）。
EXPRESS_WORDS = re.compile("空港|ライナー|深夜急行")
#: 名前で分かるもの（両方のデータに使う）。「高速4号線」を通る市内の路線と、「高速バス停」「高速船ターミナル」に寄る路線は残す。
LONG_HAUL_WORDS = re.compile("高速(?![0-9]|バス停|船)|リムジン|空港(?:連絡|直行|直通|乗合)")
#: 国のデータの、いくつもの系統や路線をまとめた路線名（「8・51・58」「八21・八22」「二和01〜03」「全系統」「芙蓉台線、見晴台線」）。1 路線と数えず、
#: 2 路線以上とみなす。時刻表には使わない（事業者が 1 つの路線として登録したものは、名前がどうあれ 1 路線）。
BUNDLED_LINES = re.compile(
    r"\d[A-Za-z]?(?:[-‐ー]\d+)?[・･、,/／][^\d()]{0,3}\d|\d{2}[〜~]\d{2}(?![\d月時日便番])|全系統|各系統|委託|各線"
    r"|線[A-Z\d]*[・･、,/／][^()〜~]*線|(?:系統|ルート)[・･、,/／][^()]*(?:系統|ルート)")
#: 路線名の欄に、路線ではなく地域の名前を書いているもの（停留所が網の目に広がる）。これも 2 路線以上とみなす。
AREA_NAMED_LINES = re.compile(r"^西肥自動車｜(?:1001佐世保市内|1003委託|1004相浦系統|10038上五島)$")
#: 国のデータの路線名の後ろに付く枝番（「中日_1」「中日_2」）。1 つの路線の、経由や行き先の違い。
BRANCH_SUFFIX = re.compile(r"[_＿]\d{1,3}(?:_[A-Za-z]+)?$")

# --- 同じ路線の見分け ---------------------------------------------------------------------------

#: 同じ会社の 2 つの路線の停留所が、この割合以上そろっていれば（多いほうの路線の停留所のうち）、名前が違っても 1 つの路線とみなす。
#: 0.8 まで下げると、先で行き先の分かれる別の路線がまとまる（門川町の大迫・庵川線と谷の山線など）。
SAME_STOPS_SHARE = 0.9
#: 違う会社の名前で載っている同じ路線（`transit_links.py`）：路線名が似ているときに要る重なり（自分の停留所のうち）と、似ていないときに
#: 要る重なり（自分の停留所のうち・相手の停留所のうち）。
ALIKE_SHARE = 0.5
STOPS_SHARE, OTHER_SHARE = 0.7, 0.5
#: 同じ会社の似た名前の路線が、短くなった・経路が変わったとみるとき、2 つのフィードの路線が同じバスとみるときに要る、同じ停留所の数。
FEW_SAME_STOPS = 3
#: 2 つのフィードの路線で、両方が止まる停留所での発車（停留所と時刻）が、少ないほうのこの割合以上そろえば、同じバスが両方に載っているとみなす
#: （同じ停留所は `FEW_SAME_STOPS` 以上で、短いほうの `OTHER_SHARE` 以上）。同じバスは 0.6 以上、別のバスは 0.48 以下に分かれた（2026-12-27）。
SAME_TRIPS_SHARE = 0.5

#: 1 つの会社の同じ名前の路線でも、停留所がこれより離れた集まりに分かれていれば、別の路線とする（路線の表の本数と人が混ざらないように）。
APART_M = 15_000.0

# --- 同じ会社の見分け ---------------------------------------------------------------------------

#: 国の停留所と時刻表の停留所を、同じ場所とみる距離。
SAME_COMPANY_STOP_M = 300.0
#: 国の路線の停留所のうち、この割合以上の近くに同じ会社の時刻表の停留所があれば、その路線は時刻表にある（あった）とみなす。
LINE_COVERED_SHARE = 0.5
#: 停留所のうち、この割合以上が時刻表にある会社は、路線のほとんどを公開しているとみなす。時刻表に無い路線は、無くなったとみる（走っていると確かめた路線を除く）。
MOSTLY_PUBLISHED_SHARE = 0.5
#: 公開しているのが、会社の一部の地区の路線だけと分かっている会社（わけは、配っているページにあるとおり）。時刻表に無い路線も、無くなったとはみない。
PARTLY_PUBLISHED: dict[str, str] = {"越後交通": "配っているのは長岡地区の路線だけ"}
#: 4 年前の版にあった路線が、無くなったのではなく、ほかの所へ移ったフィード（わけは作者のメモで確かめる）。「無くなった停留所」の手がかりにしない。
#: 取り直したら、`fetch_transit_feeds.py --check` の「いま無い路線」を見て、移っただけのものをここへ足す。
MOVED_FEEDS: dict[str, str] = {
    "repo__nagareyamacity__nagareyamagreenbus": "京成バスの路線を抜いた（会社が自分で公開するため。2026-03-13 の版のメモ）",
}
#: 会社の停留所 × 路線のうち、違う名前の会社の時刻表の路線と重なるものがこの割合以上なら、会社ごと同じとみなす。相手は、重なりの 1 割以上を持つ事業者。
SAME_COMPANY_SHARE = 0.5
PARTNER_SHARE = 0.1
#: 名前の読み替え（時刻表の事業者名 → 国のデータの会社名）。
OPERATOR_ALIASES: dict[str, str] = {"都営バス": "東京都"}
#: 市町村や、市町村の作る協議会・広域連合（自分では走らせず、会社に任せる）。「熊本都市バス」「六日市交通」は会社。
PUBLIC_BODY = re.compile(r"(?<!都)(?<![一二三四五六七八九十廿]日)市|[京西]都市|[町村区]|協議会|広域連合|委員会|会議")
#: 市営バスを自分で走らせるところ：部署の名前で分かるものと、国のデータに市の名前だけが書いてある市（2022 年度。右は 2010 年度だけのもの）。
BUS_BUREAU = re.compile(r"交通局|交通部|企業局|都営バス")
CITY_BUSES: frozenset[str] = frozenset({
    "青森市", "青森市営バス", "八戸市", "仙台市", "川崎市", "横浜市", "名古屋市", "京都市", "高槻市", "伊丹市", "神戸市", "松江市", "宇部市", "徳島市",
    "北九州市", "佐賀市", "鹿児島市",
})
CITY_BUSES_2010: frozenset[str] = CITY_BUSES | {"苫小牧市", "大阪市", "尼崎市", "明石市", "呉市", "岩国市", "小松島市", "鳴門市", "熊本市"}

# --- 昔との比べ（`backtest_transit.py`） ---------------------------------------------------------

#: 2010 年度のデータから外す路線（名前で分かる高速バスと予約制）。このデータには高速バスも入っていて、便の止まり方は分からない。
PAST_EXCLUDED_WORDS = re.compile("デマンド|予約|乗合タクシー|高速|エクスプレス|ハイウェイ|ハイウエイ|特急|急行|夜行|リムジン|空港|定期観光|ライナー")
#: 2011 年度のバスルートで、これより長いものは高速バスとみて、本数に入れない。
PAST_MAX_KM = 60.0
#: 昔の側の人：250m メッシュの国勢調査は 2015 年から。4 年前の時刻表には 2020 年の人を使う。
PEOPLE_2010, PEOPLE_2023 = "pop_2015", "pop_2020"
#: 平日の本数の分け方（この本数以下・これより多くこの本数以下・これより多い）と、「減った」とみなす比。
TRIP_STEPS: tuple[float, float] = (5.0, 20.0)
DECREASED_SHARE = 0.95

# --- 表 --------------------------------------------------------------------------------------

#: 人口（国土数値情報 250m メッシュ別将来推計人口 R6）の年。2025 年と 2050 年を同じ推計どうしで比べる。
PEOPLE_YEARS: tuple[int, ...] = (2025, 2030, 2035, 2040, 2045, 2050)
BASE_YEAR = PEOPLE_YEARS[0]


def people_column(year: int) -> str:
    """セルの表（`mesh_cells_250.parquet`）の、総数の列。"""
    return f"pop_pred_2024_{year}"


def elderly_column(year: int) -> str:
    """セルの表の、75 歳以上の列。"""
    return f"pop75_pred_2024_{year}"


#: セルの分け方（並びは優先の順）。
CLASSES: tuple[str, ...] = ("rail", "many", "booked", "one", "none")
CLASS_LABELS_JA: dict[str, str] = {
    "rail": "駅の近く", "many": "2 路線以上", "booked": "予約制か船がある", "one": "1 路線だけ", "none": "見つからない",
}
#: 1 路線だけの場所に住む人が 0 人のまちのうち、この割合以上の人が駅か 2 路線以上のバスまで歩けるまちは「良い知らせ」とする。
ZERO_TOWN_SERVED_SHARE = 0.9
#: 停留所のデータがほとんど無いまち：2010 年度にこれ以上あった停留所が、いまは（2022 年度の国のデータと時刻表を合わせても）この割合以下。
FEW_STOPS_MIN_2010 = 20
FEW_STOPS_MAX_SHARE = 0.1

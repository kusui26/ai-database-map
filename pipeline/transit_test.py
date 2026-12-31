"""まちごとに「来る路線の数」を数える部品（PR-1 データ）を、作り例で確かめる（2026-12-27）。通信も本物のデータも使わない（数秒）。

  1. 名前（`transit_names.py`）：会社の分け方・共同運行・市町村・路線と停留所のそろえ方・まとめた名前・枝番・路線の番号
  2. 取る版と許諾（`transit_sources.py`・`fetch_transit_feeds.py`）：先の日の版・短い版・古い版に戻らない・取らない理由・取れなかったとき・鍵を出さない
  3. GTFS の読み方と、数える日（`gtfs_tables.py`・`gtfs_days.py`）：文字・フォルダ・そろわない行・暦と例外・ふつうの週・まん中の土日・短い有効期間
  4. 本数（`gtfs_counts.py`）：片道・右回りと左回り・団地の中の一方通行・同じ便が 2 度止まる・枝分かれ・終点と降車専用・「10 分おき」・同じ時刻の便・
     予約の要る便・高速バス・名前の違う同じ路線・名前の無い路線
  5. 同じバス（`transit_links.py`）：似た名前・同じ停留所・市町村と会社・会社どうし・会社ごと同じ・人の判断・2 つのフィードに載っている路線
  6. 国のデータの行（`transit_national.py`）：使わないわけの 1 つ 1 つと、その順番・調べた路線・直行バスの形
  7. 合わせ方（`transit_match.py`・`transit_stations.py`）：重なるフィード・まとめた路線名・離れた所の同じ番号・いま列車の来る駅・代わりのバス
  8. 分け方とまとめ（`transit_cells.py`・`transit_tables.py`・`build_transit.py`）：1km と 500m の境目・5 つの分け方・本数・合計・まん中の値
  9. 昔との比べ（`transit_since_2010.py`・`transit_since_2023.py`・`backtest_transit.py`）：1 路線だけの選び方・土日・減った人と無くなった人
 10. DB へ（`transit_cells.py`・`transit_official.py`・`transit_db_tables.py`）：人の住んでいないセル・国の一覧表の読み方と検算・来る路線の配列・入れる前の確かめ
 11. 全国の地図へ（`transit_squares.py`）：四角の割合とまち・まちの名前の置き場所・書き出す前の確かめ

    python3 pipeline/transit_test.py
"""

from __future__ import annotations

import io
import json
import math
import ssl
import sys
import tempfile
import zipfile
from collections.abc import Callable, Mapping, Sequence
from contextlib import redirect_stdout
from datetime import date, timedelta
from pathlib import Path

import numpy as np
import pandas as pd
import requests

sys.path.insert(0, str(Path(__file__).resolve().parent))
import backtest_transit as backtest  # noqa: E402
import build_transit as build  # noqa: E402
import fetch_transit_feeds as fetch  # noqa: E402
import gtfs_counts as counts  # noqa: E402
import gtfs_days as days  # noqa: E402
import gtfs_tables as gtfs  # noqa: E402
import transit_cells as tcells  # noqa: E402
import transit_db_tables as db_tables  # noqa: E402
import transit_links as links  # noqa: E402
import transit_match as match  # noqa: E402
import transit_names as names  # noqa: E402
import transit_national as national_data  # noqa: E402
import transit_official as official  # noqa: E402
import transit_places as places  # noqa: E402
import transit_since_2010 as since_2010  # noqa: E402
import transit_since_2023 as since_2023  # noqa: E402
import transit_sources as sources  # noqa: E402
import transit_squares as squares_map  # noqa: E402
import transit_stations as stations  # noqa: E402
import transit_tables as tables  # noqa: E402
from block_cells import KEY_STRIDE, keys_of, rows_cols  # noqa: E402
from transit_rules import CHECKED_LINES_CSV, CITY_BUSES_2010, ODPT_TOKEN_NAME, ODPT_TOKEN_PARAM, PEOPLE_YEARS, WINDOW, elderly_column, people_column  # noqa: E402

Tables = Mapping[str, str]
MONDAY = date(2027, 1, 18)


class Checks:
    def __init__(self) -> None:
        self.failed = 0
        self.total = 0

    def add(self, ok: bool, name: str, detail: str = "") -> None:
        self.total += 1
        self.failed += 0 if ok else 1
        print(f"{'PASS' if ok else 'FAIL'}  {name}{'  ' + detail if detail and not ok else ''}")

    def equal(self, got: object, wanted: object, name: str) -> None:
        self.add(got == wanted, name, f"{got!r}（正しくは {wanted!r}）")


def raises(call: Callable[[], object], kind: type[BaseException]) -> str:
    """落ちたら文を、落ちなければ空を返す。"""
    try:
        call()
    except kind as error:
        return str(error) or kind.__name__
    return ""


# --- 1. 名前 --------------------------------------------------------------------------------------------


def check_companies(checks: Checks) -> None:
    for text, wanted in (("京王電鉄バス株式会社", "京王電鉄バス"), ("（株）ののいちバス", "ののいちバス"), ("仙台市交通局", "仙台市"), ("産交バス㈱", "産交バス"),
                         ("三重交通（四日市営業所）", "三重交通"), ("函館市企業局交通部", "函館市")):
        checks.equal(names.company_key(text), wanted, f"会社名: {text}")
    checks.equal(names.company_keys("神戸市・神姫バス株式会社"), ("神戸市", "神姫バス"), "1 つの欄に並んだ会社を分ける")
    checks.equal(names.company_keys("ジェイ・アール北海道バス（株）"), ("ジェイ・アール北海道バス",), "名前の中の「・」では分けない")
    checks.equal(names.company_keys("Ａバス"), ("Aバス",), "全角と半角をそろえる")
    for text, wanted in (("那覇バス（株）・（株）琉球バス交通", ("那覇バス", "琉球バス交通")), ("神奈川中央交通（株）・神奈川中央交通東（株）", ("神奈川中央交通",)),
                         ("鳥取市・日本交通（株）・日ノ丸自動車（株）", ("日本交通", "日ノ丸自動車")), ("草津市・守山市", ("草津市・守山市",)), ("丸亀市", ("丸亀市",)),
                         ("徳島市交通局・徳島バス（株）", ("徳島市", "徳島バス"))):
        checks.equal(names.runners(text), wanted, f"バスを走らせている会社: {text}")
    checks.add(names.same_company("三重交通", "三重交通志摩"), "片方がもう片方を含めば同じ会社")
    checks.add(not names.same_company("東急", "東急バス"), "2 文字の名前は、含むだけでは同じ会社としない")
    for text, wanted in (("丸亀市", True), ("北設楽郡公共交通活性化協議会", True), ("熊谷市ゆうゆうバス", True), ("四日市市", True), ("春日市", True), ("西都市", True),
                         ("横浜市交通局", False), ("横浜市", False), ("みなと観光バス（株）（神戸市）", False), ("熊本都市バス", False), ("六日市交通", False), ("神姫バス", False)):
        checks.equal(names.is_public(text), wanted, f"市町村などの名前か: {text}")
    checks.equal((names.is_public("甲市交通局"), names.is_public("甲市")), (False, True), "交通局は、自分で走らせる会社とみる")
    checks.equal((names.is_public("熊本市"), names.is_public("熊本市", CITY_BUSES_2010)), (True, False), "市営バスを走らせていた市は、年で変わる")


def check_line_names(checks: Checks) -> None:
    checks.equal(names.without_branch("中日＿1"), "中日", "国の路線名の枝番を取る（全角）")
    checks.equal(names.without_branch("52_53系統"), "52_53系統", "名前の途中の番号は取らない")
    checks.equal(names.line_label(" 西条線 ", "12"), "西条線", "長い名前を先に使う")
    checks.equal(names.line_label("", "12"), "12", "長い名前が無ければ短い名前")
    checks.equal(names.parent_label("親:七城線", "七城線（菊池行き）"), "七城線", "親路線が言葉なら、それを出す")
    checks.equal(names.parent_label("親:100", "菊池線"), "菊池線", "親路線が番号なら、いちばん多い路線名を出す")
    checks.equal(names.stop_key("高松駅前（東口）"), "高松駅", "停留所の名前のかっこ書きと「前」を外す")
    checks.add(names.similar_lines(names.line_key("市民バス 千代線"), names.line_key("千代線")), "路線名が含まれれば似ている")
    checks.add(not names.similar_lines(names.line_key("線"), names.line_key("千代線")), "空になる名前は似ているとしない")
    checks.equal((names.similar_lines("1", "12"), names.similar_lines("南", "南北")), (False, False), "1 文字の名前は、含むだけでは似ているとしない")
    checks.equal((names.similar_lines("12", "112"), names.similar_lines("12", "12西条"), names.similar_lines("千代", "12千代")), (False, True, True), "番号は、数字の途中では切らない")
    for text, wanted in (("親:山本線（春日野－広島駅・旧（深夜））", "親:山本線"), ("み04深夜", "み04"), ("循環線(右回り)", "循環線"), ("市民バス（東コース）", "市民バス(東コース)"),
                         ("0循環線右まわり", "0循環線"), ("島村線休日(土・日・祝)", "島村線"), ("島村線平日", "島村線"), ("尾瀬線:冬期", "尾瀬線"), ("ひまわり号", "ひまわり号"),
                         ("名護東線（平敷屋経由）", "名護東線"), ("名護東線（本線）", "名護東線"), ("本線", "本線"), ("団地線（八太郎まわり）", "団地線"), ("南ルート（登校便）", "南ルート"),
                         ("中学校線 二井山経由", "中学校線"), ("病院〜金山線：公園経由", "病院〜金山線"), ("東線・西線経由", "東線・西線経由"), ("市役所経由", "市役所経由")):
        checks.equal(names.line_base(text), wanted, f"向き・区間・経由・時期を取った名前: {text}")
    for a, b, wanted in (("30宮田本郷発一宮駅(西浅井経由)", "31一宮駅発宮田本郷(丹羽経由)", True), ("親:鶴岡⇒羽黒⇒記念館前", "親:記念館前⇒鶴岡", True), ("駅〜病院〜駅", "駅〜病院〜駅", False),
                         ("A駅〜B町", "A駅〜C町", False), ("東線", "西線", False), ("新発田〜A駅", "A駅〜新発田", True)):
        checks.equal(names.is_return(a, b), wanted, f"行きと帰りの名前か: {a}・{b}")
    for text, wanted in (("8・51・58富塚じゅんかん", True), ("八21・八22", True), ("武庫川線(35、36系統)", True), ("芦屋市内線(全系統)", True), ("芙蓉台線、見晴台線", True),
                         ("1003　委託", True), ("小見川ルート・城山ルート", True), ("新倉敷駅線", False), ("長塚〜奈良原線", False), ("23号線", False), ("各務原東部線", False),
                         ("八木が谷線二和01〜03", True), ("十里木線J1・ぐりんぱ線J2・イエティ", True), ("見晴線(10〜11月)", False), ("駅前線(12〜13時)", False)):
        checks.equal(names.is_bundle(text), wanted, f"いくつもの路線をまとめた名前か: {text}")
    checks.equal(names.joined_names(["右回り", "左回り", "右回り"]), "右回り／左回り", "まとめた路線の名前を並べる")
    checks.equal(names.joined_names(["A", "B", "C", "D"]), "A／B／ほか 2", "3 つ目からは数だけ書く")
    checks.equal(names.line_code("琴参バス｜西線"), names.line_code("琴参バス｜西線"), "路線の番号は、同じ名前なら同じ")
    checks.add(names.line_code("琴参バス｜西線") != names.line_code("琴参バス｜東線") and len(names.line_code("a")) == 10, "路線の番号は 10 桁で、名前が違えば違う")


# --- 2. 取る版と許諾 ----------------------------------------------------------------------------------------


def version(start: str, first: str | None, last: str | None, name: str) -> dict[str, str | None]:
    return {"start_at": start, "feed_start_date": first, "feed_end_date": last, "url": name}


def feed(**values: object) -> sources.Feed:
    base = dict(key="repo__a__b", source=sources.REPOSITORY, operator="A 市", name="A", url="https://example.invalid/a.zip", page="", license="CC BY 4.0")
    return sources.Feed(**{**base, **values})


def check_versions(checks: Checks) -> None:
    target, today = date(2027, 1, 13), date(2026, 12, 27)
    old, now, ahead = version("2024-04-01", "2024-04-01", "2027-03-31", "old"), version("2026-10-01", "2026-10-01", "2026-12-31", "now"), version("2027-01-05", "2027-01-05", "2027-03-31", "ahead")

    def chosen(*versions: dict[str, str | None]) -> str | None:
        found = sources.choose_version(versions, target, today)
        return None if found is None else str(found["url"])

    checks.equal(chosen(old, now, ahead), "ahead", "先の日の版が載っていれば、それを使う")
    checks.equal(chosen(old, now), "now", "いまの版より古い版には戻らない（古い版の期間が先まで書いてあっても）")
    checks.equal(chosen(now, version("2026-12-26", "2026-12-26", "2027-01-04", "new year")), "now", "年末年始だけの短い版は、いまの版としない")
    checks.equal(chosen(version("2026-12-01", None, None, "open end")), "open end", "終わりの日が書いていない版は、ずっと使える")
    checks.equal(chosen(version("2027-02-01", "2027-02-01", None, "later")), None, "まだ始まっていない版しか無ければ取らない")
    short = {"file_published_at": "2026-12-20", "file_from_date": "2026-12-29", "file_to_date": "2027-01-03"}
    long = {"file_published_at": "2026-12-20", "file_from_date": "2026-10-01", "file_to_date": "2026-12-31"}
    earlier = {"file_published_at": "2026-04-01", "file_from_date": "2026-04-01", "file_to_date": "2027-03-31"}
    checks.add(sources.goes_back(earlier, long), "リポジトリ：前に登録したファイルへは戻らない")
    checks.add(not sources.goes_back(earlier, short), "リポジトリ：いまのファイルが短い版なら、戻ってよい")
    checks.add(not sources.goes_back({**earlier, "file_published_at": "2026-12-25"}, long), "リポジトリ：あとから登録したファイルは使う")


def repository_row(name: str, **values: object) -> dict[str, object]:
    """リポジトリのフィードの一覧の 1 行。"""
    base = {"organization_id": "a", "feed_id": name, "organization_name": "A 市", "feed_name": name, "feed_license": "CC BY 4.0", "feed_memo": "",
            "feed_is_discontinued": False, "feed_discontinued_date": "", "latest_feed_start_date": "2025-04-01", "latest_feed_end_date": "2026-03-31"}
    return {**base, **values}


def check_repository(checks: Checks) -> None:
    target, today = date(2027, 1, 13), date(2026, 12, 27)
    listed = {name: {"organization_id": "a", "feed_id": name, "organization_name": "A 市", "feed_name": name, "file_url": f"https://example.invalid/{name}", "feed_page_url": "", "file_uid": name,
                     "feed_license_id": "CC BY 4.0", "file_from_date": "2026-04-01", "file_to_date": "2027-03-31", "file_published_at": "2026-04-01"} for name in ("on", "over", "undated", "later")}
    about = [repository_row("on"), repository_row("over", feed_is_discontinued=True, feed_discontinued_date="2026-11-30"), repository_row("undated", feed_is_discontinued=True),
             repository_row("later", feed_is_discontinued=True, feed_discontinued_date="2027-03-31")]
    found = {item.name: item.ended for item in sources.repository_feeds(list(listed.values()), [], about, target, today)}
    checks.equal(found, {"on": "", "over": "2026-11-30", "undated": "2026-12-27", "later": ""}, "「終わった」と書いてあるフィードに、終わった日を付ける（数える期間のあとに終わるものは、まだ使う）")
    checks.equal(sources.refusal(feed(ended="2026-11-30")), "置き場に、終わったと書いてある（2026-11-30）", "終わったフィードは取らない")
    past = {item.name: item.ended for item in sources.repository_feeds(list(listed.values()), [], about, date(2023, 1, 18), today)}
    checks.equal(set(past.values()), {""}, "4 年前の時刻表を取るときは、そのあと終わったフィードも使う")
    rows = [repository_row("lapsed"), repository_row("edge", latest_feed_end_date="2025-12-27"), repository_row("old", latest_feed_end_date="2025-12-26"), repository_row("known"),
            repository_row("gone", feed_is_discontinued=True), repository_row("ahead", latest_feed_end_date="2027-03-31"), repository_row("empty", latest_feed_end_date=None)]
    lapsed = sources.lapsed_feeds(rows, {("a", "known")}, today)
    checks.equal([(item.name, item.valid_to) for item in lapsed], [("lapsed", "2026-03-31"), ("edge", "2025-12-27")], "有効なファイルの無いフィードは、終わりから 365 日までなら最後のファイルを使う")
    checks.add(lapsed[0].url.endswith("/organizations/a/feeds/lapsed/files/feed.zip?rid=prev_1"), "最後のファイルの URL")


def check_licenses(checks: Checks) -> None:
    checks.equal(sources.refusal(feed()), None, "許諾の一覧にあれば取る")
    checks.add("許諾が一覧に無い" in str(sources.refusal(feed(license="独自ライセンス"))), "許諾の一覧に無ければ取らない")
    checks.add(sources.refusal(feed(key="odpt__KyotoBus__AllLinesAnotherversion")) is not None, "同じものの別の版は取らない")
    checks.equal(sources.refusal(feed(url="", valid_from="2026-12-09", version="2027-02-15")), "まだ始まっていない（2027-02-15 から）", "まだ始まっていない版しか無ければ、いつからかを言う")
    checks.equal(sources.with_license_name(feed(license="ODPT基本")).license, "公共交通オープンデータ基本ライセンス", "許諾の名前をそろえる")
    listed = [{"name_ja": "A バス", "label": "A", "url_ja": "https://example.invalid", "datasets": [
        {"label": "All", "name_ja": "全線", "format_type": "GTFS/GTFS-JP", "license_type": "ODPT基本", "explain_ja": "",
         "dataresource": [version("2026-10-01", "2026-10-01", "2027-03-31", f"https://example.invalid/a.zip?date=1&{ODPT_TOKEN_PARAM}=")]},
        {"label": "Json", "name_ja": "別の形", "format_type": "JSON", "license_type": "CC BY 4.0", "explain_ja": "", "dataresource": [version("2026-10-01", None, None, "x")]},
        {"label": "Next", "name_ja": "これから", "format_type": "GTFS/GTFS-JP", "license_type": "CC BY 4.0", "explain_ja": "", "dataresource": [version("2027-02-15", None, None, "x")]}]}]
    found = sources.odpt_feeds(listed, date(2027, 1, 13), date(2026, 12, 27))
    checks.equal([(item.key, item.url, item.needs_token) for item in found], [("odpt__A__All", "https://example.invalid/a.zip?date=1", True), ("odpt__A__Next", "", False)],
                 "ODPT：GTFS だけを取り、URL から鍵の欄を外す。まだ始まっていないものも、URL を空にして残す")
    checks.equal(sources.feed_key("repo", "a市", "b/c"), "repo__a___b_c", "ファイルの名前に使えない文字を替える")


def check_fetch(checks: Checks) -> None:
    secret = "SECRET-TOKEN-123"
    response = requests.Response()
    response.status_code = 403
    http = requests.HTTPError(f"403 for url: https://example.invalid/?{ODPT_TOKEN_PARAM}={secret}", response=response)
    checks.equal(fetch.reason(http), "HTTP 403", "失敗の理由に URL を出さない（HTTP の誤り）")
    checks.equal(fetch.reason(requests.ConnectionError(f"?{secret}")), "ConnectionError", "失敗の理由に URL を出さない（つながらない）")
    checks.add(fetch.TOKEN_LINE.match(f"export {ODPT_TOKEN_NAME}='abc' # 控え") is not None, ".env の書き方のゆれを読む")
    with fetch.opened_session() as session:
        adapters = [isinstance(session.get_adapter(url), fetch.OldCiphers) for url in (f"{fetch.OLD_CIPHER_SITES[0]}ckan/x.zip", "https://example.invalid/x.zip")]
        context = session.get_adapter(fetch.OLD_CIPHER_SITES[0]).poolmanager.connection_pool_kw["ssl_context"]
    checks.equal((adapters, context.verify_mode, context.check_hostname), ([True, False], ssl.CERT_REQUIRED, True), "古い暗号でつなぐのは決めたサイトだけで、証明書はふつうに確かめる")
    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder)
        original = fetch.download

        def refuse(url: str, params: dict[str, str] | None = None) -> bytes:
            raise requests.HTTPError(f"{url} {params}", response=response)

        def html(url: str, params: dict[str, str] | None = None) -> bytes:
            return b"<html>not found</html>"

        (root / "feeds").mkdir()
        try:
            fetch.download = refuse
            failed = fetch.take(feed(needs_token=True), root, secret)
            fetch.download = html
            broken = fetch.take(feed(), root, None)
        finally:
            fetch.download = original
        checks.add(failed.status == "取れない: HTTP 403" and secret not in str(failed), "取れなかった記録に鍵が入らない")
        checks.add(broken.status == "取れない: zip ではない" and not list((root / "feeds").iterdir()), "zip でないものは置かない")
        path = root / "feeds" / "repo__a__b.zip"
        path.write_bytes(b"x")
        fetch.write_manifest(root, [fetch.record(feed(version="1"), path)])
        asked: list[str] = []
        try:
            fetch.download = lambda url, params=None: asked.append(url) or archive_bytes(loop_feed())  # type: ignore[func-returns-value]
            with redirect_stdout(io.StringIO()):
                fetch.take_all([feed(version="1")], root)
                kept = len(asked)
                fetch.take_all([feed(version="2")], root)
        finally:
            fetch.download = original
        checks.equal((kept, len(asked)), (0, 1), "もうある版は取り直さず、選んだ版が変われば取り直す")
        row = {**{name: "" for name in ("note", "license", "source")}, "key": "x"}
        with redirect_stdout(io.StringIO()):
            failed_count = fetch.report(root, [{**row, "status": fetch.OK}, {**row, "status": f"{fetch.NOT_TAKEN}: HTTP 500"}, {**row, "status": "許諾が一覧に無い"}])
        checks.equal(failed_count, 1, "取れなかったフィードだけを、失敗と数える")


# --- 3. GTFS の作り例 ---------------------------------------------------------------------------------------


def table(header: str, rows: Sequence[Sequence[object]]) -> str:
    return "\n".join([header, *(",".join(str(value) for value in row) for row in rows)]) + "\n"


def archive_bytes(content: Tables, folder: str = "") -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for name, text in content.items():
            archive.writestr(f"{folder}{name}", text.encode("utf-8-sig"))
    return buffer.getvalue()


def minutes(start: int, step: int) -> str:
    total = start + step
    return f"{total // 60}:{total % 60:02d}:00"


def trip_calls(trip: str, stops: Sequence[str], start: int = 480, gap: int = 3, pickup: Mapping[str, str] | None = None) -> list[tuple[object, ...]]:
    """便 1 つの停車。1 停留所 3 分。"""
    return [(trip, minutes(start, k * gap), minutes(start, k * gap), stop, k + 1, (pickup or {}).get(stop, "0")) for k, stop in enumerate(stops)]


def make_feed(
    routes: Sequence[tuple[str, str, str]], trips: Sequence[tuple[str, str, Sequence[str]]], stops: Mapping[str, tuple[float, float]] | None = None,
    pickup: Mapping[str, Mapping[str, str]] | None = None, frequencies: Sequence[tuple[object, ...]] = (), weekly: Sequence[Sequence[object]] | None = None,
    extra: Tables | None = None,
) -> dict[str, str]:
    """GTFS の表。`routes`＝（ID, 名前, 種別）、`trips`＝（便, 路線 ID, 止まる停留所）。停留所は 1km おきに並べる（`stops` で変えられる）。"""
    used = list(dict.fromkeys(stop for _, _, called in trips for stop in called))
    place = stops or {stop: (35.0 + 0.009 * k, 135.0) for k, stop in enumerate(used)}
    calls = [row for k, (trip, _, called) in enumerate(trips) for row in trip_calls(trip, called, 480 + k * 10, pickup=(pickup or {}).get(trip))]
    content = {
        "agency.txt": table("agency_id,agency_name", [("1", "甲バス株式会社")]),
        "routes.txt": table("route_id,agency_id,route_short_name,route_long_name,route_type", [(route, "1", "", name, kind) for route, name, kind in routes]),
        "trips.txt": table("route_id,service_id,trip_id", [(route, "all", trip) for trip, route, _ in trips]),
        "stops.txt": table("stop_id,stop_name,stop_lat,stop_lon", [(stop, stop, lat, lon) for stop, (lat, lon) in place.items()]),
        "stop_times.txt": table("trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type", calls),
        "calendar.txt": table("service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date",
                              weekly or [("all", 1, 1, 1, 1, 1, 1, 0, "20261001", "20270331")]),
    }
    if frequencies:
        content["frequencies.txt"] = table("trip_id,start_time,end_time,headway_secs", frequencies)
    return {**content, **(extra or {})}


def loop_feed() -> dict[str, str]:
    """右回り 2 便・左回り 3 便の循環線。途中の停留所は、上りも下りも同じ停留所 ID。"""
    right, left = ("駅", "a", "b", "c", "駅"), ("駅", "c", "b", "a", "駅")
    return make_feed([("r", "市内循環 右回り", "3"), ("l", "市内循環 左回り", "3")],
                     [("r1", "r", right), ("r2", "r", right), ("l1", "l", left), ("l2", "l", left), ("l3", "l", left)])


def counted(content: Tables, window: tuple[date, date] = WINDOW, name: str = "feed") -> counts.FeedCounts:
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / f"{name}.zip"
        path.write_bytes(archive_bytes(content))
        return counts.count_feed(path, window)


def weekday_at(rows: pd.DataFrame, stop: str, line: str | None = None) -> float:
    found = rows[(rows["stop_id"] == stop) & ((rows["line"] == line) if line else True) & ~rows["booked"]]
    return float(found["weekday"].sum()) if len(found) else math.nan


# --- 3. 読み方と、数える日 ------------------------------------------------------------------------------------


def calendar(weekly: Sequence[Sequence[object]], exceptions: Sequence[tuple[str, str, str]] = ()) -> gtfs.Calendar:
    columns = ["service_id", *gtfs.WEEKDAY_COLUMNS, "start_date", "end_date"]
    return gtfs.Calendar(pd.DataFrame([[str(value) for value in row] for row in weekly], columns=columns),
                         pd.DataFrame(exceptions, columns=["service_id", "date", "exception_type"]))


def check_tables(checks: Checks) -> None:
    with zipfile.ZipFile(io.BytesIO(archive_bytes({"stops.csv": "stop_id , stop_name\n 1,駅\n"}, "gtfs/"))) as archive:
        read = gtfs.read_table(archive, "stops.txt", ["stop_id", "stop_name", "stop_lat"])
        checks.equal(None if read is None else read.values.tolist(), [["1", "駅", ""]], "フォルダの中・.csv・見出しの空白・無い列を読む")
        checks.equal(gtfs.read_table(archive, "trips.txt", ["trip_id"]), None, "無い表は None")
    with zipfile.ZipFile(io.BytesIO(archive_bytes({"stops.txt": "stop_id\tstop_name\n1\t駅,北口\n"}))) as archive:
        tabbed = gtfs.read_table(archive, "stops.txt", ["stop_id", "stop_name"])
        checks.equal(None if tabbed is None else tabbed.values.tolist(), [["1", "駅,北口"]], "タブで区切った表も読む")
    uneven = {"stops.txt": "stop_id,stop_name\n1,駅,\n2,町,\n", "trips.txt": "trip_id,route_id\n1,a\n2,a,b\n"}
    with zipfile.ZipFile(io.BytesIO(archive_bytes(uneven))) as archive:
        trailing = gtfs.read_table(archive, "stops.txt", ["stop_id", "stop_name"])
        checks.equal(None if trailing is None else trailing.values.tolist(), [["1", "駅"], ["2", "町"]], "どの行も終わりに余分なカンマがある表を、列をずらさずに読む")
        checks.add("trips.txt" in raises(lambda: gtfs.read_table(archive, "trips.txt", ["trip_id"]), gtfs.FeedError), "行によって列の数が違う表は、そのフィードだけを使わない")
    checks.equal(gtfs.decode("駅前".encode("cp932"), "x"), "駅前", "Shift_JIS も読む")
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "a.zip"
        path.write_bytes(archive_bytes({"stops.txt": "stop_id\n1\n"}))
        checks.add("stop_times.txt" in raises(lambda: gtfs.open_archive(path), gtfs.FeedError), "要る表が無ければ理由を言って止まる")
        checks.equal(raises(lambda: gtfs.open_archive(path, gtfs.STOPS_ONLY).close(), gtfs.FeedError), "", "予約制の交通は、乗り場の表だけでよい")
    checks.equal((gtfs.parse_day("20270230"), gtfs.parse_day("2027-01"), gtfs.parse_day("20270113")), (None, None, date(2027, 1, 13)), "日付の形と、無い日")


def check_calendar(checks: Checks) -> None:
    book = calendar([("w", 1, 1, 1, 1, 1, 0, 0, "20260401", "20270331")], [("w", "20270118", gtfs.REMOVED), ("x", "20270118", gtfs.ADDED), ("w", "20270501", gtfs.REMOVED)])
    checks.equal(book.active(MONDAY), frozenset({"x"}), "その日だけ走る・その日は走らない")
    checks.equal(book.active(MONDAY + timedelta(1)), frozenset({"w"}), "曜日の表どおりに走る")
    checks.equal(book.active(date(2027, 4, 1)), frozenset(), "期間の終わりを過ぎたら走らない")
    checks.equal(book.span(), (date(2026, 4, 1), date(2027, 3, 31)), "有効期間に、「走らない日」は数えない")
    checks.equal(calendar([]).span(), None, "暦が空なら None")
    ended = [("w", 1, 1, 1, 1, 1, 0, 0, "20260401", "20260930")]
    checks.equal(calendar(ended, [("h", "20261123", gtfs.ADDED)]).span(), (date(2026, 4, 1), date(2026, 9, 30)), "曜日の表が終わったあとの、祝日だけの便は、有効期間に数えない")
    checks.equal(calendar([], [("h", "20261123", gtfs.ADDED), ("h", "20270111", gtfs.ADDED), ("h", "20270401", gtfs.REMOVED)]).span(), (date(2026, 11, 23), date(2027, 1, 11)), "曜日の表が無ければ、「その日だけ走る」日のはじめと終わり")


def check_days(checks: Checks) -> None:
    every = [("s", 1, 1, 1, 1, 1, 1, 1, "20261001", "20270331")]
    holiday = calendar([*every, ("x", 1, 1, 1, 1, 1, 0, 0, "20270125", "20270129")], [("s", "20270118", gtfs.REMOVED)])
    picked = days.pick_days(holiday, {"s": 10.0, "x": 5.0}, WINDOW)
    checks.equal((picked.weekdays[0], picked.basis), (date(2027, 2, 1), "window"), "いちばん多く繰り返す形の週を選ぶ。便の少ない週も、臨時の便のある週も選ばない")
    ending = calendar([("s", 1, 1, 1, 1, 1, 0, 0, "20261001", "20270129"), ("h", 0, 0, 0, 0, 0, 0, 0, "20261001", "20270331")], [("h", "20270211", gtfs.ADDED)])
    checks.equal(days.pick_days(ending, {"s": 10.0, "h": 60.0}, WINDOW).weekdays[0], date(2027, 1, 18), "便のある週と無い週が同じ数なら、便のある週を選ぶ")
    revised = calendar([("a", 1, 1, 1, 1, 1, 0, 0, "20261001", "20270129"), ("b", 1, 1, 1, 1, 1, 0, 0, "20270201", "20270331")], [("b", "20270211", gtfs.REMOVED)])
    checks.equal(days.pick_days(revised, {"a": 10.0, "b": 15.0}, WINDOW).weekdays[0], date(2027, 2, 1), "同じ回数なら、早い週でなく、便の多い形の週を選ぶ")
    sundays = calendar([("s", 1, 1, 1, 1, 1, 0, 0, "20261001", "20270331")], [("event", "20270124", gtfs.ADDED)])
    checks.equal(days.pick_days(sundays, {"s": 10.0, "event": 3.0}, WINDOW).sunday != date(2027, 1, 24), True, "1 日だけの臨時便のある日曜は選ばない")
    past = days.pick_days(calendar([("s", 1, 1, 1, 1, 1, 1, 1, "20260401", "20261231")]), {"s": 1.0}, WINDOW)
    checks.add(past.basis == "past" and past.weekdays[-1] <= date(2026, 12, 31) and past.weekdays[0] >= date(2026, 11, 2), "期間より前に終わるなら、終わりに近い 8 週から")
    future = days.pick_days(calendar([("s", 1, 1, 1, 1, 1, 1, 1, "20270401", "20280331")]), {"s": 1.0}, WINDOW)
    checks.add(future.basis == "future" and future.weekdays[0] >= date(2027, 4, 1), "期間より後に始まるなら、はじめに近い 8 週から")
    short = days.pick_days(calendar([("s", 0, 0, 1, 1, 0, 0, 0, "20270120", "20270121")]), {"s": 1.0}, WINDOW)
    checks.equal(([day.isoweekday() for day in short.weekdays], short.saturday), ([3, 3, 3, 4, 3], None), "月〜金がそろわなければ曜日ごとに。無い土曜は None")
    checks.add("平日" in raises(lambda: days.pick_days(calendar([("s", 0, 0, 0, 0, 0, 1, 1, "20270116", "20270117")]), {"s": 1.0}, WINDOW), gtfs.FeedError), "平日が 1 日も無ければ数えない")


# --- 4. 本数 ------------------------------------------------------------------------------------------------


def check_one_way(checks: Checks) -> None:
    both = make_feed([("1", "本線", "3")], [("u1", "1", "ABCD"), ("u2", "1", "ABCD"), ("d1", "1", "DCBA"), ("d2", "1", "DCBA"), ("d3", "1", "DCBA")])
    rows = counted(both).rows
    checks.equal([weekday_at(rows, stop) for stop in "ABCD"], [2.0, 3.0, 3.0, 3.0], "上りと下りが同じ停留所 ID なら、多いほうの向きだけ数える。終点からは数えない")
    checks.equal((float(rows["saturday"].max()), float(rows["sunday"].max()), int(rows["days"].max())), (3.0, 0.0, 5), "土曜・日曜の本数と、走る平日の数")
    branch = make_feed([("1", "本線", "3")], [("x1", "1", "ABCX"), ("x2", "1", "ABCX"), ("y1", "1", "ABCY")])
    checks.equal(weekday_at(counted(branch).rows, "C"), 3.0, "枝分かれで次の停留所が違うだけなら、同じ向きに足す")
    loop = counted(loop_feed()).rows
    checks.equal(loop["line"].unique().tolist(), ["市内循環 右回り／市内循環 左回り"], "右回りと左回りの名前の路線を 1 つにまとめる")
    checks.equal([weekday_at(loop, stop) for stop in ("a", "b", "駅")], [3.0, 3.0, 5.0], "右回りと左回りは足さない。起点から乗れる便は両方")
    swapped = make_feed([("1", "本線", "3")], [("x1", "1", "ASBCD"), ("y1", "1", "BSACD"), ("y2", "1", "BSACD")])
    checks.equal(weekday_at(counted(swapped).rows, "S"), 3.0, "隣の停留所が入れ替わっていても、その先がほとんど同じなら同じ向き")
    no_board = make_feed([("1", "本線", "3")], [("u1", "1", "ABC")], pickup={"u1": {"B": "1"}})
    checks.add(math.isnan(weekday_at(counted(no_board).rows, "B")), "降車専用の停留所は数えない")


def many(line: str, called: str, count: int) -> list[tuple[str, str, str]]:
    """同じ止まり方の便を `count` 本。"""
    return [(f"{called}{k}", line, called) for k in range(count)]


def check_direction(checks: Checks) -> None:
    estate = make_feed([("1", "団地線", "3")], [*many("1", "駅aPQRS", 3), *many("1", "SPQRa駅", 2)])
    checks.equal([weekday_at(counted(estate).rows, stop) for stop in "PQ"], [3.0, 3.0], "団地の中を一方通行で回る路線は、行きと帰りが同じ次の停留所へ出ても、足さない")
    twice = make_feed([("1", "団地線", "3")], many("1", "駅aSbcSd", 2))
    checks.equal(weekday_at(counted(twice).rows, "S"), 2.0, "同じ便が同じ停留所に 2 度止まっても、1 回と数える")
    there_and_back = make_feed([("1", "団地線", "3")], [*many("1", "駅abPba駅", 2), *many("1", "Pba駅", 3), *many("1", "駅abPZ", 4)])
    checks.equal(weekday_at(counted(there_and_back).rows, "P"), 6.0, "往復する便は、行きにも帰りにも入る。行きだけの便と帰りだけの便は足さない")
    split = make_feed([("1", "団地線", "3")], [*many("1", "駅aPb", 4), *many("1", "bPa駅", 3), *many("1", "cbPa", 3)])
    checks.equal(weekday_at(counted(split).rows, "P"), 6.0, "いちばん多い止まり方の向きより、逆向きの合計のほうが多ければ、そちらを数える")
    branches = make_feed([("1", "団地線", "3")], [*many("1", "Pxy", 5), *many("1", "abPc", 3), *many("1", "cPba", 2)])
    checks.equal(weekday_at(counted(branches).rows, "P"), 8.0, "同じ向きの集まりには、どの便とも逆向きでないものだけを足す")


def check_trips(checks: Checks) -> None:
    often = make_feed([("1", "本線", "3")], [("t", "1", "ABC")], frequencies=[("t", "6:00:00", "8:00:00", 600), ("t", "8:00:00", "9:00:00", 1800), ("t", "9:00:00", "9:25:00", 600)])
    checks.equal(weekday_at(counted(often).rows, "A"), 17.0, "「10 分おき」の書き方を、回数に直す（割り切れなければ切り上げ）")
    shapes = make_feed([("1", "本線", "3")], [("t1", "1", "ABC"), ("t2", "1", "ABC")], frequencies=[("t1", "6:00:00", "8:00:00", 600), ("t2", "8:00:00", "9:00:00", 600)])
    shapes["stop_times.txt"] = table("trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type", [row for trip in ("t1", "t2") for row in trip_calls(trip, "ABC")])
    checks.equal(weekday_at(counted(shapes).rows, "A"), 18.0, "「10 分おき」の便の時刻はひな形なので、同じ時刻でも「同じ便が 2 度」とはみない")
    weekly = [("all", 1, 0, 1, 0, 0, 0, 0, "20261001", "20270331")]
    some = counted(make_feed([("1", "本線", "3")], [("t", "1", "ABC")], weekly=weekly)).rows
    checks.equal((weekday_at(some, "A"), int(some["days"].max())), (0.4, 2), "週に 2 日だけの便は、5 日の平均にする")
    never = counted(make_feed([("1", "本線", "3")], [("t", "1", "ABC")], weekly=[("all", 0, 0, 0, 0, 0, 1, 0, "20270401", "20270430"), ("x", 1, 1, 1, 1, 1, 1, 1, "20261001", "20270331")])).rows
    checks.equal((len(never) > 0, float(never["weekday"].max())), (True, 0.0), "1 便も走らないフィードは、0 本として残す")
    first = counted(make_feed([("1", "本線", "3")], [("t1", "1", "ABC"), ("t2", "1", "ABC")])).rows.set_index("stop_id")
    checks.equal((first.loc["B", "first"], first.loc["B", "last"]), ("08:03:00", "08:13:00"), "始発と終発")
    parents = {"routes_jp.txt": table("route_id,jp_parent_route_id", [("1", "七城線"), ("2", "七城線")])}
    merged = counted(make_feed([("1", "七城線A", "3"), ("2", "七城線B", "3")], [("t1", "1", "ABC"), ("t2", "2", "ABD")], extra=parents)).rows
    checks.equal((merged["line"].unique().tolist(), weekday_at(merged, "A")), (["七城線"], 2.0), "親路線の番号でまとめる")
    toward = {"routes_jp.txt": table("route_id,jp_parent_route_id", [("1", "十日町方面"), ("2", "十日町方面")])}
    apart = counted({**make_feed([("1", "小千谷線", "3"), ("2", "免許センター線", "3")], [("t1", "1", "ABC"), ("t2", "2", "AXY")]), **toward}).rows
    checks.equal(sorted(apart["line"].unique()), ["免許センター線", "小千谷線"], "親路線の欄に行き先の向き（方面）が書いてあれば、まとめない")
    shown = [counts.line_id_of("repo__sankobus__sankobus", "118", name) for name in ("R1：産交→右回→産交", "L1：産交→左回→産交", "R2：産交→右回→産交")]
    checks.equal((shown, counts.line_id_of("repo__other", "118", "R1：産交")), (["親:118・1", "親:118・1", "親:118・2"], "親:118"), "別々の路線をまとめた親路線は、路線名の番号で分ける（そのフィードだけ）")
    heads = {"site__ichinomiya": ("170 i-バス 木曽川・北方コース市民病院行", "170 i-バス 木曽川・北方コース"), "site__toyokawa": ("御津線：国府駅方面：駅～支所", "御津線"), "site__kikugawa": ("倉沢・富田3-1", "倉沢・富田"),
             "site__sano": ("田沼葛生線[4041]", "田沼葛生線"), "site__natori": ("愛島１０ 愛島線", "愛島線"), "site__other": ("御津線：国府駅方面：駅～支所", "御津線：国府駅方面：駅～支所")}
    checks.equal({feed: counts.line_part(feed, name) for feed, (name, _) in heads.items()}, {feed: head for feed, (_, head) in heads.items()}, "向きや区間ごとに分けて書いた路線名は、1 つの路線を表す所だけにする（そのフィードだけ）")
    checks.equal(counts.line_part("site__kikugawa", "3号"), "3号", "形の合わない路線名は、そのまま")
    pieces = [("1", "御津線：国府駅方面：港～支所", "3"), ("2", "御津線：港方面：国府駅～支所", "3")]
    joined = [counted(make_feed(pieces, [("t1", "1", "AB"), ("t2", "2", "XY")]), name=name).rows["line"].unique().tolist() for name in ("site__toyokawa", "site__other")]
    checks.equal(joined, [["御津線"], [name for _, name, _ in pieces]], "停留所の重ならない区間も、1 つの路線を表す所が同じなら 1 路線")
    city = {"routes_jp.txt": table("route_id,jp_parent_route_id", [(route, "合志市コミュニティ") for route in "123"])}
    routes = [("1", "北ルート　辻久保→光の森駅", "3"), ("2", "北ルート　光の森駅→辻久保", "3"), ("3", "南ルート　御代志→光の森駅", "3")]
    split = counted(make_feed(routes, [("t1", "1", "ABC"), ("t2", "2", "CBA"), ("t3", "3", "AXY")], extra=city), name="repo__kumamotodentetsu__kumamotodentetsu-bus").rows
    checks.equal(sorted(split["line"].unique()), ["合志市コミュニティ・北ルート", "合志市コミュニティ・南ルート"], "親路線に書いてある 2 つのルートを、別の路線と数える")


def check_doubles(checks: Checks) -> None:
    called = {"t1": "ABCDEFGHIJ", "t2": "ABCDEFGHIX", "t3": "ABCDEPQRST"}
    content = make_feed([("1", "本線", "3")], [(trip, "1", stops) for trip, stops in called.items()], weekly=[("all", 1, 1, 1, 1, 1, 1, 0, "20261001", "20270331"), ("work", 1, 1, 1, 1, 1, 0, 0, "20261001", "20270331")])
    content["trips.txt"] = table("route_id,service_id,trip_id", [("1", "work", "t1"), ("1", "all", "t2"), ("1", "work", "t3")])
    content["stop_times.txt"] = table("trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type", [row for trip, stops in called.items() for row in trip_calls(trip, stops)])
    rows = counted(content).rows.set_index("stop_id")
    checks.equal((float(rows.loc["A", "weekday"]), float(rows.loc["P", "weekday"])), (2.0, 1.0), "停留所の 9 割以上を同じ時刻に出る便は 1 本と数える。途中で分かれる便は、同じ時刻でも別の 1 本")
    checks.equal(float(rows.loc["A", "saturday"]), 1.0, "もう片方の走らない日は、その便を数える")

    def pair(one: str, other: str) -> pd.DataFrame:
        """同じ時刻に始発を出る 2 つの便の、停留所ごとの本数。"""
        feed = make_feed([("1", "本線", "3")], [("t1", "1", one), ("t2", "1", other)])
        feed["stop_times.txt"] = table("trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type", [*trip_calls("t1", one), *trip_calls("t2", other)])
        return counted(feed).rows.set_index("stop_id")["weekday"]

    checks.equal((pair("ABCDEFGHIJK", "ABCDEFGHIYZ")["A"], pair("ABCDEFGHIJK", "ABCDEFGHXYZ")["A"]), (1.0, 2.0), "同じ時刻に出る停留所が、ちょうど 9 割なら同じ便。8 割なら別の便")
    checks.equal(pair("ABCDEFGHIJK", "ABCDEFGHIJKL")["K"], 1.0, "同じ便が 2 度載っていれば、停留所の多いほうを残す（先の停留所の本数が消えない）")


def check_stop_names(checks: Checks) -> None:
    content = make_feed([("1", "里の線", "3"), ("2", "町の線", "3")], [("u", "1", ("a1", "b1", "c1", "d1")), ("d", "2", ("d2", "c2", "b2", "a2"))])
    content["stops.txt"] = table("stop_id,stop_name,stop_lat,stop_lon,parent_station", [(f"{name}{side}", f"{name}前", 35.0 + 0.009 * k, 135.0, f"親{name}{side}") for k, name in enumerate("abcd") for side in "12"])
    checks.equal(counted(content).rows["line"].unique().tolist(), ["町の線／里の線"], "上りと下りの乗り場に別々の親が付いていても、名前が同じなら同じ停留所")
    unnamed = make_feed([("1", "", "3"), ("2", "", "3")], [("t1", "1", "ABC"), ("t2", "1", "CBA"), ("t3", "2", "AXY")])
    unnamed["trips.txt"] = table("route_id,service_id,trip_id,trip_headsign", [("1", "all", "t1", "山荘"), ("1", "all", "t2", "駅前"), ("2", "all", "t3", "役場")])
    checks.equal(sorted(counted(unnamed).rows["line"].unique()), ["山荘／駅前", "役場"], "名前の欄が空の路線は、便の行き先を並べて名前にする")
    checks.equal([names.stop_key(name) for name in ("１番　草加市立病院", "10番 栄中学校前", "1番街", "６番通り")], ["草加市立病院", "栄中学校", "1番街", "6番通り"], "停留所の名前の頭の、止まる順の番号は取る（後ろに空白のあるものだけ）")


def check_booked(checks: Checks) -> None:
    mixed = make_feed([("1", "里の線", "3")], [("t1", "1", "ABC"), ("t2", "1", "ABC"), ("t3", "1", "ABC")], pickup={"t2": dict.fromkeys("ABC", "2"), "t3": dict.fromkeys("ABC", "2")})
    rows = counted(mixed).rows
    checks.equal((weekday_at(rows, "A"), int(rows["booked"].sum())), (1.0, 2), "予約の要る便は定時の本数に入れず、半分を超えれば予約制の行を作る")
    times = rows[rows["stop_id"] == "A"].set_index("booked")[["first", "last"]]
    checks.equal((times.loc[False].tolist(), times.loc[True].tolist()), (["08:00:00", "08:00:00"], ["08:10:00", "08:20:00"]), "始発と終発は、予約の要る便と分ける")
    whole = counted(make_feed([("1", "柏線", "3")], [("t1", "1", "ABC")]), name="repo__tsugarucity__tsugarucity_localtransportation").rows
    checks.add(bool(whole["booked"].all()), "公式に予約制と書いてあるフィードは、全部を予約制とする")
    partly = counted(make_feed([("1", "船沢地区線", "3"), ("2", "堀越地区線", "3")], [("t1", "1", "ABC"), ("t2", "2", "XYZ")]), name="repo__hirosakicity__hokusei-noriai").rows
    checks.equal(partly.groupby("line")["booked"].all().to_dict(), {"堀越地区線": False, "船沢地区線": True}, "予約の要らない路線が分かっていれば、それだけ定時の路線とする")
    flexible = make_feed([("1", "チョイソコ", "3")], [("t", "1", "ABC")])
    flexible["stop_times.txt"] = table("trip_id,departure_time,stop_id,location_group_id,stop_sequence,pickup_type,pickup_booking_rule_id", [("t", "", "", "町", 1, "2", "r"), ("t", "", "", "町", 2, "1", "")])
    flexible["location_group_stops.txt"] = table("location_group_id,stop_id", [("町", stop) for stop in "ABC"])
    grouped = counted(flexible).rows
    checks.equal((sorted(grouped["stop_id"]), bool(grouped["booked"].all())), (["A", "B", "C"], True), "停留所の代わりに乗り場の集まりが書いてあれば、予約制の乗り場に広げる")
    unmarked = {**make_feed([("1", "里の線", "3")], [("t", "1", "ABC")]), "location_group_stops.txt": flexible["location_group_stops.txt"],
                "stop_times.txt": table("trip_id,departure_time,stop_id,location_group_id,stop_sequence,pickup_type", [("t", "", "", "町", 1, ""), ("t", "", "", "町", 2, "")])}
    checks.add(bool(counted(unmarked).rows["booked"].all()), "乗り場の集まりで書いてある便は、予約の印が無くても予約制とみる")
    named = counted(make_feed([("1", "デマンド交通", "3")], [("t1", "1", "ABC")])).rows
    checks.add(bool(named["booked"].all()), "名前で予約制と分かる路線")


def check_long_haul(checks: Checks) -> None:
    far = {"A": (35.0, 135.0), "B": (35.01, 135.0), "C": (35.3, 135.0), "D": (35.31, 135.0)}
    checks.add(bool(counted(make_feed([("1", "都市間線", "3")], [("t", "1", "ABCD")], far)).rows["long_haul"].all()), "長い区間が道のりの半分以上なら、高速バスのような路線")
    local = {**{stop: (35.0 + 0.02 * k, 135.0) for k, stop in enumerate("ABCDEFGHIJ")}, "Z": (35.33, 135.0)}
    checks.add(not counted(make_feed([("1", "空港線", "3")], [("t", "1", "ABCDEFGHIJZ")], local)).rows["long_haul"].any(), "長い区間があっても、ほかで細かく止まる路線は残す")
    checks.add(bool(counted(make_feed([("1", "高速バス本線", "3")], [("t", "1", "ABC")])).rows["long_haul"].all()), "名前で分かる高速バス")
    for line in ("高速4号線経由", "駅前〜高速船ターミナル線"):
        checks.add(not counted(make_feed([("1", line, "3")], [("t", "1", "ABC")])).rows["long_haul"].any(), f"高速バスではない市内の路線は残す: {line}")
    stray = np.array([[0, 0], [0, 500], [0, 30_000], [0, 1000], [0, 1500]], dtype=float)
    checks.add(float(counts.legs_m(stray).max()) <= 1000, "1 つだけ遠くへ飛ぶ停留所は、座標の誤りとみる")


def check_variants(checks: Checks) -> None:
    ten = [f"s{k}" for k in range(10)]
    checks.equal(links.same_stops({"b": frozenset(ten), "a": frozenset(ten[:9]), "c": frozenset(ten[:8])}), {"a": "a", "b": "a", "c": "c"},
                 "停留所が 9 割そろえば同じ路線。8 割なら別。代表は名前の順でいちばん前")
    chain = {"a": frozenset(ten), "b": frozenset([*ten[1:], "x"]), "c": frozenset([*ten[2:], "x", "y"])}
    checks.equal(links.same_stops(chain), dict.fromkeys("abc", "a"), "9 割そろう組がつながれば、全部で 1 つの路線（どの組も、別の路線のまま残らない）")
    ways = {"30宮田発駅(東経由)": frozenset(ten), "31駅発宮田(西経由)": frozenset([*ten[:7], "x", "y", "z"]), "32駅発市場": frozenset([*ten[:7], "p", "q", "r"])}
    checks.equal(links.same_stops(ways), {"30宮田発駅(東経由)": "30宮田発駅(東経由)", "31駅発宮田(西経由)": "30宮田発駅(東経由)", "32駅発市場": "32駅発市場"}, "両端が逆の名前は、行きと帰り。停留所の 7 割が入れば同じ路線")
    checks.equal(links.common_share(frozenset(), frozenset()), 0.0, "停留所が無ければ重ならない")
    thirty = frozenset([*ten, *(f"t{k}" for k in range(20))])
    checks.equal([links.is_variant("本線(急行)", frozenset([*ten[:hits], *(f"z{k}" for k in range(10 - hits))]), "本線", thirty) for hits in (7, 6)], [True, False],
                 "区間だけが違う短い路線は、短いほうの停留所の 7 割で見る（長いほうの 7 割ではない）")
    checks.equal(names.line_base("4やまびこ公園線<冬季>"), "4やまびこ公園線", "山かっこの中の時期も、同じ路線の書き方の違いとみる")
    lines = {"山本線(春日野-広島駅)": frozenset(ten), "山本線(春日野-祇園)": frozenset([*ten[:7], "x", "y", "z"]), "山本線(八丁堀)": frozenset(ten[:7]), "山本線(可部-三段峡)": frozenset([*ten[:6], "p", "q", "r"])}
    checks.equal(links.same_stops(lines), {name: "山本線(春日野-広島駅)" if name in list(lines)[:2] else name for name in lines},
                 "区間の書き方だけが違う名前で、短いほうの停留所の 7 割が入れば同じ路線。6 割台や、ほかのかっこ書きなら別")
    content = make_feed([("1", "本線", "3"), ("2", "本線（予約）", "3"), ("3", "1・2系統", "3")], [("t1", "1", "ABC"), ("t2", "2", "ABC"), ("t3", "3", "ABC")])
    checks.equal(sorted(counted(content).rows["line"].unique()), ["1・2系統／本線", "本線（予約）"], "予約制の路線は、ほかとまとめない。まとめた名前の路線も、時刻表では 1 つの路線")
    swapped = [counted(make_feed(routes, [("t1", "1", "ABC"), ("t2", "2", "ABC")])).rows["line"].unique().tolist() for routes in ([("1", "右回り", "3"), ("2", "左回り", "3")], [("1", "左回り", "3"), ("2", "右回り", "3")])]
    checks.equal(swapped[0], swapped[1], "1 つにまとめた路線の名前は、フィードの中の並びによらない")
    airport = counted(make_feed([("1", "本線", "3"), ("2", "空港リムジン", "3")], [("t1", "1", "ABC"), ("t2", "2", "ABC")])).rows
    checks.equal(airport.groupby("line")["long_haul"].all().to_dict(), {"本線": False, "空港リムジン": True}, "名前で分かる高速バスは、停留所が同じでもほかの路線とまとめない")


# --- 5. 同じバス ----------------------------------------------------------------------------------------------


def national(rows: Sequence[tuple[str, str, Sequence[str], Sequence[tuple[float, float]]]]) -> pd.DataFrame:
    """国の停留所。（会社, 路線名, 停留所の名前, 場所 m）"""
    return pd.DataFrame([
        {"x": x, "y": y, "name": name, "operator": operator, "lines": (line,), "kinds": ("1",)}
        for operator, line, stop_names, spots in rows for name, (x, y) in zip(stop_names, spots, strict=True)
    ])


def timetable(rows: Sequence[tuple[str, str, Sequence[str], Sequence[tuple[float, float]]]], **values: object) -> pd.DataFrame:
    """時刻表の停留所 × 路線。（事業者, 路線名, 停留所の名前, 場所 m）"""
    base = {"route_type": "3", "booked": False, "long_haul": False, "weekday": 5.0, "saturday": 0.0, "sunday": 0.0, "days": 5, "first": "08:00:00", "last": "18:00:00", "times": ""}
    return pd.DataFrame([
        {**base, "feed": f"f_{operator}", "stop_id": f"{line}_{name}", "stop_name": name, "x": x, "y": y, "agency": operator, "operator": names.company_key(operator),
         "line_id": names.squash(line), "line": line, "lat": 35.0, "lon": 135.0, **values}
        for operator, line, stop_names, spots in rows for name, (x, y) in zip(stop_names, spots, strict=True)
    ])


def spots(count: int, x: float = 0.0, y: float = 0.0) -> list[tuple[float, float]]:
    return [(x + 1000.0 * k, y) for k in range(count)]


def overlap_of(stops: pd.DataFrame, rows: pd.DataFrame, by_hand: Sequence[links.Link] = ()) -> links.Overlap:
    calls, others = links.call_table(national_data.national_rows(stops)), links.timetable_calls(rows)
    pairs = links.shared_stops(calls, others)
    return links.find_overlap(calls, others, pairs, links.named_lines(calls, others, pairs, links.linked_by_hand(by_hand)), by_hand)


def check_links(checks: Checks) -> None:
    ten = [f"停{k}" for k in range(10)]
    near = [(x + 200.0, y) for x, y in spots(10)]
    checks.equal(overlap_of(national([("丸亀市", "綾歌線", ten[:6] + ["別1", "別2"], spots(8))]), timetable([("琴参バス", "10 綾歌線", ten, near)])).lines,
                 frozenset({("丸亀市", "綾歌線")}), "似た名前の路線が、停留所の半分以上に止まれば同じ路線")
    checks.equal(overlap_of(national([("丸亀市", "綾歌線", ten[:4] + ["別1", "別2", "別3", "別4", "別5"], spots(9))]), timetable([("琴参バス", "10 綾歌線", ten, near)])).lines,
                 frozenset(), "半分に届かなければ別の路線")
    checks.equal(overlap_of(national([("丸亀市", "東コース", ten[:8] + ["別1"], spots(9))]), timetable([("琴参バス", "10 綾歌線", ten, near)])).lines,
                 frozenset({("丸亀市", "東コース")}), "市町村と会社：名前が違っても、停留所の 7 割以上が同じなら同じ路線")
    checks.equal(overlap_of(national([("丸亀市", "東コース", ten[:4], spots(4))]), timetable([("琴参バス", "10 綾歌線", ten, near)])).lines, frozenset(),
                 "長い路線の一部を走るだけの、名前の違う路線は別")
    checks.equal(overlap_of(national([("乙交通", "東コース", ten, spots(10)), ("乙交通", "西の線", ["w1", "w2"] * 8, spots(16, y=9e5))]), timetable([("琴参バス", "10 綾歌線", ten, near)])).lines,
                 frozenset(), "会社どうしで名前が違えば、同じ停留所でも別の路線（共同運行など）")
    checks.equal(overlap_of(national([("丸亀市", "綾歌線", ten, spots(10))]), timetable([("琴参バス", "10 綾歌線", ten, [(x + 400.0, y) for x, y in spots(10)])])).lines, frozenset(),
                 "300m より遠い停留所は同じとみない")
    checks.equal(overlap_of(national([("琴参バス", "綾歌線", ten, spots(10))]), timetable([("琴参バス", "10 綾歌線", ten, near)])).lines, frozenset(),
                 "名前で同じと分かる会社は、ここでは見ない")
    checks.equal(overlap_of(national([("丸亀市", "旧名の線", ten, spots(10))]), timetable([("丸亀市", "綾歌線", ten, near)])).lines, frozenset(),
                 "路線の名前が違っても、同じ会社どうしは、ここでは見ない（停留所の近さで決める）")
    joint, theirs = national([("乙交通", "綾歌線", ten[:5], spots(5)), ("乙交通", "西の線", ["w1", "w2"] * 8, spots(16, y=9e5))]), timetable([("琴参バス", "10 綾歌線", ten, near)])
    checks.equal(overlap_of(joint, theirs).lines, frozenset(), "会社どうしは、名前が似て停留所が重なっても別の路線（共同運行）")
    moved = [links.Link("乙交通", ("琴参バス",), links.MOVED, "移した")]
    checks.equal((overlap_of(joint, theirs, moved).lines, overlap_of(joint, theirs, moved).companies), (frozenset({("乙交通", "綾歌線")}), {}), "路線の一部を移したと分かっている会社は、似た名前の路線だけ同じとみる")


def check_same_companies(checks: Checks) -> None:
    ten, other = [f"停{k}" for k in range(10)], [f"外{k}" for k in range(9)]
    stops = national([("新名バス", "南線", ten, spots(10)), ("新名バス", "北線", other, spots(9, y=9e5))])
    rows = timetable([("旧名交通", "K1", ten, spots(10))])
    checks.equal(overlap_of(stops, rows).companies, {"新名バス": ("旧名交通",)}, "停留所 × 路線の半分以上が重なれば、会社ごと同じ")
    fewer = national([("新名バス", "南線", ten, spots(10)), ("新名バス", "北線", [*other, "外9", "外10"], spots(11, y=9e5))])
    checks.equal(overlap_of(fewer, rows).companies, {}, "半分に届かなければ、会社ごととはしない")
    checks.equal(overlap_of(national([("甲市", "南線", ten, spots(10))]), rows).companies, {}, "市町村は、会社ごとにはしない")
    apart = links.Link("新名バス", (), links.DIFFERENT, "")
    decided = overlap_of(stops, timetable([("旧名交通", "南線", ten, spots(10))]), [apart])
    checks.equal((decided.lines, decided.companies), (frozenset(), {}), "人が「別」と決めた会社は、名前が似ていても結ばない")
    by_hand = overlap_of(fewer, rows, [links.Link("新名バス", ("旧名交通",), links.SAME, "社名の変更")])
    checks.equal(by_hand.companies, {"新名バス": ("旧名交通",)}, "人が「同じ」と決めた会社")
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "links.csv"
        path.write_text("company,operators,verdict,basis\n甲,乙・丙,same,x\n", encoding="utf-8")
        checks.equal(links.read_links(path)[0].operators, ("乙", "丙"), "相手を「・」で並べて書ける")
        path.write_text("company,operators,verdict,basis\n甲,,same,x\n", encoding="utf-8")
        checks.add("甲" in raises(lambda: links.read_links(path), ValueError), "「同じ」なのに相手が無ければ止まる")
        path.write_text("company,operators,verdict,basis\n甲,乙,different,x\n", encoding="utf-8")
        checks.add("甲" in raises(lambda: links.read_links(path), ValueError), "「別」なのに相手があれば止まる")


def check_listed_twice(checks: Checks) -> None:
    five, near = [f"停{k}" for k in range(5)], [(x + 200.0, y) for x, y in spots(5)]
    town = timetable([("甲市", "東コース", five, spots(5))], feed="town", times="08:00 10:00 12:00")
    company = timetable([("乙バス", "K5", five, near)], feed="company", times="08:00 10:00 15:00 16:00")

    def keys(*parts: pd.DataFrame) -> list[str]:
        return sorted(match.timetable_points(pd.concat(parts, ignore_index=True))["key"].unique())

    checks.equal(keys(town, company), ["乙バス｜K5"], "市町村と会社の時刻表の両方に載っている同じバスは、会社の路線 1 つとみる（便の少ないほうの発車の半分以上が同じ）")
    checks.equal(keys(town, company.assign(times="08:00 11:00 15:00 16:00")), ["乙バス｜K5", "甲市｜東コース"], "同じ発車が半分に届かなければ、別のバス")
    checks.equal(keys(town, company.assign(feed="town")), ["乙バス｜K5", "甲市｜東コース"], "1 つのフィードの中では、事業者の分け方どおり")
    checks.equal(keys(town.assign(agency="丙バス", operator="丙バス"), company), ["丙バス｜東コース", "乙バス｜K5"], "会社どうしは、同じ時刻でも別の路線（共同運行）")
    checks.equal(keys(town[town["stop_name"].isin(five[:2])], company), ["乙バス｜K5", "甲市｜東コース"], "同じ停留所が 2 つだけなら、たまたま同じ時刻とみる")
    checks.equal(keys(town.assign(agency="乙バス", operator="乙バス"), company), ["乙バス｜東コース"], "1 つの会社が、2 つのフィードに違う名前で載せている路線も 1 つ")
    short = timetable([("甲市", "西コース", five[:3], spots(3))], feed="town", times="15:00 16:00")
    checks.equal(keys(town, short, company), ["乙バス｜K5"], "会社の路線 1 つが、市町村の時刻表で 2 つに分かれていても 1 つ")

    def beyond(count: int) -> tuple[pd.DataFrame, pd.DataFrame]:
        """4 つの停留所を分け合い、そのほかに `count` ずつ、もう片方に無い停留所がある 2 つの路線。"""
        own = timetable([("甲市", "東コース", [f"奥{k}" for k in range(count)], spots(count, y=-5e3))], feed="town", times="07:40 09:40 11:40")
        far = timetable([("乙バス", "K5", [f"先{k}" for k in range(count)], spots(count, y=5e3))], feed="company", times="08:20 10:20 15:20 16:20")
        return pd.concat([town, own]), pd.concat([company[company["stop_name"].isin(five[:4])], far])

    checks.equal((keys(*beyond(3)), keys(*beyond(20))), (["乙バス｜K5"], ["乙バス｜K5", "甲市｜東コース"]),
                 "どちらにも、もう片方に無い区間があっても、停留所の半分以上を分け合い、そこの発車がそろえば同じバス。分け合う停留所が少なければ別")
    both = pd.concat([town, company], ignore_index=True)
    timed = match.build_network(both, decided(national([("丁交通", "北線", five, spots(5, y=9e5))]), both), rail_bus([("代行バス", 7e5)])).timetable_keys
    checks.equal((timed.index.tolist(), set(timed)), (both.index.tolist(), {"乙バス｜K5"}), "時刻表の行ごとに、まとめた先の路線の鍵が付く")


def merged(rows: pd.DataFrame) -> dict[tuple[str, str], tuple[str, str]]:
    each = rows.explode("lines").rename(columns={"lines": "line"}).reset_index(drop=True)
    points = each.assign(owner=each["operator"].map(names.company_key), public=each["operator"].map(names.is_public))
    return dict(zip(zip(points["owner"], points["line"], strict=True), links.merged_lines(points), strict=True))


def check_merged(checks: Checks) -> None:
    ten = [f"停{k}" for k in range(10)]
    found = merged(national([("笛吹市", "長塚線", ten, spots(10)), ("乙交通", "富士見〜長塚", ten, spots(10)), ("乙交通", "長塚〜富士見", ten, spots(10)),
                             ("丙交通", "競合線", ten, spots(10)), ("乙交通", "1・2系統", ten, spots(10))]))
    checks.equal(found[("乙交通", "長塚〜富士見")], found[("乙交通", "富士見〜長塚")], "国のデータ：同じ会社の、止まる停留所が同じ路線をまとめる")
    checks.add(found[("笛吹市", "長塚線")][0] != "笛吹市", "国のデータ：市町村の名前の路線は、会社の路線へまとめる")
    checks.equal(found[("丙交通", "競合線")], ("丙交通", "競合線"), "国のデータ：会社どうしはまとめない")
    checks.equal(found[("乙交通", "1・2系統")], ("乙交通", "1・2系統"), "国のデータ：まとめた名前は、ほかとまとめない")
    towns = merged(national([("甲市", "坂上線", ten[:8], spots(8)), ("乙市", "坂上線", ten, spots(10))]))
    checks.equal(towns[("甲市", "坂上線")], ("乙市", "坂上線"), "国のデータ：2 つの市町村の路線は、停留所の多いほうへまとめる")


# --- 6. 国のデータの行 --------------------------------------------------------------------------------------------


CHECKED_ON = "2026-12-27"


def findings(verdict: str, *lines: tuple[str, str]) -> dict[tuple[str, str], national_data.Finding]:
    """調べた路線（会社, 路線名）が、どれも同じ結果の表。"""
    return {line: national_data.Finding(verdict, CHECKED_ON) for line in lines}


def now_run(*now: national_data.Now) -> national_data.Finding:
    """名前か停留所が変わって、いまも走っている路線の結果。"""
    return national_data.Finding(national_data.RUNNING, CHECKED_ON, now)


def decided(
    stops: pd.DataFrame, rows: pd.DataFrame, before: pd.DataFrame | None = None, checked: national_data.Findings | None = None,
    by_hand: Sequence[links.Link] = (),
) -> pd.DataFrame:
    """国の停留所 × 路線の、使わないわけ。"""
    companies = match.timetable_companies(rows, {})
    table = national_data.Timetable(rows, companies, match.timetable_companies(before, {}) if before is not None else {})
    return national_data.decide(stops, table, by_hand, checked or {})[0]


def reasons(table: pd.DataFrame) -> dict[str, list[str]]:
    """路線 → 行のわけ（重なりを除いて並べたもの）。"""
    return {str(line): sorted(set(part)) for line, part in table.groupby("line")["reason"]}


def check_national_rows(checks: Checks) -> None:
    ten = [f"停{k}" for k in range(4)]
    stops = national([("那覇バス（株）・（株）琉球バス交通", "21", ten, spots(4)), ("甲バス", "南線_1", ten, spots(4)), ("甲バス", "南線_2", ten, spots(4)),
                      ("甲バス", "デマンド号", ten[:1], spots(1)), ("甲バス", "高速京都線", ten, spots(4)), ("甲市", "乗合タクシー", ten, spots(4))])
    rows = national_data.national_rows(stops)
    checks.equal(sorted(rows.loc[rows["line"] == "21", "owner"].unique()), ["琉球バス交通", "那覇バス"], "共同運行の欄は、会社ごとの行に分ける")
    checks.equal((rows["line"] == "南線").sum(), 8, "枝番を取った名前にそろえる")
    flags = rows.groupby("line")[["booked", "long_haul", "public"]].first()
    checks.equal([bool(flags.loc["デマンド号", "booked"]), bool(flags.loc["高速京都線", "long_haul"]), bool(flags.loc["乗合タクシー", "booked"]), bool(flags.loc["乗合タクシー", "public"])],
                 [True, True, False, True], "予約制と高速バスの印。国のデータの「乗合タクシー」は定時の路線")
    far = [(0.0, 0.0), (300.0, 0.0), (26_000.0, 0.0), (26_300.0, 0.0)]
    airport = national([("甲バス", "羽田空港⇔君津", ten, far), ("甲バス", "長い線", [f"停{k}" for k in range(14)], [*spots(13), (30_000.0, 0.0)])])
    checks.equal(national_data.express_lines(national_data.national_rows(airport)), {("甲バス", "羽田空港⇔君津")}, "停留所が少なく、長い区間が半分以上の路線は、高速バスのような路線とみる")
    many_stops, wide = [f"停{k}" for k in range(14)], [*[(300.0 * k, 0.0) for k in range(13)], (30_000.0, 0.0)]
    longer = national([("甲バス", "羽田空港⇔木更津", many_stops, wide), ("甲バス", "山の線", many_stops, wide)])
    checks.equal(national_data.express_lines(national_data.national_rows(longer)), {("甲バス", "羽田空港⇔木更津")}, "停留所が多くても、名前が空港やライナーなら同じに見る")
    marked = national_data.national_rows(airport).groupby("line")["long_haul"].any()
    checks.equal(marked.to_dict(), {"羽田空港⇔君津": True, "長い線": False}, "その路線の行に、高速バスの印が付く")


def check_decisions(checks: Checks) -> None:
    ten = [f"停{k}" for k in range(10)]
    rows = timetable([("甲バス", "南線", ten, spots(10)), ("甲バス", "海岸線", ten[:4], spots(4, y=2e5))])
    away = [f"外{k}" for k in range(10)]
    stops = national([
        ("甲バス", "南線", [*ten[:3], *away[:7]], [*spots(3), *spots(7, y=5e3)]),  # 名前が同じ：停留所の 3 割しか重ならない
        ("甲バス", "旧名の線", [f"別{k}" for k in range(10)], [*spots(5), *spots(5, y=6e3)]),  # 名前は違うが、半分の停留所の近くに時刻表がある
        ("乙バス", "北線", away, spots(10, y=7e5)),  # 時刻表の無い会社
    ])
    found = reasons(decided(stops, rows))
    checks.equal(found["南線"], [national_data.PUBLISHED], "同じ会社の時刻表に同じ名前の路線があれば、残りの停留所も国のデータは使わない")
    checks.equal(found["旧名の線"], [national_data.PUBLISHED], "停留所の半分から 300m 以内に同じ会社の時刻表があれば、時刻表にある")
    checks.equal(found["北線"], [national_data.USED], "時刻表の無い会社の路線は使う")
    almost = national([("甲バス", "旧名の線", [f"別{k}" for k in range(10)], [*spots(4), *spots(6, y=6e3)]), ("甲バス", "西線", away, spots(10, y=8e5))])
    checks.equal(reasons(decided(almost, rows)), {"旧名の線": [national_data.USED], "西線": [national_data.USED]}, "路線の半分に届かず、会社も一部しか公開していなければ使う")
    mostly = pd.concat([almost, national([("甲バス", "南線", ten, spots(10)), ("甲バス", "南線", ten, spots(10, x=100.0))])], ignore_index=True)
    checks.equal(reasons(decided(mostly, rows))["西線"], [national_data.NOT_LISTED], "停留所の半分以上を公開している会社の、時刻表に無い路線は、無くなったとみる")
    area = pd.concat([national([("越後交通", "長岡の線", ten, spots(10)), ("越後交通", "柏崎の線", away, spots(10, y=8e5))]), national([("甲バス", "南線", ten, spots(10)), ("甲バス", "西線", away, spots(10, y=9e5))])], ignore_index=True)
    partly = reasons(decided(area, timetable([("越後交通", "長岡の線", ten, spots(10)), ("甲バス", "南線", ten, spots(10))])))
    checks.equal((partly["柏崎の線"], partly["西線"]), ([national_data.USED], [national_data.NOT_LISTED]), "一部の地区だけを公開していると分かっている会社では、時刻表に無い路線も使う")
    for verdict, near in ((national_data.RUNNING, national_data.PUBLISHED), (national_data.UNPUBLISHED, national_data.USED)):
        checked = findings(verdict, ("甲バス", "西線"), ("甲バス", "旧名の線"), ("甲バス", "南線"), ("甲市", "南線"))
        kept = reasons(decided(mostly, rows, checked=checked))
        checks.equal((kept["西線"], kept["南線"]), ([national_data.USED], [national_data.PUBLISHED]), f"走っていると確かめた路線は使う。ただし、同じ名前で時刻表にあれば時刻表を使う（{verdict}）")
        checks.equal(reasons(decided(stops, rows, checked=checked))["旧名の線"], [near], f"停留所の半分の近くに時刻表があるときは、時刻表に入っていないと確かめた路線だけ使う（{verdict}）")
        joint = decided(national([("甲市", "南線", ten, spots(10))]), rows, checked=checked)
        checks.equal(set(joint["reason"]), {national_data.OTHER_NAME}, f"違う会社の名前で時刻表にあれば、時刻表を使う（取り直したら公開されていた、など・{verdict}）")
    gone = findings(national_data.GONE, ("乙バス", "北線"), ("甲バス", "旧名の線"))
    checks.equal([reasons(decided(stops, rows, checked=gone))[line] for line in ("北線", "旧名の線")], [[national_data.CHECKED]] * 2, "無くなっていたと確かめた路線は使わない")
    listed = findings(national_data.LISTED, ("乙バス", "北線"))
    checks.equal(reasons(decided(stops, rows, checked=listed))["北線"], [national_data.OTHER_NAME], "別の会社や名前で載っていると確かめた路線は使わない")


def check_checked_days(checks: Checks) -> None:
    four = [f"停{k}" for k in range(4)]
    stops = national([("乙市", "北線", four, spots(4)), ("乙市", "東線", four, spots(4)), ("丙市", "西線", four, spots(4, y=9e4))])
    rows = timetable([("甲バス", "海岸線", four, spots(4, y=2e5))])
    table = decided(stops, rows, checked={**findings(national_data.RUNNING, ("乙市", "北線")), **findings(national_data.GONE, ("丙市", "西線"))})
    checks.equal(table.groupby("line")["checked_on"].first().to_dict(), {"北線": CHECKED_ON, "東線": "", "西線": ""}, "調べた日は、使う路線にだけ付く")
    bus = rail_bus([("代行バス", 7e5)]).assign(checked_on="2026-12-26")
    lines = match.build_network(rows, table, bus).lines.set_index("key")["checked_on"].to_dict()
    checks.equal(lines, {"甲バス｜海岸線": "", "乙市｜北線（国）": CHECKED_ON, "東鉄道｜代行バス": "2026-12-26"}, "路線の表：時刻表の路線は空、国のデータと代わりのバスには確かめた日（停留所が同じ 2 つの路線は、片方でも調べてあればその日）")
    later = decided(stops, rows, checked=findings(national_data.RUNNING, ("乙市", "東線")))
    checks.equal(match.build_network(rows, later, bus).lines.set_index("key")["checked_on"]["乙市｜北線（国）"], CHECKED_ON, "調べてあるのが、あとの並びの路線でも同じ")
    halves = national([("乙市", "北回り", four, spots(4)), ("乙市", "南回り", [*four[:2], "別1", "別2", "別3"], [*spots(2), *spots(3, y=5e3)]), ("丙市", "北回り", four, spots(4, y=9e4))])
    renamed = {("乙市", line): now_run(national_data.Now("循環線")) for line in ("北回り", "南回り")}
    joined = match.build_network(rows, decided(halves, rows, checked=renamed), bus).lines
    checks.equal(sorted(joined.loc[joined["source"] == match.NATIONAL, "key"]), ["丙市｜北回り（国）", "乙市｜循環線（国）"], "名前が変わった路線は、いまの名前で数える。1 つにまとまった 2 つの路線は 1 路線")
    handed = decided(national([("旧バス", "1系統", four, spots(4))]), rows, checked={("旧バス", "1系統"): now_run(national_data.Now("海線", "乙市"))})
    checks.equal(handed[["owner", "line", "public"]].drop_duplicates().values.tolist(), [["乙市", "海線", True]], "ほかの会社や市町村が引き継いだ路線は、いまの会社の名前にする")
    partly = {("乙市", "北線"): now_run(national_data.Now("新線", stops=frozenset(four[:3])))}
    kept = decided(stops, rows, checked=partly)
    checks.equal(kept.loc[kept["owner"] == "乙市", ["line", "reason"]].value_counts().to_dict(), {("新線", national_data.USED): 3, ("東線", national_data.USED): 4, ("北線", national_data.CHECKED): 1},
                 "一部の停留所だけに残っている路線は、もう来ない停留所を使わない")
    split = {("乙市", "北線"): now_run(national_data.Now("東新線", stops=frozenset(four[:2])), national_data.Now("西新線", "丁バス", frozenset(four[1:3])))}
    parts = decided(stops, rows, checked=split)
    checks.equal({key: sorted(part) for key, part in parts[parts["name"].isin(four) & (parts["line"] != "東線") & (parts["owner"] != "丙市")].groupby(["owner", "line", "reason"])["name"]},
                 {("乙市", "東新線", national_data.USED): four[:2], ("丁バス", "西新線", national_data.USED): four[1:3], ("乙市", "北線", national_data.CHECKED): four[3:]},
                 "いくつかに分かれた路線は、停留所ごとに、いま来る路線の数だけ数える。どの路線も来ない停留所は使わない")
    checks.equal((parts.index.is_unique, parts.groupby("line")["public"].first().to_dict()), (True, {"東新線": True, "西新線": False, "北線": True, "東線": True, "西線": True}), "分かれた先の会社が市町村かどうかも、いまの会社で見る")


def check_stopped(checks: Checks) -> None:
    ten = [f"停{k}" for k in range(10)]
    rows = timetable([("甲バス", "海岸線", ten[:4], spots(4, y=2e5))])
    stops = national([("甲バス", "南線", ten, spots(10)), ("甲バス", "北線", ten, spots(10, y=5e5)), ("乙バス", "北線", ten, spots(10, y=5e5))])
    before = timetable([("甲バス", "南線", ten[:5], spots(5)), ("甲バス", "北線", ten[:4], spots(4, y=5e5))])
    seen = decided(stops, rows, before, checked=findings(national_data.RUNNING, ("甲バス", "南線")))
    checks.equal(set(seen.loc[seen["line"] == "南線", "reason"]), {national_data.USED}, "4 年前の時刻表にあって、いま無い路線でも、走っていると確かめていれば使う")
    table = decided(stops, rows, before)
    south, north = table[(table["owner"] == "甲バス") & (table["line"] == "南線")], table[(table["owner"] == "甲バス") & (table["line"] == "北線")]
    checks.equal(set(south["reason"]), {national_data.STOPPED}, "停留所の半分が 4 年前の時刻表にあって、いま無ければ、路線ごと無くなった")
    checks.equal(north["reason"].value_counts().to_dict(), {national_data.USED: 6, national_data.STOPPED: 4}, "半分に届かなければ、4 年前にあった停留所だけ使わない")
    checks.equal(set(table.loc[table["owner"] == "乙バス", "reason"]), {national_data.USED}, "4 年前の時刻表は、同じ会社のものだけ見る")
    linked = decided(national([("旧名交通", "西線", ten, spots(10))]), timetable([("新名バス", "K1", ten, spots(10))]), by_hand=[links.Link("旧名交通", ("新名バス",), links.SAME, "")])
    checks.equal(set(linked["reason"]), {national_data.PUBLISHED}, "名前の違う同じ会社の時刻表も使う")
    city = decided(national([("甲市", "南線", ten, spots(10))]), timetable([("丙バス", "南線", ten, spots(10))]))
    checks.equal(set(city["reason"]), {national_data.OTHER_NAME}, "違う会社の名前で時刻表にある路線は使わない")


def check_audit(checks: Checks) -> None:
    ten = [f"停{k}" for k in range(10)]
    rows = timetable([("丙バス", "長い線", [*ten, *(f"先{k}" for k in range(20))], spots(30)), ("甲バス", "海岸線", ten[:4], spots(4, y=2e5))])
    stops = national([("乙市", "東コース", ten, spots(10)), ("丁市", "西コース", ten[:4], spots(4)), ("戊市", "北コース", ten, spots(10, y=9e4))])

    def shown(checked: national_data.Findings, by_hand: Sequence[links.Link] = ()) -> list[list[str]]:
        table = national_data.Timetable(rows, match.timetable_companies(rows, {}), {})
        return national_data.decide(stops, table, by_hand, checked)[1].audit[["company", "operators", "decided"]].to_numpy().tolist()

    checks.equal(shown({}), [["乙市", "丙バス", ""]], "人が見る一覧：停留所が重なるのに、同じ路線の見つからない会社（停留所が少ない会社と、重ならない会社は出さない）")
    checks.equal(shown({}, [links.Link("乙市", (), links.DIFFERENT, "別のバス")]), [["乙市", "丙バス", links.DIFFERENT]], "人が決めた会社は、判断つきで残す")
    checks.equal(shown(findings(national_data.GONE, ("乙市", "東コース"))), [], "路線が無くなったと分かって、もう使っていない会社は出さない")


def check_checked_lines(checks: Checks) -> None:
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "checked.csv"
        header = "company,line,verdict,now,stops,basis,checked_on,note\n"
        path.write_text(f"{header}甲バス,南線_1,gone,,,https://example.invalid,2026-12-27,\n甲バス,北線,running,新北線,,https://example.invalid,2026-12-27,\n甲バス,西線,running,乙市｜西回り,駅前／港・市場,https://example.invalid,2026-12-27,\n", encoding="utf-8")
        checks.equal(national_data.read_checked(path), {**findings(national_data.GONE, ("甲バス", "南線")), ("甲バス", "北線"): now_run(national_data.Now("新北線")),
                                                          ("甲バス", "西線"): now_run(national_data.Now("西回り", "乙市", frozenset({"駅", "港・市場"})))},
                     "調べた路線の表を読む（枝番は取る。会社が変わっていれば「会社｜路線名」。いまも来る停留所は「／」で並べる）")
        for row, name in (("甲バス,南線,gone,,,,2026-12-27,", "確かめた所"), ("甲バス,南線,gone,,,https://example.invalid,,", "調べた日"), ("甲バス,南線,maybe,,,https://example.invalid,2026-12-27,", "結果")):
            path.write_text(f"{header}{row}\n", encoding="utf-8")
            checks.add("南線" in raises(lambda: national_data.read_checked(path), ValueError), f"{name}の無い（知らない）行があれば止まる")
        half = "甲バス,南線,running,東新線,駅前,https://example.invalid,2026-12-27,\n"
        path.write_text(f"{header}{half}甲バス,南線,running,乙市｜西新線,港／駅,https://example.invalid,2026-12-27,\n", encoding="utf-8")
        checks.equal(national_data.read_checked(path), {("甲バス", "南線"): now_run(national_data.Now("東新線", stops=frozenset({"駅"})), national_data.Now("西新線", "乙市", frozenset({"港", "駅"})))},
                     "いくつかの路線に分かれたものは、分かれた先ごとに 1 行")
        for row, name in (("running,,", "いまの名前も停留所も無い"), ("running,西新線,", "停留所の無い"), ("running,,港", "いまの名前の無い"), ("running,東新線,港", "いまの名前が同じ"), ("gone,西新線,港", "結果の違う")):
            path.write_text(f"{header}{half}甲バス,南線_1,{row},https://example.invalid,2026-12-27,\n", encoding="utf-8")
            checks.add("南線" in raises(lambda: national_data.read_checked(path), ValueError), f"同じ路線の行が 2 つあり、{name}行がまざれば止まる")
        path.write_text(f"{header}{half}甲バス,南線,running,西新線,港,https://example.invalid,2026-12-28,\n", encoding="utf-8")
        checks.add("南線" in raises(lambda: national_data.read_checked(path), ValueError), "同じ路線の行の、調べた日が違えば止まる")
        path.write_text(header + "".join(f"甲バス,南線,gone,{now},駅前,https://example.invalid,2026-12-27,\n" for now in ("東新線", "西新線")), encoding="utf-8")
        checks.add("南線" in raises(lambda: national_data.read_checked(path), ValueError), "無くなった路線を、分かれた先に分けて書けば止まる")
    known = national_data.read_checked(CHECKED_LINES_CSV)
    checks.equal([bool(national_data.lines_with(known, verdict)) for verdict in (national_data.GONE, national_data.LISTED, national_data.RUNNING, national_data.UNPUBLISHED)], [True] * 4, "本物の表：4 つの結果がどれもある")


# --- 7. 合わせ方と駅 ----------------------------------------------------------------------------------------------


def check_repeated(checks: Checks) -> None:
    ten = [f"停{k}" for k in range(10)]
    first = timetable([("甲バス", "南線", ten, spots(10)), ("甲バス", "北線", ten, spots(10))], feed="odpt__a")
    same = timetable([("甲バス", "南線", ten, [(x + 50, y) for x, y in spots(10)])], feed="repo__a")
    other = timetable([("甲バス", "西線", ten, spots(10))], feed="repo__b")
    order = ["odpt__a", "repo__a", "repo__b"]
    checks.equal(match.repeated_feeds(pd.concat([first, same, other]), order), {"repo__a": "odpt__a"}, "停留所と路線がすべて入っているフィードは外す。別の路線があれば残す")
    moved = timetable([("甲バス", "南線", ten, [(x + 150, y) for x, y in spots(10)])], feed="repo__a")
    checks.equal(match.repeated_feeds(pd.concat([first, moved]), order), {}, "停留所の場所が違えば、同じフィードとみない")
    checks.equal(match.repeated_feeds(pd.concat([first, same.assign(operator="乙バス")]), order), {}, "事業者が違えば、同じフィードとみない")


def rail_bus(rows: Sequence[tuple[str, float]]) -> pd.DataFrame:
    """列車の代わりのバスの乗り場（路線, 場所 m）。"""
    return pd.DataFrame([{"x": x, "y": 0.0, "name": f"駅{x}", "operator": "東鉄道", "line": line, "key": f"東鉄道｜{line}", "checked_on": CHECKED_ON,
                          "weekday": np.nan, "saturday": np.nan, "sunday": np.nan} for line, x in rows],
                        columns=["x", "y", "name", "operator", "line", "key", "checked_on", "weekday", "saturday", "sunday"])


def check_network(checks: Checks) -> None:
    four = [f"停{k}" for k in range(4)]
    stops = national([("甲バス", "南線_1", four, spots(4)), ("甲バス", "南線_2", four[:2], spots(2)), ("甲バス", "デマンド号", four[:1], [(5e5, 0.0)]), ("甲バス", "1・2系統", four, spots(4)),
                      ("西肥自動車", "1001 佐世保市内", four, spots(4, y=9e5)), ("西肥自動車", "1009 佐世保松浦", [f"浦{k}" for k in range(4)], spots(4, y=8e5))])
    rows = pd.concat([timetable([("乙バス", "1・2系統", four, spots(4, y=1e5))]), timetable([("乙バス", "予約便", four[:1], [(9e5, 0.0)])], booked=True), timetable([("丙汽船", "航路", ["港"], [(8e5, 0.0)])], route_type="4")])
    table = decided(stops, rows.reset_index(drop=True))
    network = match.build_network(rows.reset_index(drop=True), table, rail_bus([("代行バス", 7e5)]))
    lines = network.lines.set_index("key")
    checks.equal(sorted(lines.index), ["乙バス｜1・2系統", "東鉄道｜代行バス", "甲バス｜1・2系統（国）", "甲バス｜南線（国）", "西肥自動車｜1001佐世保市内（国）", "西肥自動車｜1009佐世保松浦（国）"], "時刻表・国のデータ・代わりのバスの路線を合わせる")
    checks.equal(lines["bundled"].to_dict(), {"乙バス｜1・2系統": False, "東鉄道｜代行バス": False, "甲バス｜1・2系統（国）": True, "甲バス｜南線（国）": False, "西肥自動車｜1001佐世保市内（国）": True, "西肥自動車｜1009佐世保松浦（国）": False},
                 "まとめた名前は、国のデータだけで見る。路線の欄に地域の名前が書いてあるものも、まとめた名前とみる")
    checks.equal((len(network.ports), len(network.booked), lines["source"].value_counts().to_dict()), (1, 2, {"national": 4, "timetable": 1, "rail_bus": 1}), "港・予約制の乗り場・出どころ")
    checks.equal(len(match.timetable_points(timetable([("乙バス", "定時便", four, spots(4))], route_type="1501"))), 4, "乗合タクシー（1501）の定時の便も、バスと同じに数える")
    checks.add(bool(lines.loc["甲バス｜南線（国）", ["weekday", "first"]].isna().all()) and lines.loc["乙バス｜1・2系統", "weekday"] == 5.0, "国のデータの路線は、本数と始発が空")
    keys = network.national_keys
    checks.equal((len(keys), set(keys)), (int((table["reason"] == "").sum()), {"甲バス｜1・2系統（国）", "甲バス｜南線（国）", "西肥自動車｜1001佐世保市内（国）", "西肥自動車｜1009佐世保松浦（国）"}), "国のデータの使った行に、路線の鍵が付く")


def check_apart(checks: Checks) -> None:
    points = pd.DataFrame({"key": "中央バス｜21", "feed": [None] * 5, "x": [0.0, 1000.0, 2000.0, 60_000.0, 61_000.0], "y": 0.0})
    checks.equal(match.apart(points).tolist(), ["中央バス｜21"] * 3 + ["中央バス｜21＃2"] * 2, "15km より離れた 2 つのまちの同じ番号は、別の路線。大きいほうが、もとの鍵")
    checks.equal(match.apart(points.assign(feed="f")).tolist(), ["中央バス｜21"] * 5, "1 つの時刻表の中なら、離れていても 1 つの路線")
    near = points.assign(x=[0.0, 14_000.0, 28_000.0, 42_000.0, 56_000.0])
    checks.equal(match.apart(near).tolist(), ["中央バス｜21"] * 5, "15km 以内でつながっていれば 1 つ")
    towns = pd.concat([timetable([("中央バス", "21", ["東1", "東2"], spots(2))], feed="f1"), timetable([("中央バス", "21", ["西1"], spots(1, x=60_000.0))], feed="f2")], ignore_index=True)
    lines = match.build_network(towns, decided(national([("乙バス", "北線", ["北"], [(9e5, 0.0)])]), towns), rail_bus([("代行バス", 5e5), ("代行バス", 5.4e5)])).lines
    checks.equal(lines.loc[lines["source"] == match.RAIL_BUS, "key"].tolist(), ["東鉄道｜代行バス"], "駅の間が長くても、列車の代わりのバスは 1 路線")
    checks.equal(sorted(lines.loc[lines["source"] == match.TIMETABLE, "key"]), ["中央バス｜21", "中央バス｜21＃2"], "路線の表でも、離れた 2 つのまちの同じ番号は別の行になる")


def check_stations(checks: Checks) -> None:
    listed = pd.DataFrame({"grp": ["a", "b", "c", "d", "e", "f"], "station_name": ["東", "西", "南", "北", "中", "新"], "operators": ["東鉄道", "東鉄道・西鉄道", "東鉄道", "東鉄道", "東鉄道", "東鉄道"], "x": range(6), "y": 0.0})
    changes = pd.DataFrame({"operator": ["東鉄道", "西鉄道", "東鉄道"], "line": ["廃線", "代行バス", "新線"], "status": ["closed", "suspended", "opened"], "bus": [0, 1, 0], "checked_on": CHECKED_ON, "station_name": ["南", "西", "新"]})
    found = stations.changed_stations(listed, changes)
    checks.equal(found["grp"].tolist(), ["c", "b", "f"], "駅の名前と会社で、駅の一覧と結ぶ")
    checks.equal(stations.running(listed, {"a", "b", "c", "e"}, found)["grp"].tolist(), ["a", "e", "f"], "いま列車の来る駅：営業中の路線にあり、廃止も運休もしていない駅と、新しい駅")
    checks.add("無い駅" in raises(lambda: stations.changed_stations(listed, changes.assign(station_name=["無い駅", "西", "新"])), ValueError), "駅の一覧に無い駅があれば止まる")
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "changes.csv"
        path.write_text("operator,line,stations,status,bus,since,plan,basis,checked_on,note\n東鉄道,廃線,南・西,closed,0,2026-04-01,,https://example.invalid,2026-12-27,\n", encoding="utf-8")
        checks.equal(stations.read_changes(path)["station_name"].tolist(), ["南", "西"], "駅を「・」で並べて書ける")
        path.write_text("operator,line,stations,status,bus,since,plan,basis,checked_on,note\n東鉄道,廃線,南,stopped,0,2026-04-01,,https://example.invalid,2026-12-27,\n", encoding="utf-8")
        checks.add("廃線" in raises(lambda: stations.read_changes(path), ValueError), "知らない状態が書いてあれば止まる")


# --- 8. 分け方とまとめ ------------------------------------------------------------------------------------------


def cell_table(rows: Sequence[tuple[float, float, float]]) -> pd.DataFrame:
    """（x, 駅までの距離, 人）のセル。"""
    base = pd.DataFrame(rows, columns=["cx", "station_m", "people"]).assign(cy=0.0, row=range(len(rows)), col=0, town="39209", flood=0.5, area_m2=62_500.0, district="中浜")
    return base.assign(**{people_column(year): base["people"] for year in (2025, 2030, 2035, 2040, 2045, 2050)},
                       **{elderly_column(year): base["people"] / 4 for year in (2025, 2030, 2035, 2040, 2045, 2050)})


def line_rows(sources_: Sequence[str], bundled: Sequence[bool] | None = None) -> pd.DataFrame:
    count = len(sources_)
    return pd.DataFrame({"key": [f"甲｜{k}" for k in range(count)], "operator": "甲", "line": [str(k) for k in range(count)], "source": sources_, "stops": 1, "weekday": 5.0,
                         "saturday": 0.0, "sunday": 0.0, "days": 5, "first": "08:00:00", "last": "18:00:00", "code": [f"c{k}" for k in range(count)], "bundled": list(bundled or [False] * count)})


def check_classes(checks: Checks) -> None:
    # セル 0〜7：駅ちょうど 1km／1 路線／2 路線／予約制／港／無し／まとめた名前／平日に来ない路線だけ
    cells = cell_table([(0, 1000.0, 10), (10_000, 1000.1, 20), (20_000, 5000, 30), (30_000, 5000, 40), (40_000, 5000, 50), (50_000, 5000, 60), (60_000, 5000, 70), (70_000, 5000, 80)])
    points = pd.DataFrame([(0, 0, 0, 5.0, 0.0, 0.0), (10_500, 0, 0, 5.0, 2.0, 0.0), (10_501, 0, 1, 5.0, 0, 0), (20_100, 0, 0, 5.0, 0, 0), (20_100, 0, 1, np.nan, np.nan, np.nan),
                           (30_000, 0, 0, 5.0, 0, 0), (60_000, 0, 2, np.nan, np.nan, np.nan), (70_000, 0, 3, 0.0, 1.0, 1.0)], columns=list(match.POINT_COLUMNS))
    network = match.Network(points, line_rows(["timetable", "national", "national", "timetable"], [False, False, True, False]), np.array([[31_000.0, 0.0]]), np.array([[40_999.0, 0.0]]),
                            pd.Series(dtype=object), pd.Series(dtype=object))
    pairs = tcells.cell_lines(cells, points)
    kinds = tcells.classify(cells, network, pairs)
    checks.equal(kinds["kind"].tolist(), ["rail", "one", "many", "booked", "booked", "none", "many", "none"],
                 "5 つの分け方：駅 1km ちょうど・500m ちょうど・2 路線・予約制 1km ちょうど・港・まとめた名前は 2 路線以上・平日に来ない路線は数えない")
    checks.equal(kinds["only"].tolist()[1], 0, "1 路線だけのセルの路線")
    timed = tables.with_trips(kinds, network, pairs)
    checks.equal(timed.loc[1, ["weekday", "saturday", "sunday"]].tolist(), [5.0, 2.0, 0.0], "1 路線だけのセルの本数")
    towns = tables.town_table(timed, network, pairs).iloc[0]
    checks.equal([float(towns[name]) for name in ("people", "rail", "many", "one", "booked", "none")], [360.0, 10.0, 100.0, 20.0, 90.0, 140.0], "まちの人を 5 つに分ける")
    checks.equal((float(towns["booked_only"]), float(towns["served"]), float(towns["one_flood"]), float(towns["one_no_sunday"])), (50.0, 170.0, 10.0, 20.0), "予約制だけの人・駅か定時のバスまで歩ける人・洪水・日曜 0 本")
    districts = tables.district_table(timed, network)
    checks.equal(districts[["district", "line", "people_2025", "flood", "weekday"]].values.tolist(), [["中浜", "c0", 20.0, 10.0, 5.0]], "地区 × 路線の表")
    crowded = tables.district_table(pd.concat([timed.loc[[1]], timed.loc[[1]].assign(row=8, col=9, **{people_column(2025): 21.0}), timed.loc[[1]].assign(row=2, col=3)], ignore_index=True), network)
    checks.equal(crowded[["row", "col", "cells", "people_2025"]].values.tolist(), [[8, 9, 3, 61.0]], "地区の名前を置く所は、人がいちばん多いセル")
    lines = tables.line_output(timed, network, pairs).set_index("id")
    checks.equal((float(lines.loc["c0", "only_2025"]), float(lines.loc["c0", "along"]), float(lines.loc["c0", "far"])), (20.0, 100.0, 90.0), "路線ごとの人：沿線・駅の遠い人・その路線しか来ない人")


def check_summary(checks: Checks) -> None:
    checks.equal(tables.weighted_median(pd.Series([1.0, 5.0, 9.0]), pd.Series([1.0, 1.0, 3.0])), 9.0, "人で重みを付けたまん中")
    checks.equal(tables.weighted_median(pd.Series([1.0, np.nan]), pd.Series([1.0, 9.0])), 1.0, "分からない値は数えない")
    checks.add(math.isnan(tables.weighted_median(pd.Series([np.nan]), pd.Series([1.0]))), "全部分からなければ NaN")
    checks.equal([tables.zero_kind(0.4, 90, 100), tables.zero_kind(0.4, 89, 100), tables.zero_kind(0.5, 100, 100)], ["served", "other", ""], "0 人のまちの分け方")
    checks.equal([places.district_name("宮ケ丘（番地）", ""), places.district_name("牧", "牧"), places.district_name("中浜", "一丁目")], ["宮ケ丘", "牧", "中浜一丁目"], "地区の名前")
    chosen = places.most_people(np.array([1, 1, 1, 2]), np.array(["乙", "甲", "甲", "丙"]), np.array([5.0, 3.0, 3.0, 0.0]))
    checks.equal(chosen.to_dict(), {1: "甲"}, "セルの中で人がいちばん多い地区の名前。人のいない名前は選ばない")
    stale = build.without_stale([build.Counted("a", pd.DataFrame(), "past", (date(2024, 1, 1), date(2025, 12, 26))), build.Counted("b", pd.DataFrame(), "past", (date(2024, 1, 1), date(2025, 12, 27)))], date(2026, 12, 27))
    checks.equal([item.problem != "" for item in stale], [True, False], "1 年より前に終わった時刻表は使わない（ちょうど 1 年前は使う）")
    placed = pd.DataFrame({"stop_id": ["1", "2", "3"], "lat": [35.0, 0.0, 35.0], "lon": [135.0, 135.0, np.nan], "agency": "甲バス株式会社"})
    checks.equal(build.stop_lines([build.Counted("a", placed)])[["stop_id", "feed", "operator"]].values.tolist(), [["1", "a", "甲バス"]], "日本の外や、経度の無い停留所は外す")
    past = pd.DataFrame({"feed": ["a", "gone", "repo__nagareyamacity__nagareyamagreenbus"]})
    checks.equal(build.still_published(past, past["feed"].drop(1))["feed"].tolist(), ["a"], "昔の版は、いまも出ているフィードだけを手がかりにする（路線がほかへ移ったフィードは除く）")
    listed = [{"key": key, "valid_from": start} for key, start in (("site__a", ""), ("repo__c", "2026-04-01"), ("repo__b", "2026-12-08"), ("odpt__d", "2025-04-01"), ("repo__a", "2026-04-01"))]
    checks.equal(build.source_order(listed), ["odpt__d", "repo__b", "repo__a", "repo__c", "site__a"], "先に使う順：置き場 → 新しい版 → 鍵の順")


def check_build(checks: Checks) -> None:
    manifest = [{"key": "repo__a", "source": "repo", "status": fetch.OK, "operator": "甲", "name": "甲", "license": "CC0 1.0"}, {"key": "odpt__b", "source": "odpt", "status": fetch.OK, "license": "公共交通オープンデータ基本ライセンス"},
                {"key": "repo__c", "source": "repo", "status": fetch.OK, "license": "CC BY 4.0"}, {"key": "flex__d", "source": "flex", "status": fetch.OK, "license": "CC BY 4.0"}, {"key": "repo__e", "source": "repo", "status": "許諾が一覧に無い", "license": "独自"}]
    counted_ = [build.Counted("repo__a", pd.DataFrame(), "window"), build.Counted("odpt__b", None, "past", problem="有効期間が 2024-01-01 に終わっている"), build.Counted("repo__c", pd.DataFrame(), "window")]
    full = [{**dict.fromkeys(build.FEED_COLUMNS, ""), **row} for row in manifest]
    rows = pd.DataFrame({"feed": ["repo__a", "repo__a"], "stop_id": ["1", "2"], "line_id": ["南線", "南線"]})
    table = build.feed_table(full, counted_, {"repo__c": "repo__a"}, rows).set_index("key")
    checks.equal(table["used"].to_dict(), {"repo__a": build.USED, "odpt__b": "有効期間が 2024-01-01 に終わっている", "repo__c": "同じ中身: repo__a", "flex__d": build.STOPS_USED, "repo__e": "許諾が一覧に無い"}, "使った時刻表と、使わなかったわけ")
    checks.equal((table.loc["repo__a", ["stops", "lines"]].tolist(), bool(table.loc["odpt__b", "redistribute"]), bool(table.loc["repo__a", "redistribute"]), table.loc["odpt__b", "license_url"] != ""), ([2, 1], False, True, True),
                 "停留所と路線の数・許諾の URL・停留所の一覧を外に出してよいか")
    checks.equal(build.booking_points(Path("."), []).shape, (0, 2), "予約制の交通が 1 つも無くても動く")
    with tempfile.TemporaryDirectory() as folder:
        taken = [fetch.Taken(feed(), fetch.OK), fetch.Taken(feed(key="repo__x"), f"{fetch.NOT_TAKEN}: HTTP 500")]
        fetch.write_manifest(Path(folder), taken)
        kept = fetch.read_manifest(Path(folder))
        checks.add("repo__x" in raises(lambda: build.taken_feeds(kept, False), SystemExit), "取れなかった時刻表があれば止まる")
        checks.equal([row["key"] for row in build.taken_feeds(kept, True)], ["repo__a__b"], "--allow-missing なら、取れたものだけで作る")


# --- 9. 昔との比べ ------------------------------------------------------------------------------------------------


def check_since_2010(checks: Checks) -> None:
    routes = pd.DataFrame([("甲バス", "南線", 3.0, 2.0, 0.0, 5.0), ("甲バス", "南線", 3.0, 2.0, 0.0, 7.0), ("甲バス", "南線", 4.0, 0.0, 0.0, 5.0), ("甲バス", "南線", 9.0, 9.0, 9.0, 61.0),
                           ("甲バス", "北線", np.nan, 1.0, 1.0, 5.0), ("甲バス", "東線", 2.0, 2.0, 2.0, 5.0)], columns=["operator", "line", "weekday", "saturday", "holiday", "km"])
    checks.equal(since_2010.trips_by_line(routes).reset_index().values.tolist(), [["甲バス", "南線", 7.0, 2.0, 0.0], ["甲バス", "東線", 2.0, 2.0, 2.0]],
                 "2011 年度の本数：枝分かれは足し、同じ行は 1 回、60km より長い路線と不明は外す")
    stops = pd.DataFrame([(0.0, 0.0, "a", "1", "甲バス（株）", "南線"), (10_000.0, 0.0, "b", "1", "甲バス（株）", "南線"), (10_000.0, 0.0, "b", "1", "甲バス（株）", "北線"),
                          (20_000.0, 0.0, "c", "1", "甲バス（株）", "高速線"), (20_000.0, 0.0, "c", "4", "甲市", "のりあい"),
                          (30_000.0, 0.0, "d", "1", "甲バス（株）", "南線"), (30_000.0, 0.0, "d", "1", "甲バス（株）", "東線"),
                          (40_000.0, 0.0, "e", "1", "甲バス（株）", "1・2系統"), (50_000.0, 0.0, "f", "1", "甲バス（株）・乙バス（株）", "共同線")], columns=["x", "y", "name", "kind", "operator", "line"])
    routes = pd.concat([routes, pd.DataFrame([("甲バス", "1・2系統", 3.0, 3.0, 3.0, 5.0), ("甲バス・乙バス", "共同線", 3.0, 3.0, 3.0, 5.0)], columns=routes.columns)], ignore_index=True)
    points = since_2010.points_2010(stops, routes)
    checks.equal(sorted(points["line"]), ["1・2系統", "共同線", "共同線", "北線", "南線", "南線", "南線", "東線"], "2010 年：高速バスとデマンドを外し、共同運行は会社ごとに分ける")
    checks.equal(points.loc[points["line"] == "共同線", "weekday"].tolist(), [3.0, 3.0], "2010 年：共同運行の本数は、会社の欄どうしで結ぶ")
    found = since_2010.one_line_places(cell_table([(0, 5000, 10), (0, 900, 10), (10_000, 5000, 10), (20_000, 5000, 10), (30_000, 5000, 10), (40_000, 5000, 10), (50_000, 5000, 10)]), points)
    checks.equal(found[["cx", "weekday", "sunday"]].values.tolist(), [[0.0, 7.0, 0.0]], "2010 年：駅が遠く、1 路線だけで、本数の分かる場所（まとめた名前と共同運行は 2 路線以上）")


def check_since_2023(checks: Checks) -> None:
    three = ["a", "b", "c"]
    before = timetable([("甲バス", "南線", three, [(0, 0), (10_000, 0), (20_000, 0)]), ("甲バス", "北線", ["a"], [(100, 0)])])
    after = timetable([("甲バス", "南線", three[:1], [(0, 0)])])
    cells = cell_table([(0, 5000, 10), (10_000, 5000, 20), (20_000, 5000, 30), (0, 500, 40)])
    kept = since_2023.compared_places(cells, before, after, np.array([[20_400.0, 0.0]]))
    checks.equal(kept[["cx", "before", "after"]].values.tolist(), [[0.0, 10.0, 5.0], [10_000.0, 5.0, 0.0]], "4 年前との比べ：路線の本数を足し、時刻表のそろわない場所と駅の近くを外す")
    table = pd.DataFrame({"x": [0.0, 1000.0, 2000.0, 3000.0, 9000.0], "y": 0.0, "owner": ["甲バス"] * 4 + ["乙バス"], "line": "線",
                          "reason": [national_data.USED, national_data.PUBLISHED, national_data.CHECKED, national_data.BOOKED, national_data.PUBLISHED]})
    then = match.timetable_companies(timetable([("甲バス", "南線", list("abcd"), spots(4))]), {})
    checks.equal(since_2023.unclear_stops(table, then).tolist(), [[0.0, 0.0], [9000.0, 0.0]], "そろわない停留所：いまの時刻表が無い路線と、昔の時刻表が無い会社。無くなったと分かる路線と予約制は、そろっているとみる")
    answer = backtest.by_trips(kept.assign(pop_2020=kept["people"], town=["1", "2"]))
    checks.equal((answer["upTo5"]["people"], answer["upTo5"]["lostOfDecreased"], answer["upTo20"]["decreased"], answer["upTo20"]["lostOfDecreased"]), (20, 100.0, 100.0, 0.0), "本数ごとの、減った人と無くなった人")


def check_shares(checks: Checks) -> None:
    then = pd.DataFrame({"town": ["1", "1", "2"], "p": [10.0, 30.0, 60.0]})
    sums = backtest.town_sums(then, "p", pd.Series([True, False, True]))
    checks.equal((backtest.percent(sums), sums.loc["1", "hit"]), (70.0, 10.0), "まちごとの人と割合")
    now = pd.DataFrame({"people": [90.0, 10.0], "hit": [0.0, 10.0]}, index=["1", "2"])
    answer = backtest.weekend_answer(sums, now)
    checks.equal((answer["before"], answer["beforeWeighted"], answer["after"]), (70.0, 32.5, 10.0), "まちごとの人をそろえた昔の割合")
    hits = backtest.weekend_hits(pd.DataFrame({"saturday": [0.0, 1.0, 0.0, 1.0], "sunday": [0.0, 0.0, 1.0, 1.0]}))
    checks.equal([series.tolist() for series in hits.values()], [[True, False, True, False], [True, True, False, False], [True, False, False, False], [False, False, False, True]], "土日の見方")
    low, high = backtest.drawn_range(sums)
    checks.add(low <= 70.0 <= high and (low, high) == tuple(backtest.drawn_range(sums)), "まちの引き直しの幅は、同じ種で同じ値")


# --- 10. DB へ ---------------------------------------------------------------------------------------------------


def cell_center(row: int, col: int) -> tuple[float, float]:
    """セルの重心（正積図法）。"""
    (x,), (y,) = tcells.corner_means(np.array([row * KEY_STRIDE + col]))
    return float(x), float(y)


def check_empty_cells(checks: Checks) -> None:
    """綱島のあたりの 1 セルだけに人が住み、停留所（1 路線・土日だけの路線）・駅・予約制の乗り場・港が、離れて 1 つずつある。"""
    row, col = 17058, 12681
    x, y = cell_center(row, col)
    spots = {"one": (x, y), "weekend": (x + 8000, y), "rail": (x, y + 8000), "booked": (x, y - 8000), "port": (x - 8000, y)}
    points = pd.DataFrame([(*spots["one"], 0, 5.0, 0.0, 0.0), (*spots["weekend"], 1, 0.0, 2.0, 2.0)], columns=list(match.POINT_COLUMNS))
    network = match.Network(points, line_rows(["timetable", "timetable"]), np.array([spots["booked"]]), np.array([spots["port"]]), pd.Series(dtype=object), pd.Series(dtype=object))
    home = pd.DataFrame({"row": [row], "col": [col]})
    found, pairs = tcells.reached_empty_cells(home, np.array([spots["rail"]]), network)
    around = np.array([(row + a) * KEY_STRIDE + col + b for a in range(-45, 46) for b in range(-45, 46)])
    cx, cy = tcells.corner_means(around)

    def within_of(name: str, radius_m: float) -> set[int]:
        return set(around[np.hypot(cx - spots[name][0], cy - spots[name][1]) <= radius_m].tolist()) - {row * KEY_STRIDE + col}

    expected = {"one": within_of("one", 500), "none": within_of("weekend", 500), "rail": within_of("rail", 1000), "booked": within_of("booked", 1000) | within_of("port", 1000)}
    keys = found.assign(key=keys_of(found["row"].to_numpy(), found["col"].to_numpy())).groupby("kind")["key"].agg(set).to_dict()
    checks.equal(keys, expected, "人の住んでいないセル：停留所 500m・駅 1km・予約制と港 1km の中の全部。人の住むセルは入れない。土日だけの路線の所も残す")
    checks.add(len(expected["one"]) > 8 and len(expected["rail"]) > 30, "人の住んでいないセル：作り例が空でない")
    checks.equal((set(pairs["cell"]), pairs["cell"].max() < len(found)), (set(np.flatnonzero(found["kind"].isin(["one", "none"]))), True), "人の住んでいないセル × 路線：番号が、残したセルを指す")
    checks.equal(tcells.keys_around(np.array([[x, y]]), 1.0).tolist(), sorted((row + a) * KEY_STRIDE + col + b for a in (-1, 0, 1) for b in (-1, 0, 1)), "点のまわりのセルは、多めに拾う")
    checks.equal([part.tolist() for part in rows_cols(np.array([row * KEY_STRIDE + col]))], [[row], [col]], "セルの鍵の行き来")
    middle = tcells.to_albers(100 + (col + 0.5) / 320, (row + 0.5) / 480)
    checks.add(math.hypot(x - middle[0], y - middle[1]) < 1.0, "セルの重心（4 隅の平均）は、まん中の経度緯度を写した点から 1m 以内")


OFFICIAL_TEXT = """
 都道府県名     市町村名    総数    実施中     準備中      検討中                     総計
 高知県      高知市       2    1           0    1        2    1,002     0        0      0
 高知県      梼原町       1    0           1    0       10       31     1        3      7     〇
 高知県      馬路村       -    -           -    -        -        -     -        -      -      -
   高知県 自治体計       3     1         1     1      12   1,033    1       3     7    1
 徳島県      徳島市       0    0           0    0        0        0     2        5     10     ○
   徳島県 自治体計       0     0         0     0       0       0    2       5    10    1
     合計          3     1         1     1      12   1,033    3       8    17    2
                                              20 / 20 ページ
"""


def official_units() -> pd.DataFrame:
    rows = [("municipality", "39201", "高知市", "高知県"), ("municipality", "39405", "檮原町", "高知県"), ("municipality", "39303", "馬路村", "高知県"), ("city", "36201", "徳島市", "徳島県"), ("ward", "99999", "ある市北区", "徳島県"),
            ("prefecture", "39", "高知県", "高知県")]
    return pd.DataFrame(rows, columns=["kind", "code", "name", "prefecture"])


def check_official_list(checks: Checks) -> None:
    units = official_units()
    table = official.official_list(OFFICIAL_TEXT, units)
    checks.equal(table["muni_code"].tolist(), ["36201", "39201", "39303", "39405"], "国の一覧表：コードを付ける（字の違う名前もそろえる・政令指定都市は市）")
    checks.equal(table.set_index("muni_code").loc["39201", ["gap_areas", "gap_considering", "gap_km2", "watch_areas"]].tolist(), [2, 1, 1002, 0], "国の一覧表：桁区切りの数を読む")
    checks.equal((bool(table["gap_areas"].isna().tolist()[2]), table["planned"].isna().tolist(), table["planned"].fillna(False).tolist()), (True, [False, False, True, False], [True, False, False, True]),
                 "国の一覧表：数字の無い市区町村は、印もふくめて空")
    for changed, wanted in ((OFFICIAL_TEXT.replace("合計          3 ", "合計          4 "), "全国 gap_areas"), (OFFICIAL_TEXT.replace("自治体計       3 ", "自治体計       2 "), "高知県 gap_areas"),
                            (OFFICIAL_TEXT.replace("2    1           0    1 ", "2    1           0    0 "), "内訳の和と違う: 高知市"), (OFFICIAL_TEXT.replace("1,033    1 ", "1,039    1 "), "高知県 gap_km2"),
                            (OFFICIAL_TEXT.replace("   徳島県 自治体計", "   ある県のまとめ"), "合計の行が足りない"), (OFFICIAL_TEXT.replace("17    2\n", "17    3\n"), "全国 planned")):
        checks.add(wanted in raises(lambda text=changed: official.official_list(text, units), ValueError), f"国の一覧表：つじつまが合わなければ止まる（{wanted}）")
    checks.add("檮原町" in raises(lambda: official.with_codes(pd.DataFrame({"prefecture": ["高知県"], "name": ["高知市"]}), units), ValueError), "国の一覧表：行政区域と 1 つずつ対応しなければ止まる")
    checks.equal(official.problems_of(*(lambda t: (t[~t["name"].isin(["自治体計", "合計"])], t[t["name"].isin(["自治体計", "合計"])]))(official.parse(OFFICIAL_TEXT.replace("12   1,033    3", "13   1,033    3")))), [],
                 "国の一覧表：人口と面積は、丸めの分だけの差を許す")


def small_outputs() -> db_tables.Outputs:
    """2 つのまち・3 つの路線・4 つのセル（1 つは人が住んでいない）の出力。"""
    years = {f"one_{year}": [30.0, 0.0] for year in PEOPLE_YEARS} | {f"one75_{year}": [3.0, 0.0] for year in PEOPLE_YEARS}
    towns = pd.DataFrame({"town": ["39209", "01101"], "people": [100.0, 50.0], "people75": 10.0, "rail": 0.0, "many": 0.0, "booked": 0.0, "one": [30.0, 0.0], "none": [70.0, 50.0], "booked_only": 0.0, "served": 30.0, **years,
                          "one_flood": 1.0, "one_timed": 30.0, "lines": [2, 0], "timed_lines": [1, 0], "one_weekday": [0.8, np.nan], "one_no_saturday": [0.0, np.nan], "one_no_sunday": [0.0, np.nan], "zero": [np.nan, "other"], "few_stops": [False, True]})
    lines = pd.DataFrame({"id": ["cc00000000", "aa00000000", "bb00000000"], "operator": "甲", "line": ["南線 ", "北線", "東線"], "source": ["timetable", "national", "timetable"], "stops": 1, "weekday": [0.8, np.nan, 0.0], "saturday": [0.0, np.nan, 3.0],
                          "sunday": [0.0, np.nan, 3.0], "days": [2.0, np.nan, 0.0], "bundled": False, "checked_on": [np.nan, "2026-12-28", np.nan], "first": ["08:00:00", np.nan, "09:00:00"], "last": ["18:00:00", np.nan, "19:00:00"], "along": 30.0, "far": 30.0, "towns": 1,
                          **{f"only_{year}": [30.0, 0.0, 0.0] for year in PEOPLE_YEARS}, **{f"only75_{year}": [3.0, 0.0, 0.0] for year in PEOPLE_YEARS}})
    districts = pd.DataFrame({"town": ["39209"], "district": ["中浜"], "line": ["cc00000000"], **{f"people_{year}": [30.0] for year in PEOPLE_YEARS}, **{f"people75_{year}": [3.0] for year in PEOPLE_YEARS}, "flood": 1.0, "km2": 0.07, "cells": 1,
                              "weekday": 0.8, "saturday": 0.0, "sunday": 0.0, "row": 10, "col": 20})
    cells = pd.DataFrame({"row": [11, 10, 12], "col": [20, 20, 20], "town": ["39209", "39209", "01101"], "district": ["中浜", "中浜", "南一条"], "kind": ["none", "one", "none"], "lines": [0, 1, 0], "booked": False, "line": ["", "cc00000000", ""]})
    pairs = pd.DataFrame([(10, 20, "cc00000000", 0.8, 0.0, 0.0), (10, 20, "bb00000000", 0.0, 3.0, 3.0)], columns=["row", "col", "line", "weekday", "saturday", "sunday"])
    empties = pd.DataFrame({"row": [10], "col": [21], "kind": ["one"], "lines": [1], "booked": [False], "line": ["aa00000000"]})
    empty_pairs = pd.DataFrame([(10, 21, "aa00000000", np.nan, np.nan, np.nan)], columns=pairs.columns)
    feeds = pd.DataFrame([("repo__b", build.USED), ("flex__a", build.STOPS_USED), ("repo__c", "同じ中身: repo__b")], columns=["key", "used"]).assign(
        **{name: "" for name in ("source", "operator", "name", "license", "license_url", "credit_url", "page", "valid_from", "valid_to", "fetched_at", "basis", "stops", "lines")})
    listed = pd.DataFrame({"muni_code": ["39209"], **{name: [1] for name in db_tables.COLUMNS["transit_official_list"][1:-1]}, "planned": [True]})
    national = {"towns": 2, "people": 150, "oneByYear": {str(year): 30 for year in PEOPLE_YEARS}}
    return db_tables.Outputs(f'{{"snapshot": "20261227", "national": {db_tables.json.dumps(national)}}}', '{"snapshot": "20261227"}', towns, lines, districts, cells, pairs, empties, empty_pairs, feeds, pd.DataFrame({"grp": ["a#0"], "station_name": ["a"]}), listed)


def check_db_tables(checks: Checks) -> None:
    out = small_outputs()
    made = db_tables.tables_of(out)
    checks.equal({name: tuple(table.columns) for name, table in made.items()}, dict(db_tables.COLUMNS), "DB の表：列が決まりの並び・入れる順（参照される表が先）")
    checks.equal(made["transit_lines"][["line_no", "id", "name"]].values.tolist(), [[1, "aa00000000", "北線"], [2, "bb00000000", "東線"], [3, "cc00000000", "南線"]], "DB の表：路線の番号は id の順・名前の前後の空白を取る")
    cells = made["transit_cells"]
    checks.equal(cells[["muni_code", "row", "col"]].values.tolist(), [["01101", 12, 20], ["39209", 10, 20], ["39209", 11, 20], [None, 10, 21]], "DB の表：まちのセルが続けて並び、人の住んでいないセルは最後")
    checks.equal(cells["arrivals"].tolist(), [None, "{{2,0,3,3},{3,4,0,0}}", None, "{{1,-1,-1,-1}}"], "DB の表：来る路線の配列（路線の番号の順・月〜金の合計・分からない本数は −1・無ければ空）")
    checks.equal([None if pd.isna(value) else int(value) for value in cells["line_no"]], [None, 3, None, 1], "DB の表：1 路線だけのセルの路線")
    checks.equal((made["transit_municipalities"]["zero"].tolist(), made["transit_edition"][["taken_on", "id"]].values.tolist()), ([None, "other"], [["2026-12-27", 1]]), "DB の表：空の欄は null・取った日")
    checks.equal(made["transit_sources"][["key", "booked_only", "credit_url"]].values.tolist(), [["flex__a", True, None], ["repo__b", False, None]], "DB の表：使った時刻表だけ")
    checks.equal(db_tables.problems_of(made), [], "DB の表：つじつまが合う")
    check_db_problems(checks, out, made)


def check_db_problems(checks: Checks, out: db_tables.Outputs, made: Mapping[str, pd.DataFrame]) -> None:
    """入れる前の確かめが、崩れた表を見つける。"""
    cells, towns, districts, lines = (made[f"transit_{name}"] for name in ("cells", "municipalities", "districts", "lines"))
    broken: tuple[tuple[str, dict[str, pd.DataFrame], str], ...] = (
        ("知らないまちのセル", {"transit_cells": cells.assign(muni_code=["01101", "39209", "99999", None])}, "セルのまちが、まちの表に無い"),
        ("セルの無いまち", {"transit_cells": cells.iloc[1:]}, "セルの無いまちがある"),
        ("同じセルが 2 つ", {"transit_cells": pd.concat([cells, cells.iloc[[0]]], ignore_index=True)}, "同じ行が 2 つある: transit_cells"),
        ("路線の無い 1 路線だけのセル", {"transit_cells": cells.assign(line_no=pd.array([None, 9, None, 1], dtype="Int64"))}, "1 路線だけのセルの路線"),
        ("知らない路線の地区", {"transit_districts": districts.assign(line_no=[7])}, "地区の路線が、路線の表に無い"),
        ("地区の和が違うまち", {"transit_districts": districts.assign(people_2025=29.0)}, "2025 年：地区の和がまちと違う"),
        ("路線の和が違う", {"transit_lines": lines.assign(only_2050=20.0)}, "2050 年：まちの和が、全国か路線の和と違う"),
        ("まちが足りない", {"transit_municipalities": towns.iloc[1:]}, "まちの数か人口が、全国の値と違う"),
        ("全国の年ごとの値が違う", {"transit_edition": made["transit_edition"].assign(meta=[made["transit_edition"]["meta"].iloc[0].replace('"2030":30', '"2030":33')])}, "2030 年：まちの和が、全国か路線の和と違う"),
        ("列の並びが違う", {"transit_lines": lines[list(lines.columns)[::-1]]}, "transit_lines の列が決まりと違う"),
    )
    for name, change, wanted in broken:
        checks.add(any(wanted in problem for problem in db_tables.problems_of({**made, **change})), f"入れる前の確かめ：{name}")
    pairs = out.pairs
    checks.add("整数" in raises(lambda: db_tables.whole_trips(pairs.assign(weekday=[0.7, 0.0])), ValueError), "本数が整数にならなければ止まる（月〜金の合計）")
    checks.add("一部だけ" in raises(lambda: db_tables.whole_trips(pairs.assign(sunday=[np.nan, 3.0])), ValueError), "平日・土曜・日曜の一部だけ分からなければ止まる")
    checks.add("両方にある" in raises(lambda: db_tables.cell_rows(db_tables.Outputs(**{**out.__dict__, "empty_pairs": pairs.iloc[[0]]}), db_tables.line_numbers(out.lines)), ValueError), "人の住むセルと、住んでいないセルが重なれば止まる")
    checks.add("backtest" in raises(lambda: db_tables.edition(db_tables.Outputs(**{**out.__dict__, "history": '{"snapshot": "20261220"}'})), ValueError), "昔との比べが、別の日の時刻表のものなら止まる")
    checks.add("重なっている" in raises(lambda: db_tables.line_numbers(pd.DataFrame({"id": ["a", "a"]})), ValueError), "路線の id が重なれば止まる")


def square_cells(rows: Sequence[tuple[int, int, str, str, float]]) -> pd.DataFrame:
    """（行, 列, まち, 分け方, 人）→ 四角にまとめる前の表。"""
    cells = pd.DataFrame(rows, columns=["row", "col", "town", "kind", "people"])
    return cells.assign(one=cells["people"].where(cells["kind"] == "one", 0.0))


def check_squares(checks: Checks) -> None:
    """全国の地図の四角（`transit_squares.py`）。"""
    cells = square_cells([
        (0, 0, "02201", "many", 70.0), (0, 19, "02201", "one", 30.0), (19, 19, "01101", "one", 100.0),  # 1 つ目の四角：200 人のうち 130 人・まちは同数
        (20, 0, "02201", "many", 0.7), (39, 19, "02201", "one", 0.3),  # 2 つ目：ちょうど 30%（浮動小数点では 29.999…）
        (20, 20, "01101", "none", 100.0), (21, 21, "02201", "one", 59.9), (22, 22, "02201", "rail", 0.1),  # 3 つ目：37.4%。人の多いまちは 01101
        (40, 0, "02201", "rail", 5.0),
        (40, 20, "02201", "rail", 99.5), (41, 21, "02201", "one", 0.5),  # 5 つ目：0.5%（いるのに 0% と書かない）
    ])
    table = squares_map.squares(cells, 20)
    checks.equal(table[["y", "x", "percent", "town"]].values.tolist(), [[0, 0, 65, "01101"], [1, 0, 30, "02201"], [1, 1, 37, "01101"], [2, 0, 0, "02201"], [2, 1, 0.5, "02201"]], "四角：割合は切り捨て・ちょうどの割合は下がらない・1% に届かない割合は 0.5・まちは人の多いほう（同じなら小さいコード）")
    checks.add(abs(table["people"].sum() - cells["people"].sum()) < 1e-9 and abs(table["one"].sum() - cells["one"].sum()) < 1e-9, "四角：人の和が変わらない")
    checks.equal(json.dumps(squares_map.squares_json(table, 20, "2026-12-27")["municipalities"]), json.dumps({"01101": [0, 0, 65, 1, 1, 37], "02201": [1, 0, 30, 2, 0, 0, 2, 1, 0.5]}), "四角：まちごとに [行, 列, 割合] を並べる（整数に小数点を付けない）")
    checks.equal([squares_map.squares_json(table, 20, "2026-12-27")[key] for key in ("takenOn", "cellsPerSide")], ["2026-12-27", 20], "四角：時刻表を取った日と、四角の大きさ")
    spread = square_cells([(0, 0, "a", "many", 10.0), (0, 2, "a", "one", 30.0), (100, 100, "a", "many", 39.0), (0, 1, "b", "many", 1000.0)])
    points = squares_map.label_points(spread)
    checks.equal([round(float(points.at["a", "lon"]), 4), round(float(points.at["a", "lat"]), 4), int(points.at["b", "thousand"])], [round(100 + 2.0 / 320, 4), round(0.5 / 480, 4), 1], "まちの名前：人のいちばん多い四角の、住む人の重心（離れた集落に引っぱられない）・人口は千人")
    national = {"people": float(cells["people"].sum()), "one": float(cells["one"].sum())}
    checks.equal(squares_map.problems_of(cells, {20: table}, national, {"01101", "02201"}), [], "四角の確かめ：合っていれば通る")
    checks.add(any("1 路線だけの人" in problem for problem in squares_map.problems_of(cells, {20: table}, {**national, "one": national["one"] + 1}, {"01101", "02201"})), "四角の確かめ：全国の値と違えば見つける")
    checks.add(any("まちの表" in problem for problem in squares_map.problems_of(cells, {20: table}, national, {"01101"})), "四角の確かめ：まちが足りなければ見つける")


def main() -> int:
    checks = Checks()
    for check in (check_companies, check_line_names, check_versions, check_repository, check_licenses, check_fetch, check_tables, check_calendar, check_days, check_one_way, check_direction,
                  check_trips, check_doubles, check_stop_names, check_booked, check_long_haul, check_variants, check_links, check_same_companies, check_listed_twice, check_merged,
                  check_national_rows, check_decisions, check_checked_days, check_stopped,
                  check_audit, check_checked_lines, check_repeated, check_network, check_apart, check_stations, check_classes, check_summary, check_build, check_since_2010, check_since_2023,
                  check_shares, check_empty_cells, check_official_list, check_db_tables, check_squares):
        check(checks)
    print(f"\n{checks.total - checks.failed}/{checks.total} PASS")
    return 1 if checks.failed else 0


if __name__ == "__main__":
    raise SystemExit(main())

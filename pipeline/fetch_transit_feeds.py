"""バスの時刻表（GTFS）を、公開されている置き場から取る（2026-12-27・PR-1 データ）。一覧の読み方は `transit_sources.py`。

| 何を | どこから | 数・大きさ（2026-12-27） |
|---|---|---|
| feeds：いまの時刻表 | ODPT・GTFS データリポジトリ・市町村や県、協会、会社のサイト・予約制の交通 | zip 約 930・約 240MB |
| past：4 年前の時刻表（いま無い停留所が、無くなったのかを見分ける・昔と比べる） | GTFS データリポジトリに残っている過去の版 | zip 約 190・約 20MB |
| national：国のバスルート（2011 年度・曜日ごとの本数。昔と比べる） | 国土数値情報 N07 | zip 1・約 320MB |

    python3 pipeline/fetch_transit_feeds.py                  # 今日のフォルダへ、まだ無いものだけ取る（はじめは約 12 分・途中で止めても続きから）
    python3 pipeline/fetch_transit_feeds.py --list           # 取らずに、置き場と許諾ごとの数と、取らない理由だけ見る
    python3 pipeline/fetch_transit_feeds.py --only past      # feeds・past・national のどれかだけ
    python3 pipeline/fetch_transit_feeds.py --check          # 取ったものを読み直し、前に取った日の記録と比べる（通信しない）

保存先は `data/transit_raw/<取った日>/`（gitignore）：一覧（`registry/`）・zip（`feeds/`）・記録（`manifest.json`：許諾・出典・有効期間・取った日時・sha256・
取らなかった理由）。`/data` の画面に出す一覧と出典は、この記録から作る（`build_transit.py`）。

- **許諾の一覧（`transit_rules.ALLOWED_LICENSES`）に無いものは取らない**
- その場で中身を見て、GTFS として読めなければ保存しない（「見つかりません」の画面が zip の名前で落ちてくることがある）
- **1 つでも取れなければ、終わりの番号（exit code）を 1 にする**。取れなかった会社は国のデータで数えることになり、黙って値がずれるため
  （`build_transit.py` も止まる）。もう一度動かせば、取れなかったものだけ取り直す
- **前に取った日にあった路線が消えていれば知らせる**：会社が自分で公開を始めて、市のフィードからその会社の路線が抜けることがある
  （2026-12-21 の流山市）。無くなったのか、置き場が変わったのかを、作者のメモを読んで確かめる
- ODPT の基本ライセンスのデータは鍵が要る（`.env` の `ODPT_ACCESS_TOKEN`）。**鍵と、鍵の入った URL は出さない**——失敗の理由は、型と HTTP の状態だけ
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import ssl
import sys
import time
from collections import Counter
from collections.abc import Iterable, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, dataclass
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlsplit

import requests
from requests.adapters import HTTPAdapter

sys.path.insert(0, str(Path(__file__).resolve().parent))
from gtfs_counts import read_lines  # noqa: E402
from gtfs_tables import REQUIRED_TABLES, STOPS_ONLY, FeedError, open_archive  # noqa: E402
from transit_rules import (  # noqa: E402
    ALLOWED_LICENSES,
    BOOKED_FEEDS,
    GTFS_REPOSITORY_FEEDS_URL,
    GTFS_REPOSITORY_FILES_URL,
    NATIONAL_ROUTES_2011_URL,
    NATIONAL_ROUTES_2011_ZIP,
    ODPT_RESOURCES_URL,
    ODPT_TOKEN_NAME,
    ODPT_TOKEN_PARAM,
    PAST_DIR,
    PAST_WINDOW,
    RAW_DIR,
    ROOT,
    SITE_FEEDS_CSV,
    WINDOW,
)
from transit_sources import FLEX, Feed, lapsed_feeds, odpt_feeds, refusal, repository_feeds, site_feeds, with_license_name  # noqa: E402

JST = timezone(timedelta(hours=9))
#: 取りに行くときの名乗り。一般的な書き方だけにして、個人の名前や連絡先は入れない。
HEADERS = {"User-Agent": "Mozilla/5.0 (compatible; generic-client)"}
TIMEOUT_S = 120
RETRIES = 3
RETRY_WAIT_S = 4.0
#: 同じ相手へ、1 つ取るごとに空ける間隔。相手がちがえば並べて取る。
INTERVAL_S = 0.8
HOSTS_IN_PARALLEL = 4
PROGRESS_EVERY = 100
#: Python の既定より古い暗号でしかつながらないサイト（山口県のデータカタログ）。証明書は、ほかと同じに確かめる。
OLD_CIPHER_SITES: tuple[str, ...] = ("https://yamaguchi-opendata.jp/",)
#: 「消えた路線」を知らせる、フィードごとの行の上限と、作者のメモを出す長さ。
SHOW_LOST, SHOW_NOTE = 6, 120
#: 作者のメモにこの言葉があれば、予約制や、乗れる人の限られるバスかもしれない（`transit_rules.BOOKED_FEEDS`・`SKIPPED_DATASETS` に書くかを人が見る）。
LOOK_AT = re.compile("予約制|予約運行|利用対象|対象者|限定")
TOKEN_LINE = re.compile(rf"\s*(?:export\s+)?{ODPT_TOKEN_NAME}\s*=\s*[\"']?([^\"'\s#]+)")
OK = "ok"
#: 取れなかったときの記録の頭（後ろに理由）。
NOT_TAKEN = "取れない"


@dataclass(frozen=True)
class Taken:
    """フィード 1 つの記録。`status` は `ok` か、取らなかった（取れなかった）理由。"""

    feed: Feed
    status: str
    fetched_at: str = ""
    sha256: str = ""
    size: int = 0


# --- 通信 --------------------------------------------------------------------------------------------


def odpt_token() -> str:
    """`.env` から ODPT の鍵を読む（値は決して出さない）。"""
    env = ROOT / ".env"
    lines = env.read_text(encoding="utf-8").splitlines() if env.exists() else []
    found = next((match.group(1) for line in lines if (match := TOKEN_LINE.match(line))), None)
    if found is None:
        raise SystemExit(f"{ODPT_TOKEN_NAME} が .env にありません（ODPT の基本ライセンスのデータに要ります）")
    return found


def reason(error: BaseException) -> str:
    """失敗の言い方。requests の例外の文には URL（鍵を含みうる）が入るので、型と HTTP の状態だけにする。"""
    if isinstance(error, requests.HTTPError) and error.response is not None:
        return f"HTTP {error.response.status_code}"
    return str(error) if isinstance(error, FeedError) else type(error).__name__


class OldCiphers(HTTPAdapter):
    """OpenSSL のふつうの暗号の一覧でつなぐ（Python の既定は、それより狭い）。"""

    def init_poolmanager(self, *args: object, **options: object) -> None:
        context = ssl.create_default_context()
        context.set_ciphers("DEFAULT")
        super().init_poolmanager(*args, ssl_context=context, **options)


def opened_session() -> requests.Session:
    session = requests.Session()
    for site in OLD_CIPHER_SITES:
        session.mount(site, OldCiphers())
    return session


def download(url: str, params: dict[str, str] | None = None) -> bytes:
    """1 つ取る。つながらないとき・相手の都合（5xx）のときだけ、間を空けてやり直す。"""
    for attempt in range(1, RETRIES + 1):
        try:
            with opened_session() as session:
                response = session.get(url, params=params, headers=HEADERS, timeout=TIMEOUT_S)
            response.raise_for_status()
            return response.content
        except requests.HTTPError as error:
            if error.response is None or error.response.status_code < 500 or attempt == RETRIES:
                raise
        except requests.RequestException:
            if attempt == RETRIES:
                raise
        time.sleep(RETRY_WAIT_S * attempt)
    raise AssertionError("ここには来ない")


# --- 一覧 --------------------------------------------------------------------------------------------


def registry(folder: Path, name: str, url: str, params: dict[str, str] | None = None) -> object:
    """置き場の一覧（JSON）。取ったものを `registry/` に残し、2 度目からはそれを読む。"""
    path = folder / "registry" / f"{name}.json"
    if not path.exists():
        payload = download(url, params)
        json.loads(payload)  # 壊れていれば残さない
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(payload)
    return json.loads(path.read_text(encoding="utf-8"))


def repository_list(folder: Path, name: str, url: str, params: dict[str, str] | None = None) -> list[dict[str, str]]:
    """GTFS データリポジトリの一覧。"""
    body = registry(folder, name, url, params)
    if not isinstance(body, dict) or not isinstance(body.get("body"), list):
        raise SystemExit(f"GTFS データリポジトリの一覧の形が変わった: {name}")
    return body["body"]


def current_feeds(folder: Path, today: date) -> list[Feed]:
    """いまの時刻表のフィード（4 つの置き場ぶん）。"""
    target = WINDOW[0]
    resources = registry(folder, "odpt_resources", ODPT_RESOURCES_URL)
    if not isinstance(resources, list):
        raise SystemExit("ODPT の一覧の形が変わった")
    on_target = repository_list(folder, f"repository_files_{target:%Y%m%d}", GTFS_REPOSITORY_FILES_URL, {"target_date": target.isoformat()})
    current = repository_list(folder, "repository_files", GTFS_REPOSITORY_FILES_URL)
    feeds = repository_list(folder, "repository_feeds", GTFS_REPOSITORY_FEEDS_URL)
    known = {(item["organization_id"], item["feed_id"]) for item in [*on_target, *current]}
    repository = [*repository_feeds(on_target, current, feeds, target, today), *lapsed_feeds(feeds, known, today)]
    return [*odpt_feeds(resources, target, today), *repository, *site_feeds(SITE_FEEDS_CSV)]


def past_feeds(folder: Path, today: date) -> list[Feed]:
    """4 年前の時刻表：GTFS データリポジトリに残っている、その日に有効だった版。"""
    target = PAST_WINDOW[0]
    files = repository_list(folder, f"repository_files_{target:%Y%m%d}", GTFS_REPOSITORY_FILES_URL, {"target_date": target.isoformat()})
    return repository_feeds(files, [], repository_list(folder, "repository_feeds", GTFS_REPOSITORY_FEEDS_URL), target, today)


# --- 取る --------------------------------------------------------------------------------------------


def take(feed: Feed, folder: Path, token: str | None) -> Taken:
    """1 つ取って確かめ、読めたものだけ `feeds/<鍵>.zip` に置く。"""
    refused = refusal(feed)
    if refused is not None:
        return Taken(feed, refused)
    target = folder / "feeds" / f"{feed.key}.zip"
    part = target.with_suffix(".part")
    try:
        part.write_bytes(download(feed.url, {ODPT_TOKEN_PARAM: token} if feed.needs_token and token else None))
        open_archive(part, STOPS_ONLY if feed.source == FLEX else REQUIRED_TABLES).close()
    except (requests.RequestException, FeedError) as error:
        part.unlink(missing_ok=True)
        return Taken(feed, f"{NOT_TAKEN}: {reason(error)}")
    part.replace(target)
    return record(feed, target)


def record(feed: Feed, path: Path) -> Taken:
    """取ったファイルの記録。取った日時は、ファイルの日時（続きから取っても変わらない）。"""
    payload = path.read_bytes()
    taken_at = datetime.fromtimestamp(path.stat().st_mtime, JST).isoformat(timespec="seconds")
    return Taken(with_license_name(feed), OK, taken_at, hashlib.sha256(payload).hexdigest(), len(payload))


def taken_versions(folder: Path) -> dict[str, tuple[str, str]]:
    """前に取ったときの記録：鍵 → （URL, 版）。記録がまだ無ければ空。"""
    return {row["key"]: (row["url"], row["version"]) for row in read_manifest(folder)} if (folder / "manifest.json").exists() else {}


def take_all(feeds: Sequence[Feed], folder: Path) -> list[Taken]:
    """相手（ホスト）ごとに順に、相手どうしは並べて取る。もうあるものは取り直さない（選んだ版が前と違えば取り直す）。"""
    (folder / "feeds").mkdir(parents=True, exist_ok=True)
    before = taken_versions(folder)
    kept = [feed for feed in feeds if refusal(feed) is None and before.get(feed.key, (feed.url, feed.version)) == (feed.url, feed.version)]
    done = [record(feed, path) for feed in kept if (path := folder / "feeds" / f"{feed.key}.zip").exists()]
    known = {taken.feed.key for taken in done}
    waiting = [feed for feed in feeds if feed.key not in known]
    token = odpt_token() if any(feed.needs_token and refusal(feed) is None for feed in waiting) else None
    hosts: dict[str, list[Feed]] = {}
    for feed in waiting:
        hosts.setdefault(urlsplit(feed.url).netloc, []).append(feed)
    print(f"取得済み {len(done)}・これから {len(waiting)}（相手 {len(hosts)}）", flush=True)
    with ThreadPoolExecutor(HOSTS_IN_PARALLEL) as pool:
        groups = pool.map(lambda group: [take_politely(feed, folder, token) for feed in group], hosts.values())
        fresh = [taken for group in groups for taken in group]
    return sorted([*done, *fresh], key=lambda taken: taken.feed.key)


def take_politely(feed: Feed, folder: Path, token: str | None) -> Taken:
    taken = take(feed, folder, token)
    if taken.status == OK:
        time.sleep(INTERVAL_S)
    return taken


# --- 記録と、前に取った日との比べ -----------------------------------------------------------------------------


def write_manifest(folder: Path, taken: Iterable[Taken]) -> None:
    rows = [{**asdict(item.feed), "status": item.status, "fetched_at": item.fetched_at, "sha256": item.sha256, "size": item.size} for item in taken]
    text = json.dumps({"written_at": datetime.now(JST).isoformat(timespec="seconds"), "feeds": rows}, ensure_ascii=False, indent=1)
    (folder / "manifest.json").write_text(text + "\n", encoding="utf-8")


def read_manifest(folder: Path) -> list[dict[str, str]]:
    path = folder / "manifest.json"
    if not path.exists():
        raise SystemExit(f"{path.relative_to(ROOT)} がありません（先に python3 pipeline/fetch_transit_feeds.py）")
    return json.loads(path.read_text(encoding="utf-8"))["feeds"]


def snapshots() -> list[Path]:
    """取った日のフォルダ（古い順）。"""
    return sorted(path for path in RAW_DIR.glob("[0-9]" * 8) if (path / "manifest.json").exists())


def feed_lines(folder: Path, key: str) -> set[tuple[str, str]]:
    """フィードの、事業者 × 路線。読めなければ空。"""
    try:
        with open_archive(folder / "feeds" / f"{key}.zip") as archive:
            lines = read_lines(archive, key)
    except (FeedError, FileNotFoundError):
        return set()
    return set(zip(lines["agency"], lines["line"], strict=True))


def lost_lines(before: Path, after: Path) -> dict[str, list[tuple[str, str]]]:
    """前に取った日にあって、いま無い路線（フィードごと）。フィードがまるごと無くなった・読めなくなったときは、全部の路線。"""
    ok_before = {row["key"] for row in read_manifest(before) if row["status"] == OK}
    lost = {key: sorted(feed_lines(before, key) - feed_lines(after, key)) for key in sorted(ok_before)}
    return {key: lines for key, lines in lost.items() if lines}


def report_lost(folder: Path, taken: Sequence[dict[str, str]]) -> None:
    """前に取った日から消えた路線を出す。"""
    earlier = [path for path in snapshots() if path.name < folder.name]
    if not earlier:
        return
    notes = {row["key"]: row["note"] for row in taken}
    lost = lost_lines(earlier[-1], folder)
    print(f"前に取った日（{earlier[-1].name}）にあって、いま無い路線のあるフィード {len(lost)}：無くなったのか、置き場や名前が変わったのかを確かめる")
    for key, lines in lost.items():
        shown = "、".join(line for _, line in lines[:SHOW_LOST]) + ("…" if len(lines) > SHOW_LOST else "")
        print(f"  {key}（{len(lines)}）{shown}｜メモ: {notes.get(key, '（いまは無い）')[:SHOW_NOTE]}")


def report(folder: Path, taken: Sequence[dict[str, str]]) -> int:
    """置き場ごとの数・取らなかったもの・人が見るメモ・前に取った日から消えた路線を出す。返り値は、取れなかったフィードの数。"""
    print("取れた:", dict(Counter(f"{row['source']} {row['license']}" for row in taken if row["status"] == OK)))
    for row in taken:
        if row["status"] != OK:
            print(f"  取らない・取れない  {row['key']}: {row['status']}")
        elif row["source"] != FLEX and row["key"] not in BOOKED_FEEDS and LOOK_AT.search(row["note"]):
            print(f"  メモを見る  {row['key']}: {row['note'][:SHOW_NOTE]}")
    report_lost(folder, taken)
    failed = sum(row["status"].startswith(NOT_TAKEN) for row in taken)
    if failed:
        print(f"取れなかったフィードが {failed} ある。もう一度動かすと、取れなかったものだけ取り直す")
    return failed


# --- 実行 --------------------------------------------------------------------------------------------


def show_list(feeds: Sequence[Feed]) -> None:
    allowed = [feed for feed in feeds if refusal(feed) is None]
    print(f"取る {len(allowed)}:", dict(Counter(f"{feed.source} {ALLOWED_LICENSES[feed.license].name}" for feed in allowed)))
    for feed in feeds:
        if (refused := refusal(feed)) is not None:
            print(f"  取らない  {feed.key}: {refused}")


def fetch_national() -> None:
    """国のバスルート（N07・2011 年度）。1 つだけなので、あれば取らない。"""
    if NATIONAL_ROUTES_2011_ZIP.exists():
        print(f"取得済み: {NATIONAL_ROUTES_2011_ZIP.relative_to(ROOT)}")
        return
    NATIONAL_ROUTES_2011_ZIP.parent.mkdir(parents=True, exist_ok=True)
    NATIONAL_ROUTES_2011_ZIP.write_bytes(download(NATIONAL_ROUTES_2011_URL))
    print(f"取った: {NATIONAL_ROUTES_2011_ZIP.relative_to(ROOT)}")


def arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--only", choices=("feeds", "past", "national"), default="feeds", help="何を取るか（既定はいまの時刻表）")
    parser.add_argument("--snapshot", default=f"{datetime.now(JST):%Y%m%d}", help="置くフォルダの名前（既定は今日の日付）")
    parser.add_argument("--list", action="store_true", help="取らずに、数と取らない理由だけ見る")
    parser.add_argument("--check", action="store_true", help="取ったものを読み直し、前に取った日と比べる（通信しない）")
    return parser.parse_args()


def main() -> int:
    args = arguments()
    if args.only == "national":
        fetch_national()
        return 0
    folder = PAST_DIR / f"{PAST_WINDOW[0]:%Y%m%d}" if args.only == "past" else RAW_DIR / args.snapshot
    if not args.check:
        today = datetime.now(JST).date()
        feeds = past_feeds(folder, today) if args.only == "past" else current_feeds(folder, today)
        if args.list:
            show_list(feeds)
            return 0
        write_manifest(folder, take_all(feeds, folder))
    return 1 if report(folder, read_manifest(folder)) else 0


if __name__ == "__main__":
    raise SystemExit(main())

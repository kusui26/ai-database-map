"""時刻表（GTFS）の置き場ごとの一覧の読み方（2026-12-27・PR-1 データ）。取りに行くのは `fetch_transit_feeds.py`。

| 置き場 | 一覧 | 許諾 |
|---|---|---|
| ODPT（公共交通オープンデータセンター） | データの一覧の API。1 つのデータに、いくつもの版がある | CC BY・CC0・基本ライセンス（鍵が要る） |
| GTFS データリポジトリ | 「この日に有効なファイル」とフィードの一覧の API | CC BY・CC0 |
| 市町村・県・協会・会社のサイト、予約制の交通、ODPT のカタログにだけあるもの | `transit_site_feeds.csv`（1 つずつ確かめた表） | CC BY・CC0・基本ライセンス |

**版の選び方**：数える期間（`transit_rules.WINDOW`）のはじめの日に使われているはずの版。先の日の版がもう載っていれば、それを使う。
年末で期限が切れる版しか無ければ、いまの版を使う（期間の外なので、終わりに近い週で数える・`gtfs_days.py`）。リポジトリで、有効なファイルが
無くなったフィードは、終わりから 1 年までなら最後のファイルを使う。「終わった」と書いてあるフィードは使わない。

**許諾の一覧（`ALLOWED_LICENSES`）に無いものは取らない。** 外した理由は記録（`manifest.json`）に残す。
"""

from __future__ import annotations

import csv
import re
from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import date, timedelta
from pathlib import Path

from transit_rules import (
    ALLOWED_LICENSES,
    GTFS_REPOSITORY_LAST_FILE_URL,
    GTFS_REPOSITORY_PAGE,
    ODPT_TOKEN_PARAM,
    SKIPPED_DATASETS,
    STALE_AFTER_DAYS,
)

ODPT, REPOSITORY, SITE, FLEX = "odpt", "repo", "site", "flex"
#: `transit_site_feeds.csv` の `kind` → 置き場。
SITE_KINDS: dict[str, str] = {"gtfs": SITE, "odpt": ODPT, "flex": FLEX}
#: 同じ中身が 2 つの置き場にあるとき、先に使う順。
SOURCE_ORDER: tuple[str, ...] = (ODPT, REPOSITORY, SITE)
GTFS_FORMATS: frozenset[str] = frozenset({"GTFS/GTFS-JP", "GTFS-Flex"})
#: 基本ライセンスのデータの URL の末尾に、鍵を入れる欄が付いている（`&acl:consumerKey=`）。鍵の無い形にして持つ。
TOKEN_SLOT = re.compile(rf"[?&]{re.escape(ODPT_TOKEN_PARAM)}=.*$")
ODPT_PAGE = "https://ckan.odpt.org/dataset/"
NOT_IN_KEY = re.compile(r"[^0-9A-Za-z_\-]")
#: 終わりの日の書いていない版の、終わりの日。
FAR_FUTURE = "9999-99-99"
#: これより短い版は、年末年始などの特別な時刻表とみて「いまの版」にしない。
SHORT_VERSION_DAYS = 28


@dataclass(frozen=True)
class Feed:
    """取るフィード 1 つ。`license` は `ALLOWED_LICENSES` の鍵。`url` に ODPT の鍵は入れない（`needs_token` なら取るときに足す）。

    まだ始まっていない版しか無いデータは、`url` を空にして残す（`refusal` がわけを言う。取り直すときに気付けるように）。`ended` は、置き場に
    「終わった」と書いてあるものの、終わった日。
    """

    key: str
    source: str
    operator: str
    name: str
    url: str
    page: str
    license: str
    credit_url: str = ""
    valid_from: str = ""
    valid_to: str = ""
    version: str = ""
    note: str = ""
    needs_token: bool = False
    ended: str = ""


def feed_key(*parts: str) -> str:
    """ファイルの名前にする鍵（`odpt__KochiPref__akicitygenkibus`）。"""
    return "__".join(NOT_IN_KEY.sub("_", part) for part in parts)


def one_line(text: str | None, limit: int = 300) -> str:
    """作者のメモを 1 行にする（記録に残すため）。"""
    return " ".join((text or "").split())[:limit]


# --- ODPT --------------------------------------------------------------------------------------------


def _day(text: str | None, missing: str) -> str:
    return (text or missing)[:10]


@dataclass(frozen=True)
class _Version:
    """ODPT のデータの版 1 つ。`starts` は公開の開始日、`until` は中の時刻表の終わりの日（書いていなければ、ずっと先）。"""

    raw: Mapping[str, str | None]
    starts: str
    valid_from: str
    until: str

    @staticmethod
    def of(raw: Mapping[str, str | None]) -> _Version:
        starts = _day(raw.get("start_at"), "0000-00-00")
        return _Version(raw, starts, max(starts, _day(raw.get("feed_start_date"), starts)), _day(raw.get("feed_end_date"), FAR_FUTURE))

    def covers(self, day: date) -> bool:
        return self.valid_from <= day.isoformat() <= self.until

    @property
    def is_short(self) -> bool:
        """年末年始だけのような、短い間の版か。"""
        if self.until == FAR_FUTURE or self.valid_from == "0000-00-00":
            return False
        return days_long(self.valid_from, self.until) < SHORT_VERSION_DAYS


def choose_version(versions: Sequence[Mapping[str, str | None]], target: date, today: date) -> Mapping[str, str | None] | None:
    """`target` の日に使われているはずの版。

    いまの版（もう始まっている、短くない版のうち、いちばん新しいもの）か、それより新しい版の中から、`target` の日が入るいちばん新しいもの。
    無ければいまの版。**いまの版より古い版には戻らない**——古い版の有効期間が、先の日まで書いてあることがある。`target` より後に始まる版しか無ければ None。
    """
    dated = sorted((_Version.of(raw) for raw in versions if raw.get("url")), key=lambda version: version.starts)
    started = [version for version in dated if version.starts <= today.isoformat()]
    current = ([version for version in started if not version.is_short] or started)[-1:]
    since = current[0].starts if current else ""
    newer = [version for version in dated if version.starts >= since and version.covers(target)]
    chosen = newer or current
    return chosen[-1].raw if chosen else None


def first_version(versions: Sequence[Mapping[str, str | None]]) -> Mapping[str, str | None] | None:
    """いちばん早く始まる版（どれもまだ始まっていないとき、いつからかを記録するため）。url は空にする。"""
    dated = sorted((raw for raw in versions if raw.get("url")), key=lambda raw: _Version.of(raw).valid_from)
    return {**dated[0], "url": ""} if dated else None


def odpt_feed(organization: Mapping[str, object], dataset: Mapping[str, object], version: Mapping[str, str | None]) -> Feed:
    """ODPT のデータの版 1 つ → フィード。"""
    license_name, page = str(dataset["license_type"]), str(organization.get("url_ja") or "")
    return Feed(
        key=feed_key(ODPT, str(organization["label"]), str(dataset["label"])), source=ODPT, operator=str(organization["name_ja"]), name=str(dataset["name_ja"]),
        url=TOKEN_SLOT.sub("", str(version["url"])), page=page or ODPT_PAGE, license=license_name, credit_url=page,
        valid_from=_day(version.get("feed_start_date"), ""), valid_to=_day(version.get("feed_end_date"), ""), version=_day(version.get("start_at"), ""),
        note=one_line(version.get("explain_ja") or str(dataset.get("explain_ja") or "")), needs_token=license_name == "ODPT基本",
    )


def odpt_feeds(resources: Iterable[Mapping[str, object]], target: date, today: date) -> list[Feed]:
    """ODPT のデータの一覧 → フィード（GTFS のものだけ・データごとに 1 つの版）。"""
    datasets = [(organization, dataset) for organization in resources for dataset in organization["datasets"]]  # type: ignore[union-attr]
    chosen = [
        (organization, dataset, choose_version(dataset["dataresource"], target, today) or first_version(dataset["dataresource"]))
        for organization, dataset in datasets if dataset["format_type"] in GTFS_FORMATS
    ]
    return [odpt_feed(organization, dataset, version) for organization, dataset, version in chosen if version is not None]


# --- GTFS データリポジトリ ---------------------------------------------------------------------------------


def days_long(start: str, end: str) -> int:
    """有効期間の長さ（日）。"""
    return (date.fromisoformat(end) - date.fromisoformat(start)).days


def goes_back(target: Mapping[str, str], current: Mapping[str, str] | None) -> bool:
    """`target` の日に有効なファイルが、いまのファイルより前に登録されたものか。いまのファイルが年末年始などの短い版なら、戻ってよい。"""
    if current is None or target["file_published_at"] >= current["file_published_at"]:
        return False
    return days_long(current["file_from_date"], current["file_to_date"]) >= SHORT_VERSION_DAYS


def ended_on(feed: Mapping[str, object], target: date, today: date) -> str:
    """リポジトリに「終わった」と書いてあるフィードの、終わった日（`target` の日より前のものだけ。日が書いていなければ、今日とみる）。"""
    if not feed.get("feed_is_discontinued"):
        return ""
    ended = str(feed.get("feed_discontinued_date") or today.isoformat())
    return ended if ended < target.isoformat() else ""


def lapsed_feeds(feeds: Iterable[Mapping[str, object]], known: Collection[tuple[str, str]], today: date) -> list[Feed]:
    """有効なファイルが無くなったフィードの、最後のファイル。期間の更新を忘れているだけのものが多いので、終わりから `STALE_AFTER_DAYS` 日までは使う。"""
    oldest, found = (today - timedelta(STALE_AFTER_DAYS)).isoformat(), []
    for feed in feeds:
        ids, until = (str(feed["organization_id"]), str(feed["feed_id"])), str(feed.get("latest_feed_end_date") or "")
        if ids not in known and not feed.get("feed_is_discontinued") and oldest <= until < today.isoformat():
            place = {"organization": ids[0], "feed": ids[1]}
            found.append(Feed(
                key=feed_key(REPOSITORY, *ids), source=REPOSITORY, operator=str(feed["organization_name"]), name=str(feed["feed_name"]),
                url=GTFS_REPOSITORY_LAST_FILE_URL.format(**place), page=GTFS_REPOSITORY_PAGE.format(**place), license=str(feed["feed_license"]),
                credit_url=str(feed.get("organization_web_url") or ""), valid_from=str(feed.get("latest_feed_start_date") or ""), valid_to=until,
                version=str(feed.get("last_published_at") or ""), note=one_line(str(feed.get("feed_memo") or "")),
            ))
    return found


def repository_feeds(
    on_target: Iterable[Mapping[str, str]], current: Iterable[Mapping[str, str]], feeds: Iterable[Mapping[str, object]], target: date, today: date,
) -> list[Feed]:
    """リポジトリの一覧 → フィード。`target` の日に有効なファイルを先に使い、無ければいまのファイル。許諾とメモはフィードの一覧から。"""
    about = {(str(feed["organization_id"]), str(feed["feed_id"])): feed for feed in feeds}
    files = {(item["organization_id"], item["feed_id"]): item for item in current}
    files |= {ids: item for item in on_target if not goes_back(item, files.get(ids := (item["organization_id"], item["feed_id"])))}
    return [
        Feed(
            key=feed_key(REPOSITORY, *ids), source=REPOSITORY, operator=item["organization_name"], name=item["feed_name"], url=item["file_url"],
            page=item["feed_page_url"], license=item["feed_license_id"], credit_url=item.get("organization_web_url") or "",
            valid_from=item["file_from_date"], valid_to=item["file_to_date"], version=item["file_uid"],
            note=one_line(str(about.get(ids, {}).get("feed_memo") or "")), ended=ended_on(about.get(ids, {}), target, today),
        )
        for ids, item in sorted(files.items())
    ]


# --- サイトの表 ---------------------------------------------------------------------------------------------


def site_feeds(path: Path) -> list[Feed]:
    """`transit_site_feeds.csv` → フィード。`kind` は gtfs（サイト）・odpt（ODPT のカタログにだけあるもの）・flex（予約制の交通）。"""
    with path.open(encoding="utf-8", newline="") as handle:
        rows = list(csv.DictReader(handle))
    return [
        Feed(
            key=feed_key(SITE_KINDS[row["kind"]], row["key"].removeprefix(f"{FLEX}_")), source=SITE_KINDS[row["kind"]], operator=row["operator"],
            name=row["operator"], url=row["url"], page=row["page"], license=row["license"], credit_url=row["credit_url"],
            version=f"許諾を確かめた日 {row['checked_on']}", note=row["note"], needs_token=row["needs_token"] == "1",
        )
        for row in rows
    ]


# --- 使えるか ------------------------------------------------------------------------------------------------


def refusal(feed: Feed) -> str | None:
    """取らない理由。取ってよければ None。"""
    if feed.license not in ALLOWED_LICENSES:
        return f"許諾が一覧に無い（{feed.license}）"
    if not feed.url:
        return f"まだ始まっていない（{max(feed.valid_from, feed.version)} から）"
    if feed.ended:
        return f"置き場に、終わったと書いてある（{feed.ended}）"
    return SKIPPED_DATASETS.get(feed.key)


def with_license_name(feed: Feed) -> Feed:
    """一覧の書き方（「ODPT基本」など）を、外に出すときの名前にそろえる。"""
    return replace(feed, license=ALLOWED_LICENSES[feed.license].name)

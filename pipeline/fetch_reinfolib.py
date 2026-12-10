"""不動産情報ライブラリの中古マンション等の CSV を、公式サイトの画面から落とす（2026-12-10・PR-1 データ・計画書 §2.2・D-1）。

「不動産価格（取引価格・成約価格）情報の検索・ダウンロード」の画面を、画面を出さないブラウザ（Playwright の Chromium）で開き、
人と同じ手順で選んでダウンロードボタンを押す：地域「全都道府県」・価格情報区分 2 つ（取引価格情報・成約価格情報）・種類
「中古マンション等」・時期は最初の四半期（2005 年第 3 四半期）から、画面で選べるいちばん新しい四半期まで。

- 押すのは画面の部品だけで、1 回の更新に 1 回。**画面の裏の API は直接たたかない**（利用規約 第 6 条⑥）
- 落とし先は `data/reinfolib/condo_<始め>_<終わり>.zip`（gitignore）と、同じ名前の `.json`（いつ・何を選んだか・sha256）
- いちばん新しい四半期の zip がもうあれば何もしない（`--force` で落とし直す）
- 画面の形が変わって部品が見つからなければ止まり、手で落とす手順を出す

    python3 pipeline/fetch_reinfolib.py           # 新しい四半期があれば落とす（数十秒）
    python3 pipeline/fetch_reinfolib.py --check   # 落とさずに、画面で選べるいちばん新しい四半期だけ見る
    python3 pipeline/fetch_reinfolib.py --force   # 同じ四半期でも落とし直す

使うには Playwright（`pipeline/requirements.txt`）と Chromium（`python3 -m playwright install chromium`）。
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

from playwright.sync_api import Error as PlaywrightError
from playwright.sync_api import Page, sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parent))
from condo_parse import CsvShapeError, csv_members, parse_quarter_label, quarter_code, quarter_index, quarter_label, read_member  # noqa: E402
from condo_rules import (  # noqa: E402
    ALL_PREFECTURES_LABEL,
    AREA_CONDITION_ADDRESS,
    BUTTON_DOWNLOAD,
    CHECK_CLOSED_PRICE,
    CHECK_TRANSACTION_PRICE,
    HEADER,
    KIND_LABEL,
    PAGE_URL,
    RAW_DIR,
    SELECT_KIND,
    SELECT_PREFECTURE,
    SELECT_SEASON_FROM,
    SELECT_SEASON_TO,
    SOURCE_START,
)

JST = timezone(timedelta(hours=9))
PAGE_TIMEOUT_MS = 60_000
#: 全国・全期間の zip を作る時間（2026-12-10 は 9.6 秒）。余裕をみる。
DOWNLOAD_TIMEOUT_MS = 600_000
MANUAL_STEPS = (
    f"手で落とす手順：{PAGE_URL} を開き、地域「{ALL_PREFECTURES_LABEL}」・価格情報区分 2 つ・種類「{KIND_LABEL}」・"
    f"時期「{quarter_label(quarter_index(*SOURCE_START['torihiki']))}」〜いちばん新しい四半期を選んで「ダウンロード」。"
    f"落ちた zip を {RAW_DIR}/condo_<始め>_<終わり>.zip（例 condo_20053_20262.zip）に置く"
)


class PageChanged(RuntimeError):
    """画面の部品が見つからない・選べない（画面の形が変わった）。"""


def option_labels(page: Page, selector: str) -> list[str]:
    labels = page.locator(f"{selector} option").all_inner_texts()
    if not labels:
        raise PageChanged(f"選択肢が無い: {selector}")
    return [label.strip() for label in labels]


def season_range(page: Page) -> tuple[int, int]:
    """時期の選択肢から（いちばん古い, いちばん新しい）四半期。最初の四半期が選べなければ止める。"""
    seasons = [index for label in option_labels(page, SELECT_SEASON_TO) if (index := parse_quarter_label(label)) is not None]
    first = quarter_index(*SOURCE_START["torihiki"])
    if not seasons or first not in seasons:
        raise PageChanged(f"時期の選択肢に {quarter_label(first)} が無い")
    return first, max(seasons)


def open_page(page: Page) -> tuple[int, int]:
    page.goto(PAGE_URL, wait_until="networkidle", timeout=PAGE_TIMEOUT_MS)
    page.wait_for_selector(SELECT_SEASON_TO, timeout=PAGE_TIMEOUT_MS)
    return season_range(page)


def choose(page: Page, first: int, latest: int) -> None:
    """人と同じ順に選ぶ：住所から・全都道府県・2 つの情報・中古マンション等・時期。"""
    page.check(AREA_CONDITION_ADDRESS)
    page.select_option(SELECT_PREFECTURE, label=ALL_PREFECTURES_LABEL)
    for checkbox in (CHECK_TRANSACTION_PRICE, CHECK_CLOSED_PRICE):
        if not page.is_checked(checkbox):
            page.check(checkbox)
    page.select_option(SELECT_KIND, label=KIND_LABEL)
    page.select_option(SELECT_SEASON_FROM, label=quarter_label(first))
    page.select_option(SELECT_SEASON_TO, label=quarter_label(latest))


def zip_path_of(first: int, latest: int) -> Path:
    return RAW_DIR / f"condo_{quarter_code(first)}_{quarter_code(latest)}.zip"


def check_zip(path: Path) -> int:
    """落とした zip を確かめる：47 都道府県の CSV・列の並び（1 つ目のファイル）。CSV の数を返す。"""
    with zipfile.ZipFile(path) as archive:
        members = csv_members(archive)
        read_member(archive, members[0])
    return len(members)


def sha256_of(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def keep_aside(dest: Path) -> Path:
    """形の違う zip を `.zip.bad` に移す（中を調べられるように残しつつ、次の取得で「取得済み」と見なさない）。"""
    aside = dest.with_suffix(".zip.bad")
    dest.replace(aside)
    return aside


def download(page: Page, first: int, latest: int, dest: Path) -> dict:
    """選んでダウンロードボタンを押し、`dest` に保存する。記録（.json の中身）を返す。形が違えば `.zip.bad` に移して止める。"""
    choose(page, first, latest)
    started = datetime.now(JST)
    with page.expect_download(timeout=DOWNLOAD_TIMEOUT_MS) as info:
        page.click(BUTTON_DOWNLOAD)
    info.value.save_as(dest)
    try:
        csv_files = check_zip(dest)
    except (CsvShapeError, zipfile.BadZipFile) as error:
        raise CsvShapeError(f"{error}（{keep_aside(dest).name} に移した）") from error
    return {
        "downloadedAt": started.isoformat(timespec="seconds"),
        "page": PAGE_URL,
        "choices": {"area": ALL_PREFECTURES_LABEL, "sources": ["不動産取引価格情報", "成約価格情報"], "kind": KIND_LABEL,
                    "from": quarter_label(first), "to": quarter_label(latest)},
        "suggestedFilename": info.value.suggested_filename,
        "bytes": dest.stat().st_size,
        "sha256": sha256_of(dest),
        "csvFiles": csv_files,
        "columns": len(HEADER),
    }


def run(check_only: bool, force: bool) -> dict | None:
    """画面を 1 回開き、いちばん新しい四半期を読む。未取得（か `force`）なら、その画面のまま選んで落とす。"""
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        try:
            page = browser.new_context(accept_downloads=True, locale="ja-JP").new_page()
            first, latest = open_page(page)
            dest = zip_path_of(first, latest)
            print(f"画面で選べるいちばん新しい四半期：{quarter_label(latest)}（{'取得済み' if dest.exists() else '未取得'}・{dest.name}）")
            if check_only or (dest.exists() and not force):
                return None
            RAW_DIR.mkdir(parents=True, exist_ok=True)
            record = download(page, first, latest, dest)
        finally:
            browser.close()
    dest.with_suffix(".json").write_text(json.dumps(record, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    return {"path": str(dest), **record}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true", help="落とさずに、画面で選べるいちばん新しい四半期だけ見る")
    parser.add_argument("--force", action="store_true", help="同じ四半期の zip があっても落とし直す")
    args = parser.parse_args()
    try:
        record = run(args.check, args.force)
    except (PageChanged, PlaywrightError) as error:
        print(f"止めました（画面の形が変わったか、つながらない）: {error}\n{MANUAL_STEPS}", file=sys.stderr)
        return 1
    except CsvShapeError as error:
        print(f"落とした zip の形が想定と違う: {error}\n{MANUAL_STEPS}", file=sys.stderr)
        return 1
    if record is not None:
        print(f"OK {record['path']}（{record['bytes']:,} bytes・CSV {record['csvFiles']} 個・sha256 {record['sha256'][:12]}…）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

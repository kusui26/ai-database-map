"""住所（町丁目）の代表点の原典を取得する（2026-12-09・`docs/261208_PLAN_point_area.md` §9・PR-5）。

国土交通省「位置参照情報ダウンロードサービス」の**大字・町丁目レベル位置参照情報**（2025 年度版＝令和 7 年度・19.0b・
測地系は JGD2000）を、47 都道府県の zip で落とす。中身は 1 都道府県 1 つの CSV（Shift_JIS）。

    python3 pipeline/fetch_towns.py          # 未取得の都道府県だけ落とす
    python3 pipeline/fetch_towns.py --list   # 落とさずに URL と落とし先だけ出す

落とし先は `data/towns_raw/19.0b/`（gitignore）。コミットされるのはコードだけ。

利用条件（2026-12-09 にダウンロード画面の約款で読んだ・位置参照情報利用約款）：
- 都市計画区域の範囲だけを整備していて、全国はそろっていない（見つからない住所がある）
- 公共測量などの高い精度が要る測量・各種の証明には使えない
- 転載・引用は「位置参照情報 国土交通省」のように出典を書き、整備年・ファイル名・編集加工した者もできる限り添える
- 地名は国の標準の地名ではない
年度の更新（毎年 5〜6 月公開）は `VERSION` を上げて `build_towns.py` → `load_towns.py` を流し直す。
"""

from __future__ import annotations

import sys
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

#: 使う版（2025 年度版・大字・町丁目レベル＝末尾 b。街区レベルは a）。
VERSION = "19.0b"
DEST_DIR = ROOT / "data" / "towns_raw" / VERSION
BASE_URL = f"https://nlftp.mlit.go.jp/isj/dls/data/{VERSION}"
PREFECTURE_CODES = [f"{code:02d}" for code in range(1, 48)]
#: 1 つ落とすごとに待つ秒（配布のサーバに続けて投げない）。
PAUSE_S = 0.5


def url_of(pref_code: str) -> str:
    return f"{BASE_URL}/{pref_code}000-{VERSION}.zip"


def dest_of(pref_code: str) -> Path:
    return DEST_DIR / f"{pref_code}000-{VERSION}.zip"


def fetch_one(pref_code: str) -> int:
    """1 都道府県の zip を落とす（取得済みならそのまま）。大きさ（バイト）を返す。"""
    dest = dest_of(pref_code)
    if dest.exists() and dest.stat().st_size > 0:
        return dest.stat().st_size
    with urllib.request.urlopen(url_of(pref_code), timeout=60) as res:
        body = res.read()
    if not body.startswith(b"PK"):
        raise SystemExit(f"zip ではない応答: {url_of(pref_code)}（{len(body)} bytes）")
    dest.write_bytes(body)
    time.sleep(PAUSE_S)
    return len(body)


def main() -> int:
    if "--list" in sys.argv:
        for code in PREFECTURE_CODES:
            print(f"{url_of(code)} -> {dest_of(code)}")
        return 0
    DEST_DIR.mkdir(parents=True, exist_ok=True)
    total = sum(fetch_one(code) for code in PREFECTURE_CODES)
    print(f"OK {len(PREFECTURE_CODES)} 都道府県・{total:,} bytes → {DEST_DIR}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

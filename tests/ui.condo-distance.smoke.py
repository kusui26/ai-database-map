#!/usr/bin/env python3
"""よく行く場所（起点の駅からの直線距離と、中古マンションの 70㎡換算）を実ブラウザで確かめる（2026-12-12・不動産 PR-4・
`docs/261210_user_feedback_real_estate.md` §5・§11.1 PR-4・§12）。

使い方:
    pnpm build && pnpm start -p 3399     # 別プロセスで（本物の DB を使う）
    pip install playwright pillow && playwright install chromium
    python3 tests/ui.condo-distance.smoke.py [出力ディレクトリ] [BASE]

地図は WebGL なので、札・ヘッダ・チャット・FAB と地図の部品を隠した写真から画素を数える。数（駅の数・先頭の駅）は四半期ごとに
入れ替わるので焼き込まず、共通 API（`/api/ranking`・`/api/stations/classes`）の答えと突き合わせる。

## 見ること（5 つの幅：1440・1024・390・360・320）

1. URL で開く（大手町から 30km・6,000 万円以下）：札（題「大手町から 30km」・直線距離のチップ・上限の欄・近い順の見出しと駅が共通 API と同じ・
   凡例の段と「6,000 万円より高い」の数）。地図：起点の菱形と同心円（3 本・中心は菱形・半径は縮尺の棒で 10・20・30km）。上限より高い
   2 段（6,500 万円以上）の色は 0 画素（上限より高い駅は段の色で描かない）
2. 上限を外す（指定なし）：2 段の色が出る・URL から colorMax が外れる・見出しは「値のある N 駅」。戻るで上限が戻る
3. 半径 20km：URL・題・円が 2 本。戻るで 30km
4. 上限の ±：刻み（500 万円）で動く。打った値（5,000）で見出しが共通 API と同じになる
5. ホバー（マウスのある幅）：菱形の上＝大手町の「…・6,000 万円より高い」「件数・平均築」「大手町から 0m（直線）」。いちばん淡い段の点＝段の名前と
   「大手町から …km（直線）」
6. 近い順の行を押す：その駅を選ぶ（?grp）。広い画面は札が駅詳細の左に残る
7. 一覧 ›：URL（figNear・figWithin・figMax・figSort=distance・figLowN=false）・表の題・先頭 3 駅と総数が札と同じ
8. ✕：URL から外れ、円と菱形が消える。戻るで戻る
9. 入口：駅詳細の「よく行く場所にする」（色分けが始まり、駅詳細は閉じる・戻るで駅詳細へ）。起点の駅の詳細は「よく行く場所」（押せない）。
   地点のカードの「◆…をよく行く場所にする」（地点は外れる・戻るで地点へ）
10. 携帯：引き出し（下端・幅いっぱい・高さは 300px か画面の 45% まで・✕ が見える・畳んで 2 駅・つまみで広げて 3 駅と一覧と凡例・下に引くと畳む）。
    チャットを開くと隠れ、閉じると戻る
11. どの幅でも横にはみ出さない・ページの JS エラーと「収まらない」の警告が無い
12. チャットの答えから（2026-12-12・不動産 PR-5・§5.1 の 3 つ目の入口・1440・1024・390）：`/api/chat` を差し替え、サーバが起点だけで
    絞り上限と近い順を使った順位表に付ける形（地図の操作 `colorStations`・⤢ の条件の範囲と近い順と `mapFirst`）を返す。答えで
    「よく行く場所」の色分けが開き（URL）、順位表はキャンバスへ自動で開かず会話の中（⤢ つき）、札の見出しが共通 API と同じ、
    同心円が 10・20・30km。⤢ で同じ範囲と近い順の図（URL・共通 API のクエリ・題）
"""

import io
import json
import math
import sys
import time
import urllib.parse
import urllib.request
from collections import Counter

from PIL import Image
from playwright.sync_api import Browser, BrowserContext, Locator, Page, sync_playwright

OUT = sys.argv[1] if len(sys.argv) > 1 else "."
BASE = sys.argv[2] if len(sys.argv) > 2 else "http://localhost:3399"

VIEWPORTS = [
    ("1440", {"width": 1440, "height": 900}),
    ("1024", {"width": 1024, "height": 800}),
    ("390", {"width": 390, "height": 844}),
    ("360", {"width": 360, "height": 780}),
    ("320", {"width": 320, "height": 640}),
]
DSF = 2
WAIT_MS = 45_000
#: 寄せる動き（0.8 秒）とタイルの読み込みを待つ。
SETTLE_MS = 4_000

METRIC = "condo70"
OTEMACHI = "大手町#1"
MAX = 6000
#: 大手町から 30km の 70㎡換算の ± の刻み（真ん中の段 4,900 万円の 1/10 にいちばん近い切りのよい数）。
STEP = 500
CARD = 'section[aria-label="よく行く場所"]'
#: 同心円の線（slate-500）と起点の菱形（slate-900）の色（`src/components/map/ringsSource.ts`）。
RING_COLOR = (0x64, 0x74, 0x8B)
ORIGIN_COLOR = (0x0F, 0x17, 0x2A)
RING_TOLERANCE = 18
COLOR_TOLERANCE = 6
MIN_COLOR_PIXELS = 60
#: 円の半径と縮尺の棒の食い違い（縮尺の棒は球、円は楕円体・メルカトルの歪みも少し）。
RADIUS_TOLERANCE = 0.03
CANNOT_FIT = "Map cannot fit within canvas"
#: 携帯の引き出しの畳んだ高さ（`src/components/map/padding.ts` の ORIGIN_SHEET_PEEK_MAX_PX・POINT_SHEET_HEIGHT_RATIO）。
SHEET_PEEK_MAX_PX = 300
SHEET_RATIO = 0.45
HIDE_UI = """() => {
  document.querySelectorAll('main > :not(:first-child), .maplibregl-control-container')
    .forEach((el) => { el.dataset.smokeHidden = el.style.visibility; el.style.visibility = 'hidden' })
}"""
SHOW_UI = """() => {
  document.querySelectorAll('[data-smoke-hidden]')
    .forEach((el) => { el.style.visibility = el.dataset.smokeHidden; delete el.dataset.smokeHidden })
}"""

failures: list[str] = []


def check(label: str, condition: bool, detail: str = "") -> None:
    mark = "OK  " if condition else "FAIL"
    print(f"  {mark} {label}" + (f" — {detail}" if detail else ""))
    if not condition:
        failures.append(f"{label}{' — ' + detail if detail else ''}")


def wait_until(page: Page, predicate, timeout_s: float = 10) -> bool:
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        if predicate():
            return True
        page.wait_for_timeout(150)
    return predicate()


# --- 共通 API ---------------------------------------------------------------------------------


def api(path: str, params: list[tuple[str, str]]) -> dict:
    query = urllib.parse.urlencode(params)
    with urllib.request.urlopen(f"{BASE}{path}?{query}", timeout=60) as response:
        return json.load(response)


def near_ranking(radius_m: int, max_value: int | None, limit: int = 3) -> dict:
    params = [("metric", METRIC), ("nearStation", OTEMACHI), ("withinM", str(radius_m)), ("sort", "distance"), ("limit", str(limit))]
    return api("/api/ranking", params + ([] if max_value is None else [("max", str(max_value))]))


def heading_of(ranking: dict) -> str:
    count = f"{ranking['total']:,} 駅（近い順）"
    return f"値のある {count}" if "bounds" not in ranking else f"{ranking['bounds']['labelJa']} {count}"


def origin_url(radius_m: int = 30000, max_value: int | None = MAX, extra: str = "") -> str:
    params = [("color", METRIC), ("colorIn", f"near:{OTEMACHI}@{radius_m}")]
    params += [] if max_value is None else [("colorMax", str(max_value))]
    return f"{BASE}/?{urllib.parse.urlencode(params)}{extra}"


# --- 画面 ---------------------------------------------------------------------------------------


def open_page(browser: Browser, viewport: dict) -> tuple[BrowserContext, Page, list[str]]:
    phone = viewport["width"] < 640
    context = browser.new_context(viewport=viewport, is_mobile=phone, has_touch=phone, device_scale_factor=DSF)
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("console", lambda message: errors.append(message.text) if CANNOT_FIT in message.text else None)
    return context, page, errors


def card_of(page: Page) -> Locator:
    return page.locator(CARD)


def params(page: Page) -> dict[str, list[str]]:
    return urllib.parse.parse_qs(urllib.parse.urlparse(page.url).query)


def param(page: Page, key: str) -> str | None:
    values = params(page).get(key)
    return None if not values else values[0]


def goto_origin(page: Page, url: str) -> None:
    """よく行く場所の URL を開き、色分けと近い順が届いて地図が落ち着くまで待つ。"""
    with page.expect_response(lambda response: "/api/stations/classes" in response.url, timeout=WAIT_MS):
        page.goto(url, wait_until="domcontentloaded")
    page.locator("canvas.maplibregl-canvas").wait_for(state="visible", timeout=WAIT_MS)
    card_of(page).wait_for(state="visible", timeout=WAIT_MS)
    page.wait_for_timeout(SETTLE_MS)


def card_rows(page: Page) -> list[dict]:
    """札の近い順の行（駅名・2 行目・値）。"""
    return page.evaluate(
        """(selector) => [...document.querySelectorAll(`${selector} section[aria-label="近い順"] ol li button`)].map((button) => {
          const spans = button.querySelectorAll(':scope > span')
          const name = spans[0]?.querySelector('span')?.textContent ?? ''
          const sub = spans[0]?.querySelectorAll('span')[1]?.textContent ?? ''
          return { name, sub, value: spans[1]?.textContent ?? '' }
        })""",
        CARD,
    )


#: 広い画面で、札を開いて始める幅（チャット 444＋左右の余白 24＋札 320＋札の横に残す地図 400・`originPlacement.ts`）。チャットは開いて始まる。
OPEN_CARD_MIN_WIDTH_PX = 444 + 12 + 12 + 320 + 400


def card_toggle(page: Page) -> Locator:
    """広い画面の札の開閉（題のボタン）。"""
    return card_of(page).locator("button[aria-expanded]").first


def set_card_open(page: Page, open_: bool) -> None:
    toggle = card_toggle(page)
    if (toggle.get_attribute("aria-expanded") == "true") != open_:
        toggle.click()
        page.wait_for_timeout(300)


def list_heading(page: Page) -> str:
    heading = card_of(page).locator('section[aria-label="近い順"] h3')
    return heading.inner_text() if heading.count() > 0 else ""


#: 左下の FAB のボタン（札がこの上に重なると押せない）。
FAB_BUTTONS = ["現在地", "ランキング", "散布図", "エリア"]


def overlaps(a: dict | None, b: dict | None) -> bool:
    if a is None or b is None:
        return False
    return not (
        a["x"] + a["width"] <= b["x"]
        or b["x"] + b["width"] <= a["x"]
        or a["y"] + a["height"] <= b["y"]
        or b["y"] + b["height"] <= a["y"]
    )


def fab_under_card(page: Page) -> list[str]:
    """札と重なる FAB のボタン（広い画面）。"""
    card = card_of(page).bounding_box()
    return [label for label in FAB_BUTTONS if overlaps(card, page.get_by_role("button", name=label, exact=True).bounding_box())]


def page_overflows(page: Page) -> bool:
    return page.evaluate("() => document.documentElement.scrollWidth > window.innerWidth + 1")


# --- 地図の画素 -----------------------------------------------------------------------------------


def map_image(page: Page) -> Image.Image:
    """札・ヘッダ・チャット・FAB・地図の部品を隠した写真（地図の描いたものだけ）。"""
    page.evaluate(HIDE_UI)
    try:
        page.wait_for_timeout(200)
        return Image.open(io.BytesIO(page.screenshot())).convert("RGB")
    finally:
        page.evaluate(SHOW_UI)


def near_color(pixel: tuple[int, int, int], target: tuple[int, int, int], tolerance: int) -> bool:
    return all(abs(channel - goal) <= tolerance for channel, goal in zip(pixel, target, strict=True))


def rgb(hex_color: str) -> tuple[int, int, int]:
    return tuple(int(hex_color[index : index + 2], 16) for index in (1, 3, 5))


#: 起点の菱形の枠（画像の画素・2 倍）：中心からの「縦＋横」の距離 19〜24 が黒い枠（`ringsSource.ts` の DIAMOND_BAND_*）。
ORIGIN_BAND_OFFSETS = [(dx, dy) for dx in range(-23, 24) for dy in range(-23, 24) if abs(dx) + abs(dy) in (21, 22)]


def origin_center(image: Image.Image) -> tuple[float, float] | None:
    """起点の菱形の枠の中心（画像の画素）。

    枠の黒（slate-900）は、色分けの点の縁と起点の駅名の字と同じ色なので、色だけでは見分けられない。縦にも横にも 3 画素続く黒だけを
    拾い（点の縁と字の線は細い）、その画素が菱形の枠の上に来る中心を数える（いちばん多く集まった中心が菱形の中心）。
    """
    width, height = image.size
    pixels = image.load()
    dark = {
        (x, y)
        for y in range(height)
        for x in range(width)
        if near_color(pixels[x, y], ORIGIN_COLOR, 12)
    }
    thick = [(x, y) for x, y in dark if {(x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)} <= dark]
    if len(thick) < 30:
        return None
    votes = Counter((x - dx, y - dy) for x, y in thick for dx, dy in ORIGIN_BAND_OFFSETS)
    (cx, cy), count = votes.most_common(1)[0]
    # 枠の上の点の 6 割より少なければ、菱形は無い（点の縁や字の重なりが偶然集まっただけ）。
    if count < len(ORIGIN_BAND_OFFSETS) * 0.6:
        return None
    return float(cx), float(cy)


def ring_radii(image: Image.Image, center: tuple[float, float], count: int) -> list[float]:
    """同心円の線の色の画素を、菱形の中心からの距離で数え、多い順に `count` 個の山（画像の画素・小さい順）。"""
    width, height = image.size
    pixels = image.load()
    bins = Counter(
        round(math.hypot(x - center[0], y - center[1]) / 2)
        for y in range(height)
        for x in range(width)
        if near_color(pixels[x, y], RING_COLOR, RING_TOLERANCE)
    )
    peaks: list[float] = []
    for bin_index, _ in bins.most_common():
        radius = bin_index * 2.0
        if all(abs(radius - other) > 12 for other in peaks):
            peaks.append(radius)
        if len(peaks) == count:
            break
    return sorted(peaks)


def ring_hits(image: Image.Image, center: tuple[float, float], radius: float) -> int:
    """菱形の中心から `radius`（画像の画素）±2 の輪の上にある、同心円の線の色の画素の数。"""
    pixels = image.load()
    width, height = image.size
    steps = int(2 * math.pi * radius)
    hits = 0
    for step in range(steps):
        angle = 2 * math.pi * step / steps
        for offset in (-2, -1, 0, 1, 2):
            x = round(center[0] + (radius + offset) * math.cos(angle))
            y = round(center[1] + (radius + offset) * math.sin(angle))
            if 0 <= x < width and 0 <= y < height and near_color(pixels[x, y], RING_COLOR, RING_TOLERANCE):
                hits += 1
                break
    return hits


def color_counts(image: Image.Image, colors: list[str]) -> dict[str, int]:
    pixels = image.load()
    width, height = image.size
    targets = {color: rgb(color) for color in colors}
    counts = {color: 0 for color in colors}
    for y in range(height):
        for x in range(width):
            pixel = pixels[x, y]
            for color, target in targets.items():
                if near_color(pixel, target, COLOR_TOLERANCE):
                    counts[color] += 1
    return counts


def color_center(image: Image.Image, color: str) -> tuple[float, float] | None:
    """その色の印の内側の 1 点（上下左右 2 画素も同じ色・CSS の座標）。"""
    pixels = image.load()
    width, height = image.size
    target = rgb(color)
    for y in range(2, height - 2):
        for x in range(2, width - 2):
            if near_color(pixels[x, y], target, COLOR_TOLERANCE) and all(
                near_color(pixels[x + dx, y + dy], target, COLOR_TOLERANCE) for dx, dy in ((2, 0), (-2, 0), (0, 2), (0, -2))
            ):
                return x / DSF, y / DSF
    return None


def scale_bar(page: Page) -> tuple[float, float] | None:
    """縮尺の棒（km と CSS の px）。携帯は隠れているが、幅と字は MapLibre が書いている。"""
    raw = page.evaluate(
        """() => { const el = document.querySelector('.maplibregl-ctrl-scale'); return el ? [el.textContent, el.style.width] : null }"""
    )
    if raw is None or not raw[0] or not raw[1]:
        return None
    text, width = raw
    value = float(text.replace("km", "").replace("m", "").strip())
    km = value if "km" in text else value / 1000
    return km, float(width.replace("px", ""))


def hover_lines(page: Page, point: tuple[float, float]) -> list[str]:
    """その点にマウスを置いたときのホバー（駅名と、2 行目から下）。"""
    page.mouse.move(point[0], point[1])
    tooltip = page.locator("div.pointer-events-none.absolute.z-10").filter(has=page.locator("span.tabular-nums"))
    try:
        tooltip.first.wait_for(state="visible", timeout=4_000)
    except Exception:  # noqa: BLE001 — 出なければ空で返し、検査で落とす
        return []
    return [line.strip() for line in tooltip.first.inner_text().split("\n") if line.strip() != ""]


# --- 場面 -----------------------------------------------------------------------------------------


def check_open(page: Page, name: str, phone: bool, classes: dict) -> None:
    ranking = near_ranking(30000, MAX)
    card = card_of(page)
    text = card.inner_text()
    check(f"[{name}] 札の題は「大手町から 30km」と指標の名前", "大手町から 30km" in text and "中古マンションの取引価格（70㎡換算" in text, text[:80])
    pressed = card.locator('div[role="group"][aria-label="よく行く場所からの直線距離"] button[aria-pressed="true"]')
    check(f"[{name}] 直線距離のチップは 30km を選んでいる（10・20・30・50km）", pressed.count() == 1 and pressed.inner_text() == "30km")
    check(f"[{name}] 上限の欄は 6,000（万円）", card.get_by_label("上限（万円）").input_value() == "6,000")
    rows = card_rows(page)
    expected_rows = 2 if phone else 3
    names = [row["name"] for row in rows]
    check(f"[{name}] 近い順の見出しは共通 API と同じ", list_heading(page) == heading_of(ranking), f"{list_heading(page)} ／ {heading_of(ranking)}")
    check(
        f"[{name}] 近い順の駅（{expected_rows} 駅）は共通 API の先頭と同じ",
        names == [row["name"] for row in ranking["rows"][:expected_rows]],
        f"{names}",
    )
    first = ranking["rows"][0]
    check(
        f"[{name}] 行の 2 行目は「距離・件数・平均築年数」、値は ⚠ つき（参考値）",
        rows != [] and rows[0]["sub"] == f"{first['distanceJa']}・{first['noteJa']}" and rows[0]["value"].endswith("⚠") == first["flagged"],
        json.dumps(rows[:1], ensure_ascii=False),
    )
    if not phone:
        legend = [line.replace("\n", " ") for line in card.locator('ul[aria-label="色の段"] li').all_inner_texts()]
        above = f"{classes['limit']['aboveLabelJa']} {classes['limit']['aboveCount']:,} 駅"
        check(f"[{name}] 凡例：5 段と参考値と「{above}」（共通 API と同じ数）", len(legend) >= 6 and legend[-1] == above, f"{legend}")
        check(f"[{name}] 注記は「距離は直線距離。」と出典", "距離は直線距離。" in text and "出典: 国土交通省 不動産情報ライブラリ" in text)
    check(f"[{name}] 横にはみ出さない", not page_overflows(page))


def check_rings(page: Page, name: str, radii_km: list[int]) -> Image.Image:
    image = map_image(page)
    center = origin_center(image)
    check(f"[{name}] 起点の菱形が描かれる", center is not None)
    bar = scale_bar(page)
    check(f"[{name}] 縮尺の棒を読める", bar is not None, str(bar))
    if center is None or bar is None:
        return image
    px_per_km = bar[1] / bar[0] * DSF
    measured = ring_radii(image, center, len(radii_km))
    expected = [km * px_per_km for km in radii_km]
    close = len(measured) == len(expected) and all(
        abs(got - want) <= want * RADIUS_TOLERANCE for got, want in zip(measured, expected, strict=True)
    )
    check(
        f"[{name}] 同心円は {len(radii_km)} 本・中心は菱形・半径は縮尺の棒で {radii_km} km（±{int(RADIUS_TOLERANCE * 100)}%）",
        close,
        f"測った {[round(r) for r in measured]} ／ 縮尺から {[round(r) for r in expected]}（画像の px）",
    )
    return image


def check_max(page: Page, name: str, classes: dict, image: Image.Image) -> None:
    colors = [cls["color"] for cls in classes["legend"]["classes"]]
    above_classes = [cls for cls in classes["legend"]["classes"] if cls["lower"] is not None and cls["lower"] >= MAX + STEP / 50]
    hidden = [cls["color"] for cls in above_classes]
    counts = color_counts(image, colors)
    check(
        f"[{name}] 上限より高い段（{', '.join(cls['labelJa'] for cls in above_classes)}）の色は地図に無い",
        hidden != [] and all(counts[color] == 0 for color in hidden),
        f"{counts}",
    )
    check(f"[{name}] 上限以下の段の色は地図に出る", counts[colors[0]] >= MIN_COLOR_PIXELS, f"{counts}")
    card = card_of(page)
    card.get_by_role("button", name="指定なし").click()
    wait_until(page, lambda: param(page, "colorMax") is None, 5)
    check(f"[{name}] 指定なし：URL から colorMax が外れる", param(page, "colorMax") is None, page.url)
    ranking = near_ranking(30000, None)
    wait_until(page, lambda: list_heading(page) == heading_of(ranking), 15)
    check(f"[{name}] 指定なし：見出しは「値のある N 駅（近い順）」", list_heading(page) == heading_of(ranking), list_heading(page))
    page.wait_for_timeout(1_500)
    unlimited = color_counts(map_image(page), colors)
    check(f"[{name}] 指定なし：上限より高かった段の色も出る", all(unlimited[color] >= MIN_COLOR_PIXELS for color in hidden), f"{unlimited}")
    page.go_back()
    wait_until(page, lambda: param(page, "colorMax") == str(MAX), 5)
    check(f"[{name}] 戻るで上限が戻る", param(page, "colorMax") == str(MAX) and card.get_by_label("上限（万円）").input_value() == "6,000", page.url)


def check_steps(page: Page, name: str) -> None:
    card = card_of(page)
    card.get_by_role("button", name="上限を上げる").click()
    wait_until(page, lambda: param(page, "colorMax") == str(MAX + STEP), 5)
    check(f"[{name}] ＋ で刻み（{STEP} 万円）だけ上がる", param(page, "colorMax") == str(MAX + STEP), page.url)
    card.get_by_role("button", name="上限を下げる").click()
    card.get_by_role("button", name="上限を下げる").click()
    wait_until(page, lambda: param(page, "colorMax") == str(MAX - STEP), 5)
    check(f"[{name}] − を 2 回で {MAX - STEP} 万円（行って戻る）", param(page, "colorMax") == str(MAX - STEP), page.url)
    field = card.get_by_label("上限（万円）")
    field.fill("５，０００")
    field.press("Enter")
    wait_until(page, lambda: param(page, "colorMax") == "5000", 5)
    ranking = near_ranking(30000, 5000)
    wait_until(page, lambda: list_heading(page) == heading_of(ranking), 15)
    check(f"[{name}] 全角・3 桁区切りで打った 5,000 → URL と見出しが共通 API と同じ", param(page, "colorMax") == "5000" and list_heading(page) == heading_of(ranking), list_heading(page))
    for _ in range(4):
        page.go_back()
    wait_until(page, lambda: param(page, "colorMax") == str(MAX), 5)
    check(f"[{name}] 戻る 4 回で 6,000 万円に戻る（替えるたびに履歴）", param(page, "colorMax") == str(MAX), page.url)
    # 打って Enter を押さずに ＋：打った数から 1 刻み（押した瞬間に欄から焦点が外れても、＋ の押下が消えない）。
    field.fill("7000")
    card.get_by_role("button", name="上限を上げる").click()
    wait_until(page, lambda: param(page, "colorMax") == str(7000 + STEP), 5)
    check(f"[{name}] 7,000 と打って ＋ → {7000 + STEP} 万円", param(page, "colorMax") == str(7000 + STEP), page.url)
    for _ in range(3):
        if param(page, "colorMax") == str(MAX):
            break
        page.go_back()
        wait_until(page, lambda: param(page, "colorMax") in (str(MAX), "7000"), 5)
    check(f"[{name}] 戻るで 6,000 万円に戻る", param(page, "colorMax") == str(MAX), page.url)


def check_radius(page: Page, name: str) -> None:
    card = card_of(page)
    card.locator('div[role="group"][aria-label="よく行く場所からの直線距離"]').get_by_role("button", name="20km").click()
    wait_until(page, lambda: param(page, "colorIn") == f"near:{OTEMACHI}@20000", 5)
    check(f"[{name}] 20km：URL の colorIn", param(page, "colorIn") == f"near:{OTEMACHI}@20000", page.url)
    wait_until(page, lambda: "大手町から 20km" in card.inner_text(), 15)
    page.wait_for_timeout(SETTLE_MS)
    check(f"[{name}] 20km：題", "大手町から 20km" in card.inner_text())
    check(f"[{name}] 20km：上限は保つ", param(page, "colorMax") == str(MAX))
    check_rings(page, f"{name} 20km", [10, 20])
    page.go_back()
    wait_until(page, lambda: param(page, "colorIn") == f"near:{OTEMACHI}@30000", 5)
    check(f"[{name}] 戻るで 30km", param(page, "colorIn") == f"near:{OTEMACHI}@30000", page.url)
    page.wait_for_timeout(SETTLE_MS)


def check_hover(page: Page, name: str, classes: dict) -> None:
    image = map_image(page)
    center = origin_center(image)
    if center is not None:
        lines = hover_lines(page, (center[0] / DSF, center[1] / DSF))
        check(
            f"[{name}] 菱形の上のホバー：大手町・「6,000 万円より高い」・件数と平均築年数・「大手町から 0m（直線）」",
            len(lines) == 4 and lines[0] == "大手町" and lines[1].endswith("・6,000 万円より高い") and "平均築" in lines[2] and lines[3] == "大手町から 0m（直線）",
            " ｜ ".join(lines),
        )
    lightest = classes["legend"]["classes"][0]
    point = color_center(image, lightest["color"])
    lines = [] if point is None else hover_lines(page, point)
    check(
        f"[{name}] いちばん淡い段の点のホバー：段「{lightest['labelJa']}」・件数と平均築年数・起点からの距離",
        len(lines) == 4 and lines[1].endswith(f"・{lightest['labelJa']}") and "件" in lines[2] and lines[3].startswith("大手町から "),
        " ｜ ".join(lines),
    )
    page.mouse.move(5, 300)


def check_row_select(page: Page, name: str, phone: bool, viewport: dict) -> None:
    rows = card_rows(page)
    first = rows[0]["name"] if rows else ""
    card_of(page).locator('section[aria-label="近い順"] ol li button').first.click()
    wait_until(page, lambda: (param(page, "grp") or "").startswith(first), 10)
    check(f"[{name}] 近い順の行を押すと、その駅を選ぶ（?grp）", (param(page, "grp") or "").startswith(first), page.url)
    check(f"[{name}] 色分けは残る（URL）", param(page, "color") == METRIC and param(page, "colorMax") == str(MAX))
    if not phone and viewport["width"] >= 1200:
        page.wait_for_timeout(800)
        box = card_of(page).bounding_box()
        limit = viewport["width"] - (420 + 12 * 2) + 1
        check(f"[{name}] 広い画面：札は駅詳細の左に残る", box is not None and box["x"] + box["width"] <= limit, f"{box}")
    page.go_back()
    wait_until(page, lambda: param(page, "grp") is None, 5)


def check_list(page: Page, name: str, phone: bool) -> None:
    card = card_of(page)
    card.wait_for(state="visible", timeout=WAIT_MS)
    if phone:
        card.get_by_role("button", name="一覧を広げる").click()
    else:
        # 駅詳細を開いて札が隠れた幅（1024px）では、閉じたあと札は畳んで出直す。
        set_card_open(page, True)
    card.get_by_role("button", name="一覧 ›").click()
    wait_until(page, lambda: param(page, "fig") == "ranking", 5)
    query = params(page)
    expected = {"figM": [METRIC], "figNear": [OTEMACHI], "figWithin": ["30000"], "figMax": [str(MAX)], "figSort": ["distance"], "figLowN": ["false"]}
    check(f"[{name}] 一覧 ›：URL（近い順・上限・⚠ も含める）", all(query.get(key) == value for key, value in expected.items()), page.url)
    title = page.get_by_role("heading", name="（大手町から 30km・6,000 万円以下・近い順）", exact=False)
    shown = wait_until(page, lambda: title.count() > 0 and title.first.is_visible(), 20)
    check(f"[{name}] 一覧：題に「大手町から 30km・6,000 万円以下・近い順」", shown)
    ranking = near_ranking(30000, MAX)
    table = page.locator("section", has=title.first).first if shown else page.locator("section").first
    names = table.locator("ol li button span.font-medium:not(.tabular-nums)").all_inner_texts()[:3]
    check(f"[{name}] 一覧：先頭 3 駅は札と共通 API と同じ", names == [row["name"] for row in ranking["rows"][:3]], f"{names}")
    footer = page.get_by_text(f"/ {ranking['total']} 件")
    check(f"[{name}] 一覧：総数 {ranking['total']}（札の見出しと同じ）", wait_until(page, lambda: footer.count() > 0, 10))
    page.go_back()
    wait_until(page, lambda: param(page, "fig") is None, 5)
    page.wait_for_timeout(600)


def check_close(page: Page, name: str) -> None:
    before = map_image(page)
    center = origin_center(before)
    radii = [] if center is None else ring_radii(before, center, 3)
    hits_before = [] if center is None else [ring_hits(before, center, radius) for radius in radii]
    card_of(page).get_by_role("button", name="よく行く場所の色分けを消す").click()
    wait_until(page, lambda: param(page, "color") is None, 5)
    check(f"[{name}] ✕：URL から色分けが外れる", param(page, "color") is None and param(page, "colorIn") is None and param(page, "colorMax") is None, page.url)
    page.wait_for_timeout(800)
    after = map_image(page)
    hits_after = [] if center is None else [ring_hits(after, center, radius) for radius in radii]
    # 色分けを消すとクラスタの円が元の濃さ（#64748b）に戻るので、画面全体ではなく、消す前に測った円の上だけを数える。
    check(
        f"[{name}] ✕：円と菱形が消える（消す前の円の上の線の色が 2 割未満）",
        center is not None
        and origin_center(after) is None
        and all(after_hits < before_hits * 0.2 for before_hits, after_hits in zip(hits_before, hits_after, strict=True)),
        f"円の上の画素 {hits_before} → {hits_after}",
    )
    page.go_back()
    card_of(page).wait_for(state="visible", timeout=WAIT_MS)
    page.wait_for_timeout(SETTLE_MS)
    check(f"[{name}] 戻るで戻る（URL・札・円）", param(page, "colorIn") == f"near:{OTEMACHI}@30000" and origin_center(map_image(page)) is not None, page.url)


def check_sheet(page: Page, name: str, viewport: dict) -> None:
    card = card_of(page)
    box = card.bounding_box()
    limit = min(SHEET_PEEK_MAX_PX, viewport["height"] * SHEET_RATIO) + 2
    check(
        f"[{name}] 携帯：引き出しは下端・幅いっぱい・高さ {round(limit)}px まで",
        box is not None and abs(box["y"] + box["height"] - viewport["height"]) <= 2 and box["width"] >= viewport["width"] - 2 and box["height"] <= limit,
        f"{box}",
    )
    close = card.get_by_role("button", name="よく行く場所の色分けを消す")
    close_box = close.bounding_box()
    check(f"[{name}] 携帯：✕ が見える", close.is_visible() and close_box is not None and close_box["y"] >= 0 and close_box["y"] + close_box["height"] <= viewport["height"])
    check(f"[{name}] 携帯：畳んで 2 駅・一覧と凡例は出さない", len(card_rows(page)) == 2 and card.get_by_role("button", name="一覧 ›").count() == 0)
    card.get_by_role("button", name="一覧を広げる").click()
    page.wait_for_timeout(300)
    check(
        f"[{name}] 携帯：つまみで広げると 3 駅・一覧・凡例",
        len(card_rows(page)) == 3 and card.get_by_role("button", name="一覧 ›").count() == 1 and card.locator('ul[aria-label="色の段"]').count() == 1,
    )
    handle = card.get_by_role("button", name="一覧をたたむ")
    handle_box = handle.bounding_box()
    if handle_box is not None:
        cdp = page.context.new_cdp_session(page)
        x, y = handle_box["x"] + handle_box["width"] / 2, handle_box["y"] + handle_box["height"] / 2
        cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": x, "y": y}]})
        for step in range(1, 7):
            cdp.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [{"x": x, "y": y + 12 * step}]})
        cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        page.wait_for_timeout(400)
    check(f"[{name}] 携帯：下に引くと畳む", card.get_by_role("button", name="一覧を広げる").count() == 1 and len(card_rows(page)) == 2)
    page.get_by_role("button", name="AI チャットを開閉（⌘K）").click()
    hidden = wait_until(page, lambda: card.count() == 0, 5)
    check(f"[{name}] 携帯：チャットを開くと引き出しを隠す", hidden)
    page.get_by_role("button", name="チャットを閉じる").click()
    back = wait_until(page, lambda: card.count() == 1 and card.first.is_visible(), 5)
    check(f"[{name}] 携帯：チャットを閉じると戻る", back)


# --- チャットの答えから（2026-12-12・不動産 PR-5） ---------------------------------------------------

CHAT_QUESTION = "会社は大手町。30km 以内で、70㎡換算 6,000 万円以下の駅を近い順に"
CHAT_STREAM_HEADERS = {
    "content-type": "text/event-stream",
    "x-vercel-ai-ui-message-stream": "v1",
    "cache-control": "no-cache",
}
#: チャットの答えを確かめる幅（広い画面・狭い画面・携帯）。
CHAT_WIDTHS = {"1440", "1024", "390"}


def chat_panel(ranking: dict) -> dict:
    """会話の中の順位表（`domain/ranking/panel.ts` と同じ題・共通 API の本物の行）。"""
    return {
        "type": "rankingTable",
        "title": f"{ranking['metric']['labelJa']}（大手町から 30km・{ranking['bounds']['labelJa']}・近い順）",
        "metricKey": METRIC,
        "unit": ranking["metric"]["unit"],
        "rows": ranking["rows"],
        "size": "compact",
        "placement": "inline",
    }


def chat_answer(ranking: dict) -> str:
    """
    チャットの答え（本番の並び：ツールのパーツ → ⤢ の条件と地図 → 本文 → 最後の地図）。⤢ の条件と地図の操作は、サーバ
    （`ai/assemble.ts`）が起点だけで絞り上限と近い順を使った順位表に付ける形。
    """
    tool_input = {"metric": METRIC, "near": {"station": "大手町", "withinM": 30000}, "maxValue": MAX, "sortBy": "distance"}
    promotion = {
        "kind": "ranking",
        "metricKey": METRIC,
        "order": "desc",
        "prefectures": [],
        "operators": [],
        "routes": [],
        "routeTypes": [],
        "lines": [],
        "municipality": "",
        "bbox": None,
        "near": {"grp": OTEMACHI, "radiusM": 30000},
        "excludeLowN": False,
        "min": None,
        "max": MAX,
        "sort": "distance",
        "mapFirst": True,
    }
    actions = [{"type": "colorStations", "metricKey": METRIC, "areas": [f"near:{OTEMACHI}@30000"], "max": MAX}]
    panel = chat_panel(ranking)
    text = "大手町から 30km 以内で、70㎡換算が 6,000 万円以下の駅を近い順に並べました（距離は直線距離）。"

    def figures(message: str | None) -> list[dict]:
        messages = [] if message is None else [{"role": "assistant", "text": message}]
        return [
            {"type": "data-promotions", "id": "promotions", "data": [promotion]},
            {"type": "data-map", "id": "map", "data": {"messages": messages, "mapActions": actions, "panels": [panel]}},
        ]

    chunks = [
        {"type": "start", "messageId": "smoke"},
        {"type": "start-step"},
        {"type": "tool-input-start", "toolCallId": "c1", "toolName": "rankStations"},
        {"type": "tool-input-delta", "toolCallId": "c1", "inputTextDelta": json.dumps(tool_input, ensure_ascii=False)},
        {"type": "tool-input-available", "toolCallId": "c1", "toolName": "rankStations", "input": tool_input},
        *figures(None),
        {"type": "tool-output-available", "toolCallId": "c1", "output": {"total": ranking["total"]}},
        {"type": "finish-step"},
        {"type": "start-step"},
        {"type": "text-start", "id": "t1"},
        {"type": "text-delta", "id": "t1", "delta": text},
        {"type": "text-end", "id": "t1"},
        *figures(text),
        {"type": "finish-step"},
        {"type": "finish"},
    ]
    return "".join(f"data: {json.dumps(chunk, ensure_ascii=False)}\n\n" for chunk in chunks) + "data: [DONE]\n\n"


def send_chat(page: Page, question: str) -> None:
    textarea = page.locator('textarea[aria-label="チャット入力"]')
    if not textarea.is_visible():
        page.get_by_role("button", name="AI チャットを開閉（⌘K）").click()
    textarea.wait_for(state="visible")
    textarea.fill(question)
    page.locator('button[aria-label="送信"]').click()


def check_chat_expand(page: Page, name: str, expand: Locator, rankings: list[str]) -> None:
    """⤢：同じ範囲と近い順の図（URL・共通 API のクエリ・題）。"""
    rankings.clear()
    expand.click()
    opened = wait_until(page, lambda: param(page, "fig") == "ranking", 5)
    query = params(page)
    expected = {"figM": [METRIC], "figNear": [OTEMACHI], "figWithin": ["30000"], "figMax": [str(MAX)], "figSort": ["distance"], "figLowN": ["false"]}
    check(f"[{name}] チャットの ⤢：図の URL に上限と近い順", opened and all(query.get(key) == value for key, value in expected.items()), page.url)
    wait_until(page, lambda: any("sort=distance" in url for url in rankings), 15)
    fetched = [urllib.parse.parse_qs(urllib.parse.urlparse(url).query) for url in rankings]
    check(
        f"[{name}] チャットの ⤢：図は上限と近い順で共通 API を引く",
        any(each.get("max") == [str(MAX)] and each.get("sort") == ["distance"] for each in fetched),
        f"{len(fetched)} 件",
    )
    title = page.get_by_role("heading", name="（大手町から 30km・6,000 万円以下・近い順）", exact=False)
    check(f"[{name}] チャットの ⤢：図の題に「大手町から 30km・6,000 万円以下・近い順」", wait_until(page, lambda: title.count() > 0 and title.first.is_visible(), 15))


def check_chat_entry(browser: Browser, name: str, viewport: dict) -> None:
    """チャットの答えから「よく行く場所」を開く（§5.1 の 3 つ目の入口）。"""
    phone = viewport["width"] < 640
    ranking = near_ranking(30000, MAX, limit=20)
    context, page, errors = open_page(browser, viewport)
    answer = chat_answer(ranking)
    page.route("**/api/chat", lambda route: route.fulfill(status=200, headers=CHAT_STREAM_HEADERS, body=answer))
    rankings: list[str] = []
    page.on("request", lambda request: rankings.append(request.url) if "/api/ranking" in request.url else None)
    page.goto(BASE, wait_until="domcontentloaded")
    page.locator("canvas.maplibregl-canvas").wait_for(state="visible", timeout=WAIT_MS)
    send_chat(page, CHAT_QUESTION)
    colored = wait_until(page, lambda: param(page, "color") == METRIC, 20)
    check(
        f"[{name}] チャット：答えの地図の操作で「よく行く場所」の色分けを開く（URL の color・colorIn・colorMax）",
        colored and param(page, "colorIn") == f"near:{OTEMACHI}@30000" and param(page, "colorMax") == str(MAX),
        page.url,
    )
    page.wait_for_timeout(1500)
    check(f"[{name}] チャット：順位表はキャンバスへ自動で開かない（地図が主役）", param(page, "fig") is None, page.url)
    expand = page.locator(f'button[title="{chat_panel(ranking)["title"]} を拡大"]')
    check(f"[{name}] チャット：順位表は会話の中（⤢ つき）", expand.count() == 1)
    # ⤢ を先に確かめる（携帯はチャットを閉じると会話が消える——main でも同じ・この PR の外）。図は戻るで閉じる。
    check_chat_expand(page, name, expand, rankings)
    page.go_back()
    closed = wait_until(page, lambda: param(page, "fig") is None, 5)
    check(f"[{name}] チャットの ⤢：戻るで図を閉じ、「よく行く場所」の色分けは残る", closed and param(page, "color") == METRIC, page.url)
    if phone:
        page.get_by_role("button", name="チャットを閉じる").click()
    card = card_of(page)
    shown = wait_until(page, lambda: card.count() == 1 and card.first.is_visible(), 15)
    check(f"[{name}] チャット：札が出る（携帯はチャットを閉じたあとの引き出し）", shown)
    if shown and not phone:
        set_card_open(page, True)
    # 札を開いた直後は近い順を引いている途中のことがある（1024px は畳んで始まる）
    wait_until(page, lambda: list_heading(page) != "", 15)
    heading = list_heading(page)
    check(f"[{name}] チャット：札の近い順の見出しは共通 API と同じ", heading == heading_of(ranking), f"{heading} ／ {heading_of(ranking)}")
    page.wait_for_timeout(SETTLE_MS)
    page.screenshot(path=f"{OUT}/condo-distance-chat-{name}.png")
    check_rings(page, f"{name}・チャット", [10, 20, 30])
    check(f"[{name}] チャット：横にはみ出さない", not page_overflows(page))
    check(f"[{name}] チャット：JS エラーと「収まらない」の警告が無い", errors == [], " / ".join(errors[:3]))
    context.close()


def check_detail_entry(browser: Browser, name: str, viewport: dict) -> None:
    context, page, errors = open_page(browser, viewport)
    page.goto(f"{BASE}/?{urllib.parse.urlencode([('grp', OTEMACHI)])}", wait_until="domcontentloaded")
    button = page.get_by_role("button", name="よく行く場所にする", exact=True)
    button.wait_for(state="visible", timeout=WAIT_MS)
    button.click()
    wait_until(page, lambda: param(page, "color") == METRIC, 10)
    check(
        f"[{name}] 駅詳細の「よく行く場所にする」：70㎡換算・30km の色分け・駅詳細は閉じる",
        param(page, "color") == METRIC and param(page, "colorIn") == f"near:{OTEMACHI}@30000" and param(page, "grp") is None,
        page.url,
    )
    check(f"[{name}] 札が出る", wait_until(page, lambda: card_of(page).count() == 1 and card_of(page).first.is_visible(), 20))
    page.go_back()
    wait_until(page, lambda: param(page, "grp") == OTEMACHI, 5)
    check(f"[{name}] 戻る 1 回で駅詳細に戻る（色分けも外れる）", param(page, "grp") == OTEMACHI and param(page, "color") is None, page.url)
    page.go_forward()
    wait_until(page, lambda: param(page, "color") == METRIC, 5)
    page.goto(f"{origin_url()}&{urllib.parse.urlencode([('grp', OTEMACHI)])}", wait_until="domcontentloaded")
    active = page.get_by_role("button", name="よく行く場所", exact=True)
    active.wait_for(state="visible", timeout=WAIT_MS)
    check(f"[{name}] 起点の駅の詳細は「よく行く場所」（押せない）", active.is_disabled() and active.get_attribute("aria-pressed") == "true")
    check(f"[{name}] 入口：JS エラーが無い", errors == [], " / ".join(errors[:3]))
    context.close()


def check_point_entry(browser: Browser, name: str, viewport: dict) -> None:
    context, page, errors = open_page(browser, viewport)
    point = "139.76724,35.68118"
    page.goto(f"{BASE}/?pt={point}", wait_until="domcontentloaded")
    button = page.get_by_role("button", name="をよく行く場所にする", exact=False)
    button.first.wait_for(state="visible", timeout=WAIT_MS)
    label = button.first.inner_text()
    nearest = page.locator('aside[aria-label="選んだ地点"] li button').first.locator("span span").first.inner_text()
    check(f"[{name}] 地点のカード：「◆{nearest}をよく行く場所にする」（いちばん近い駅）", label.strip() == f"{nearest}をよく行く場所にする", label)
    button.first.click()
    wait_until(page, lambda: param(page, "color") == METRIC, 10)
    colored_in = param(page, "colorIn") or ""
    check(
        f"[{name}] 地点のカード：その駅から 30km の色分け・地点は外れる",
        colored_in.startswith(f"near:{nearest}") and colored_in.endswith("@30000") and param(page, "pt") is None,
        page.url,
    )
    page.go_back()
    wait_until(page, lambda: param(page, "pt") == point, 5)
    check(f"[{name}] 戻る 1 回で地点に戻る", param(page, "pt") == point and param(page, "color") is None, page.url)
    check(f"[{name}] 地点の入口：JS エラーが無い", errors == [], " / ".join(errors[:3]))
    context.close()


def run_width(browser: Browser, name: str, viewport: dict) -> None:
    phone = viewport["width"] < 640
    print(f"[{name}] よく行く場所（{viewport['width']}×{viewport['height']}）")
    classes = api("/api/stations/classes", [("metric", METRIC), ("area", f"near:{OTEMACHI}@30000"), ("max", str(MAX))])
    context, page, errors = open_page(browser, viewport)
    goto_origin(page, origin_url())
    if not phone:
        opens = viewport["width"] >= OPEN_CARD_MIN_WIDTH_PX
        state = card_toggle(page).get_attribute("aria-expanded")
        summary = card_of(page).inner_text()
        check(
            f"[{name}] 広い画面：札は{'開いて' if opens else '畳んで（近い順の見出しを題の下に）'}始まる",
            state == ("true" if opens else "false") and (opens or "駅（近い順）" in summary),
            f"{state}｜{summary[:60]}",
        )
        check(f"[{name}] 広い画面：始めの札は FAB のボタンと重ならない", fab_under_card(page) == [], f"{fab_under_card(page)}")
        set_card_open(page, True)
        check(f"[{name}] 広い画面：開いた札も FAB のボタンと重ならない", fab_under_card(page) == [], f"{fab_under_card(page)}")
    page.screenshot(path=f"{OUT}/condo-distance-{name}.png")
    check_open(page, name, phone, classes)
    image = check_rings(page, name, [10, 20, 30])
    check_max(page, name, classes, image)
    check_radius(page, name)
    check_steps(page, name)
    if not phone:
        # 畳んで始まる幅では、開いた札が円の真ん中を覆うので、畳んでからホバーする。
        set_card_open(page, viewport["width"] >= OPEN_CARD_MIN_WIDTH_PX)
        check_hover(page, name, classes)
        set_card_open(page, True)
    check_row_select(page, name, phone, viewport)
    check_list(page, name, phone)
    # 近い順の駅を押すと地図はその駅へ寄る（戻っても寄ったまま）。円の全体が見える形に開き直してから ✕ を確かめる。
    goto_origin(page, origin_url())
    check_close(page, name)
    if phone:
        goto_origin(page, origin_url())
        check_sheet(page, name, viewport)
    check(f"[{name}] 横にはみ出さない（最後）", not page_overflows(page))
    check(f"[{name}] JS エラーと「収まらない」の警告が無い", errors == [], " / ".join(errors[:3]))
    context.close()
    check_detail_entry(browser, name, viewport)
    check_point_entry(browser, name, viewport)
    if name in CHAT_WIDTHS:
        check_chat_entry(browser, name, viewport)


def main() -> None:
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        for name, viewport in VIEWPORTS:
            run_width(browser, name, viewport)
        browser.close()
    print()
    print(f"FAILURES: {len(failures)}")
    for failure in failures:
        print(f"  - {failure}")
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()

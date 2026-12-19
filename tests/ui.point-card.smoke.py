#!/usr/bin/env python3
"""地図で地点を選ぶ（右クリック・長押し）と、地点のカードを実ブラウザで確かめる
（2026-12・`docs/261128_fix_PLAN_app_description.md` §7.2 ②-2・§8 の PR-4）。

使い方:
    pnpm build && pnpm start -p 3399     # 別プロセスで
    pip install playwright && playwright install chromium
    python3 tests/ui.point-card.smoke.py [出力ディレクトリ] [BASE]
    POINT_SMOKE_ONLY=wide,phone python3 tests/ui.point-card.smoke.py …   # 幅を絞る

近くの駅（`/api/stations?near=`）と地点の災害（`/api/hazard/point`）は本物のサーバを通す。`/api/chat` だけは差し替え、
送られた本文（地図の文脈）を記録して、短い答えを返す（Gemini を使わない）。

## 見ること（PC は 1440・1024 で右クリック、携帯は 390・360・320 で長押し）

1. 選ぶと URL に `?pt=経度,緯度`（小数 5 桁まで）が載り、駅（`?grp`）は無い。ピン（印）が 1 つ
2. カード：「選んだ地点」・近くの駅 3 駅（近い順・距離つき・「まわりを見る」）・その地点の災害（もし起きたら）
3. 置き場所：PC は駅詳細と同じ右の枠、携帯は地図の下（高さは画面の 45% まで）。**ピンはカードに隠れない**
4. AI：チャットに「現在の対象：選んだ地点」と「この場所」の候補が出て、送った本文に `selectedPoint`（URL と同じ地点）が載る。
   会話の前は、できること 4 つのボタンが「この場所…」を聞き、チップはボタンと重ならないものだけ（2026-12-19・
   `docs/261219_user_feedback_chat_station_bug.md` §6）。携帯はチャットを開いている間カードを隠し、閉じると戻る（地点は選んだまま）
5. 「まわりを見る」：その駅を選び（`?grp`）、地点は外れる（ピン・カードが消える）。「戻る」で地点に戻る。
   駅を選んでいるときに右クリックすると、駅は外れて地点になる（駅と地点は同時に選ばない）
6. ×：地点を外す（URL・ピン・カード）
7. 再読み込み（共有リンク）：カードが出て、ピンが見える所にある
8. 選ばないこと：PC の左クリック・右ドラッグ（回す）、携帯の短いタップ・ドラッグ・2 本指。駅の上の長押しは、長く押しても
   （1.5 秒）駅ではなく地点。長押しのあとに地図が受け取る contextmenu では、触れている間も離した直後も選び直さない
   （離して 1 秒を過ぎれば選び直す・`run_touch_contextmenu`）
9. 画面のエラーなし
"""

import json
import os
import re
import sys
import time
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import Browser, Page, sync_playwright

OUT = sys.argv[1] if len(sys.argv) > 1 else "."
BASE = sys.argv[2] if len(sys.argv) > 2 else "http://localhost:3399"

DESKTOP = {"wide": {"width": 1440, "height": 900}, "mid": {"width": 1024, "height": 800}}
PHONE = {
    "phone": {"width": 390, "height": 844},
    "phone360": {"width": 360, "height": 780},
    "phone320": {"width": 320, "height": 640},
}
CARD = "aside[aria-label='選んだ地点']"
WELCOME = 'section[aria-label="このアプリでできること"]'
MARKER = ".selected-point-marker"
WAIT_MS = 30_000
LONG_PRESS_S = 0.8
LONG_HOLD_S = 1.5
# `src/components/map/pointPicking.ts` の CONTEXTMENU_AFTER_TOUCH_MS（指を離してから、この間の contextmenu は数えない）。
CONTEXTMENU_AFTER_TOUCH_S = 1.0
SHEET_RATIO = 0.45
STREAM_HEADERS = {"content-type": "text/event-stream", "x-vercel-ai-ui-message-stream": "v1", "cache-control": "no-cache"}
POINT_PATTERN = re.compile(r"^-?\d+(\.\d{1,5})?,-?\d+(\.\d{1,5})?$")
DISTANCE_PATTERN = re.compile(r"^\d+(\.\d)?k?m$")
# 地点の周りの人口は 2026-12-09 から（エリアの要約の「選んだ地点」・`docs/261208_PLAN_point_area.md` §7.3）。
POINT_CHIPS = [
    "この場所の周りの人口は？",
    "この場所の水害リスクは？",
    "この場所の近くの避難場所は？",
    "この場所に近い駅は？",
]

# 幅を絞る（`POINT_SMOKE_ONLY=wide,phone`・わざと壊す確かめで、1 回を短くするとき）。空なら全部。
ONLY = [name for name in os.environ.get("POINT_SMOKE_ONLY", "").split(",") if name]

failures: list[str] = []


def check(label: str, condition: bool, detail: str = "") -> None:
    print(f"  {'OK  ' if condition else 'FAIL'} {label}" + (f" — {detail}" if detail else ""))
    if not condition:
        failures.append(f"{label}{' — ' + detail if detail else ''}")


# --- 状態を読む ------------------------------------------------------------------------------------------


def params(page: Page) -> dict[str, str]:
    """いまの URL の値。**`page.url` は使わない**——同期版の Playwright は、こちらが待っている間（`time.sleep`）に届いた
    URL の書き換え（pushState）を `page.url` に反映しない。ページから直接読む。"""
    href = page.evaluate("() => location.href")
    return {key: values[0] for key, values in parse_qs(urlparse(href).query).items()}


def href(page: Page) -> str:
    return page.evaluate("() => location.href")


def point_param(page: Page) -> str | None:
    return params(page).get("pt")


def wait_map(page: Page) -> None:
    page.locator("canvas.maplibregl-canvas").wait_for(state="visible", timeout=WAIT_MS)
    # 駅の層が載るまで（地図の準備ができる合図はストアにしか無いので、出典と拡大縮小が出てから少し待つ）。
    page.locator(".maplibregl-ctrl-zoom-in").wait_for(state="visible", timeout=WAIT_MS)
    time.sleep(2.5)


def wait_until(page: Page, predicate, timeout_s: float = 10.0) -> bool:
    """条件が満たされるまで待つ。待つ間は **Playwright の待機**で回す——`time.sleep` だと、その間に届いた事象（URL の書き換え・
    差し替えた `/api/chat` の受け取り）を同期版の Playwright が処理しない。"""
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        if predicate():
            return True
        page.wait_for_timeout(100)
    return predicate()


def card_box(page: Page) -> dict | None:
    card = page.locator(CARD)
    return card.bounding_box() if card.count() > 0 and card.is_visible() else None


def marker_box(page: Page) -> dict | None:
    marker = page.locator(MARKER)
    return marker.bounding_box() if marker.count() > 0 else None


def pin_tip(page: Page) -> tuple[float, float] | None:
    """ピンの先（しずく形の下の尖り）の画面の位置。印の箱の下端は先より 6px ほど下（影の楕円）なので、しずく形の絵
    （SVG の最初の path）の下端で測る（2026-12-09・ピンの先を地点に置き直した・`selectedPointMarker.ts`）。"""
    tip = page.evaluate("""() => { const path = document.querySelector('.selected-point-marker svg path');
      if (path === null) return null; const r = path.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.bottom } }""")
    return None if tip is None else (tip["x"], tip["y"])


def wait_pin_settled(page: Page, timeout_s: float = 10.0) -> None:
    """ピンが止まるまで待つ（地図が地点へ飛んでいる間は、ピンの画面の位置が動く）。"""
    deadline = time.time() + timeout_s
    last = None
    still = 0
    while time.time() < deadline and still < 3:
        box = marker_box(page)
        now = None if box is None else (round(box["x"]), round(box["y"]))
        still = still + 1 if now is not None and now == last else 0
        last = now
        page.wait_for_timeout(250)


def station_rows(page: Page) -> list[dict]:
    """近くの駅の行（駅名・距離）。"""
    return page.evaluate(
        """(selector) => [...document.querySelectorAll(`${selector} li button`)].map((button) => {
          const spans = button.querySelectorAll('span span')
          return { name: spans[0]?.textContent ?? '', distance: spans[1]?.textContent ?? '', text: button.textContent ?? '' }
        })""",
        CARD,
    )


# --- 操作 --------------------------------------------------------------------------------------------------


def right_click(page: Page, x: float, y: float) -> None:
    page.mouse.click(x, y, button="right")


def long_press(page: Page, cdp, x: float, y: float, hold_s: float = LONG_PRESS_S) -> None:
    cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": x, "y": y}]})
    time.sleep(hold_s)
    cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})


def drag_touch(page: Page, cdp, x: float, y: float, dy: float) -> None:
    cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": x, "y": y}]})
    for step in range(1, 9):
        cdp.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [{"x": x, "y": y + dy * step / 8}]})
        time.sleep(0.03)
    time.sleep(LONG_PRESS_S)
    cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})


def two_finger_hold(page: Page, cdp, x: float, y: float) -> None:
    points = [{"x": x - 40, "y": y, "id": 1}, {"x": x + 40, "y": y, "id": 2}]
    cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": points})
    time.sleep(LONG_PRESS_S)
    cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})


def mock_chat(page: Page, bodies: list[dict]) -> None:
    """`/api/chat` を差し替え、本文を記録して短い答えを返す。"""

    def handle(route):
        try:
            bodies.append(json.loads(route.request.post_data or "{}"))
        except json.JSONDecodeError:
            bodies.append({})
        chunks = [
            {"type": "start", "messageId": f"m{len(bodies)}"},
            {"type": "start-step"},
            {"type": "text-start", "id": "t1"},
            {"type": "text-delta", "id": "t1", "delta": "（差し替えた答え）"},
            {"type": "text-end", "id": "t1"},
            {"type": "finish-step"},
            {"type": "data-promotions", "id": "promotions", "data": []},
            {"type": "data-map", "id": "map", "data": {"messages": [{"role": "assistant", "text": "（差し替えた答え）"}], "mapActions": [], "panels": []}},
            {"type": "finish"},
        ]
        body = "".join(f"data: {json.dumps(chunk, ensure_ascii=False)}\n\n" for chunk in chunks) + "data: [DONE]\n\n"
        route.fulfill(status=200, headers=STREAM_HEADERS, body=body)

    page.route("**/api/chat", handle)


# --- 共通の確かめ ------------------------------------------------------------------------------------------


def check_selected(page: Page, name: str, phone: bool) -> None:
    wait_until(page, lambda: point_param(page) is not None, 5)
    point = point_param(page)
    check(f"[{name}] URL に ?pt=経度,緯度（小数 5 桁まで）", point is not None and POINT_PATTERN.match(point) is not None, str(point))
    check(f"[{name}] 駅（?grp）は選ばない", "grp" not in params(page), href(page))
    page.locator(CARD).wait_for(state="visible", timeout=WAIT_MS)
    check(f"[{name}] ピンが 1 つ", page.locator(MARKER).count() == 1)
    check(f"[{name}] カードの見出しは「選んだ地点」", page.locator(f"{CARD} h2").first.inner_text() == "選んだ地点")
    wait_until(page, lambda: len(station_rows(page)) > 0, 20)
    rows = station_rows(page)
    check(f"[{name}] 近くの駅は 3 駅", len(rows) == 3, json.dumps(rows, ensure_ascii=False))
    distances = [row["distance"] for row in rows]
    check(f"[{name}] 距離は「612m」「1.8km」の形", all(DISTANCE_PATTERN.match(d) for d in distances), str(distances))
    meters = [float(d[:-2]) * 1000 if d.endswith("km") else float(d[:-1]) for d in distances]
    check(f"[{name}] 近い順", meters == sorted(meters), str(meters))
    check(f"[{name}] どの行も「まわりを見る」", all("まわりを見る" in row["text"] for row in rows))
    # 地点では出さない値（地価・バス停）だけを言う（人口・年齢・将来の人口は「このまわり」の段が地点の値で出す・261208 §6.1・D-5）
    check(f"[{name}] 駅ごとの値であることの 1 行", page.locator(CARD).get_by_text("地価・バス停は、駅のまわりの値です。").count() == 1)
    hazard_ready = wait_until(page, lambda: page.locator(CARD).get_by_role("heading", name="この地点").count() > 0, 30)
    check(f"[{name}] その地点の災害（もし起きたら・見出しは「この地点」）", hazard_ready)
    check(f"[{name}] 「もし起きたら」の段", page.locator(CARD).get_by_role("heading", name="もし起きたら").count() == 1)
    box, pin = card_box(page), marker_box(page)
    viewport = page.viewport_size or {"width": 0, "height": 0}
    if box is None or pin is None:
        check(f"[{name}] カードとピンの位置を測れる", False)
        return
    if phone:
        check(f"[{name}] 携帯：カードは地図の下（下端・幅いっぱい）", abs(box["y"] + box["height"] - viewport["height"]) <= 2 and box["width"] >= viewport["width"] - 2, str(box))
        check(f"[{name}] 携帯：カードの高さは画面の 45% まで", box["height"] <= viewport["height"] * SHEET_RATIO + 2, f"{box['height']:.0f}px")
        check(f"[{name}] 携帯：ピンはカードの上（隠れない）", pin["y"] + pin["height"] <= box["y"] + 1, f"ピン下端 {pin['y'] + pin['height']:.0f}・カード上端 {box['y']:.0f}")
    else:
        check(f"[{name}] PC：カードは右の枠（右端・ヘッダの下）", abs(viewport["width"] - (box["x"] + box["width"]) - 12) <= 2 and abs(box["y"] - 80) <= 2, str(box))
        check(f"[{name}] PC：ピンはカードの左（隠れない）", pin["x"] + pin["width"] <= box["x"], f"ピン右端 {pin['x'] + pin['width']:.0f}・カード左端 {box['x']:.0f}")
    check(f"[{name}] ピンは画面の中", 0 <= pin["x"] and pin["x"] + pin["width"] <= viewport["width"] and pin["y"] >= 0)


def check_chat(page: Page, name: str, phone: bool, bodies: list[dict]) -> None:
    point = point_param(page)
    if phone:
        page.get_by_role("button", name="AI チャットを開閉（⌘K）").click()
        hidden = wait_until(page, lambda: page.locator(CARD).count() == 0, 5)
        check(f"[{name}] 携帯：チャットを開くとカードを隠す", hidden)
        check(f"[{name}] 携帯：地点は選んだまま（URL・ピン）", point_param(page) == point and page.locator(MARKER).count() == 1)
    subject = page.get_by_text("現在の対象：選んだ地点")
    subject.first.wait_for(state="visible", timeout=WAIT_MS)
    check(f"[{name}] チャットに「現在の対象：選んだ地点」", subject.count() >= 1)
    # 会話の前は、できること 4 つのボタンが「この場所…」を聞き（title が聞く質問）、チップはボタンと重ならないものだけ（261219 §6）。
    buttons = page.locator(WELCOME).locator("ul > li > button")
    asked = [(buttons.nth(index).get_attribute("title") or "").removeprefix("「").removesuffix("」と聞く")
             for index in range(buttons.count())]
    chips = [chip for chip in POINT_CHIPS if page.get_by_role("button", name=chip, exact=True).count() == 1]
    check(f"[{name}] 「この場所」の候補 {len(POINT_CHIPS)} つは、ボタンかチップのどちらか 1 つに出る",
          set(POINT_CHIPS) <= set(asked) | set(chips) and not set(asked) & set(chips), f"ボタン {asked}・チップ {chips}")
    before = len(bodies)
    page.locator(WELCOME).locator(f'button[title="「{POINT_CHIPS[0]}」と聞く"]').click()
    sent = wait_until(page, lambda: len(bodies) > before, 10)
    body = bodies[-1] if sent else {}
    expected = [float(value) for value in (point or "0,0").split(",")]
    check(f"[{name}] 送った本文に selectedPoint（URL と同じ地点）", body.get("selectedPoint") == expected, json.dumps({k: body.get(k) for k in ("selectedPoint", "selectedGrp")}))
    check(f"[{name}] 送った本文に駅（selectedGrp）は無い", "selectedGrp" not in body)
    # 地点にも地図の半径を添える（AI が地点の周りを数える円の、言われなかったときの半径・261208 §7.1）。この画面はヘッダの既定 1km
    check(f"[{name}] 送った本文に地図の半径（radiusM＝1000）", body.get("radiusM") == 1000, json.dumps({"radiusM": body.get("radiusM")}))
    page.get_by_text("（差し替えた答え）").first.wait_for(state="visible", timeout=WAIT_MS)
    if phone:
        page.get_by_role("button", name="チャットを閉じる").click()
        back = wait_until(page, lambda: card_box(page) is not None, 5)
        check(f"[{name}] 携帯：チャットを閉じるとカードが戻る", back)


def check_open_station(page: Page, name: str) -> None:
    point = point_param(page)
    rows = station_rows(page)
    first = rows[0]["name"] if rows else ""
    page.locator(f"{CARD} li button").first.click()
    opened = wait_until(page, lambda: "grp" in params(page), 10)
    grp = params(page).get("grp", "")
    check(f"[{name}] 「まわりを見る」でその駅を選ぶ（?grp）", opened and grp.startswith(first), f"{first} → {grp}")
    check(f"[{name}] 地点は外れる（?pt・ピン・カード）", "pt" not in params(page) and wait_until(page, lambda: page.locator(MARKER).count() == 0 and page.locator(CARD).count() == 0, 5))
    detail = page.get_by_text(first, exact=False)
    check(f"[{name}] 駅詳細が開く", wait_until(page, lambda: detail.count() > 0, 10))
    page.go_back()
    restored = wait_until(page, lambda: point_param(page) == point and "grp" not in params(page), 10)
    check(f"[{name}] 「戻る」で地点に戻る（?pt が戻り、?grp は消える）", restored, href(page))
    check(f"[{name}] 戻ったらカードとピンも戻る", wait_until(page, lambda: card_box(page) is not None and page.locator(MARKER).count() == 1, 10))


def check_point_replaces_station(page: Page, name: str, width: int, y: float) -> None:
    """駅を選んでいるときに右クリックすると、駅は外れて地点になる（駅と地点は同時に選ばない）。"""
    page.locator(f"{CARD} li button").first.click()
    wait_until(page, lambda: "grp" in params(page), 10)
    # チャット（左）と駅詳細（右の枠）の間の地図。
    right_click(page, width / 2, y)
    replaced = wait_until(page, lambda: "pt" in params(page) and "grp" not in params(page), 10)
    check(f"[{name}] 駅を選んでいるときに右クリックすると、駅が外れて地点になる", replaced, href(page))
    check(f"[{name}] そのときもカードとピンが出る", wait_until(page, lambda: card_box(page) is not None and page.locator(MARKER).count() == 1, 10))


def check_close(page: Page, name: str) -> None:
    page.get_by_role("button", name="選んだ地点を閉じる").click()
    gone = wait_until(page, lambda: "pt" not in params(page) and page.locator(CARD).count() == 0 and page.locator(MARKER).count() == 0, 5)
    check(f"[{name}] × で地点を外す（URL・カード・ピン）", gone, href(page))


def check_reload(page: Page, name: str, phone: bool) -> None:
    point = point_param(page)
    page.reload(wait_until="networkidle")
    wait_map(page)
    page.locator(CARD).wait_for(state="visible", timeout=WAIT_MS)
    check(f"[{name}] 再読み込みで地点のカードが出る", point_param(page) == point)
    wait_pin_settled(page)  # 地点へ飛び終わるまで
    box, pin = card_box(page), marker_box(page)
    viewport = page.viewport_size or {"width": 0, "height": 0}
    visible = pin is not None and box is not None and 0 <= pin["x"] <= viewport["width"] and pin["y"] >= 0
    hidden_by_card = pin is not None and box is not None and (pin["y"] + pin["height"] > box["y"] + 1 if phone else pin["x"] + pin["width"] > box["x"])
    check(f"[{name}] 再読み込みのあと、ピンは見える所にある（カードに隠れない）", visible and not hidden_by_card, f"pin={pin} card={box}")
    # URL から開いた地点へは寄せる：ピンの先（地点）が、パネルを避けた部分の真ん中に来る（`map/padding.ts` の余白）。
    # PC はチャットとカードが同じ幅なので横は画面の真ん中・縦も真ん中。携帯は下のカード（45%）を避けた上の部分の真ん中。
    width, height = viewport["width"], viewport["height"]
    expected = (width / 2, height * (1 - SHEET_RATIO) / 2) if phone else (width / 2, height / 2)
    tip = pin_tip(page)
    centered = tip is not None and abs(tip[0] - expected[0]) <= 24 and abs(tip[1] - expected[1]) <= 24
    check(f"[{name}] 再読み込みで開いた地点へ寄せる（見えている部分の真ん中）", centered, f"ピンの先 {tip}・真ん中 {expected}")


# --- 画面幅ごと ----------------------------------------------------------------------------------------------


def run_desktop(browser: Browser, name: str, size: dict) -> None:
    print(f"\n== {name} ({size['width']}×{size['height']}・右クリック)")
    context = browser.new_context(viewport=size, locale="ja-JP")
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    bodies: list[dict] = []
    mock_chat(page, bodies)
    page.goto(f"{BASE}/", wait_until="networkidle")
    wait_map(page)
    width, height = size["width"], size["height"]
    # チャット（左 432px）と右の枠を避けた地図の上（中央より少し右）。
    x, y = 432 + (width - 432) * 0.45, height * 0.55

    page.mouse.click(x, y)
    time.sleep(0.6)
    check(f"[{name}] 左クリックでは地点を選ばない", "pt" not in params(page))
    page.mouse.move(x, y)
    page.mouse.down(button="right")
    page.mouse.move(x + 60, y + 10, steps=8)
    page.mouse.up(button="right")
    time.sleep(0.6)
    check(f"[{name}] 右ドラッグ（地図を回す）では地点を選ばない", "pt" not in params(page))

    right_click(page, x, y)
    check_selected(page, name, phone=False)
    page.screenshot(path=f"{OUT}/point-{name}.png")
    check_chat(page, name, phone=False, bodies=bodies)
    check_open_station(page, name)
    check_point_replaces_station(page, name, width, y)
    check_reload(page, name, phone=False)
    first = point_param(page)
    # 2 回目はチャットとカードの間の地図（1024px ではカードが 592px から始まる）。
    box = card_box(page)
    right_click(page, (432 + (box["x"] if box else width)) / 2, y - 60)
    moved = wait_until(page, lambda: point_param(page) not in (None, first), 5)
    check(f"[{name}] 別の所を右クリックすると、地点が替わる", moved, f"{first} → {point_param(page)}")
    check(f"[{name}] ピンは 1 つのまま", page.locator(MARKER).count() == 1)
    check_close(page, name)
    check(f"[{name}] 画面のエラーなし", not errors, "; ".join(errors[:3]))
    context.close()


def run_phone(browser: Browser, name: str, size: dict) -> None:
    print(f"\n== {name} ({size['width']}×{size['height']}・長押し)")
    context = browser.new_context(viewport=size, locale="ja-JP", has_touch=True, is_mobile=True, device_scale_factor=2)
    # 携帯の初回の案内は閉じておく（地図の下を覆う・この確かめの外）。
    context.add_init_script("try { localStorage.setItem('ai-database-map:guide-hint', 'done') } catch (e) {}")
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    bodies: list[dict] = []
    mock_chat(page, bodies)
    page.goto(f"{BASE}/", wait_until="networkidle")
    wait_map(page)
    cdp = context.new_cdp_session(page)
    width, height = size["width"], size["height"]
    x, y = width * 0.5, height * 0.62

    long_press(page, cdp, x, y, hold_s=0.15)
    time.sleep(0.6)
    check(f"[{name}] 短いタップでは地点を選ばない", "pt" not in params(page))
    drag_touch(page, cdp, x, y, dy=-60)
    time.sleep(0.6)
    check(f"[{name}] 押したまま動かす（地図のドラッグ）では選ばない", "pt" not in params(page))
    two_finger_hold(page, cdp, x, y)
    time.sleep(0.6)
    check(f"[{name}] 2 本指では選ばない", "pt" not in params(page))

    long_press(page, cdp, x, y)
    check_selected(page, name, phone=True)
    page.screenshot(path=f"{OUT}/point-{name}.png")
    check_chat(page, name, phone=True, bodies=bodies)
    check_open_station(page, name)
    # 駅詳細のシートを閉じる（戻る でもう閉じているはず）。
    check_reload(page, name, phone=True)
    check_close(page, name)
    check(f"[{name}] 画面のエラーなし", not errors, "; ".join(errors[:3]))
    context.close()


def run_touch_contextmenu(browser: Browser) -> None:
    """長押しのあとに地図が受け取る contextmenu で、地点を選び直さない（携帯のブラウザは長押しでも contextmenu を出す。
    同じ長押しで 2 回選ぶと、履歴を 2 つ積む）。

    ヘッドレスの Chromium は長押しで contextmenu を出さない。合成した contextmenu を送っても、指で触れたあとは地図に届かない
    （MapLibre 5.24 は、指で触れたあとと左ボタンの押し下げのあとは、右ボタンの押し下げが来るまで contextmenu を地図の事象に
    しない）。そこで**本物の右クリック**（右ボタンの押し下げ・contextmenu・離し）を送り、地図の contextmenu を確かに起こす。
    最後に、離して 1 秒を過ぎた右クリックでは選び直すことを見る——右クリックが守りまで届いていなければ、その前の 2 つは何も
    確かめていない。"""
    name = "phone-contextmenu"
    print(f"\n== {name}（長押しのあとの contextmenu）")
    size = PHONE["phone"]
    context = browser.new_context(viewport=size, locale="ja-JP", has_touch=True, is_mobile=True, device_scale_factor=2)
    context.add_init_script("try { localStorage.setItem('ai-database-map:guide-hint', 'done') } catch (e) {}")
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(f"{BASE}/", wait_until="networkidle")
    wait_map(page)
    page.evaluate(
        """() => {
          for (const type of ['touchend', 'contextmenu']) {
            window.addEventListener(type, () => { window[`__${type}At`] = Date.now() }, { capture: true })
          }
        }"""
    )
    cdp = context.new_cdp_session(page)
    x, y = size["width"] / 2, size["height"] * 0.4
    cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": x, "y": y}]})
    time.sleep(LONG_PRESS_S)
    picked = point_param(page)
    # 触れている間（MapLibre も地図の事象にしない）。
    right_click(page, x + 40, y + 40)
    page.wait_for_timeout(300)
    during = point_param(page)
    # カードが読み終わってから離す（読み込みと描画の最中に離すと、離した事象の処理が遅れ、次の右クリックが 1 秒の窓を過ぎうる）。
    wait_until(page, lambda: len(station_rows(page)) >= 1, 10)
    page.wait_for_load_state("networkidle")
    cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
    # 離した直後。離したときにブラウザが出す互換のマウスの事象（左ボタン・すぐ来る）を待ってから送る——右ボタンの押し下げの
    # あとに左ボタンの押し下げが来ると、MapLibre がその右クリックを捨て、守りまで届かない。
    page.wait_for_timeout(150)
    right_click(page, x - 40, y + 40)
    gap_s = page.evaluate("() => (window.__contextmenuAt - window.__touchendAt) / 1000")
    page.wait_for_timeout(300)
    after = point_param(page)
    page.wait_for_timeout(int(CONTEXTMENU_AFTER_TOUCH_S * 1000))
    right_click(page, x + 60, y + 60)
    later = wait_until(page, lambda: point_param(page) not in (None, picked), 5)
    check(f"[{name}] 長押しで地点を選ぶ", picked is not None)
    check(f"[{name}] 指が触れている間の右クリック（contextmenu）では、地点を選び直さない", during == picked, f"{picked} → {during}")
    check(
        f"[{name}] 確かめの前提：指を離してから {CONTEXTMENU_AFTER_TOUCH_S:g} 秒以内に右クリックした",
        0 < gap_s < CONTEXTMENU_AFTER_TOUCH_S,
        f"{gap_s:.2f} 秒",
    )
    check(f"[{name}] 指を離した直後の右クリックでも、地点を選び直さない", after == picked, f"{picked} → {after}")
    check(
        f"[{name}] 離して {CONTEXTMENU_AFTER_TOUCH_S:g} 秒を過ぎた右クリックでは選び直す（右クリックが地図に届いている）",
        later,
        f"{picked} → {point_param(page)}",
    )
    check(f"[{name}] 画面のエラーなし", not errors, "; ".join(errors[:3]))
    context.close()


def run_station_long_press(browser: Browser) -> None:
    """駅の上を長押ししたら、駅ではなく地点を選ぶ（指を離したときの click で駅を選ばない）。"""
    name = "phone-on-station"
    print(f"\n== {name}（駅の上の長押し）")
    size = PHONE["phone"]
    context = browser.new_context(viewport=size, locale="ja-JP", has_touch=True, is_mobile=True, device_scale_factor=2)
    context.add_init_script("try { localStorage.setItem('ai-database-map:guide-hint', 'done') } catch (e) {}")
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    # 駅を選んで地図をその駅に寄せ（真ん中に来る）、シートを閉じる。シートが開ききってから、名前の完全一致で押す
    # （部分一致だと「選んだ地点を閉じる」「チャットを閉じる」にも当たる）。閉じたこと（?grp が消え、覆いが消えた）を確かめてから長押しする。
    page.goto(f"{BASE}/?grp=%E6%97%A5%E5%90%89%231", wait_until="networkidle")
    wait_map(page)
    close = page.get_by_role("button", name="閉じる", exact=True)
    close.wait_for(state="visible", timeout=WAIT_MS)
    page.wait_for_timeout(800)  # シートが上がりきるまで
    close.click()
    closed = wait_until(page, lambda: "grp" not in params(page), 10)
    check(f"[{name}] 準備：駅の詳細のシートを閉じた（?grp が消える）", closed, href(page))
    wait_until(page, lambda: page.locator("[data-vaul-overlay]").count() == 0, 5)
    page.wait_for_timeout(800)  # シートが下がりきるまで
    cdp = context.new_cdp_session(page)
    # 長く押す（1.5 秒）。click は指を離したときに来るので、長く押すほど、地点を選んでから click までが開く
    # （以前の「選んでから 600ms」の窓では、1.2 秒押すと駅を選んだ）。
    long_press(page, cdp, size["width"] / 2, size["height"] / 2, hold_s=LONG_HOLD_S)
    selected = wait_until(page, lambda: "pt" in params(page), 5)
    page.wait_for_timeout(1500)  # 指を離したあとの click を待つ
    check(f"[{name}] 駅の上の長押しは地点を選ぶ", selected, href(page))
    check(f"[{name}] 駅は選ばない（?grp が無い）", "grp" not in params(page), href(page))
    check(f"[{name}] 画面のエラーなし", not errors, "; ".join(errors[:3]))
    context.close()


def main() -> int:
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        for name, size in DESKTOP.items():
            if not ONLY or name in ONLY:
                run_desktop(browser, name, size)
        for name, size in PHONE.items():
            if not ONLY or name in ONLY:
                run_phone(browser, name, size)
        if not ONLY or "phone-on-station" in ONLY:
            run_station_long_press(browser)
        if not ONLY or "phone-contextmenu" in ONLY:
            run_touch_contextmenu(browser)
        browser.close()
    print()
    if failures:
        print(f"FAIL {len(failures)} 項目")
        for failure in failures:
            print(f"  - {failure}")
        return 1
    print("ALL PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())

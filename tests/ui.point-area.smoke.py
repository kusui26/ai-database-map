#!/usr/bin/env python3
"""地点のまわりの画面を実ブラウザで確かめる（2026-12-09・`docs/261208_PLAN_point_area.md` §6・PR-3）。

使い方:
    pnpm build && pnpm start -p 3399     # 別プロセスで
    python3 tests/ui.point-area.smoke.py [出力ディレクトリ] [BASE]

材料は本物のサーバ（地点の要約 `/api/areas/summary?area=point:…`・近くの駅・地点の災害）。期待する値は**同じサーバの要約の見出し**
から読む——カードの文が共通 API の文と同じこと（画面で数を組み立てない）を見る。地点の要約は IP ごとに 1 分 30 回までなので、
幅ごとに別の `x-real-ip` を送る（ローカルの `next start` では送れる・`lib/http.ts` の `clientIp`）。

## 見ること（5 幅：1440・1280・1128・1024・390）

1. カード：「このまわり（1km）」の段が近くの駅と災害の間にあり、3 行（人口・高齢化率・将来の人口）の文が要約の見出しと同じ。
   人口の値のすぐ下にだけ、2025 年の作り方の断りが 1 行（ほかの 2 行には無い）。
   近くの駅の下の注記は「地価・バス停は、駅のまわりの値です。」
2. ヘッダの半径：地点を選んでいる間は「地点からの範囲（半径）」（ヘッダの無い幅は飛ばす）。半径を替えると段の題と値が替わる
   （2km の要約の見出しと同じ）
3. 地図の円（1440・チャットを閉じて）：選んだ地点を中心に、ヘッダの半径の円。画素の半径は縮尺の棒から求めた値と合い（±8%）、
   500m → 1km で 2 倍。円の中心はピンの先（±3px・以前はピンの先が地点より約 20px 上に出ていた）。地点を外すと円も消える
4. 「くわしく ›」：この地点のエリアの図を開く（1128 以上はキャンバスの列、1024・390 はモーダル）。札は「選んだ地点から 1km」
   （緯度・経度を添えない）
5. 重なり（1440・1280・1128・チャットを開いたまま）：エリアの図の列・チャット・地点のカードが重ならない
6. 図の地点は地図に合わせる（1440）：地図で別の地点を選び直すと図の地点もその地点（URL の figAreas）、ヘッダの半径を替えると
   円の半径も替わる（札は「選んだ地点から 2km」）。カードの段も、選び直した地点の 2km の要約の見出し
7. 画面のエラーなし
"""

import json
import re
import sys
import time
import urllib.parse
import urllib.request
import uuid
from urllib.parse import parse_qs, urlparse

import numpy as np
from PIL import Image
from playwright.sync_api import Browser, BrowserContext, Page, sync_playwright

OUT = sys.argv[1] if len(sys.argv) > 1 else "."
BASE = sys.argv[2] if len(sys.argv) > 2 else "http://localhost:3399"

POINT = (139.642, 35.55)
WIDTHS = {
    "wide": {"width": 1440, "height": 900},
    "w1280": {"width": 1280, "height": 860},
    "w1128": {"width": 1128, "height": 820},
    "mid": {"width": 1024, "height": 800},
    "phone": {"width": 390, "height": 844},
}
CANVAS_WIDTHS = {"wide", "w1280", "w1128"}
CARD = "aside[aria-label='選んだ地点']"
CANVAS = "aside[aria-label='キャンバス']"
CHAT = "aside[aria-label='AI チャット']"
DIALOG = "[role='dialog']"
MARKER = ".selected-point-marker"
WAIT_MS = 30_000
NOTE_JA = "地価・バス停は、駅のまわりの値です。"
LINE_IDS = ("population", "agingRate", "populationFuture")
LINE_LABELS = ("人口", "高齢化率", "将来の人口")
#: 割り振って作った 2025 年の人口の断り（`pipeline/pop_2025_wording.py`・カタログの `provisionalJa`）。
PROVISIONAL_JA = "2025年は国勢調査の小地域の人口を当サイトで割り振った値です。"
#: 円の画素の半径の許し（縮尺の棒から求めた値に対して）と、円の中心とピンの先のずれの許し（画素）。
RADIUS_TOLERANCE = 0.08
CENTER_TOLERANCE_PX = 3
#: 画像の差分で「変わった」とみなす色の差（0〜255）。
DIFF_THRESHOLD = 10
#: 差分を見る範囲（ピンの先から、大きいほうの円の半径の何倍まで）。カードの影（shadow-2xl・カードの外へ約 40px）や下の
#: ボタンの動きを拾わない。
SCAN_RADIUS_RATIO = 1.6

failures: list[str] = []


def check(label: str, condition: bool, detail: str = "") -> None:
    print(f"  {'OK  ' if condition else 'FAIL'} {label}" + (f" — {detail}" if detail else ""))
    if not condition:
        failures.append(f"{label}{' — ' + detail if detail else ''}")


# --- 共通 API（期待する文） --------------------------------------------------------------------------------


def api_headlines(lon: float, lat: float, radius_m: int, ip: str) -> dict[str, str]:
    """同じサーバの要約の見出し（区域の値の id → 文。作り方の断りがあれば次の行に＝カードに出る形）。"""
    ref = urllib.parse.quote(f"point:{lon},{lat}@{radius_m}", safe=":,@")
    request = urllib.request.Request(f"{BASE}/api/areas/summary?area={ref}&radiusM={radius_m}&colorBy=none",
                                     headers={"x-real-ip": ip})
    with urllib.request.urlopen(request, timeout=60) as response:
        body = json.load(response)
    return {total["id"]: "\n".join(text for text in (total["headlineJa"], total["noteJa"]) if text is not None)
            for total in body["areas"][0]["totals"]}


# --- ページ ------------------------------------------------------------------------------------------------


def params(page: Page) -> dict[str, list[str]]:
    return parse_qs(urlparse(page.evaluate("() => location.href")).query)


def wait_until(page: Page, predicate, timeout_s: float = 15.0) -> bool:
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        if predicate():
            return True
        page.wait_for_timeout(150)
    return predicate()


def open_point(page: Page, radius_m: int) -> None:
    lon, lat = POINT
    page.goto(f"{BASE}/?pt={lon},{lat}&r={radius_m}", wait_until="domcontentloaded")
    page.locator("canvas.maplibregl-canvas").wait_for(state="visible", timeout=WAIT_MS)
    page.locator(".maplibregl-ctrl-zoom-in").wait_for(state="visible", timeout=WAIT_MS)
    page.locator(CARD).wait_for(state="visible", timeout=WAIT_MS)
    page.wait_for_timeout(2500)  # 地点へ飛んで寄せ終わるまで


def around_heading(page: Page):
    return page.locator(CARD).get_by_role("heading", name=re.compile("^このまわり"))


def around_lines(page: Page) -> list[tuple[str, str]]:
    # `has` の中の探し方は外の要素から数える（カードから探し直さない）
    section = page.locator(CARD).locator("section", has=page.get_by_role("heading", name=re.compile("^このまわり")))
    labels = section.locator("dt").all_inner_texts()
    values = section.locator("dd").all_inner_texts()
    return list(zip(labels, values))


def wait_around(page: Page, title: str, expected_first: str) -> bool:
    """段の題がそうなり、1 行目が期待の文になるまで（半径を替えた直後は前の値を薄く出したまま待つ）。"""
    def ready() -> bool:
        lines = around_lines(page)
        return around_heading(page).count() == 1 and around_heading(page).inner_text() == title \
            and len(lines) > 0 and lines[0][1] == expected_first
    return wait_until(page, ready, 20)


def section_order(page: Page) -> list[str]:
    """カードの段の見出しの並び。"""
    return page.locator(CARD).locator("section h3").all_inner_texts()


def header_radius_label(page: Page) -> str | None:
    group = page.locator("[role='group'][aria-label$='からの範囲（半径）']")
    return group.first.get_attribute("aria-label") if group.count() > 0 and group.first.is_visible() else None


def click_header_radius(page: Page, label: str) -> None:
    page.locator("[role='group'][aria-label$='からの範囲（半径）']").first.get_by_role("button", name=label, exact=True).click()


def box_of(page: Page, selector: str) -> dict | None:
    element = page.locator(selector)
    return element.first.bounding_box() if element.count() > 0 and element.first.is_visible() else None


def overlaps(a: dict, b: dict, slack: float = 1.0) -> bool:
    return not (a["x"] + a["width"] <= b["x"] + slack or b["x"] + b["width"] <= a["x"] + slack
                or a["y"] + a["height"] <= b["y"] + slack or b["y"] + b["height"] <= a["y"] + slack)


def chat_open(page: Page) -> bool:
    return page.locator(CHAT).count() > 0 and page.locator(CHAT).first.get_attribute("aria-hidden") != "true"


# --- 1・2・4：カード・ヘッダの半径・「くわしく」 --------------------------------------------------------------


def check_card(page: Page, name: str, ip: str) -> None:
    open_point(page, 1000)
    want = api_headlines(*POINT, 1000, ip)
    ready = wait_around(page, "このまわり（1km）", want["population"])
    check(f"[{name}] 段「このまわり（1km）」が出る", ready, str(around_lines(page)))
    order = section_order(page)
    check(f"[{name}] 段の順：近くの駅 → このまわり → 災害", len(order) >= 3 and order[0] == "近くの駅"
          and order[1].startswith("このまわり"), " / ".join(order))
    lines = around_lines(page)
    check(f"[{name}] 3 行（人口・高齢化率・将来の人口）の名前", [label for label, _ in lines] == list(LINE_LABELS), str(lines))
    check(f"[{name}] 3 行の文 ＝ 共通 API の要約の見出し", [value for _, value in lines] == [want[i] for i in LINE_IDS],
          json.dumps(lines, ensure_ascii=False))
    noted = [label for label, value in lines if PROVISIONAL_JA in value]
    check(f"[{name}] 作り方の断りは人口の行にだけ・値は 2025 年", noted == ["人口"] and "人（2025年）" in lines[0][1], str(noted))
    check(f"[{name}] 近くの駅の下の注記は地価・バス停だけ", page.locator(CARD).get_by_text(NOTE_JA).count() == 1)
    label = header_radius_label(page)
    if label is not None:
        check(f"[{name}] ヘッダの半径は「地点からの範囲（半径）」", label == "地点からの範囲（半径）", label)
        click_header_radius(page, "2km")
        want2 = api_headlines(*POINT, 2000, ip)
        check(f"[{name}] 半径を 2km に替えると段の題と値が替わる（2km の要約の見出しと同じ）",
              wait_around(page, "このまわり（2km）", want2["population"]), str(around_lines(page)))
        click_header_radius(page, "1km")
        wait_around(page, "このまわり（1km）", want["population"])
    page.screenshot(path=f"{OUT}/point-area-card-{name}.png")


def check_more(page: Page, name: str) -> None:
    """「くわしく ›」：この地点のエリアの図（広い画面はキャンバスの列・狭い画面はモーダル）。札は短い名前。"""
    page.locator(CARD).get_by_role("button", name=re.compile("^くわしく")).click()
    opened = wait_until(page, lambda: params(page).get("fig") == ["area"], 10)
    check(f"[{name}] 「くわしく」でエリアの図を開く（URL の fig=area）", opened, str(params(page)))
    check(f"[{name}] 図のエリアはこの地点＠ヘッダの半径", params(page).get("figAreas") == [f"point:{POINT[0]},{POINT[1]}@1000"],
          str(params(page).get("figAreas")))
    container = CANVAS if name in CANVAS_WIDTHS else DIALOG
    shown = wait_until(page, lambda: page.locator(container).count() > 0
                       and page.locator(container).first.get_by_role("group", name="エリア").count() > 0, 20)
    check(f"[{name}] 図は{'キャンバスの列' if container == CANVAS else 'モーダル'}に出る", shown)
    chip = page.locator(container).first.get_by_role("group", name="エリア").get_by_role("button", name=re.compile("押すとエリアを替える"))
    chip_ready = wait_until(page, lambda: chip.count() > 0 and chip.first.get_attribute("title") == "選んだ地点から 1km", 20)
    check(f"[{name}] 札は「選んだ地点から 1km」（緯度・経度を添えない）", chip_ready,
          chip.first.get_attribute("title") if chip.count() > 0 else "札が無い")
    summary_ready = wait_until(page, lambda: page.locator(container).first.get_by_text("地点の円の値").count() > 0, 20)
    check(f"[{name}] 図に地点の要約（作り方「地点の円の値」）", summary_ready)
    page.screenshot(path=f"{OUT}/point-area-figure-{name}.png")


def check_overlap(page: Page, name: str) -> None:
    """チャットを開いたまま、エリアの図の列・チャット・地点のカードが重ならない。"""
    if not chat_open(page):
        page.get_by_role("button", name="AI チャットを開閉（⌘K）").click()
        wait_until(page, lambda: chat_open(page), 5)
    page.wait_for_timeout(800)  # 列の左右の動き（transition 300ms）が終わるまで
    canvas, card, chat = box_of(page, CANVAS), box_of(page, CARD), box_of(page, CHAT)
    if canvas is None or card is None or chat is None:
        check(f"[{name}] 列・カード・チャットを測れる", False, f"{canvas} {card} {chat}")
        return
    check(f"[{name}] エリアの図の列と地点のカードが重ならない", not overlaps(canvas, card),
          f"列 {canvas['x']:.0f}〜{canvas['x'] + canvas['width']:.0f}・カード {card['x']:.0f}〜")
    check(f"[{name}] エリアの図の列とチャットが重ならない", not overlaps(canvas, chat))
    check(f"[{name}] チャットと地点のカードが重ならない", not overlaps(chat, card))
    page.screenshot(path=f"{OUT}/point-area-overlap-{name}.png")


# --- 6：図の地点は地図に合わせる ------------------------------------------------------------------------------


def check_follow(page: Page, name: str, ip: str) -> None:
    canvas, card = box_of(page, CANVAS), box_of(page, CARD)
    marker = box_of(page, MARKER)
    if canvas is None or card is None or marker is None:
        check(f"[{name}] 地図の空いた所を測れる", False)
        return
    # 列とカードのあいだの地図を右クリック（ピンから少し離す）
    x = (canvas["x"] + canvas["width"] + card["x"]) / 2
    y = marker["y"] + marker["height"] + 120
    before = params(page).get("pt")
    page.mouse.click(x, y, button="right")
    moved = wait_until(page, lambda: params(page).get("pt") not in (None, before), 10)
    new_point = (params(page).get("pt") or [""])[0]
    check(f"[{name}] 地図で別の地点を選び直せる", moved, f"{before} → {new_point}")
    followed = wait_until(page, lambda: params(page).get("figAreas") == [f"point:{new_point}@1000"], 10)
    check(f"[{name}] 図の地点も選び直した地点になる（figAreas）", followed, str(params(page).get("figAreas")))
    click_header_radius(page, "2km")
    widened = wait_until(page, lambda: params(page).get("figAreas") == [f"point:{new_point}@2000"], 10)
    check(f"[{name}] ヘッダの半径を替えると図の地点の円も 2km", widened, str(params(page).get("figAreas")))
    chip = page.locator(CANVAS).get_by_role("group", name="エリア").get_by_role("button", name=re.compile("押すとエリアを替える"))
    check(f"[{name}] 札は「選んだ地点から 2km」", wait_until(page, lambda: chip.count() > 0
          and chip.first.get_attribute("title") == "選んだ地点から 2km", 20),
          chip.first.get_attribute("title") if chip.count() > 0 else "")
    lon, lat = (float(value) for value in new_point.split(","))
    want = api_headlines(lon, lat, 2000, ip)
    check(f"[{name}] カードの段も選び直した地点の 2km（要約の見出しと同じ）",
          wait_around(page, "このまわり（2km）", want["population"]), str(around_lines(page)))
    hazard = wait_until(page, lambda: page.locator(CARD).get_by_role("heading", name="この地点").count() > 0, 30)
    check(f"[{name}] 選び直した地点の災害も出る（読み込みを待ってから次へ）", hazard)


# --- 3：地図の円 -----------------------------------------------------------------------------------------------


def shot(page: Page) -> np.ndarray:
    path = f"{OUT}/_circle.png"
    page.screenshot(path=path)
    return np.asarray(Image.open(path).convert("RGB"), dtype=np.int16)


def meters_per_px(page: Page) -> float | None:
    """左下の縮尺の棒（「200 m」「1 km」と棒の画素の幅）から、1 画素あたりの m。"""
    scale = page.evaluate("""() => { const el = document.querySelector('.maplibregl-ctrl-scale');
      return el === null ? null : { text: el.textContent ?? '', width: el.getBoundingClientRect().width } }""")
    if scale is None:
        return None
    match = re.match(r"^\s*([\d.]+)\s*(k?m)\s*$", scale["text"])
    if match is None or scale["width"] <= 0:
        return None
    meters = float(match.group(1)) * (1000 if match.group(2) == "km" else 1)
    return meters / scale["width"]


def pin_tip(page: Page) -> tuple[float, float] | None:
    """ピンの先（しずく形の下の尖り）の画面の位置。印の箱の下端ではなく、しずく形の絵（SVG の最初の path）の下端で測る。"""
    tip = page.evaluate("""() => { const path = document.querySelector('.selected-point-marker svg path');
      if (path === null) return null; const r = path.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.bottom } }""")
    return None if tip is None else (tip["x"], tip["y"])


def chord(diff: np.ndarray, line: str, at: float, span: tuple[int, int]) -> tuple[float, float] | None:
    """差分の 1 行（または 1 列）が円を横切る所 → (中点, 半分の長さ)。円の弦の中点は、どの行でも円の中心の真横（真上）に来る。"""
    index, (low, high) = int(round(at)), span
    values = diff[index, low:high] if line == "row" else diff[low:high, index]
    hits = np.nonzero(values)[0] + low
    return None if hits.size == 0 else ((hits.min() + hits.max()) / 2, (hits.max() - hits.min()) / 2)


def circle_of(diff: np.ndarray, guess: tuple[float, float], window: tuple[int, int, int, int]) -> tuple[float, float, float, float] | None:
    """差分の中の円 → (中心 x, 中心 y, 横の半径, 縦の半径)。見当（ピンの先）を通る行と列で中心を求め、中心を通る行と列で半径を測る。"""
    left, top, right, bottom = window
    across, down = chord(diff, "row", guess[1], (left, right)), chord(diff, "col", guess[0], (top, bottom))
    if across is None or down is None:
        return None
    center = (across[0], down[0])
    across, down = chord(diff, "row", center[1], (left, right)), chord(diff, "col", center[0], (top, bottom))
    return None if across is None or down is None else (across[0], down[0], across[1], down[1])


#: 円を測る前にズームアウトする回数（地点の寄り 15 では 1km の円が 500 画素を超えて画面からはみ出す）。
CIRCLE_ZOOM_OUTS = 2


def check_circle(page: Page, name: str) -> None:
    open_point(page, 500)
    if chat_open(page):
        page.get_by_role("button", name="チャットを閉じる").click()
        page.wait_for_timeout(1200)
    for _ in range(CIRCLE_ZOOM_OUTS):
        page.locator(".maplibregl-ctrl-zoom-out").click()
        page.wait_for_timeout(900)
    page.wait_for_timeout(1500)
    card, tip, mpp = box_of(page, CARD), pin_tip(page), meters_per_px(page)
    if card is None or tip is None or mpp is None:
        check(f"[{name}] 円を測る材料（カード・ピン・縮尺）", False, f"{card} {tip} {mpp}")
        return
    reach = SCAN_RADIUS_RATIO * 1000 / mpp
    window = (int(tip[0] - reach), int(tip[1] - reach), int(tip[0] + reach), int(tip[1] + reach))
    s500 = shot(page)
    click_header_radius(page, "1km")
    page.wait_for_timeout(1500)
    s1000 = shot(page)
    page.locator(CARD).get_by_role("button", name="選んだ地点を閉じる").click()
    page.wait_for_timeout(1500)
    s_none = shot(page)
    circles = {radius: circle_of(np.abs(image - s_none).max(axis=2) > DIFF_THRESHOLD, tip, window)
               for radius, image in ((500, s500), (1000, s1000))}
    for radius, circle in circles.items():
        if circle is None:
            check(f"[{name}] {radius}m の円が描かれている（地点を外すと消える）", False)
            continue
        cx, cy, half_w, half_h = circle
        expected = radius / mpp
        size_ok = all(abs(half - expected) <= expected * RADIUS_TOLERANCE for half in (half_w, half_h))
        check(f"[{name}] {radius}m の円の画素の半径が縮尺と合う（±8%）", size_ok,
              f"横 {half_w:.0f}・縦 {half_h:.0f}・縮尺から {expected:.0f}px（{mpp:.2f} m/px）")
        check(f"[{name}] {radius}m の円の中心はピンの先（±{CENTER_TOLERANCE_PX}px）", abs(cx - tip[0]) <= CENTER_TOLERANCE_PX
              and abs(cy - tip[1]) <= CENTER_TOLERANCE_PX, f"中心 {cx:.1f},{cy:.1f}・ピンの先 {tip[0]:.1f},{tip[1]:.1f}")
    small, big = circles[500], circles[1000]
    if small is not None and big is not None:
        check(f"[{name}] 500m → 1km で円は 2 倍", abs(big[2] / small[2] - 2) <= 0.2, f"{big[2] / small[2]:.2f} 倍")
    diff = (np.abs(s1000 - s_none).max(axis=2) > DIFF_THRESHOLD).astype(np.uint8) * 255
    Image.fromarray(diff).save(f"{OUT}/point-area-circle-diff.png")
    Image.fromarray(s1000.astype(np.uint8)).crop(window).save(f"{OUT}/point-area-circle-1km.png")


# --- 本体 ------------------------------------------------------------------------------------------------------


def watched_page(context: BrowserContext) -> tuple[Page, list[str]]:
    """画面のエラー（console の error と、捕まえていない例外）を集めるページ。"""
    page, errors = context.new_page(), []
    page.on("console", lambda message: errors.append(message.text) if message.type == "error" else None)
    page.on("pageerror", lambda error: errors.append(str(error)))
    return page, errors


def run_width(browser: Browser, name: str, viewport: dict) -> None:
    ip = f"smoke-point-area-{name}-{uuid.uuid4().hex[:8]}"
    context = browser.new_context(viewport=viewport, locale="ja-JP")
    # IP の印は自分の API にだけ付ける（外の地図の配信に付けると、取り込みの前の問い合わせで断られる）
    context.route(f"{BASE}/api/**", lambda route: route.continue_(headers={**route.request.headers, "x-real-ip": ip}))
    print(f"\n=== {name} {viewport['width']}×{viewport['height']} ===")
    page, errors = watched_page(context)
    check_card(page, name, ip)
    check_more(page, name)
    if name in CANVAS_WIDTHS:
        check_overlap(page, name)
    if name == "wide":
        check_follow(page, name, ip)
    check(f"[{name}] 画面のエラーなし", not errors, " / ".join(errors[:3]))
    page.close()
    if name == "wide":
        # 円は新しいページで測る（前のページの読み込みの途中で移ると、止めた要求が画面のエラーに出る）
        page, errors = watched_page(context)
        check_circle(page, name)
        check(f"[{name}] 円を測ったページでも画面のエラーなし", not errors, " / ".join(errors[:3]))
    context.close()


def main() -> int:
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        for name, viewport in WIDTHS.items():
            run_width(browser, name, viewport)
        browser.close()
    print("\nALL PASS" if not failures else f"\n{len(failures)} FAIL")
    for failure in failures:
        print(f"  - {failure}")
    return 0 if not failures else 1


if __name__ == "__main__":
    raise SystemExit(main())

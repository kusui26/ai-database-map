#!/usr/bin/env python3
"""最初の画面（チャットのひとこと＋できること 4 つ・携帯の初回の案内・AI ボタンの文字・半径の説明）を実ブラウザで確かめる
（2026-12・`docs/261128_fix_PLAN_app_description.md` §6.3・§8 の PR-2）。

使い方:
    pnpm build && pnpm start -p 3399     # 別プロセスで
    pip install playwright && playwright install chromium
    python3 tests/ui.first-screen.smoke.py [出力ディレクトリ] [BASE]

`/api/chat` は差し替える（Gemini を使わない）。見たいのは**どの質問が何回送られたか**で、答えの中身ではない。
携帯の案内の記憶（localStorage）は、新しいブラウザの文脈ごとに空から始まる。

## 見ること

広い画面（1440・1024：チャットが最初から開いている）
1. チャットの最初は、ひとこと（使い道＋中身）と できること 4 つのボタン（名前の順・押すと聞く質問が title）と
   説明用ページへの入口。前の 1 文と例のチップ 4 つは無い。入力欄の例は「駅名か、質問を入力…」
2. **文字は前より増やさない**：チャットの文字（見出しを含む）＋入力欄の例が、前の画面（129 字）以下
3. ボタンを押すと、その質問を 1 回だけ送る。最初の画面は消え、会話のあとのチップが出る
4. 半径の切り替えは「駅からの範囲（半径）」（読み上げ・title）で、押されている段は 1 つ。AI のボタンは「AI」の文字
5. 携帯の案内は出ない

携帯（390・360・320）
6. 初めての訪問：地図の下に案内（ひとことの短い形・できること 4 つ・×・説明用ページへの入口）。チャットは閉じたまま。
   案内は画面に収まり、道具のボタン・地図の出典・拡大縮小と重ならない。横にはみ出さない。AI のボタンに「AI」の文字
7. × で閉じる → 再読み込みでも出ない（覚えている）
8. できることを押す → チャットが開き、その質問を 1 回だけ送る。案内は消え、再読み込みでも出ない（二度送らない）
9. ✦ AI でチャットを開くと案内は消え、閉じても出ない（チャットの最初の画面が同じ中身を出す）
10. 記憶を読めない端末（localStorage が投げる）：案内は出て、× で閉じられ、画面のエラーは無い
11. 駅を選んでいる（`?grp=`）・「試す」（`?try=`）で来たときは出さない
12. 画面のエラーなし

## 選んでいるとき（2026-12-19・`docs/261219_user_feedback_chat_station_bug.md` §12.2・PR-1）

駅（`?grp=青山一丁目#0`・携帯は AI が駅を選んだあとと同じ `&sheet=closed`）と地点（`?pt=`）を選んだまま、チャットの最初の画面を開く
（1440・1024・390）。フィードバック（青山一丁目を選んだまま、災害のボタンが亀有について聞いた）の再現を、そのまま検査にする。

13. 「現在の対象」が選んでいるものを言う。最初の画面の文字（ひとこと・ボタンの名前・入口）は、選んでいないときと同じ
14. ボタンの title は、選んでいるものについての質問（「この駅…」「この場所…」）
15. 最初の画面が出ている間のチップは、ボタンと同じ質問を除く（駅は 7 つ・地点は「この場所の近くの避難場所は？」だけ）
16. 4 つのボタンを 1 つずつ押す（間は「会話をクリア」）：その質問を 1 回だけ、選んでいる駅（`selectedGrp`）か地点
    （`selectedPoint`）と一緒に送る。送ると最初の画面は消え、チップは全部に戻る（ボタンと同じ質問も出る）
17. 画面のエラーなし

## 携帯で駅・地点を選んで閉じたあと（2026-12-20・`docs/261219_user_feedback_chat_station_bug.md` §4.2・PR-2）

フィードバックの携帯の道（初めての訪問で駅を選び、シートを閉じると案内がまた出て、亀有について聞く・§2.4 (a)）を、そのまま検査にする（390）。

18. 初めての訪問 → 検索で駅を選ぶ（シートが開き、案内は隠れる）→ シートを閉じる（駅は外れる）→ 案内は出ない。図（ランキング）を
    開いて閉じても出ない。選んだことは記憶に書かない → 再読み込みで出る
19. 地図で地点を選ぶ（長押し）→ 地点のカードを閉じる → 案内は出ない → 再読み込みで出る
20. 駅を選んで来た（共有リンク `?grp=`）→ シートを閉じても出ない
21. 図（ランキング）・現在地は、閉じればまた出す（今のまま。主語が無いので、例の質問と食い違わない）
22. 画面のエラーなし
"""

import json
import sys
import urllib.parse

from playwright.sync_api import Browser, Page, Request, Route, sync_playwright
from playwright.sync_api import TimeoutError as PlaywrightTimeoutError

OUT = sys.argv[1] if len(sys.argv) > 1 else "."
BASE = sys.argv[2] if len(sys.argv) > 2 else "http://localhost:3399"

WIDE = {"wide": {"width": 1440, "height": 900}, "mid": {"width": 1024, "height": 800}}
PHONES = {"phone": {"width": 390, "height": 844}, "phone360": {"width": 360, "height": 780}, "phone320": {"width": 320, "height": 640}}
WAIT_MS = 30_000
QUIET_MS = 3_000
# 前の最初の画面の文字（main 9a33a91・1440×900 で実測）：チャットの文字（見出し「AI チャット」「地図をリセット」を含み、空白を除く）
# 111 字＋入力欄の例「質問を入力…（例：新宿駅の地価は？）」18 字。
BEFORE_CHARS = 111 + 18
PLACEHOLDER = "駅名か、質問を入力…"
OLD_CHIPS = ["東京駅の人口推移を見せて", "亀有駅は浸水しますか？", "神奈川県の乗降客の増加が大きい駅は？", "品川駅について教えて"]
RADIUS_LABEL = "駅からの範囲（半径）"
WELCOME = 'section[aria-label="このアプリでできること"]'
HINT = 'aside[aria-label="このアプリでできること"]'
STATION = urllib.parse.quote("武蔵小杉#0")

failures: list[str] = []


def check(label: str, condition: bool, detail: str = "") -> None:
    print(f"  {'OK  ' if condition else 'FAIL'} {label}" + (f" — {detail}" if detail else ""))
    if not condition:
        failures.append(f"{label}{' — ' + detail if detail else ''}")


# --- チャットの差し替え（tests/ui.about-page.smoke.py と同じ） -------------------------------------------

STREAM_HEADERS = {"content-type": "text/event-stream", "x-vercel-ai-ui-message-stream": "v1", "cache-control": "no-cache"}


def answer_stream(text: str) -> str:
    chunks = [
        {"type": "start", "messageId": "smoke"},
        {"type": "data-map", "id": "map", "data": {"messages": [{"role": "assistant", "text": text}], "mapActions": [], "panels": []}},
        {"type": "finish"},
    ]
    return "".join(f"data: {json.dumps(chunk, ensure_ascii=False)}\n\n" for chunk in chunks) + "data: [DONE]\n\n"


def question_of(request: Request) -> str:
    body = request.post_data_json or {}
    users = [message for message in body.get("messages", []) if message.get("role") == "user"]
    parts = users[-1].get("parts", []) if users else []
    return "".join(part.get("text", "") for part in parts if part.get("type") == "text")


class ChatTap:
    """`/api/chat` を差し替え、送られた質問と、一緒に送った選択を記録する（文脈ごと＝再読み込みをまたいで数える）。"""

    def __init__(self, page: Page) -> None:
        self.page = page
        self.questions: list[str] = []
        self.selections: list[dict] = []
        page.context.route("**/api/chat", self._handle)

    def _handle(self, route: Route) -> None:
        body = route.request.post_data_json or {}
        self.questions.append(question_of(route.request))
        self.selections.append({"selectedGrp": body.get("selectedGrp"), "selectedPoint": body.get("selectedPoint")})
        route.fulfill(status=200, headers=STREAM_HEADERS, body=answer_stream("（スモーク）受け取りました。"))

    def settle(self, count: int) -> list[str]:
        """count 件届くまで待ち、さらに少し待って 2 回目が来ないことも見る（同期 API は待つ間にしか届かない）。"""
        waited = 0
        while len(self.questions) < count and waited < WAIT_MS:
            self.page.wait_for_timeout(100)
            waited += 100
        self.page.wait_for_timeout(1_000)
        return self.questions


# --- 読む -------------------------------------------------------------------------------------------------


def visible(page: Page, selector: str) -> bool:
    element = page.locator(selector)
    return element.count() > 0 and element.first.is_visible()


def box(page: Page, selector: str) -> dict | None:
    element = page.locator(selector)
    return element.first.bounding_box() if element.count() > 0 and element.first.is_visible() else None


def overlaps(a: dict | None, b: dict | None) -> bool:
    if a is None or b is None:
        return False
    return not (a["x"] + a["width"] <= b["x"] or b["x"] + b["width"] <= a["x"]
                or a["y"] + a["height"] <= b["y"] or b["y"] + b["height"] <= a["y"])


def wait_for_app(page: Page) -> None:
    """地図アプリの準備（ヘッダの AI ボタンが出るまで）。"""
    page.get_by_role("button", name="AI チャットを開閉（⌘K）").wait_for(timeout=WAIT_MS)
    page.wait_for_timeout(1_500)


def job_buttons(scope) -> list[dict]:
    buttons = scope.locator("ul > li > button")
    return [{"name": buttons.nth(index).inner_text().strip(), "title": buttons.nth(index).get_attribute("title")}
            for index in range(buttons.count())]


def first_screen_chars(page: Page) -> int:
    """チャットの文字（空白を除く）＋入力欄の例。前の画面の測り方と同じ。"""
    return page.evaluate("""() => {
      const aside = document.querySelector('aside[aria-label="AI チャット"]')
      const text = (aside?.innerText ?? '').replace(/\\s+/g, '')
      const placeholder = (aside?.querySelector('textarea')?.getAttribute('placeholder') ?? '').replace(/\\s+/g, '')
      return text.length + placeholder.length
    }""")


def header_and_radius(page: Page, name: str) -> None:
    group = page.locator(f'[role="group"][aria-label="{RADIUS_LABEL}"]')
    check(f"[{name}] 半径の切り替えは「{RADIUS_LABEL}」（読み上げ・title）",
          group.count() == 1 and group.first.get_attribute("title") == RADIUS_LABEL)
    pressed = group.locator('button[aria-pressed="true"]')
    titles = [group.locator("button").nth(index).get_attribute("title") for index in range(group.locator("button").count())]
    check(f"[{name}] 押されている半径は 1 つ・各段に「駅から ◯ の範囲」", pressed.count() == 1 and all(
        title is not None and title.startswith("駅から ") and title.endswith(" の範囲") for title in titles), f"{titles}")
    ai = page.get_by_role("button", name="AI チャットを開閉（⌘K）")
    check(f"[{name}] AI のボタンに「AI」の文字", ai.inner_text().strip() == "AI", ai.inner_text())


# --- 広い画面 ---------------------------------------------------------------------------------------------


def wide(browser: Browser, name: str, viewport: dict, guide: dict) -> None:
    print(f"■ {name}（{viewport['width']}×{viewport['height']}）")
    context = browser.new_context(viewport=viewport)
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    tap = ChatTap(page)
    page.goto(f"{BASE}/", wait_until="domcontentloaded")
    wait_for_app(page)
    page.locator(WELCOME).wait_for(timeout=WAIT_MS)
    welcome = page.locator(WELCOME)
    text = welcome.inner_text()
    jobs = guide["jobs"]
    check(f"[{name}] チャットの最初にひとこと（使い道＋中身）",
          guide["tagline"]["useJa"] in text and guide["tagline"]["whatJa"] in text)
    buttons = job_buttons(welcome)
    check(f"[{name}] できること 4 つのボタン（名前の順）", [button["name"] for button in buttons] == [job["nameJa"] for job in jobs],
          f"{[button['name'] for button in buttons]}")
    check(f"[{name}] ボタンの title は聞く質問", [button["title"] for button in buttons] == [
        f"「{job['examples'][0]['questionJa']}」と聞く" for job in jobs])
    check(f"[{name}] 説明用ページへの入口", welcome.locator('a[href="/about"]').count() == 1)
    chat = page.locator('aside[aria-label="AI チャット"]')
    check(f"[{name}] 前の 1 文と例のチップ 4 つは無い",
          "について質問してください" not in chat.inner_text() and all(chat.get_by_text(chip, exact=True).count() == 0 for chip in OLD_CHIPS))
    placeholder = page.get_by_label("チャット入力").get_attribute("placeholder")
    check(f"[{name}] 入力欄の例は「{PLACEHOLDER}」", placeholder == PLACEHOLDER, f"{placeholder}")
    chars = first_screen_chars(page)
    check(f"[{name}] 文字は前より増やさない（{BEFORE_CHARS} 字以下）", chars <= BEFORE_CHARS, f"{chars} 字")
    check(f"[{name}] 携帯の案内は出ない", page.locator(HINT).count() == 0)
    header_and_radius(page, name)
    page.screenshot(path=f"{OUT}/first-{name}.png")
    # できることを押す → その質問を 1 回だけ送る・最初の画面は消え、会話のあとのチップ
    want = jobs[1]["examples"][0]["questionJa"]
    welcome.get_by_role("button", name=jobs[1]["nameJa"]).click()
    questions = tap.settle(1)
    check(f"[{name}] ボタンを押すと、その質問を 1 回だけ送る", questions == [want], f"{questions}")
    check(f"[{name}] 送ると最初の画面は消え、会話のあとのチップが出る",
          page.locator(WELCOME).count() == 0 and chat.get_by_role("button", name="いま警報は出ていますか？").count() == 1)
    page.screenshot(path=f"{OUT}/first-{name}-after.png")
    check(f"[{name}] 画面のエラーなし", not errors, "; ".join(errors)[:200])
    context.close()


# --- 選んでいるとき（2026-12-19・261219 PR-1） ----------------------------------------------------------------

AOYAMA = "青山一丁目#0"
AOYAMA_POINT = [139.72404, 35.67282]
# 選んでいる間のチップ（`SuggestionChips.tsx` の AFTER_STATION・AFTER_POINT の並び）。最初の画面が出ている間は、ボタンと同じ質問を除く。
STATION_CHIPS = ["この駅の人口推移は？", "この駅の地価の推移は？", "この駅の水害リスクは？", "この駅の近くの避難場所は？",
                 "この駅のバス停の数は？", "この駅の事業所数は？", "この駅の従業者数は？", "半径5kmで詳しく"]
POINT_CHIPS = ["この場所の周りの人口は？", "この場所の水害リスクは？", "この場所の近くの避難場所は？", "この場所に近い駅は？"]
SELECTIONS = {
    "station": {"label": "駅", "query": f"grp={urllib.parse.quote(AOYAMA)}", "subject": "青山一丁目駅", "chips": STATION_CHIPS,
                "before": [chip for chip in STATION_CHIPS if chip != "この駅の水害リスクは？"],
                "sent": {"selectedGrp": AOYAMA, "selectedPoint": None}},
    "point": {"label": "地点", "query": f"pt={AOYAMA_POINT[0]},{AOYAMA_POINT[1]}", "subject": "選んだ地点", "chips": POINT_CHIPS,
              "before": ["この場所の近くの避難場所は？"], "sent": {"selectedGrp": None, "selectedPoint": AOYAMA_POINT}},
}


def chip_texts(page: Page) -> list[str]:
    """チャットの下（入力欄の上）に出ているチップの文字（並びのまま）。"""
    return page.evaluate("""() => {
      const area = document.querySelector('textarea[aria-label="チャット入力"]')?.closest('form')?.parentElement
      return [...(area?.querySelectorAll('div.flex-wrap > button') ?? [])].map((button) => button.textContent.trim())
    }""")


CURRENT_SUBJECT_JS = """() => [...document.querySelectorAll('span')]
  .map((span) => span.textContent ?? '').find((text) => text.startsWith('現在の対象：')) ?? ''"""


def current_subject(page: Page, expected: str) -> str:
    """「現在の対象：…」の行。駅の名前は駅の詳細を読み終えてから出る（それまでは「選択中の駅」）ので、出るまで待つ。"""
    try:
        page.wait_for_function(f"() => ({CURRENT_SUBJECT_JS})().includes({json.dumps(expected)})", timeout=WAIT_MS)
    except PlaywrightTimeoutError:
        pass
    return page.evaluate(CURRENT_SUBJECT_JS)


def open_chat(page: Page) -> None:
    """携帯はチャットが閉じているので ✦ AI で開く（広い画面は最初から開いている）。"""
    if not visible(page, 'textarea[aria-label="チャット入力"]'):
        page.get_by_role("button", name="AI チャットを開閉（⌘K）").click()
    page.locator(WELCOME).wait_for(timeout=WAIT_MS)
    page.wait_for_timeout(500)


def unselected_welcome(browser: Browser, viewport: dict) -> str:
    """何も選んでいないときの、最初の画面の文字（選んでいるときと比べる）。"""
    context = browser.new_context(viewport=viewport)
    page = context.new_page()
    ChatTap(page)
    page.goto(f"{BASE}/", wait_until="domcontentloaded")
    wait_for_app(page)
    open_chat(page)
    text = page.locator(WELCOME).inner_text()
    context.close()
    return text


def press_each_job(page: Page, name: str, guide: dict, kind: str, tap: ChatTap) -> None:
    """16：4 つのボタンを 1 つずつ押す。選んでいるものと一緒に 1 回だけ送り、送るとチップは全部に戻る。間は「会話をクリア」。"""
    selection = SELECTIONS[kind]
    for index, job in enumerate(guide["jobs"]):
        question = job["selectedQuestionsJa"][kind]
        page.locator(WELCOME).get_by_role("button", name=job["nameJa"]).click()
        questions = tap.settle(index + 1)
        sent = {"question": questions[-1], **tap.selections[-1]} if questions else {}
        check(f"[{name}] {selection['label']}：「{job['nameJa']}」は「{question}」を 1 回だけ、選んでいるものと一緒に送る",
              len(questions) == index + 1 and sent == {"question": question, **selection["sent"]}, f"{sent}")
        after = chip_texts(page)
        check(f"[{name}] {selection['label']}：送ると最初の画面は消え、チップは全部に戻る（「{job['nameJa']}」）",
              page.locator(WELCOME).count() == 0 and after == selection["chips"], f"{after}")
        page.get_by_role("button", name="会話をクリア").click()
        page.locator(WELCOME).wait_for(timeout=WAIT_MS)


def selected_first_screen(browser: Browser, name: str, viewport: dict, guide: dict, kind: str, plain: str) -> None:
    """13〜17：駅・地点を選んだまま開いた、チャットの最初の画面。"""
    selection = SELECTIONS[kind]
    phone = viewport["width"] < 640
    # 携帯で駅を選んだまま AI に聞けるのは、AI の答えで駅が選ばれたあと（シートは閉じたまま・`keepSheetClosed`）。
    query = selection["query"] + ("&sheet=closed" if phone and kind == "station" else "")
    context = browser.new_context(viewport=viewport)
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    tap = ChatTap(page)
    page.goto(f"{BASE}/?{query}", wait_until="domcontentloaded")
    wait_for_app(page)
    open_chat(page)
    label = selection["label"]
    welcome = page.locator(WELCOME)
    subject = current_subject(page, selection["subject"])
    check(f"[{name}] {label}：「現在の対象」が選んでいるものを言う", selection["subject"] in subject, subject)
    check(f"[{name}] {label}：最初の画面の文字は、選んでいないときと同じ", welcome.inner_text() == plain, welcome.inner_text()[:80])
    questions = [job["selectedQuestionsJa"][kind] for job in guide["jobs"]]
    titles = [button["title"] for button in job_buttons(welcome)]
    check(f"[{name}] {label}：ボタンの title は選んでいるものについての質問", titles == [f"「{question}」と聞く" for question in questions],
          f"{titles}")
    before = chip_texts(page)
    check(f"[{name}] {label}：最初の画面の間のチップは、ボタンと同じ質問を除く", before == selection["before"], f"{before}")
    page.screenshot(path=f"{OUT}/first-{name}-{kind}.png")
    press_each_job(page, name, guide, kind, tap)
    check(f"[{name}] {label}：画面のエラーなし", not errors, "; ".join(errors)[:200])
    context.close()


def selected(browser: Browser, name: str, viewport: dict, guide: dict) -> None:
    print(f"■ {name}（{viewport['width']}×{viewport['height']}）選んでいるとき")
    plain = unselected_welcome(browser, viewport)
    for kind in SELECTIONS:
        selected_first_screen(browser, name, viewport, guide, kind, plain)


# --- 携帯 -------------------------------------------------------------------------------------------------


def hint_layout(page: Page, name: str, viewport: dict) -> None:
    hint = box(page, HINT)
    fabs = [page.locator("main > div.absolute.bottom-4 button").nth(index).bounding_box()
            for index in range(page.locator("main > div.absolute.bottom-4 button").count())]
    others = {"道具のボタン": fabs, "地図の出典": [box(page, ".maplibregl-ctrl-attrib")],
              "拡大縮小": [box(page, ".maplibregl-ctrl-bottom-left .maplibregl-ctrl-group")], "ヘッダ": [box(page, "header > div")]}
    inside = hint is not None and hint["x"] >= 0 and hint["y"] >= 0 and hint["x"] + hint["width"] <= viewport["width"] \
        and hint["y"] + hint["height"] <= viewport["height"]
    check(f"[{name}] 案内は画面に収まる", inside, f"{hint}")
    for label, boxes in others.items():
        hit = [other for other in boxes if overlaps(hint, other)]
        check(f"[{name}] 案内は{label}と重ならない", not hit, f"案内 {hint} ・ {hit}")
    width = page.evaluate("document.documentElement.scrollWidth")
    check(f"[{name}] 横にはみ出さない", width <= viewport["width"], f"{width}px")


def phone_first_visit(browser: Browser, name: str, viewport: dict, guide: dict) -> None:
    context = browser.new_context(viewport=viewport)
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(f"{BASE}/", wait_until="domcontentloaded")
    wait_for_app(page)
    try:
        page.locator(HINT).wait_for(timeout=WAIT_MS)
    except PlaywrightTimeoutError:
        pass
    check(f"[{name}] 初めての訪問：地図の下に案内が出る", visible(page, HINT))
    hint = page.locator(HINT)
    text = hint.inner_text() if hint.count() > 0 else ""
    check(f"[{name}] 案内：ひとことの短い形・できること 4 つ・×・説明用ページへの入口",
          guide["tagline"]["shortJa"] in text
          and [button["name"] for button in job_buttons(hint)] == [job["nameJa"] for job in guide["jobs"]]
          and hint.get_by_role("button", name="案内を閉じる").count() == 1
          and hint.locator('a[href="/about"]').count() == 1)
    check(f"[{name}] チャットは閉じたまま", not visible(page, 'textarea[aria-label="チャット入力"]'))
    hint_layout(page, name, viewport)
    header_and_radius(page, name)
    page.screenshot(path=f"{OUT}/first-{name}.png")
    # × で閉じる → 再読み込みでも出ない
    hint.get_by_role("button", name="案内を閉じる").click()
    page.wait_for_timeout(300)
    check(f"[{name}] × で閉じる", page.locator(HINT).count() == 0)
    page.reload(wait_until="domcontentloaded")
    wait_for_app(page)
    page.wait_for_timeout(QUIET_MS)
    check(f"[{name}] 閉じたら、再読み込みでも出ない（覚えている）", page.locator(HINT).count() == 0)
    check(f"[{name}] 画面のエラーなし（初めての訪問・閉じる）", not errors, "; ".join(errors)[:200])
    context.close()


def phone_pick(browser: Browser, name: str, viewport: dict, guide: dict) -> None:
    context = browser.new_context(viewport=viewport)
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    tap = ChatTap(page)
    page.goto(f"{BASE}/", wait_until="domcontentloaded")
    wait_for_app(page)
    page.locator(HINT).wait_for(timeout=WAIT_MS)
    job = guide["jobs"][2]
    page.locator(HINT).get_by_role("button", name=job["nameJa"]).click()
    questions = tap.settle(1)
    check(f"[{name}] できることを押すと、チャットが開き、その質問を 1 回だけ送る",
          questions == [job["examples"][0]["questionJa"]] and visible(page, 'textarea[aria-label="チャット入力"]'), f"{questions}")
    check(f"[{name}] 押したら案内は消える", page.locator(HINT).count() == 0)
    page.screenshot(path=f"{OUT}/first-{name}-picked.png")
    page.reload(wait_until="domcontentloaded")
    wait_for_app(page)
    page.wait_for_timeout(QUIET_MS)
    check(f"[{name}] 再読み込みでも案内は出ず、二度送らない", page.locator(HINT).count() == 0 and tap.questions == questions,
          f"{tap.questions}")
    check(f"[{name}] 画面のエラーなし（できることを押す）", not errors, "; ".join(errors)[:200])
    context.close()


def phone_ai_button(browser: Browser, name: str, viewport: dict) -> None:
    context = browser.new_context(viewport=viewport)
    page = context.new_page()
    page.goto(f"{BASE}/", wait_until="domcontentloaded")
    wait_for_app(page)
    page.locator(HINT).wait_for(timeout=WAIT_MS)
    page.get_by_role("button", name="AI チャットを開閉（⌘K）").click()
    page.get_by_label("チャット入力").wait_for(timeout=WAIT_MS)
    check(f"[{name}] ✦ AI でチャットを開くと案内は消え、チャットの最初の画面が出る",
          page.locator(HINT).count() == 0 and visible(page, WELCOME))
    page.screenshot(path=f"{OUT}/first-{name}-chat.png")
    # 携帯のチャットはシートで、開いている間はヘッダが読み上げの外になる（✦ を役割で引けない）。シートの × で閉じる。
    page.get_by_role("button", name="チャットを閉じる").click()
    page.wait_for_timeout(QUIET_MS)
    check(f"[{name}] チャットを閉じても案内は出ない（役目は済んだ）", page.locator(HINT).count() == 0)
    context.close()


def phone_no_storage(browser: Browser, name: str, viewport: dict) -> None:
    context = browser.new_context(viewport=viewport)
    # 記憶を読めない端末（プライベートモード・保存の拒否）：localStorage に触っただけで投げる
    context.add_init_script("""Object.defineProperty(window, 'localStorage', {
      configurable: true, get() { throw new Error('SecurityError: The operation is insecure.') } })""")
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(f"{BASE}/", wait_until="domcontentloaded")
    wait_for_app(page)
    try:
        page.locator(HINT).wait_for(timeout=WAIT_MS)
    except PlaywrightTimeoutError:
        pass
    check(f"[{name}] 記憶を読めない端末でも案内は出る", visible(page, HINT))
    if page.locator(HINT).count() > 0:
        page.locator(HINT).get_by_role("button", name="案内を閉じる").click()
        page.wait_for_timeout(300)
    check(f"[{name}] 記憶を読めない端末でも × で閉じられる", page.locator(HINT).count() == 0)
    check(f"[{name}] 記憶を読めない端末でも画面のエラーなし", not errors, "; ".join(errors)[:200])
    context.close()


def phone_not_now(browser: Browser, name: str, viewport: dict) -> None:
    for label, path in (("駅を選んでいる（?grp=）", f"/?grp={STATION}"), ("「試す」で来た（?try=know）", "/?try=know")):
        context = browser.new_context(viewport=viewport)
        page = context.new_page()
        ChatTap(page)
        page.goto(f"{BASE}{path}", wait_until="domcontentloaded")
        wait_for_app(page)
        page.wait_for_timeout(QUIET_MS)
        check(f"[{name}] {label}ときは案内を出さない", page.locator(HINT).count() == 0)
        context.close()


# --- 携帯で駅・地点を選んで閉じたあと（2026-12-20・261219 §4.2・PR-2） -------------------------------------------

SEARCH_PLACEHOLDER = "駅名・住所で検索…"
AOYAMA_NAME = "青山一丁目"
# 携帯の駅のシートと図（ランキング）のモーダルは、どちらも「閉じる」のボタンを持つダイアログ。
DIALOG_CLOSE = '[role="dialog"] button[aria-label="閉じる"]'
POINT_CARD = "aside[aria-label='選んだ地点']"
HINT_STORAGE_KEY = "ai-database-map:guide-hint"
LONG_PRESS_MS = 800
# 現在地（測位を差し替える。青山一丁目のそば）。
HERE = {"latitude": AOYAMA_POINT[1], "longitude": AOYAMA_POINT[0]}


def wait_param(page: Page, key: str, present: bool) -> None:
    script = f"() => new URL(location.href).searchParams.has({json.dumps(key)}) === {json.dumps(present)}"
    page.wait_for_function(script, timeout=WAIT_MS)


def hint_comes(page: Page) -> bool:
    """案内が出るまで待つ（記憶を読んでから出すので、すぐには出ない）。"""
    try:
        page.locator(HINT).wait_for(timeout=WAIT_MS)
    except PlaywrightTimeoutError:
        return False
    return visible(page, HINT)


def hint_stays_away(page: Page) -> bool:
    """しばらく待っても案内が出ない。"""
    page.wait_for_timeout(QUIET_MS)
    return page.locator(HINT).count() == 0


def remembered(page: Page) -> str | None:
    """この端末の記憶（済ませたら 'done'）。"""
    return page.evaluate(f"() => localStorage.getItem({json.dumps(HINT_STORAGE_KEY)})")


def search_station(page: Page, name: str) -> None:
    """検索欄で駅を選ぶ（`tests/ui.guide-answer.smoke.py` と同じ手順）。携帯では駅のシートが開く。"""
    field = page.get_by_placeholder(SEARCH_PLACEHOLDER)
    field.click()
    field.fill(name)
    page.locator("[cmdk-item]").first.wait_for(state="visible", timeout=WAIT_MS)
    page.locator("[cmdk-item]").first.click()
    page.wait_for_function(f"() => new URL(location.href).searchParams.get('grp')?.startsWith({json.dumps(name)})", timeout=WAIT_MS)
    page.locator(DIALOG_CLOSE).first.wait_for(state="visible", timeout=WAIT_MS)


def close_dialog(page: Page, key: str) -> None:
    """駅のシート・図のモーダルを「閉じる」で閉じ、URL からその値が消えるまで待つ。"""
    page.locator(DIALOG_CLOSE).first.click()
    wait_param(page, key, present=False)


def ranking_hides_hint(page: Page) -> bool:
    """図（ランキング）を開いて閉じる。開いている間は案内を出さない（図が下を覆う）。"""
    page.get_by_role("button", name="ランキング", exact=True).click()
    wait_param(page, "fig", present=True)
    page.locator(DIALOG_CLOSE).first.wait_for(state="visible", timeout=WAIT_MS)
    hidden = page.locator(HINT).count() == 0
    close_dialog(page, "fig")
    return hidden


def long_press(page: Page, x: float, y: float) -> None:
    """指で長押しする（`tests/ui.point-card.smoke.py` と同じ。触れる文脈 `has_touch` が要る）。"""
    cdp = page.context.new_cdp_session(page)
    cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": x, "y": y}]})
    page.wait_for_timeout(LONG_PRESS_MS)
    cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})


def reload_shows_hint(page: Page, name: str, what: str) -> None:
    page.reload(wait_until="domcontentloaded")
    wait_for_app(page)
    check(f"[{name}] {what}：再読み込みで案内が出る（選んだことは覚えていない）", hint_comes(page))


def phone_station_closed(browser: Browser, name: str, viewport: dict) -> None:
    """18：初めての訪問で駅を選び、シートを閉じる（フィードバックの携帯の道・261219 §2.4 (a)）。"""
    context = browser.new_context(viewport=viewport)
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    tap = ChatTap(page)
    page.goto(f"{BASE}/", wait_until="domcontentloaded")
    wait_for_app(page)
    check(f"[{name}] 駅：初めての訪問では案内が出る", hint_comes(page))
    search_station(page, AOYAMA_NAME)
    check(f"[{name}] 駅：検索で選ぶとシートが開き、案内は隠れる", page.locator(HINT).count() == 0)
    close_dialog(page, "grp")
    check(f"[{name}] 駅：シートを閉じても（駅は外れる）、この訪問では案内を出さない", hint_stays_away(page))
    page.screenshot(path=f"{OUT}/first-{name}-station-closed.png")
    check(f"[{name}] 駅：図を開いて閉じても出さない", ranking_hides_hint(page) and hint_stays_away(page))
    check(f"[{name}] 駅：選んだことは記憶に書かない", remembered(page) is None, f"{remembered(page)}")
    reload_shows_hint(page, name, "駅")
    check(f"[{name}] 駅：質問は送っていない", tap.questions == [], f"{tap.questions}")
    check(f"[{name}] 画面のエラーなし（駅を選んで閉じる）", not errors, "; ".join(errors)[:200])
    context.close()


def phone_point_closed(browser: Browser, name: str, viewport: dict) -> None:
    """19：地図で地点を選び（長押し）、地点のカードを閉じる。"""
    context = browser.new_context(viewport=viewport, has_touch=True, is_mobile=True)
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    ChatTap(page)
    page.goto(f"{BASE}/", wait_until="domcontentloaded")
    wait_for_app(page)
    check(f"[{name}] 地点：初めての訪問では案内が出る", hint_comes(page))
    page.locator(".maplibregl-ctrl-zoom-in").wait_for(state="visible", timeout=WAIT_MS)
    page.wait_for_timeout(1_000)
    # 案内（地図の下）とヘッダの間の地図を押す。
    long_press(page, viewport["width"] * 0.5, viewport["height"] * 0.3)
    page.locator(POINT_CARD).wait_for(state="visible", timeout=WAIT_MS)
    check(f"[{name}] 地点：長押しで選ぶとカードが出て、案内は隠れる", page.locator(HINT).count() == 0)
    page.get_by_role("button", name="選んだ地点を閉じる").click()
    wait_param(page, "pt", present=False)
    check(f"[{name}] 地点：カードを閉じても（地点は外れる）、この訪問では案内を出さない", hint_stays_away(page))
    check(f"[{name}] 地点：選んだことは記憶に書かない", remembered(page) is None, f"{remembered(page)}")
    reload_shows_hint(page, name, "地点")
    check(f"[{name}] 画面のエラーなし（地点を選んで閉じる）", not errors, "; ".join(errors)[:200])
    context.close()


def phone_shared_station_closed(browser: Browser, name: str, viewport: dict) -> None:
    """20：駅を選んで来た（共有リンク）。シートを閉じても出さない（選んだのが自分でなくても、地図はその駅のあたり）。"""
    context = browser.new_context(viewport=viewport)
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    ChatTap(page)
    page.goto(f"{BASE}/?grp={urllib.parse.quote(AOYAMA)}", wait_until="domcontentloaded")
    wait_for_app(page)
    page.locator(DIALOG_CLOSE).first.wait_for(state="visible", timeout=WAIT_MS)
    close_dialog(page, "grp")
    check(f"[{name}] 共有リンクで駅を選んで来て、シートを閉じても案内を出さない", hint_stays_away(page))
    check(f"[{name}] 画面のエラーなし（共有リンクの駅）", not errors, "; ".join(errors)[:200])
    context.close()


def phone_other_panels(browser: Browser, name: str, viewport: dict) -> None:
    """21：図（ランキング）・現在地は、閉じればまた出す（今のまま）。"""
    context = browser.new_context(viewport=viewport, geolocation=HERE, permissions=["geolocation"])
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    ChatTap(page)
    page.goto(f"{BASE}/", wait_until="domcontentloaded")
    wait_for_app(page)
    check(f"[{name}] ほか：初めての訪問では案内が出る", hint_comes(page))
    check(f"[{name}] ほか：図（ランキング）を開いている間は出さない", ranking_hides_hint(page))
    check(f"[{name}] ほか：図を閉じれば、また出す", hint_comes(page))
    page.get_by_role("button", name="現在地", exact=True).click()
    page.get_by_role("button", name="現在地を閉じる").wait_for(timeout=WAIT_MS)
    check(f"[{name}] ほか：現在地を見ている間は出さない", page.locator(HINT).count() == 0)
    page.get_by_role("button", name="現在地を閉じる").click()
    check(f"[{name}] ほか：現在地を閉じれば、また出す", hint_comes(page))
    check(f"[{name}] 画面のエラーなし（図・現在地）", not errors, "; ".join(errors)[:200])
    context.close()


def phone_after_selection(browser: Browser, name: str, viewport: dict) -> None:
    phone_station_closed(browser, name, viewport)
    phone_point_closed(browser, name, viewport)
    phone_shared_station_closed(browser, name, viewport)
    phone_other_panels(browser, name, viewport)


def phone(browser: Browser, name: str, viewport: dict, guide: dict, full: bool) -> None:
    print(f"■ {name}（{viewport['width']}×{viewport['height']}）")
    phone_first_visit(browser, name, viewport, guide)
    if not full:
        return
    phone_pick(browser, name, viewport, guide)
    phone_ai_button(browser, name, viewport)
    phone_no_storage(browser, name, viewport)
    phone_not_now(browser, name, viewport)
    phone_after_selection(browser, name, viewport)


def main() -> None:
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        response = browser.new_context().request.get(f"{BASE}/api/guide")
        check("/api/guide が 200", response.status == 200, f"{response.status}")
        guide = response.json()
        for viewport_name, size in WIDE.items():
            wide(browser, viewport_name, size, guide)
            selected(browser, viewport_name, size, guide)
        for viewport_name, size in PHONES.items():
            phone(browser, viewport_name, size, guide, full=viewport_name == "phone")
        selected(browser, "phone", PHONES["phone"], guide)
        browser.close()

    print()
    print(f"==== {'ALL PASS' if not failures else str(len(failures)) + ' FAILED'} ====")
    for failure in failures:
        print(" - " + failure)
    sys.exit(1 if failures else 0)


# 場面の関数（wide・phone_first_visit など）は、ほかのスクリプトから 1 つずつ呼べる（壊した版で一部だけ流すため）。
if __name__ == "__main__":
    main()

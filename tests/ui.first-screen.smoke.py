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
8. できることを押す → チャットが開き、その質問を 1 回だけ送る（開いたチャットに出る）。案内は消え、再読み込みでも出ない
   （二度送らない）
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

## 携帯の駅のシートから AI に聞く（2026-12-20・`docs/261219_user_feedback_chat_station_bug.md` §8.2・§12.2・PR-3）

携帯（390・360・320）で検索から駅を選び、シートの「✦ AI に聞く」を指で押す。シートが開いている間は覆いがあり、ヘッダの ✦ AI を
押せない（閉じると駅も外れる）——選んだ駅について聞く道を、そのまま検査にする。境目（639・640）と広い画面（1440・1024）も見る。

23. シートの見出しに「AI に聞く」。「よく行く場所にする」と同じ行・同じ高さで、見出しの列に収まり、× と重ならない。
    並べても見出しは伸びない（「AI に聞く」を隠した高さと同じ）。横にはみ出さない。字を大きくして（125%）収まらなくなっても、
    行ごと次の段に回り、どちらのボタンも字を折り返さず、× に重ならない（戻すと 1 行）
24. 押すと、駅は選んだままシートが閉じ（URL は `?grp=青山一丁目#0&sheet=closed`）、チャットが開く。質問は送らない。
    文字の入力欄に焦点を移さない（キーボードを出さない）。チャットの入力欄を押せる（シートの覆いが残らない）
25. 開いたチャットは「現在の対象：青山一丁目駅」と、「この駅の…」について聞くボタン 4 つ・チップ 7 つ（ボタンと同じ質問を除く）
26. 戻る 1 回で、シートが開いた形に戻る（駅は選んだまま・チャットは下で開いたまま・「AI に聞く」もある）。もう 1 回で、駅を選ぶ前
27. 押して聞いたあと、戻る（シートがチャットの上に開く）→ もう一度押す：チャットは開いたまま（切り替えて閉じない）、会話は残り、
    質問を足さない
28. 639px は出す・640px（広い画面の形）からは出さない。1440・1024 にも無い（チャットが左に開いていて、駅を選んだまま聞ける）
29. 画面のエラーなし

## 携帯のチャットを開いたまま、ヘッダで探す（2026-12-20・`docs/261219_user_feedback_chat_station_bug.md` §18・PR-4）

携帯のチャット（下のシート）は、地図とヘッダを触れるまま開く（`modal={false}`）。以前は vaul が `modal` を Radix の Dialog に
渡さず、チャットの中に一度焦点が入ると、ヘッダの検索欄に打った字がチャットの入力欄に入った。ヘッダと地図は読み上げから外れていた。
検索欄は指で押してキーボードで打つ（`fill` は焦点を JS で移すので、閉じ込めを見逃す）。

30. チャットを開いている間、ヘッダと地図は読み上げから外れない（aria-hidden の付いた祖先が無い）。チャットの入力欄を押した
    （焦点がチャットに入った）あとも、ヘッダの検索欄を押すと焦点が移り、「渋谷」は検索欄に入る（チャットの入力欄は空のまま）。
    候補が出て、チャットは開いたまま
31. 聞いたあと（できることを押す）も、検索で渋谷を選べる。駅のシートがチャットの上に開き（チャットは下で開いたまま）、シートは
    今までどおり覆う（ヘッダと地図を読み上げから外す）。「AI に聞く」で戻ると、会話は残り、「現在の対象：渋谷駅」。質問は足さない
32. 検索欄の Esc は候補だけを閉じる（チャットは開いたまま・会話は残る）。チャットの入力欄の Esc はチャットを閉じる（今のまま）
33. 画面のエラーなし

## チャットの最初の画面は頭から・携帯のチップは 1 段（2026-12-20・同 §18・PR-4）

背の低い携帯で駅を選んでチャットを開くと、チップ 7 つが 4〜6 段に折り返して場所をとり、最初の画面は「ひとこと」の隠れた位置から
出た（320×640 で 272px の中身を 113px 送った）。上へ戻すと、回答が無いのに「最新の回答へ」が出た。

34. 携帯の 5 つの大きさ（320×568・375×548＝iPhone SE の Safari（ツールバーの分だけ低い）・320×640・360×640・390×844）で、
    駅を選んで「AI に聞く」で開いた最初の画面：頭から出て、ひとこととボタン 4 つが枠の中に全部見える。チップは 1 段（7 つ・
    横に送れる・右の端が薄く、続きがあると分かる）。ページは横にはみ出さない。「最新の回答へ」は無い
35. チップの段を指で横に払える。斜めに払っても（横 15px・縦 8px ずつ）段が送られ、シートは動かず、閉じない。最後のチップまで
    送れて、右の端の薄いところにかからず全部見える。キーボード（Shift+Tab）でチップを 1 つずつ移ると、焦点のチップは焦点の輪
    ごと、薄いところの外に全部見える。前提として、同じ指の動かし方で縦に引けばシートは動く（「動かない」を見張れている）（320×640）
36. 字を大きくして（125%）最初の画面が枠に収まらなくても、頭から出す。下まで読んで頭に戻しても「最新の回答へ」は出ない。
    長い回答を末尾まで読んでから「会話をクリア」で戻っても、頭から出る。会話のあとのチップも 1 段（320×640）
37. 広い画面（1440・1024）のチップは今のまま折り返す（2 段以上・横に送らない）
38. 画面のエラーなし

## 携帯のチャットは開くたびに上から出る（2026-12-20・同 §19・PR-5）

以前は、Esc や指で払って閉じたチャット（vaul は自分で閉じると、500ms 後にスナップを半分へ戻す）や、半分まで下げてから ✕ で
閉じたチャットを開き直すと、半分から出て、入力欄が画面の外にあった（390×844 で入力欄の下端 1,254px・§18.8）。閉じてすぐ開き直すと、
開いたシートが 500ms 後に半分へ下がった。シートは開くたびに作り直す（`ChatPanel.tsx`・`phoneSheet.ts`）。

39. Esc で閉じて ✦ AI で開き直しても、上から出る（入力欄が見える）（390×844・320×640）
40. 指で下げると半分に止まり、開いている間は半分のまま（上へ戻らない）。半分から下へはじいて閉じ、開き直しても上から出る
41. 半分まで下げて ✕ で閉じ、開き直しても上から出る
42. Esc で閉じてすぐ（150ms）開き直しても、上のまま（1.5 秒たっても下がらない）
43. 駅のシートの「AI に聞く」で開いたチャットを Esc で閉じ、戻るでシートに戻って、もう一度「AI に聞く」で開いても上から出る
44. （今のまま）✕・✦ AI で閉じて開き直すと上から出る。閉じるときは下へ滑って消える（すぐには消えない）。画面のエラーなし
"""

import json
import sys
import urllib.parse

from playwright.sync_api import Browser, BrowserContext, Page, Request, Route, sync_playwright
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


# チャットの下（入力欄の上）の欄にあるチップ（丸い押しボタン）。並べ方（携帯は 1 段・広い画面は折り返す）に依らずに探す。
CHIPS_SELECTOR = ':scope > div > button.rounded-full'


def chip_texts(page: Page) -> list[str]:
    """チャットの下（入力欄の上）に出ているチップの文字（並びのまま）。"""
    return page.evaluate(f"""() => {{
      const area = document.querySelector('textarea[aria-label="チャット入力"]')?.closest('form')?.parentElement
      return [...(area?.querySelectorAll('{CHIPS_SELECTOR}') ?? [])].map((button) => button.textContent.trim())
    }}""")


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
    want = job["examples"][0]["questionJa"]
    check(f"[{name}] できることを押すと、チャットが開き、その質問を 1 回だけ送る",
          questions == [want] and visible(page, 'textarea[aria-label="チャット入力"]'), f"{questions}")
    # 開いたチャットに出る：シートは開くたびに作り直す（§19）。質問は、作り直したあとのシートが受け取って送る
    thread = page.evaluate(THREAD_TEXT_JS)
    check(f"[{name}] 開いたチャットに、その質問が出る", want in thread, " ".join(thread.split())[:120])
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


# --- 携帯の駅のシートから AI に聞く（2026-12-20・261219 PR-3） ------------------------------------------------

ASK_AI = "AI に聞く"
ORIGIN_PREFIX = "よく行く場所"
CHAT_FIELD = 'textarea[aria-label="チャット入力"]'
# 字を大きくした端末の代わり（ルートの字。Tailwind の字・余白は rem なので、ボタンも × も同じ割合で大きくなる）。
LARGE_TEXT_ROOT = "125%"
# 広い画面の形に変わる境目（`useIsDesktop` の 640px）。その 1px 手前までが携帯の形（シート）。
DESKTOP_MIN_WIDTH_PX = 640
ASK_AI_EDGES = {"edge639": {"width": DESKTOP_MIN_WIDTH_PX - 1, "height": 800},
                "edge640": {"width": DESKTOP_MIN_WIDTH_PX, "height": 800}}

# 駅のシートの見出し（「よく行く場所…」のあるダイアログの header）を測る。「AI に聞く」を隠した高さとも比べる（並べても伸びない）。
SHEET_HEADER_JS = """({ origin, ask }) => {
  const header = [...document.querySelectorAll('[role="dialog"] header')].find((each) => each.textContent.includes(origin))
  if (!header) return null
  const buttons = [...header.querySelectorAll('button')]
  const rect = (element) => (element ? element.getBoundingClientRect().toJSON() : null)
  const askButton = buttons.find((button) => button.textContent.trim() === ask)
  const height = header.getBoundingClientRect().height
  if (askButton) askButton.style.display = 'none'
  const without = header.getBoundingClientRect().height
  if (askButton) askButton.style.display = ''
  return {
    height, without, ask: rect(askButton), column: rect(header.firstElementChild),
    origin: rect(buttons.find((button) => button.textContent.includes(origin))),
    close: rect(buttons.find((button) => button.getAttribute('aria-label') === '閉じる')),
    overflowX: document.documentElement.scrollWidth - window.innerWidth,
  }
}"""
ASK_AI_COUNT_JS = "(label) => [...document.querySelectorAll('button')].filter((button) => button.textContent.trim() === label).length"
# チャットのシート（vaul）の開閉の状態：'open'・閉じる途中は 'closed'・閉じ終えると部品ごと消えて 'none'。駅のシートの下に
# 隠れていても、開いているかが分かる。
CHAT_STATE_JS = f"""() => document.querySelector('{CHAT_FIELD}')?.closest('[data-vaul-drawer]')?.getAttribute('data-state') ?? 'none'"""
FOCUS_JS = "() => document.activeElement?.tagName ?? ''"
# チャットの入力欄の真ん中を押したら、入力欄に届くか（シートの覆いが残っていない）。
FIELD_REACHABLE_JS = f"""() => {{
  const field = document.querySelector('{CHAT_FIELD}')
  if (!field) return false
  const rect = field.getBoundingClientRect()
  const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
  return hit === field && getComputedStyle(document.body).pointerEvents !== 'none'
}}"""


def query_of(page: Page) -> dict:
    return dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(page.url).query))


def sheet_open(page: Page) -> bool:
    """駅のシート（「よく行く場所…」のある見出し）が見えているか。"""
    header = page.locator('[role="dialog"] header').filter(has_text=ORIGIN_PREFIX)
    return header.count() > 0 and header.first.is_visible()


def wait_for_sheet_header(page: Page) -> None:
    """駅のシートの見出しが「よく行く場所…」を出すまで待つ（駅の詳細を読み終えてから出る。立ち上げ直後のサーバは 1 秒を超える）。
    そのあと、シートが上がりきるまで待つ（vaul は 0.5 秒で動く）。"""
    try:
        page.locator('[role="dialog"] header button', has_text=ORIGIN_PREFIX).first.wait_for(state="visible", timeout=WAIT_MS)
    except PlaywrightTimeoutError:
        pass
    page.wait_for_timeout(800)


def wait_until_true(page: Page, condition, timeout_ms: int = WAIT_MS) -> bool:
    """条件が満たされるまで 100ms ごとに見る（来なければ時間切れまで待ち、最後の結果を返す——あとの検査が落ちる）。"""
    waited = 0
    while not condition() and waited < timeout_ms:
        page.wait_for_timeout(100)
        waited += 100
    return condition()


def sheet_header_row(page: Page, name: str) -> bool:
    """23：見出しの「AI に聞く」は「よく行く場所にする」と同じ行。並べても見出しは伸びない。ボタンが無ければ False。"""
    row = page.evaluate(SHEET_HEADER_JS, {"origin": ORIGIN_PREFIX, "ask": ASK_AI})
    ask = (row or {}).get("ask")
    check(f"[{name}] AI：シートの見出しに「{ASK_AI}」", ask is not None, f"{row}")
    if row is None or ask is None:
        return False
    origin, column, close = row["origin"], row["column"], row["close"]
    check(f"[{name}] AI：「よく行く場所にする」と同じ行・同じ高さ（折り返さない）",
          abs(ask["top"] - origin["top"]) < 1 and abs(ask["height"] - origin["height"]) < 1, f"ask={ask} origin={origin}")
    spare = column["right"] - ask["right"]
    check(f"[{name}] AI：見出しの列に収まり、× と重ならない（余り {spare:.1f}px）",
          spare >= 0 and ask["right"] <= close["left"], f"ask={ask} column={column} close={close}")
    check(f"[{name}] AI：並べても見出しは伸びない（{row['height']:.1f}px・隠すと {row['without']:.1f}px）",
          abs(row["height"] - row["without"]) < 0.5)
    check(f"[{name}] AI：横にはみ出さない", row["overflowX"] <= 0, f"{row['overflowX']}")
    return True


def sheet_header_large_text(page: Page, name: str) -> None:
    """23 の続き：字を大きくした端末（Android の文字の大きさなど・ルートの字を 125%）で行に収まらなくなっても、「AI に聞く」は行ごと
    次の段に回る（`flex-wrap`）——どちらのボタンも字を折り返さず、× に重ならず、見出しの列からはみ出さない。戻すと 1 行に戻る。"""
    page.evaluate(f"() => {{ document.documentElement.style.fontSize = '{LARGE_TEXT_ROOT}' }}")
    page.wait_for_timeout(300)
    row = page.evaluate(SHEET_HEADER_JS, {"origin": ORIGIN_PREFIX, "ask": ASK_AI})
    page.evaluate("() => { document.documentElement.style.fontSize = '' }")
    page.wait_for_timeout(300)
    after = page.evaluate(SHEET_HEADER_JS, {"origin": ORIGIN_PREFIX, "ask": ASK_AI})
    if row is None or row["ask"] is None or after is None or after["ask"] is None:
        check(f"[{name}] AI：字を大きくしても測れる", False, f"{row}")
        return
    ask, origin, column = row["ask"], row["origin"], row["column"]
    wrapped = ask["top"] >= origin["bottom"]
    # 行が折り返せないと、縮められる「よく行く場所にする」が押し縮められ、ボタンの中で字が 2 行になる（高さで見る）。
    check(f"[{name}] AI：字を {LARGE_TEXT_ROOT} にしても、どちらのボタンも字を折り返さず、× に重ならず、列からはみ出さない"
          f"（{'次の段' if wrapped else '同じ行'}）",
          abs(ask["height"] - origin["height"]) < 1 and ask["right"] <= column["right"] + 0.5
          and not overlaps(ask, row["close"]) and row["overflowX"] <= 0, f"{row}")
    check(f"[{name}] AI：字を戻すと 1 行に戻る", abs(after["ask"]["top"] - after["origin"]["top"]) < 1, f"{after}")


def press_ask_ai(page: Page) -> None:
    """「AI に聞く」を指で押し、シートが閉じてチャットが開くまで待つ（来なければ、あとの検査が落ちる）。"""
    page.get_by_role("button", name=ASK_AI, exact=True).tap()
    wait_until_true(page, lambda: not sheet_open(page) and page.evaluate(CHAT_STATE_JS) == "open")
    page.wait_for_timeout(800)


def after_ask_ai(page: Page, name: str, guide: dict, tap: ChatTap) -> None:
    """24・25：駅は選んだままシートが閉じ、チャットが開く。最初の画面は選んだ駅について聞く。質問は送らない。"""
    query = query_of(page)
    check(f"[{name}] AI：押すと駅は選んだまま、シートを閉じる印（?grp={AOYAMA}&sheet=closed）",
          query == {"grp": AOYAMA, "sheet": "closed"}, f"{query}")
    check(f"[{name}] AI：シートは閉じ、チャットが開く", not sheet_open(page) and visible(page, CHAT_FIELD))
    subject = current_subject(page, SELECTIONS["station"]["subject"])
    check(f"[{name}] AI：「現在の対象：青山一丁目駅」", SELECTIONS["station"]["subject"] in subject, subject)
    titles = [button["title"] for button in job_buttons(page.locator(WELCOME))]
    expected = [f"「{job['selectedQuestionsJa']['station']}」と聞く" for job in guide["jobs"]]
    check(f"[{name}] AI：ボタン 4 つは「この駅の…」について聞く", titles == expected, f"{titles}")
    chips = chip_texts(page)
    check(f"[{name}] AI：チップは駅の 7 つ（ボタンと同じ質問を除く）", chips == SELECTIONS["station"]["before"], f"{chips}")
    focus = page.evaluate(FOCUS_JS)
    check(f"[{name}] AI：文字の入力欄に焦点を移さない（キーボードを出さない）", focus not in ("TEXTAREA", "INPUT"), focus)
    check(f"[{name}] AI：チャットの入力欄を押せる（シートの覆いが残らない）", page.evaluate(FIELD_REACHABLE_JS))
    page.wait_for_timeout(QUIET_MS)
    check(f"[{name}] AI：質問は送らない", tap.questions == [], f"{tap.questions}")


def back_to_sheet(page: Page, name: str) -> None:
    """26：戻る 1 回で、シートが開いた形に戻る（駅は選んだまま・チャットは下で開いたまま）。もう 1 回で、駅を選ぶ前。"""
    page.go_back()
    wait_until_true(page, lambda: sheet_open(page))
    page.wait_for_timeout(800)
    query = query_of(page)
    check(f"[{name}] AI：戻る 1 回で、シートが開いた形に戻る（駅は選んだまま）", query == {"grp": AOYAMA} and sheet_open(page),
          f"{query}")
    chat = page.evaluate(CHAT_STATE_JS)
    check(f"[{name}] AI：戻ってもチャットは下で開いたまま", chat == "open", chat)
    check(f"[{name}] AI：戻ったシートにも「{ASK_AI}」", page.evaluate(ASK_AI_COUNT_JS, ASK_AI) == 1)
    page.go_back()
    wait_until_true(page, lambda: "grp" not in query_of(page))
    check(f"[{name}] AI：もう 1 回戻ると、駅を選ぶ前", query_of(page) == {}, f"{query_of(page)}")


def phone_ask_ai(browser: Browser, name: str, viewport: dict, guide: dict) -> None:
    """23〜26・29：検索で駅を選び、シートの「AI に聞く」を指で押す。"""
    context = browser.new_context(viewport=viewport, has_touch=True, is_mobile=True)
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    tap = ChatTap(page)
    page.goto(f"{BASE}/", wait_until="domcontentloaded")
    wait_for_app(page)
    search_station(page, AOYAMA_NAME)
    wait_for_sheet_header(page)
    if sheet_header_row(page, name):
        sheet_header_large_text(page, name)
        page.screenshot(path=f"{OUT}/first-{name}-ask-ai-sheet.png")
        press_ask_ai(page)
        after_ask_ai(page, name, guide, tap)
        page.screenshot(path=f"{OUT}/first-{name}-ask-ai-chat.png")
        back_to_sheet(page, name)
    check(f"[{name}] 画面のエラーなし（AI に聞く）", not errors, "; ".join(errors)[:200])
    context.close()


def phone_ask_ai_again(browser: Browser, name: str, viewport: dict, guide: dict) -> None:
    """27：AI に聞いて会話したあと、戻る（シートがチャットの上に開く）→ もう一度押す。チャットは開いたまま（切り替えて閉じない）、
    会話は残り、質問を足さない。"""
    context = browser.new_context(viewport=viewport, has_touch=True, is_mobile=True)
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    tap = ChatTap(page)
    page.goto(f"{BASE}/", wait_until="domcontentloaded")
    wait_for_app(page)
    search_station(page, AOYAMA_NAME)
    wait_for_sheet_header(page)
    if page.evaluate(ASK_AI_COUNT_JS, ASK_AI) != 1:
        check(f"[{name}] AI（会話のあと）：シートに「{ASK_AI}」", False)
        context.close()
        return
    press_ask_ai(page)
    job = guide["jobs"][0]
    question = job["selectedQuestionsJa"]["station"]
    page.locator(WELCOME).get_by_role("button", name=job["nameJa"]).tap()
    tap.settle(1)
    page.go_back()
    wait_until_true(page, lambda: sheet_open(page))
    page.wait_for_timeout(800)
    check(f"[{name}] AI（会話のあと）：戻ると、シートがチャットの上に開く", sheet_open(page) and page.evaluate(CHAT_STATE_JS) == "open")
    press_ask_ai(page)
    chat = page.evaluate(CHAT_STATE_JS)
    check(f"[{name}] AI（会話のあと）：もう一度押しても、チャットは開いたまま（閉じない）", chat == "open" and not sheet_open(page), chat)
    query = query_of(page)
    check(f"[{name}] AI（会話のあと）：駅は選んだまま、シートを閉じる印", query == {"grp": AOYAMA, "sheet": "closed"}, f"{query}")
    subject = current_subject(page, SELECTIONS["station"]["subject"])
    thread = page.evaluate(f"() => document.querySelector('{CHAT_FIELD}')?.closest('[data-vaul-drawer]')?.innerText ?? ''")
    check(f"[{name}] AI（会話のあと）：会話は残り、「現在の対象：青山一丁目駅」",
          question in thread and SELECTIONS["station"]["subject"] in subject, subject)
    page.wait_for_timeout(QUIET_MS)
    check(f"[{name}] AI（会話のあと）：質問を足さない", tap.questions == [question], f"{tap.questions}")
    check(f"[{name}] 画面のエラーなし（会話のあとで AI に聞く）", not errors, "; ".join(errors)[:200])
    context.close()


def ask_ai_by_width(browser: Browser, name: str, viewport: dict) -> None:
    """28：携帯の形（639px まで）だけに出す。640px からは広い画面の形で、チャットが左に開いている。"""
    context = browser.new_context(viewport=viewport)
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(f"{BASE}/?grp={urllib.parse.quote(AOYAMA)}", wait_until="domcontentloaded")
    wait_for_app(page)
    page.locator("button", has_text=ORIGIN_PREFIX).first.wait_for(state="visible", timeout=WAIT_MS)
    count = page.evaluate(ASK_AI_COUNT_JS, ASK_AI)
    phone = viewport["width"] < DESKTOP_MIN_WIDTH_PX
    check(f"[{name}] AI：{viewport['width']}px は「{ASK_AI}」を{'出す' if phone else '出さない'}", count == (1 if phone else 0), f"{count}")
    check(f"[{name}] 画面のエラーなし（幅ごとの AI に聞く）", not errors, "; ".join(errors)[:200])
    context.close()


# --- 携帯のチャットを開いたまま、ヘッダで探す（261219 §18・PR-4） ---------------------------------------------------------

AI_TOGGLE = "AI チャットを開閉（⌘K）"
SHIBUYA_NAME = "渋谷"
SHIBUYA = "渋谷#0"
SEARCH_FIELD = f'input[placeholder="{SEARCH_PLACEHOLDER}"]'
# 打った字の行き先（検索欄・チャットの入力欄）と、焦点のある所。
FIELDS_JS = f"""() => {{
  const search = document.querySelector('{SEARCH_FIELD}')
  const chat = document.querySelector('{CHAT_FIELD}')
  const active = document.activeElement
  return {{ search: search?.value ?? null, chat: chat?.value ?? null,
    focus: active === search ? 'search' : active === chat ? 'chat' : (active?.tagName ?? '') }}
}}"""
# ヘッダの検索欄と地図が、読み上げから外れていないか（aria-hidden の付いた祖先が無い）。
READABLE_JS = f"""() => [document.querySelector('{SEARCH_FIELD}'), document.querySelector('.maplibregl-map')]
  .every((element) => element !== null && element.closest('[aria-hidden="true"]') === null)"""
CANDIDATES_JS = "() => [...document.querySelectorAll('[cmdk-item]')].filter((item) => item.getBoundingClientRect().height > 0).length"
THREAD_TEXT_JS = f"() => document.querySelector('{CHAT_FIELD}')?.closest('[data-vaul-drawer]')?.innerText ?? ''"


def open_phone_chat(page: Page) -> None:
    """ヘッダの ✦ AI を指で押し、チャット（下のシート）が開ききるまで待つ。"""
    page.get_by_role("button", name=AI_TOGGLE).tap()
    wait_until_true(page, lambda: page.evaluate(CHAT_STATE_JS) == "open")
    page.wait_for_timeout(800)


def type_in_search(page: Page, text: str) -> bool:
    """ヘッダの検索欄を指で押してキーボードで打ち、候補が出るまで待つ（立ち上げ直後のサーバは最初の検索に 1.5 秒を超える）。"""
    page.locator(SEARCH_FIELD).tap()
    page.keyboard.type(text)
    try:
        page.locator("[cmdk-item]").first.wait_for(state="visible", timeout=WAIT_MS)
        return True
    except PlaywrightTimeoutError:
        return False


def ask_first_job(page: Page, tap: ChatTap) -> str:
    """最初の画面のできること（1 つめ）を指で押し、送った質問を返す（届かなければ空）。"""
    page.locator(WELCOME).get_by_role("button").first.tap()
    asked = tap.settle(1)
    return asked[0] if asked else ""


def touch_context(browser: Browser, viewport: dict) -> tuple[BrowserContext, Page, list[str]]:
    """指で触る携帯の画面（タッチ・モバイル）を開き、画面のエラーを集める。"""
    context = browser.new_context(viewport=viewport, has_touch=True, is_mobile=True)
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    return context, page, errors


def phone_search_while_chatting(browser: Browser, name: str, viewport: dict) -> None:
    """30：チャットの入力欄を押したあとも、ヘッダの検索欄で打てる。開いている間、ヘッダと地図は読み上げから外れない。"""
    context, page, errors = touch_context(browser, viewport)
    ChatTap(page)
    page.goto(f"{BASE}/", wait_until="domcontentloaded")
    wait_for_app(page)
    open_phone_chat(page)
    check(f"[{name}] 探す：チャットを開いている間も、ヘッダと地図は読み上げから外れない", page.evaluate(READABLE_JS))
    page.locator(CHAT_FIELD).tap()
    before = page.evaluate(FIELDS_JS)
    check(f"[{name}] 探す：（前提）チャットの入力欄を押すと、焦点がチャットに入る", before["focus"] == "chat", f"{before}")
    shown = type_in_search(page, SHIBUYA_NAME)
    after = page.evaluate(FIELDS_JS)
    check(f"[{name}] 探す：そのあと検索欄を押すと焦点が移り、「{SHIBUYA_NAME}」は検索欄に入る（チャットの入力欄は空）",
          after == {"search": SHIBUYA_NAME, "chat": "", "focus": "search"}, f"{after}")
    check(f"[{name}] 探す：候補が出て、チャットは開いたまま", shown and page.evaluate(CHAT_STATE_JS) == "open")
    check(f"[{name}] 画面のエラーなし（チャットを開いたまま探す）", not errors, "; ".join(errors)[:200])
    context.close()


def phone_pick_while_chatting(browser: Browser, name: str, viewport: dict) -> None:
    """31：聞いたあと、チャットを開いたまま検索で渋谷を選ぶ → シートがチャットの上に開く → 「AI に聞く」で戻る。"""
    context, page, errors = touch_context(browser, viewport)
    tap = ChatTap(page)
    page.goto(f"{BASE}/", wait_until="domcontentloaded")
    wait_for_app(page)
    open_phone_chat(page)
    question = ask_first_job(page, tap)
    if not type_in_search(page, SHIBUYA_NAME):
        check(f"[{name}] 探す（聞いたあと）：候補が出る", False)
        context.close()
        return
    page.locator("[cmdk-item]").first.tap()
    wait_until_true(page, lambda: query_of(page).get("grp") == SHIBUYA)
    wait_for_sheet_header(page)
    check(f"[{name}] 探す（聞いたあと）：選んだ駅のシートがチャットの上に開く（チャットは下で開いたまま）",
          query_of(page).get("grp") == SHIBUYA and sheet_open(page) and page.evaluate(CHAT_STATE_JS) == "open", f"{query_of(page)}")
    check(f"[{name}] 探す（聞いたあと）：駅のシートは今までどおり覆う（ヘッダと地図を読み上げから外す）", not page.evaluate(READABLE_JS))
    press_ask_ai(page)
    subject = current_subject(page, SHIBUYA_NAME)
    check(f"[{name}] 探す（聞いたあと）：「AI に聞く」で戻ると、会話は残り、「現在の対象：渋谷駅」",
          question != "" and question in page.evaluate(THREAD_TEXT_JS) and f"{SHIBUYA_NAME}駅" in subject, subject)
    page.wait_for_timeout(QUIET_MS)
    check(f"[{name}] 探す（聞いたあと）：質問は足さない", tap.questions == [question], f"{tap.questions}")
    check(f"[{name}] 画面のエラーなし（聞いたあとに探す）", not errors, "; ".join(errors)[:200])
    context.close()


def phone_escape_in_search(browser: Browser, name: str, viewport: dict) -> None:
    """32：聞いたあと、検索欄の Esc は候補だけを閉じる（チャットは開いたまま・会話は残る）。"""
    context, page, errors = touch_context(browser, viewport)
    tap = ChatTap(page)
    page.goto(f"{BASE}/", wait_until="domcontentloaded")
    wait_for_app(page)
    open_phone_chat(page)
    question = ask_first_job(page, tap)
    shown = type_in_search(page, SHIBUYA_NAME)
    page.keyboard.press("Escape")
    page.wait_for_timeout(800)
    kept = page.evaluate(CHAT_STATE_JS) == "open" and question != "" and question in page.evaluate(THREAD_TEXT_JS)
    check(f"[{name}] Esc：検索欄の Esc は候補だけを閉じる（チャットは開いたまま・会話は残る）",
          shown and page.evaluate(CANDIDATES_JS) == 0 and kept, f"chat={page.evaluate(CHAT_STATE_JS)}")
    check(f"[{name}] 画面のエラーなし（検索欄の Esc）", not errors, "; ".join(errors)[:200])
    context.close()


def phone_escape_in_chat(browser: Browser, name: str, viewport: dict) -> None:
    """32：チャットの入力欄の Esc はチャットを閉じる（今のまま）。新しいページで見る——直す前の版は検索欄の Esc でもチャットを
    閉じ、閉じたチャットを ✦ AI で開き直すと、vaul が下のスナップ（入力欄が画面の外）から出す（main から・
    `docs/261219_user_feedback_chat_station_bug.md` §18.8）。前の場面の続きにすると、直す前の版はそこで止まる。"""
    context, page, errors = touch_context(browser, viewport)
    ChatTap(page)
    page.goto(f"{BASE}/", wait_until="domcontentloaded")
    wait_for_app(page)
    open_phone_chat(page)
    page.locator(CHAT_FIELD).tap()
    page.keyboard.press("Escape")
    wait_until_true(page, lambda: page.evaluate(CHAT_STATE_JS) != "open")
    check(f"[{name}] Esc：チャットの入力欄の Esc はチャットを閉じる（今のまま）", page.evaluate(CHAT_STATE_JS) != "open")
    check(f"[{name}] 画面のエラーなし（チャットの中の Esc）", not errors, "; ".join(errors)[:200])
    context.close()


# --- チャットの最初の画面は頭から・携帯のチップは 1 段（261219 §18・PR-4） ---------------------------------------------

# 375×548 は iPhone SE の Safari（画面は 375×667。上下のツールバーの分だけ低い）。
FIRST_SCREEN_PHONES = {
    "p320x568": {"width": 320, "height": 568}, "p375x548": {"width": 375, "height": 548},
    "p320x640": {"width": 320, "height": 640}, "p360x640": {"width": 360, "height": 640},
    "p390x844": {"width": 390, "height": 844},
}
SHORT_PHONE = FIRST_SCREEN_PHONES["p320x640"]
JUMP_TO_LATEST = "最新の回答へ"
LONG_ANSWER = "\n\n".join(f"{index + 1} 行目：長い回答の行です（スモーク）。" for index in range(40))
LONG_ANSWER_END = "40 行目"
# チャットのスレッドの箱（最初の画面も会話も、この箱の中で縦に送る）。
THREAD_BOX = f"document.querySelector('{CHAT_FIELD}')?.closest('[data-vaul-drawer]')?.querySelector('div.overflow-y-auto')"
FIRST_SCREEN_JS = f"""() => {{
  const box = {THREAD_BOX}
  const welcome = box?.querySelector('{WELCOME}')
  if (!box || !welcome) return null
  const frame = box.getBoundingClientRect()
  const inside = (element) => {{
    const rect = element.getBoundingClientRect()
    return rect.top >= frame.top - 0.5 && rect.bottom <= frame.bottom + 0.5
  }}
  return {{
    scrollTop: box.scrollTop, overflow: box.scrollHeight - box.clientHeight,
    tagline: inside(welcome.querySelector('p')),
    buttons: [...welcome.querySelectorAll('button')].filter(inside).length,
    pageOverflowX: document.documentElement.scrollWidth - innerWidth,
    jump: [...document.querySelectorAll('button')].some((button) => button.textContent.trim() === '{JUMP_TO_LATEST}'),
  }}
}}"""
# チップの段（並び・送り）とシートの位置。並べ方に依らずにチップを探す（`CHIPS_SELECTOR`）。
CHIP_ROW_JS = f"""() => {{
  const area = document.querySelector('{CHAT_FIELD}')?.closest('form')?.parentElement
  const chips = [...(area?.querySelectorAll('{CHIPS_SELECTOR}') ?? [])]
  const row = chips[0]?.parentElement
  if (!row) return null
  const rect = row.getBoundingClientRect()
  const last = chips[chips.length - 1].getBoundingClientRect()
  const sheet = row.closest('[data-vaul-drawer]') ?? row.closest('aside')
  return {{
    count: chips.length, rows: new Set(chips.map((chip) => Math.round(chip.getBoundingClientRect().top))).size,
    scrollLeft: row.scrollLeft, maxScroll: row.scrollWidth - row.clientWidth,
    x: rect.x, y: rect.y, width: rect.width, height: rect.height,
    lastLeft: last.left, lastRight: last.right, innerWidth,
    sheetTop: Math.round(sheet.getBoundingClientRect().top), sheetState: sheet.getAttribute('data-state'),
    fade: getComputedStyle(row).maskImage || getComputedStyle(row).webkitMaskImage || 'none',
  }}
}}"""


# 焦点の輪（2px＋間 2px・`globals.css` の `button:focus-visible`）。右の端の薄いところは 1rem（`SuggestionChips.tsx`）。
RING_PX = 4
CHIP_COUNT = 7
FOCUSED_CHIP_JS = """() => {
  const chip = document.activeElement
  const row = chip?.parentElement
  if (!chip || chip.tagName !== 'BUTTON' || !row) return null
  const rect = chip.getBoundingClientRect()
  const frame = row.getBoundingClientRect()
  return { text: chip.textContent, left: rect.left, right: rect.right, rowLeft: frame.left, rowRight: frame.right,
    fade: parseFloat(getComputedStyle(document.documentElement).fontSize), keyboard: chip.matches(':focus-visible') }
}"""


def clear_of_fade(left: float, right: float, row_left: float, row_right: float, fade: float) -> bool:
    """チップが焦点の輪ごと段の中にあり、右の端の薄いところ（fade）にかからない。"""
    return left - RING_PX >= row_left and right + RING_PX <= row_right - fade


def keyboard_walk(page: Page) -> list[dict]:
    """チャットの入力欄から Shift+Tab でチップを 1 つずつ戻り、焦点のチップの位置を集める。"""
    page.locator(CHAT_FIELD).focus()
    walked: list[dict] = []
    for _ in range(CHIP_COUNT):
        page.keyboard.press("Shift+Tab")
        page.wait_for_timeout(300)
        walked.append(page.evaluate(FOCUSED_CHIP_JS) or {})
    return walked


def open_station_chat(page: Page) -> None:
    """検索で青山一丁目を選び、シートの「AI に聞く」でチャットを開く（駅は選んだまま）。"""
    search_station(page, AOYAMA_NAME)
    wait_for_sheet_header(page)
    press_ask_ai(page)
    page.wait_for_timeout(800)


# 指の動きの間隔（60Hz）。
FINGER_STEP_MS = 16


def finger_move(page: Page, start: tuple[float, float], points: list[tuple[float, float]], hold_ms: int,
                step_ms: int = FINGER_STEP_MS) -> None:
    """指らしく動かす（CDP のタッチを step_ms ごと）。押してから動き始めるまで hold_ms 待ち、離したあと落ち着くまで待つ。"""
    session = page.context.new_cdp_session(page)
    session.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": start[0], "y": start[1]}]})
    page.wait_for_timeout(hold_ms)
    for x, y in points:
        session.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [{"x": x, "y": y}]})
        page.wait_for_timeout(step_ms)
    session.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
    page.wait_for_timeout(900)


def diagonal_swipe(page: Page, row: dict) -> None:
    """チップの段の上で、指を右から左へ斜めに払う（横 15px・縦 8px ずつ 13 回＝横 195px・縦 104px）。"""
    x, y = row["x"] + row["width"] * 0.8, row["y"] + row["height"] / 2
    finger_move(page, (x, y), [(x - 15 * step, y + 8 * step) for step in range(1, 14)], FINGER_STEP_MS)


def pull_sheet_down(page: Page, sheet_top: float, distance_px: int) -> None:
    """シートの上の縁（取っ手のあたり）を指で押さえ、下へ引く。押さえて 120ms 待ち、1 回 10px ほどずつ 16ms ごとに動かす——
    1 回に 40〜70px 動かすと、合成のタッチでは vaul が引き始めなかった（2026-12-20 実測）。"""
    x, y = page.viewport_size["width"] / 2, sheet_top + 10
    finger_move(page, (x, y), [(x, y + distance_px * step / 24) for step in range(1, 25)], 120)


def swipe_left(page: Page, row: dict, distance_px: int) -> None:
    """チップの段の上で、指を右から左へ動かす（Chromium の身ぶりの合成・`Input.synthesizeScrollGesture`）。"""
    session = page.context.new_cdp_session(page)
    session.send("Input.synthesizeScrollGesture", {
        "x": row["x"] + row["width"] * 0.7, "y": row["y"] + row["height"] / 2,
        "xDistance": -distance_px, "yDistance": 0, "gestureSourceType": "touch", "speed": 1500,
    })
    page.wait_for_timeout(600)


def phone_first_screen(browser: Browser, name: str, viewport: dict) -> None:
    """34：駅を選んで「AI に聞く」で開いた最初の画面は頭から。ひとこととボタン 4 つが全部見え、チップは 1 段。"""
    context, page, errors = touch_context(browser, viewport)
    ChatTap(page)
    page.goto(f"{BASE}/", wait_until="domcontentloaded")
    wait_for_app(page)
    open_station_chat(page)
    first = page.evaluate(FIRST_SCREEN_JS) or {}
    row = page.evaluate(CHIP_ROW_JS) or {}
    page.screenshot(path=f"{OUT}/first-{name}-first-screen.png")
    check(f"[{name}] 最初の画面：頭から出る（送っていない）", first.get("scrollTop") == 0, f"{first}")
    check(f"[{name}] 最初の画面：ひとこととボタン 4 つが枠の中に全部見える",
          first.get("tagline") is True and first.get("buttons") == 4, f"{first}")
    check(f"[{name}] 最初の画面：チップは 1 段（7 つ・横に送れる・右の端が薄い）",
          row.get("count") == 7 and row.get("rows") == 1 and row.get("maxScroll", 0) > 0
          and "linear-gradient" in row.get("fade", ""), f"{row}")
    check(f"[{name}] 最初の画面：ページは横にはみ出さず、「{JUMP_TO_LATEST}」は無い",
          first.get("pageOverflowX", 1) <= 0 and first.get("jump") is False, f"{first}")
    check(f"[{name}] 画面のエラーなし（最初の画面）", not errors, "; ".join(errors)[:200])
    context.close()


def phone_chips_swipe(browser: Browser, name: str, viewport: dict) -> None:
    """35：チップの段を指で横に払える（斜めでも、シートは動かない）。最後のチップまで送れ、キーボードでも焦点のチップが全部見える。"""
    context, page, errors = touch_context(browser, viewport)
    ChatTap(page)
    page.goto(f"{BASE}/", wait_until="domcontentloaded")
    wait_for_app(page)
    open_station_chat(page)
    start = page.evaluate(CHIP_ROW_JS)
    if start is None:
        check(f"[{name}] 送る：チップの段がある", False)
        context.close()
        return
    diagonal_swipe(page, start)
    middle = page.evaluate(CHIP_ROW_JS)
    swipe_left(page, start, 3000)
    end = page.evaluate(CHIP_ROW_JS)
    page.screenshot(path=f"{OUT}/first-{name}-chips-end.png")
    check(f"[{name}] 送る：チップの段を指で横に払える（斜めに払っても段が送られる）", middle["scrollLeft"] > 0, f"{middle['scrollLeft']}")
    check(f"[{name}] 送る：払ってもシートは動かず、閉じない",
          {middle["sheetTop"], end["sheetTop"]} == {start["sheetTop"]} and end["sheetState"] == "open", f"{start} → {end}")
    fade = page.evaluate("() => parseFloat(getComputedStyle(document.documentElement).fontSize)")
    check(f"[{name}] 送る：最後のチップまで送れて、右の端の薄いところにかからず全部見える",
          end["scrollLeft"] >= end["maxScroll"] - 1
          and clear_of_fade(end["lastLeft"], end["lastRight"], end["x"], end["x"] + end["width"], fade), f"{end}")
    walked = keyboard_walk(page)
    hidden = [step for step in walked if not (step.get("keyboard") and clear_of_fade(
        step["left"], step["right"], step["rowLeft"], step["rowRight"], step["fade"]))]
    check(f"[{name}] キーボード：Shift+Tab でチップを 1 つずつ移ると、焦点のチップは輪ごと、薄いところの外に全部見える",
          len({step.get("text") for step in walked}) == CHIP_COUNT and not hidden,
          f"{[(step.get('text'), round(step.get('left', 0)), round(step.get('right', 0))) for step in hidden]}")
    pull_sheet_down(page, end["sheetTop"], 250)
    pulled = page.evaluate(CHIP_ROW_JS) or {}
    check(f"[{name}] 送る：（前提）同じ指の動かし方で縦に引けば、シートは動く（上の「動かない」を見張れている）",
          pulled.get("sheetTop", 0) > end["sheetTop"] + 100, f"{end['sheetTop']} → {pulled.get('sheetTop')}")
    check(f"[{name}] 画面のエラーなし（チップを送る）", not errors, "; ".join(errors)[:200])
    context.close()


def scroll_thread(page: Page, to: str) -> None:
    """スレッドの箱を頭（top）か末尾（bottom）へ送る（読み進める・戻る）。"""
    position = "0" if to == "top" else "box.scrollHeight"
    page.evaluate(f"() => {{ const box = {THREAD_BOX}; box.scrollTop = {position} }}")
    page.wait_for_timeout(600)


def phone_first_screen_large_text(browser: Browser, name: str, viewport: dict) -> None:
    """36：字が大きく（125%）最初の画面が枠に収まらなくても頭から。読んで戻しても「最新の回答へ」は出ない。
    長い回答を末尾まで読んで「会話をクリア」で戻っても頭から。会話のあとのチップも 1 段。"""
    context, page, errors = touch_context(browser, viewport)
    page.context.route("**/api/chat", lambda route: route.fulfill(
        status=200, headers=STREAM_HEADERS, body=answer_stream(LONG_ANSWER)))
    page.goto(f"{BASE}/", wait_until="domcontentloaded")
    wait_for_app(page)
    page.evaluate(f"() => {{ document.documentElement.style.fontSize = '{LARGE_TEXT_ROOT}' }}")
    open_station_chat(page)
    first = page.evaluate(FIRST_SCREEN_JS) or {}
    # 「最新の回答へ」はライブラリの「追従先から 70px 以内」の外でだけ出る。それより大きくはみ出す大きさで見る。
    check(f"[{name}] 大きい字：（前提）最初の画面が枠から 70px を超えてはみ出す", first.get("overflow", 0) > 70, f"{first}")
    check(f"[{name}] 大きい字：それでも頭から出し、ひとことが見える", first.get("scrollTop") == 0 and first.get("tagline") is True, f"{first}")
    scroll_thread(page, "bottom")
    bottom = page.evaluate(FIRST_SCREEN_JS) or {}
    scroll_thread(page, "top")
    top = page.evaluate(FIRST_SCREEN_JS) or {}
    check(f"[{name}] 大きい字：最初の画面を下まで読んで頭に戻しても「{JUMP_TO_LATEST}」は出ない",
          bottom.get("scrollTop", 0) > 0 and bottom.get("jump") is False and top.get("jump") is False, f"{bottom} → {top}")
    page.locator(WELCOME).get_by_role("button").first.tap()
    wait_until_true(page, lambda: LONG_ANSWER_END in page.evaluate(THREAD_TEXT_JS))
    scroll_thread(page, "bottom")
    deep = page.evaluate(f"() => {THREAD_BOX}.scrollTop")
    rows = (page.evaluate(CHIP_ROW_JS) or {}).get("rows")
    check(f"[{name}] 大きい字：（前提）長い回答を末尾まで読む（最初の画面より深く送る）", deep > first.get("overflow", 0), f"{deep}")
    check(f"[{name}] 大きい字：会話のあとのチップも 1 段", rows == 1, f"{rows}")
    page.get_by_role("button", name="会話をクリア").tap()
    page.wait_for_timeout(800)
    back = page.evaluate(FIRST_SCREEN_JS) or {}
    check(f"[{name}] 大きい字：「会話をクリア」で戻った最初の画面も頭から（ひとことが見える）",
          back.get("scrollTop") == 0 and back.get("tagline") is True and back.get("jump") is False, f"{back}")
    check(f"[{name}] 画面のエラーなし（大きい字）", not errors, "; ".join(errors)[:200])
    context.close()


def wide_chips_wrap(browser: Browser, name: str, viewport: dict) -> None:
    """37：広い画面のチップは今のまま折り返す（2 段以上・横に送らない）。"""
    context = browser.new_context(viewport=viewport)
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(f"{BASE}/?grp={urllib.parse.quote(AOYAMA)}", wait_until="domcontentloaded")
    wait_for_app(page)
    wait_until_true(page, lambda: (page.evaluate(CHIP_ROW_JS) or {}).get("count") == 7)
    row = page.evaluate(CHIP_ROW_JS) or {}
    check(f"[{name}] 広い画面のチップは今のまま折り返す（2 段以上・横に送らない）",
          row.get("rows", 0) >= 2 and row.get("maxScroll", 1) <= 0, f"{row}")
    check(f"[{name}] 画面のエラーなし（広い画面のチップ）", not errors, "; ".join(errors)[:200])
    context.close()


# --- 携帯のチャットは開くたびに上から出る（261219 §19・PR-5） ------------------------------------------------------------

CLOSE_CHAT = "チャットを閉じる"
# チャットのシートの上端と、入力欄が画面に収まっているか。
CHAT_SHEET_JS = f"""() => {{
  const field = document.querySelector('{CHAT_FIELD}')
  const sheet = field?.closest('[data-vaul-drawer]')
  if (!sheet) return null
  const input = field.getBoundingClientRect()
  return {{ state: sheet.getAttribute('data-state'), top: Math.round(sheet.getBoundingClientRect().top),
    inputBottom: Math.round(input.bottom), inputVisible: input.top >= 0 && input.bottom <= innerHeight }}
}}"""
# はじく動き：20px ずつ 4ms ごと。`pull_sheet_down`（10px ほどずつ 16ms ごと）では、押さえた 120ms も時間に入るので、
# 半分から閉じる速さ（vaul の 0.4px/ms）に届かず、半分へ戻った（2026-12-20 実測）。
FLICK_STEP_PX = 20
FLICK_STEP_MS = 4
FLICK_STEPS = 12


def chat_sheet(page: Page) -> dict:
    """チャットのシートの開閉（data-state）・上端・入力欄の下端と、入力欄が画面に収まっているか（シートが無ければ空）。"""
    return page.evaluate(CHAT_SHEET_JS) or {}


def at_top(state: dict, first: dict) -> bool:
    """開いた最初と同じ上の位置にあり、入力欄が画面に収まっている。"""
    return (state.get("state") == "open" and abs(state.get("top", -1) - first.get("top", 0)) <= 1
            and state.get("inputVisible") is True)


def settle_closed(page: Page) -> None:
    """閉じきって、vaul が戻すスナップ（自分で閉じて 500ms 後）も済むまで待つ。"""
    wait_until_true(page, lambda: page.evaluate(CHAT_STATE_JS) != "open")
    page.wait_for_timeout(1200)


def escape_chat(page: Page) -> None:
    """チャットの入力欄を押して Esc（焦点がチャットの中なので閉じる）。"""
    page.locator(CHAT_FIELD).tap()
    page.keyboard.press("Escape")


def flick_sheet_down(page: Page, sheet_top: float) -> None:
    """シートの上の縁（取っ手のあたり）を押さえ、下へはじく。"""
    x, y = page.viewport_size["width"] / 2, sheet_top + 10
    finger_move(page, (x, y), [(x, y + FLICK_STEP_PX * step) for step in range(1, FLICK_STEPS + 1)], 120, FLICK_STEP_MS)


def open_fresh_chat(browser: Browser, viewport: dict) -> tuple[BrowserContext, Page, list[str], dict]:
    """指で触る携帯の画面で、✦ AI でチャットを開く。開いた最初の位置も返す。"""
    context, page, errors = touch_context(browser, viewport)
    ChatTap(page)
    page.goto(f"{BASE}/", wait_until="domcontentloaded")
    wait_for_app(page)
    open_phone_chat(page)
    return context, page, errors, chat_sheet(page)


def phone_reopen_after_escape(browser: Browser, name: str, viewport: dict) -> None:
    """39：Esc で閉じて ✦ AI で開き直しても、上から出る（直す前は半分から出て、入力欄が画面の外）。"""
    context, page, errors, first = open_fresh_chat(browser, viewport)
    check(f"[{name}] 開き直す：（前提）開いた最初は上から（入力欄が見える）", first.get("inputVisible") is True, f"{first}")
    escape_chat(page)
    settle_closed(page)
    open_phone_chat(page)
    again = chat_sheet(page)
    check(f"[{name}] 開き直す：Esc で閉じて ✦ AI で開き直しても、上から出る（入力欄が見える）", at_top(again, first),
          f"{first} → {again}")
    check(f"[{name}] 画面のエラーなし（Esc で閉じて開き直す）", not errors, "; ".join(errors)[:200])
    context.close()


def pull_to_half(page: Page, name: str, first: dict) -> dict:
    """指で下げて半分にする（前提の検査つき）。半分の位置を返す。"""
    pull_sheet_down(page, first["top"], 250)
    half = chat_sheet(page)
    check(f"[{name}] 開き直す：（前提）指で下げると半分に止まり、入力欄は画面の外",
          half.get("top", 0) > first["top"] + 100 and half.get("inputVisible") is False, f"{first} → {half}")
    return half


def phone_reopen_after_swipe(browser: Browser, name: str, viewport: dict) -> None:
    """40：下げた半分は開いている間そのまま。半分からはじいて閉じ、開き直しても上から出る。"""
    context, page, errors, first = open_fresh_chat(browser, viewport)
    half = pull_to_half(page, name, first)
    page.wait_for_timeout(1500)
    held = chat_sheet(page)
    check(f"[{name}] 開き直す：開いている間は、下げた半分のまま（上へ戻らない）",
          held.get("state") == "open" and abs(held.get("top", -1) - half.get("top", 0)) <= 1, f"{half} → {held}")
    flick_sheet_down(page, held.get("top", first["top"]))
    settle_closed(page)
    check(f"[{name}] 開き直す：（前提）半分から下へはじくと閉じる", page.evaluate(CHAT_STATE_JS) != "open")
    open_phone_chat(page)
    again = chat_sheet(page)
    check(f"[{name}] 開き直す：指で払って閉じて開き直しても、上から出る（入力欄が見える）", at_top(again, first),
          f"{first} → {again}")
    check(f"[{name}] 画面のエラーなし（払って閉じて開き直す）", not errors, "; ".join(errors)[:200])
    context.close()


def phone_reopen_after_half_close(browser: Browser, name: str, viewport: dict) -> None:
    """41：半分まで下げて ✕ で閉じ、開き直しても上から出る（直す前は、下げた位置を持ち越した）。"""
    context, page, errors, first = open_fresh_chat(browser, viewport)
    pull_to_half(page, name, first)
    page.get_by_role("button", name=CLOSE_CHAT).tap()
    settle_closed(page)
    open_phone_chat(page)
    again = chat_sheet(page)
    check(f"[{name}] 開き直す：半分まで下げて ✕ で閉じ、開き直しても上から出る（入力欄が見える）", at_top(again, first),
          f"{first} → {again}")
    check(f"[{name}] 画面のエラーなし（半分で閉じて開き直す）", not errors, "; ".join(errors)[:200])
    context.close()


def phone_reopen_quickly(browser: Browser, name: str, viewport: dict) -> None:
    """42：Esc で閉じてすぐ（150ms）開き直しても、上のまま（直す前は、閉じて 500ms 後に vaul が戻した半分へ下がった）。"""
    context, page, errors, first = open_fresh_chat(browser, viewport)
    escape_chat(page)
    page.wait_for_timeout(150)
    open_phone_chat(page)
    page.wait_for_timeout(1000)
    later = chat_sheet(page)
    check(f"[{name}] 開き直す：Esc で閉じてすぐ開き直しても、上のまま（1.5 秒たっても下がらない）", at_top(later, first),
          f"{first} → {later}")
    check(f"[{name}] 画面のエラーなし（閉じてすぐ開き直す）", not errors, "; ".join(errors)[:200])
    context.close()


def phone_reopen_by_ask_ai(browser: Browser, name: str, viewport: dict) -> None:
    """43：「AI に聞く」で開いたチャットを Esc で閉じ、戻るでシートに戻って、もう一度「AI に聞く」で開いても上から出る。"""
    context, page, errors = touch_context(browser, viewport)
    ChatTap(page)
    page.goto(f"{BASE}/", wait_until="domcontentloaded")
    wait_for_app(page)
    search_station(page, AOYAMA_NAME)
    wait_for_sheet_header(page)
    press_ask_ai(page)
    first = chat_sheet(page)
    escape_chat(page)
    settle_closed(page)
    page.go_back()
    wait_until_true(page, lambda: sheet_open(page))
    wait_for_sheet_header(page)
    press_ask_ai(page)
    again = chat_sheet(page)
    check(f"[{name}] 開き直す：「AI に聞く」で開いたチャットを Esc で閉じ、もう一度「AI に聞く」で開いても上から出る",
          first.get("inputVisible") is True and at_top(again, first), f"{first} → {again}")
    check(f"[{name}] 画面のエラーなし（AI に聞くで開き直す）", not errors, "; ".join(errors)[:200])
    context.close()


def phone_close_still_slides(browser: Browser, name: str, viewport: dict) -> None:
    """44（今のまま）：✕・✦ AI で閉じて開き直すと上から出る。閉じるときは下へ滑って消える（作り直すのは開くときだけ）。"""
    context, page, errors, first = open_fresh_chat(browser, viewport)
    page.get_by_role("button", name=CLOSE_CHAT).tap()
    closing = chat_sheet(page)
    page.wait_for_timeout(250)
    sliding = chat_sheet(page)
    check(f"[{name}] 開き直す：閉じるときは今までどおり下へ滑って消える（すぐには消えない）",
          closing.get("state") == "closed" and sliding.get("top", 0) > closing.get("top", 0), f"{closing} → {sliding}")
    settle_closed(page)
    open_phone_chat(page)
    by_close = chat_sheet(page)
    page.get_by_role("button", name=AI_TOGGLE).tap()
    settle_closed(page)
    open_phone_chat(page)
    by_toggle = chat_sheet(page)
    check(f"[{name}] 開き直す：✕ で閉じて開き直すと上から（今のまま）", at_top(by_close, first), f"{first} → {by_close}")
    check(f"[{name}] 開き直す：✦ AI で閉じて開き直すと上から（今のまま）", at_top(by_toggle, first), f"{first} → {by_toggle}")
    check(f"[{name}] 画面のエラーなし（✕・✦ AI で閉じて開き直す）", not errors, "; ".join(errors)[:200])
    context.close()


def phone(browser: Browser, name: str, viewport: dict, guide: dict, full: bool) -> None:
    print(f"■ {name}（{viewport['width']}×{viewport['height']}）")
    phone_first_visit(browser, name, viewport, guide)
    phone_ask_ai(browser, name, viewport, guide)
    if not full:
        return
    phone_pick(browser, name, viewport, guide)
    phone_ai_button(browser, name, viewport)
    phone_no_storage(browser, name, viewport)
    phone_not_now(browser, name, viewport)
    phone_after_selection(browser, name, viewport)
    phone_ask_ai_again(browser, name, viewport, guide)
    phone_search_while_chatting(browser, name, viewport)
    phone_pick_while_chatting(browser, name, viewport)
    phone_escape_in_search(browser, name, viewport)
    phone_escape_in_chat(browser, name, viewport)


def main() -> None:
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        response = browser.new_context().request.get(f"{BASE}/api/guide")
        check("/api/guide が 200", response.status == 200, f"{response.status}")
        guide = response.json()
        for viewport_name, size in WIDE.items():
            wide(browser, viewport_name, size, guide)
            selected(browser, viewport_name, size, guide)
            wide_chips_wrap(browser, viewport_name, size)
        print("■ 幅ごとの「AI に聞く」（携帯の形だけ）")
        for viewport_name, size in {**ASK_AI_EDGES, **WIDE}.items():
            ask_ai_by_width(browser, viewport_name, size)
        for viewport_name, size in PHONES.items():
            phone(browser, viewport_name, size, guide, full=viewport_name == "phone")
        selected(browser, "phone", PHONES["phone"], guide)
        print("■ チャットの最初の画面（携帯の 5 つの大きさ・駅を選んで AI に聞く）")
        for viewport_name, size in FIRST_SCREEN_PHONES.items():
            phone_first_screen(browser, viewport_name, size)
        phone_chips_swipe(browser, "p320x640", SHORT_PHONE)
        phone_first_screen_large_text(browser, "p320x640", SHORT_PHONE)
        print("■ 携帯のチャットは開くたびに上から出る（Esc・払う・半分で ✕・すぐ・AI に聞く）")
        for viewport_name in ("phone", "phone320"):
            phone_reopen_after_escape(browser, viewport_name, PHONES[viewport_name])
        phone_reopen_after_swipe(browser, "phone", PHONES["phone"])
        phone_reopen_after_half_close(browser, "phone", PHONES["phone"])
        phone_reopen_quickly(browser, "phone", PHONES["phone"])
        phone_reopen_by_ask_ai(browser, "phone", PHONES["phone"])
        phone_close_still_slides(browser, "phone", PHONES["phone"])
        browser.close()

    print()
    print(f"==== {'ALL PASS' if not failures else str(len(failures)) + ' FAILED'} ====")
    for failure in failures:
        print(" - " + failure)
    sys.exit(1 if failures else 0)


# 場面の関数（wide・phone_first_visit など）は、ほかのスクリプトから 1 つずつ呼べる（壊した版で一部だけ流すため）。
if __name__ == "__main__":
    main()

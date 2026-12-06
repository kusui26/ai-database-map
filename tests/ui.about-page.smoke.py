#!/usr/bin/env python3
"""説明用ページ `/about`・「試す」（`/?try=`）・About（ⓘ）の冒頭を、実ブラウザの 3 幅で確かめる
（2026-12・`docs/261128_fix_PLAN_app_description.md` §6.1・§6.2・§8 の PR-1）。

使い方:
    pnpm build && pnpm start -p 3399     # 別プロセスで
    pip install playwright && playwright install chromium
    python3 tests/ui.about-page.smoke.py [出力ディレクトリ] [BASE]

`/api/chat` は差し替える（Gemini を使わない・答えが揺れない）。見たいのは**どの質問が何回送られたか**で、答えの中身ではない。

## 見ること（1440／1024／390 の 3 幅）

1. `/about`：言葉は `/api/guide` と同じ（題・ひとこと・できること 4 つの名前と分かること・例の質問・使われ方・入っていないもの・
   手順・データ）。「試す」は `/?try=<id>` の 5 本。出典の一覧は畳んであり、開くと出典が並ぶ
2. 形：横にはみ出さない・**携帯（390×844）で 2 画面以内**・広い画面はできることが 2 列・携帯は 1 列
3. メタ：題・説明文・OG の題と説明文はガイドのまま・共有カードの絵（og:image）がある
4. `/?try=find`：チャットが開き（携帯でも）、その例の質問が **1 回だけ**送られ、URL から `try` が消える。再読み込みで二度送らない
5. 知らない id（`unknown`・空・大文字・`__proto__`・空白つき）：何も送らず、URL から `try` が消え、携帯ではチャットを開かない
6. `/about` の「試す」を押す → 地図アプリでその質問が送られる（説明用ページだけの 2 つ目の例）
7. About（ⓘ）：冒頭はひとこと＋できること 4 つの名前＋`/about` への入口。出典の一覧は残り、説明用ページと同じ件数
8. 画面のエラーなし
"""

import json
import sys
import urllib.parse

from playwright.sync_api import Page, Request, Route, sync_playwright
from playwright.sync_api import TimeoutError as PlaywrightTimeoutError

OUT = sys.argv[1] if len(sys.argv) > 1 else "."
BASE = sys.argv[2] if len(sys.argv) > 2 else "http://localhost:3399"

VIEWPORTS = {
    "wide": {"width": 1440, "height": 900},
    "mid": {"width": 1024, "height": 800},
    "phone": {"width": 390, "height": 844},
}
MAX_PHONE_SCREENS = 2
WAIT_MS = 20_000
QUIET_MS = 4_000  # 「送らない」を確かめるときに待つ時間
UNKNOWN_IDS = ["unknown", "", "KNOW", "__proto__", "know%20", "%20know"]

failures: list[str] = []


def check(label: str, condition: bool, detail: str = "") -> None:
    print(f"  {'OK  ' if condition else 'FAIL'} {label}" + (f" — {detail}" if detail else ""))
    if not condition:
        failures.append(f"{label}{' — ' + detail if detail else ''}")


# --- チャットの差し替え（本番と同じストリームの形・tests/ui.chat-errors.smoke.py と同じ） -----------------

STREAM_HEADERS = {
    "content-type": "text/event-stream",
    "x-vercel-ai-ui-message-stream": "v1",
    "cache-control": "no-cache",
}


def answer_stream(text: str) -> str:
    chunks = [
        {"type": "start", "messageId": "smoke"},
        {"type": "data-map", "id": "map", "data": {"messages": [{"role": "assistant", "text": text}], "mapActions": [], "panels": []}},
        {"type": "finish"},
    ]
    return "".join(f"data: {json.dumps(chunk, ensure_ascii=False)}\n\n" for chunk in chunks) + "data: [DONE]\n\n"


def question_of(request: Request) -> str:
    """送られた最後の利用者の質問（UI メッセージの text パーツ）。"""
    body = request.post_data_json or {}
    users = [message for message in body.get("messages", []) if message.get("role") == "user"]
    parts = users[-1].get("parts", []) if users else []
    return "".join(part.get("text", "") for part in parts if part.get("type") == "text")


class ChatTap:
    """`/api/chat` を差し替え、送られた質問を記録する。"""

    def __init__(self, page: Page) -> None:
        self.page = page
        self.questions: list[str] = []
        page.route("**/api/chat", self._handle)

    def _handle(self, route: Route) -> None:
        self.questions.append(question_of(route.request))
        route.fulfill(status=200, headers=STREAM_HEADERS, body=answer_stream("（スモーク）受け取りました。"))

    def wait_for(self, count: int) -> list[str]:
        """質問が count 件届くまで待つ。画面に質問の吹き出しが出ても、要求はまだ届いていないことがある
        （`useChat` は送る前に吹き出しを足す・2026-12 に 1 回ずれた）。"""
        waited_ms = 0
        while len(self.questions) < count and waited_ms < WAIT_MS:
            self.page.wait_for_timeout(100)
            waited_ms += 100
        return self.questions


# --- 読む -------------------------------------------------------------------------------------------------


def query_of(page: Page) -> dict[str, list[str]]:
    return urllib.parse.parse_qs(urllib.parse.urlparse(page.url).query, keep_blank_values=True)


def chat_input_visible(page: Page) -> bool:
    box = page.get_by_label("チャット入力")
    return box.count() > 0 and box.first.is_visible()


def texts(page: Page, selector: str) -> list[str]:
    return [text.strip() for text in page.locator(selector).all_inner_texts()]


def meta(page: Page, attr: str, name: str) -> str | None:
    element = page.locator(f'meta[{attr}="{name}"]')
    return element.first.get_attribute("content") if element.count() > 0 else None


# --- 1〜3 説明用ページ ------------------------------------------------------------------------------------


def about_page(page: Page, name: str, viewport: dict, guide: dict) -> int:
    page.goto(f"{BASE}/about", wait_until="networkidle")
    jobs = guide["jobs"]
    check(f"[{name}] 題（h1）はアプリの名前", texts(page, "h1") == [guide["appName"]], f"{texts(page, 'h1')}")
    body = page.locator("main").inner_text()
    for key in ("useJa", "whatJa"):
        check(f"[{name}] ひとこと（{key}）がガイドのまま", guide["tagline"][key] in body)
    check(f"[{name}] できること 4 つの名前（h3）がガイドの順", texts(page, "main section h3")[:4] == [job["nameJa"] for job in jobs],
          f"{texts(page, 'main section h3')[:4]}")
    check(f"[{name}] 分かることがガイドのまま", all(job["learnsJa"] in body for job in jobs))
    examples = [example for job in jobs for example in job["examples"]]
    links = page.locator('a[href^="/?try="]')
    hrefs = [links.nth(index).get_attribute("href") for index in range(links.count())]
    check(f"[{name}] 「試す」は /?try=<id> の 5 本", hrefs == [f"/?try={example['id']}" for example in examples], f"{hrefs}")
    link_texts = [links.nth(index).inner_text() for index in range(links.count())]
    check(f"[{name}] 「試す」のリンクの文に質問がそのまま入る（読み上げにも届く）",
          all(example["questionJa"] in text for example, text in zip(examples, link_texts)))
    check(f"[{name}] 使われ方・入っていないもの・手順・データがガイドのまま",
          all(scene["detailJa"] in body for scene in guide["scenes"])
          and all(limit["titleJa"] in body and limit["detailJa"] in body for limit in guide["limits"])
          and all(step in body for step in guide["howToStart"]["stepsJa"])
          and guide["data"]["leadJa"] in body and "・".join(guide["data"]["topicsJa"]) in body)
    details = page.locator("main details")
    check(f"[{name}] 出典の一覧は畳んである", details.count() == 1 and details.first.get_attribute("open") is None)
    layout(page, name, viewport)
    metadata(page, name, guide)
    page.screenshot(path=f"{OUT}/about-{name}.png", full_page=True)
    details.first.locator("summary").click()
    page.wait_for_timeout(300)
    sources = page.locator("main details li.rounded-xl")
    check(f"[{name}] 開くと出典が並ぶ（データ出典・エリア・災害）",
          sources.count() > 0 and page.locator("main details h3", has_text="災害データの出典").count() == 1, f"{sources.count()} 件")
    return sources.count()


def layout(page: Page, name: str, viewport: dict) -> None:
    size = page.evaluate("({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight })")
    check(f"[{name}] 横にはみ出さない", size["w"] <= viewport["width"], f"{size['w']}px")
    cards = page.locator("main section").first.locator(":scope > ul > li")
    lefts = [round(cards.nth(index).bounding_box()["x"]) for index in range(cards.count())]
    if name == "phone":
        screens = size["h"] / viewport["height"]
        check(f"[{name}] 2 画面以内（出典の一覧は畳んだまま）", screens <= MAX_PHONE_SCREENS, f"{size['h']}px＝{screens:.2f} 画面")
        check(f"[{name}] できることは 1 列", len(set(lefts)) == 1, f"{lefts}")
    else:
        check(f"[{name}] できることは 2 列", len(set(lefts)) == 2, f"{lefts}")


def metadata(page: Page, name: str, guide: dict) -> None:
    check(f"[{name}] 題（title）", page.title() == f"このアプリについて | {guide['appName']}", page.title())
    check(f"[{name}] 説明文はガイドのまま", meta(page, "name", "description") == guide["descriptionJa"])
    check(f"[{name}] OG の題と説明文はガイドのまま",
          meta(page, "property", "og:title") == guide["titleJa"] and meta(page, "property", "og:description") == guide["descriptionJa"])
    image = meta(page, "property", "og:image")
    check(f"[{name}] 共有カードの絵（og:image）がある", image is not None and "opengraph-image" in image, f"{image}")
    status = page.request.get(f"{BASE}{urllib.parse.urlparse(image or '').path}").status if image else None
    check(f"[{name}] 共有カードの絵が取れる", status == 200, f"{status}")


# --- 4〜6 試す ---------------------------------------------------------------------------------------------


def wait_until(page: Page, script: str) -> bool:
    """条件が成り立つまで待つ。時間切れは落ちる検査として数える（止まらずに次の検査へ進む）。"""
    try:
        page.wait_for_function(script, timeout=WAIT_MS)
        return True
    except PlaywrightTimeoutError:
        return False


def appears(page: Page, text: str) -> bool:
    """その文（送った質問の吹き出し）が画面に出るまで待つ。出なければ False。"""
    try:
        page.get_by_text(text, exact=True).first.wait_for(timeout=WAIT_MS)
        return True
    except PlaywrightTimeoutError:
        return False


def try_known(page: Page, name: str, guide: dict) -> None:
    tap = ChatTap(page)
    want = guide["jobs"][1]["examples"][0]["questionJa"]
    page.goto(f"{BASE}/?try=find", wait_until="domcontentloaded")
    wait_until(page, "() => !new URLSearchParams(location.search).has('try')")
    check(f"[{name}] /?try=find：送った質問がチャットに出る", appears(page, want))
    tap.wait_for(1)
    page.wait_for_timeout(1_000)  # 2 回目が来ないことも見る
    check(f"[{name}] /?try=find：その例の質問を 1 回だけ送る", tap.questions == [want], f"{tap.questions}")
    check(f"[{name}] /?try=find：チャットが開く（携帯でも）", chat_input_visible(page))
    check(f"[{name}] /?try=find：URL から try が消える", "try" not in query_of(page), page.url)
    page.screenshot(path=f"{OUT}/try-{name}.png")
    page.reload(wait_until="networkidle")
    page.wait_for_timeout(QUIET_MS)
    check(f"[{name}] 再読み込みで二度送らない", tap.questions == [want], f"{tap.questions}")
    page.unroute("**/api/chat")


def try_unknown(page: Page, name: str) -> None:
    tap = ChatTap(page)
    for raw in UNKNOWN_IDS:
        page.goto(f"{BASE}/?try={raw}", wait_until="networkidle")
        page.wait_for_timeout(QUIET_MS if raw == UNKNOWN_IDS[0] else 1_500)
        label = raw if raw else "（空）"
        check(f"[{name}] ?try={label}：何も送らず、URL から try が消える",
              tap.questions == [] and "try" not in query_of(page), f"{tap.questions}・{page.url}")
        if name == "phone":
            check(f"[{name}] ?try={label}：携帯ではチャットを開かない", not chat_input_visible(page))
    page.unroute("**/api/chat")


def try_from_about(page: Page, name: str, guide: dict) -> None:
    tap = ChatTap(page)
    example = guide["jobs"][3]["examples"][1]
    page.goto(f"{BASE}/about", wait_until="networkidle")
    page.locator(f'a[href="/?try={example["id"]}"]').click()
    cleaned = wait_until(page, "() => location.pathname === '/' && !new URLSearchParams(location.search).has('try')")
    appears(page, example["questionJa"])
    tap.wait_for(1)
    page.wait_for_timeout(1_000)
    check(f"[{name}] 説明用ページの「試す」（{example['id']}）→ 地図アプリでその質問を 1 回送る",
          tap.questions == [example["questionJa"]], f"{tap.questions}")
    check(f"[{name}] 説明用ページの「試す」：地図アプリに移り、URL から try が消える", cleaned, page.url)
    page.unroute("**/api/chat")


# --- 7 About（ⓘ） ---------------------------------------------------------------------------------------


def about_dialog(page: Page, name: str, guide: dict, about_source_count: int) -> None:
    page.goto(f"{BASE}/", wait_until="networkidle")
    page.get_by_role("button", name="このアプリ・データ出典について").first.click()
    dialog = page.get_by_role("dialog")
    dialog.wait_for(timeout=WAIT_MS)
    text = dialog.inner_text()
    names = "・".join(job["nameJa"] for job in guide["jobs"])
    check(f"[{name}] About の冒頭：ひとこと（太字の使い道＋中身）",
          dialog.locator("span.font-semibold", has_text=guide["tagline"]["useJa"]).count() == 1 and guide["tagline"]["whatJa"] in text)
    check(f"[{name}] About の冒頭：できること 4 つの名前（1 行）", f"できること：{names}" in text)
    check(f"[{name}] About の冒頭：/about への入口", dialog.locator('a[href="/about"]').count() == 1)
    check(f"[{name}] About：前の説明の文は無い", "実験的な Web アプリ" not in text)
    count = dialog.locator("li.rounded-xl").count()
    check(f"[{name}] About：出典の一覧は残り、説明用ページと同じ件数", count == about_source_count and count > 0, f"{count} 対 {about_source_count}")
    page.screenshot(path=f"{OUT}/about-dialog-{name}.png")


def run(browser, name: str, viewport: dict, guide: dict) -> None:
    print(f"■ {name}（{viewport['width']}×{viewport['height']}）")
    context = browser.new_context(viewport=viewport)
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    count = about_page(page, name, viewport, guide)
    try_known(page, name, guide)
    try_unknown(page, name)
    try_from_about(page, name, guide)
    about_dialog(page, name, guide, count)
    check(f"[{name}] 画面のエラーなし", not errors, "; ".join(errors)[:200])
    context.close()


with sync_playwright() as playwright:
    browser = playwright.chromium.launch()
    guide_response = browser.new_context().request.get(f"{BASE}/api/guide")
    check("/api/guide が 200", guide_response.status == 200, f"{guide_response.status}")
    GUIDE = guide_response.json()
    for viewport_name, size in VIEWPORTS.items():
        run(browser, viewport_name, size, GUIDE)
    browser.close()

print()
print(f"==== {'ALL PASS' if not failures else str(len(failures)) + ' FAILED'} ====")
for failure in failures:
    print(" - " + failure)
sys.exit(1 if failures else 0)

#!/usr/bin/env python3
"""アプリの案内の答えと、答えのあとの候補（チップ）を実ブラウザで確かめる
（2026-12・`docs/261128_fix_PLAN_app_description.md` §6.4・§8 の PR-3）。

使い方:
    pnpm build && pnpm start -p 3399     # 別プロセスで
    pip install playwright && playwright install chromium
    python3 tests/ui.guide-answer.smoke.py [出力ディレクトリ] [BASE]

`/api/chat` はページの fetch を差し替え、本番と同じ形の UI メッセージストリームを 2 段で返す（Gemini を使わない）。
1 段目は案内の道具の結果と候補（`data-suggestions`）まで、少し待って 2 段目に本文と最後の図。本番のサーバも、道具の結果が
出た時点で候補を送り、本文はそのあとに届く（`/api/chat` の `writeMap`）。

## 見ること（1440・1024・390・360・320）

1. 「このアプリで何ができますか？」の答えを待つ間に、チップが できること 4 つの代表の質問（できることの順）に替わり、押せない
2. 答えが終わると、同じ 4 つが押せる。会話のあとのいつもの候補（「いま警報は出ていますか？」）は出ない
3. **答えの終わりでスレッドの枠の高さが変わらない**（候補は本文の前に届く。以前、待つ間にチップを消していたとき、枠が
   伸び縮みして回答の末尾が隠れた・`docs/261001_fix_user_feedback_ui.md` §3.2）。スレッドは追従先（`followScroll.ts`）にいる
4. 候補を押すと、その質問を 1 回だけ送る
5. 次の答え（候補なし）のあとは、いつもの候補に戻る（前の答えの候補を残さない）
6. 画面のエラーなし

## 答えのあとに選択が変わったとき（1440・1024・2026-12-19・`docs/261219_user_feedback_chat_station_bug.md` §7）

候補は、質問を送ったときの選択でサーバが作る（駅を選んでいれば「この駅…」、何も選んでいなければ駅名の入った例）。差し替えの答えも、
その回のサーバと同じ候補を返す。

7. 駅を選んだまま聞く → 「この駅…」の 4 つ。「地図をリセット」で駅を外すと、その 4 つは消え、会話のあとのいつもの候補に戻る
   （選んでいない駅について「この駅…」を聞かせない）。検索で駅を選び直すと、また出る（「この駅」は、いま選んでいる駅）
8. 何も選ばずに聞く → 例の 4 つ（亀有など）。検索で駅を選ぶと、例は消え、その駅を掘り下げる候補に替わる
   （選んでいる駅と別の駅の例を押させない）
9. 画面のエラーなし
"""

import json
import sys
import time

from playwright.sync_api import Browser, Page, sync_playwright
from playwright.sync_api import TimeoutError as PlaywrightTimeoutError

OUT = sys.argv[1] if len(sys.argv) > 1 else "."
BASE = sys.argv[2] if len(sys.argv) > 2 else "http://localhost:3399"

VIEWPORTS = {
    "wide": {"width": 1440, "height": 900},
    "mid": {"width": 1024, "height": 800},
    "phone": {"width": 390, "height": 844},
    "phone360": {"width": 360, "height": 780},
    "phone320": {"width": 320, "height": 640},
}
STREAM_HEADERS = {"content-type": "text/event-stream", "x-vercel-ai-ui-message-stream": "v1", "cache-control": "no-cache"}
QUESTION = "このアプリで何ができますか？"
GENERAL_CHIP = "いま警報は出ていますか？"
STATION_CHIP = "この駅の人口推移は？"
SEARCH_PLACEHOLDER = "駅名・住所で検索…"
AOYAMA = "青山一丁目"
STAGE_DELAY_MS = 2_500
WAIT_MS = 30_000
MARGIN_PX = 12
TOLERANCE_PX = 2
SETTLE_TIMEOUT_S = 6.0

failures: list[str] = []


def check(label: str, condition: bool, detail: str = "") -> None:
    print(f"  {'OK  ' if condition else 'FAIL'} {label}" + (f" — {detail}" if detail else ""))
    if not condition:
        failures.append(f"{label}{' — ' + detail if detail else ''}")


# --- 答えの差し替え（tests/ui.chat-scroll.smoke.py と同じ作り） ------------------------------------------------


def sse(chunks: list[dict]) -> str:
    return "".join(f"data: {json.dumps(chunk, ensure_ascii=False)}\n\n" for chunk in chunks)


def map_part(text: str | None) -> dict:
    messages = [] if text is None else [{"role": "assistant", "text": text}]
    return {"type": "data-map", "id": "map", "data": {"messages": messages, "mapActions": [], "panels": []}}


def guide_answer(guide: dict, suggestions: list[str]) -> dict:
    """案内の答え：1 段目＝道具の結果と候補、2 段目＝本文と最後の図（本番の順）。"""
    names = "、".join(job["nameJa"] for job in guide["jobs"])
    text = (f"{guide['tagline']['whatJa'].removesuffix('。')}（物件・家賃やお店の情報はありません）。"
            f"{names}、ができます。気になる駅名を入れるか、下の例から選んでください。")
    figure = [{"type": "data-promotions", "id": "promotions", "data": []},
              {"type": "data-suggestions", "id": "suggestions", "data": suggestions}]
    first = [
        {"type": "start", "messageId": "guide"},
        {"type": "start-step"},
        {"type": "tool-input-available", "toolCallId": "c1", "toolName": "getAppGuide", "input": {}},
        {"type": "tool-output-available", "toolCallId": "c1", "output": {"answerJa": text}},
        *figure,
        map_part(None),
        {"type": "finish-step"},
        {"type": "start-step"},
        {"type": "text-start", "id": "t1"},
    ]
    second = [
        {"type": "text-delta", "id": "t1", "delta": text},
        {"type": "text-end", "id": "t1"},
        {"type": "finish-step"},
        *figure,
        map_part(text),
        {"type": "finish"},
    ]
    return {"first": sse(first), "delayMs": STAGE_DELAY_MS, "second": sse(second) + "data: [DONE]\n\n", "text": text}


def plain_answer(text: str) -> dict:
    """候補の無い答え（ほかの道具の回と同じく data-suggestions を送らない）。"""
    first = [{"type": "start", "messageId": "plain"}, {"type": "start-step"}, {"type": "text-start", "id": "t1"}]
    second = [
        {"type": "text-delta", "id": "t1", "delta": text},
        {"type": "text-end", "id": "t1"},
        {"type": "finish-step"},
        {"type": "data-promotions", "id": "promotions", "data": []},
        map_part(text),
        {"type": "finish"},
    ]
    return {"first": sse(first), "delayMs": STAGE_DELAY_MS, "second": sse(second) + "data: [DONE]\n\n", "text": text}


def chat_script(plans: list[dict]) -> str:
    """呼ばれた順に plans を返す fetch。送られた質問を window.__questions に残す。/api/chat 以外は素通し。"""
    return f"""
    (() => {{
      const original = window.fetch.bind(window);
      const plans = {json.dumps(plans, ensure_ascii=False)};
      window.__questions = [];
      window.fetch = async (input, init) => {{
        const url = typeof input === 'string' ? input : input.url;
        if (!url.includes('/api/chat')) return original(input, init);
        const body = JSON.parse(init?.body ?? '{{}}');
        const users = (body.messages ?? []).filter((message) => message.role === 'user');
        const parts = users.length > 0 ? users[users.length - 1].parts ?? [] : [];
        window.__questions.push(parts.filter((part) => part.type === 'text').map((part) => part.text).join(''));
        const plan = plans[Math.min(window.__questions.length - 1, plans.length - 1)];
        const encoder = new TextEncoder();
        const stream = new ReadableStream({{
          async start(controller) {{
            controller.enqueue(encoder.encode(plan.first));
            await new Promise((resolve) => setTimeout(resolve, plan.delayMs));
            controller.enqueue(encoder.encode(plan.second));
            controller.close();
          }},
        }});
        return new Response(stream, {{ status: 200, headers: {json.dumps(STREAM_HEADERS)} }});
      }};
    }})();
    """


# --- 読む ---------------------------------------------------------------------------------------------------

BOX_JS = """() => {
  const form = document.querySelector('textarea[aria-label="チャット入力"]')?.closest('form');
  return form?.parentElement?.parentElement?.querySelector('div.overflow-y-auto') ?? null;
}"""

# 追従先（`followScroll.ts` と同じ式・tests/ui.chat-scroll.smoke.py と同じ）と枠の高さ。
MEASURE_JS = f"""() => {{
  const box = ({BOX_JS})();
  if (!box) return null;
  const questions = box.querySelectorAll('[data-chat-question]');
  const question = questions[questions.length - 1];
  const bottom = Math.max(0, box.scrollHeight - 1 - box.clientHeight);
  const questionTop = question
    ? question.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop
    : null;
  const target = questionTop === null ? bottom : Math.max(0, Math.min(bottom, questionTop - {MARGIN_PX}));
  return {{ scrollTop: Math.round(box.scrollTop), target: Math.round(target), clientHeight: box.clientHeight }};
}}"""


def measure(page: Page) -> dict | None:
    return page.evaluate(MEASURE_JS)


def at_target(state: dict | None) -> bool:
    return state is not None and abs(state["scrollTop"] - state["target"]) <= TOLERANCE_PX


def settle(page: Page) -> dict | None:
    """なめらかな送りが止まるまで待つ（同じ値が 2 回続き、追従先にいれば止まったとみなす）。"""
    deadline = time.monotonic() + SETTLE_TIMEOUT_S
    previous = measure(page)
    while time.monotonic() < deadline:
        page.wait_for_timeout(150)
        current = measure(page)
        if current == previous and at_target(current):
            return current
        previous = current
    return previous


def chat(page: Page):
    """チャットの入れ物。広い画面は横の aside、携帯は下からのシート（名前つきのダイアログ）。"""
    aside = page.locator('aside[aria-label="AI チャット"]')
    return aside if aside.count() > 0 else page.get_by_role("dialog", name="AI チャット")


def chip(page: Page, text: str):
    return chat(page).get_by_role("button", name=text, exact=True)


def chips_shown(page: Page, texts: list[str]) -> list[str]:
    return [text for text in texts if chip(page, text).count() == 1 and chip(page, text).first.is_visible()]


def send(page: Page, question: str) -> None:
    textarea = page.locator('textarea[aria-label="チャット入力"]')
    if not textarea.is_visible():
        page.get_by_role("button", name="AI チャットを開閉（⌘K）").click()
    textarea.wait_for(state="visible", timeout=WAIT_MS)
    textarea.fill(question)
    page.locator('button[aria-label="送信"]').click()


def shows(locator, state: str = "visible") -> bool:
    """出るまで待つ。時間切れは False（落ちる検査として数え、止まらずに次の幅へ進む・ui.about-page と同じ作法）。"""
    try:
        locator.first.wait_for(state=state, timeout=WAIT_MS)
        return True
    except PlaywrightTimeoutError:
        return False


def answered(page: Page, text: str) -> bool:
    """本文の末尾が届き、送信のボタンが戻る（待つ間は停止のボタン）まで待つ。"""
    return shows(chat(page).get_by_text(text[-12:]), "attached") and shows(page.locator('button[aria-label="送信"]'), "attached")


def questions_sent(page: Page) -> list[str]:
    return page.evaluate("() => window.__questions ?? []")


def search_and_select(page: Page, name: str) -> None:
    """地図の検索欄で駅を選ぶ（`tests/ui.detail-tab.smoke.py` と同じ手順）。"""
    box = page.get_by_placeholder(SEARCH_PLACEHOLDER)
    box.click()
    box.fill(name)
    page.locator("[cmdk-item]").first.wait_for(state="visible", timeout=WAIT_MS)
    page.locator("[cmdk-item]").first.click()
    page.wait_for_function(f"() => new URL(location.href).searchParams.get('grp')?.startsWith({json.dumps(name)})", timeout=WAIT_MS)
    page.wait_for_timeout(800)


# --- 場面 ---------------------------------------------------------------------------------------------------


def ask_guide(page: Page, name: str, suggestions: list[str], answer: dict) -> bool:
    """1〜3：答えを待つ間に候補へ替わって押せず、終わると押せる。枠の高さが変わらず、答えが見えている。"""
    send(page, QUESTION)
    arrived = shows(chip(page, suggestions[0]))
    waiting = measure(page)
    shown = chips_shown(page, suggestions)
    check(f"[{name}] 待つ間に、チップが できること 4 つの代表の質問（できることの順）に替わる", arrived and shown == suggestions, f"{shown}")
    check(f"[{name}] 待つ間は押せない", arrived and all(chip(page, text).first.is_disabled() for text in shown))
    page.screenshot(path=f"{OUT}/guide-{name}-waiting.png")
    finished = answered(page, answer["text"])
    check(f"[{name}] 答えが届く", finished)
    if not (arrived and finished):
        return False
    done = settle(page)
    shown = chips_shown(page, suggestions)
    check(f"[{name}] 答えのあと、同じ 4 つが押せる", shown == suggestions and all(chip(page, text).first.is_enabled() for text in shown),
          f"{shown}")
    check(f"[{name}] いつもの候補（「{GENERAL_CHIP}」）は出ない", chip(page, GENERAL_CHIP).count() == 0)
    check(f"[{name}] 答えの終わりでスレッドの枠の高さが変わらない",
          waiting is not None and done is not None and waiting["clientHeight"] == done["clientHeight"],
          f"{waiting and waiting['clientHeight']} → {done and done['clientHeight']}px")
    check(f"[{name}] スレッドは追従先にいる（答えが見えている）", at_target(done), f"{done}")
    page.screenshot(path=f"{OUT}/guide-{name}-answered.png")
    return True


def pick_and_next(page: Page, name: str, suggestions: list[str], answer: dict) -> None:
    """4・5：候補を押すと 1 回だけ送り、次の答え（候補なし）のあとは、いつもの候補に戻る。"""
    picked = suggestions[2]
    chip(page, picked).first.click()
    finished = answered(page, answer["text"])
    settle(page)
    sent = questions_sent(page)
    check(f"[{name}] 候補を押すと、その質問を 1 回だけ送る", finished and sent == [QUESTION, picked], f"{sent}")
    leftover = chips_shown(page, suggestions)
    check(f"[{name}] 次の答えのあとは、いつもの候補に戻る（前の答えの候補を残さない）",
          finished and chip(page, GENERAL_CHIP).count() == 1 and leftover == [], f"{leftover}")
    page.screenshot(path=f"{OUT}/guide-{name}-next.png")


def scenario(browser: Browser, name: str, viewport: dict, guide: dict) -> None:
    print(f"■ {name}（{viewport['width']}×{viewport['height']}）")
    phone = viewport["width"] < 640
    suggestions = [job["examples"][0]["questionJa"] for job in guide["jobs"]]
    first = guide_answer(guide, suggestions)
    second = plain_answer("亀有駅の水害リスクを表示しました。")
    context = browser.new_context(viewport=viewport, is_mobile=phone, has_touch=phone)
    context.add_init_script(chat_script([first, second]))
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(f"{BASE}/", wait_until="domcontentloaded")
    page.get_by_role("button", name="AI チャットを開閉（⌘K）").wait_for(timeout=WAIT_MS)
    page.wait_for_timeout(1_500)
    if ask_guide(page, name, suggestions, first):
        pick_and_next(page, name, suggestions, second)
    check(f"[{name}] 画面のエラーなし", not errors, "; ".join(errors)[:200])
    context.close()


def open_with(browser: Browser, viewport: dict, plans: list[dict], path: str) -> tuple:
    context = browser.new_context(viewport=viewport)
    context.add_init_script(chat_script(plans))
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(f"{BASE}{path}", wait_until="domcontentloaded")
    page.get_by_role("button", name="AI チャットを開閉（⌘K）").wait_for(timeout=WAIT_MS)
    page.wait_for_timeout(1_500)
    return context, page, errors


def asked_with_station(browser: Browser, name: str, viewport: dict, guide: dict) -> None:
    """7：駅を選んだまま聞いた候補は、駅を外すと消え、選び直すとまた出る。"""
    suggestions = [job["selectedQuestionsJa"]["station"] for job in guide["jobs"]]
    answer = guide_answer(guide, suggestions)
    context, page, errors = open_with(browser, viewport, [answer], f"/?grp={AOYAMA}%230")
    send(page, QUESTION)
    finished = answered(page, answer["text"])
    shown = chips_shown(page, suggestions)
    check(f"[{name}] 駅を選んだまま聞く → 「この駅…」の 4 つ", finished and shown == suggestions, f"{shown}")
    page.get_by_role("button", name="地図をリセット").click()
    page.wait_for_function("() => new URL(location.href).searchParams.get('grp') === null", timeout=WAIT_MS)
    page.wait_for_timeout(500)
    leftover = chips_shown(page, suggestions)
    check(f"[{name}] 駅を外すと「この駅…」は消え、いつもの候補（「{GENERAL_CHIP}」）に戻る",
          leftover == [] and chip(page, GENERAL_CHIP).count() == 1, f"{leftover}")
    page.screenshot(path=f"{OUT}/guide-{name}-station-cleared.png")
    search_and_select(page, AOYAMA)
    back = chips_shown(page, suggestions)
    check(f"[{name}] 検索で駅を選び直すと、「この駅…」の 4 つがまた出る", back == suggestions, f"{back}")
    check(f"[{name}] 駅を選んだまま聞く：画面のエラーなし", not errors, "; ".join(errors)[:200])
    context.close()


def asked_without_selection(browser: Browser, name: str, viewport: dict, guide: dict) -> None:
    """8：何も選ばずに聞いた例は、駅を選ぶと消え、その駅を掘り下げる候補に替わる。"""
    suggestions = [job["examples"][0]["questionJa"] for job in guide["jobs"]]
    answer = guide_answer(guide, suggestions)
    context, page, errors = open_with(browser, viewport, [answer], "/")
    send(page, QUESTION)
    finished = answered(page, answer["text"])
    shown = chips_shown(page, suggestions)
    check(f"[{name}] 何も選ばずに聞く → 例の 4 つ", finished and shown == suggestions, f"{shown}")
    search_and_select(page, AOYAMA)
    leftover = chips_shown(page, suggestions)
    check(f"[{name}] 駅を選ぶと例（亀有など）は消え、その駅を掘り下げる候補（「{STATION_CHIP}」）に替わる",
          leftover == [] and chip(page, STATION_CHIP).count() == 1, f"{leftover}")
    page.screenshot(path=f"{OUT}/guide-{name}-station-picked.png")
    check(f"[{name}] 何も選ばずに聞く：画面のエラーなし", not errors, "; ".join(errors)[:200])
    context.close()


def main() -> None:
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        response = browser.new_context().request.get(f"{BASE}/api/guide")
        check("/api/guide が 200", response.status == 200, f"{response.status}")
        guide = response.json()
        for name, viewport in VIEWPORTS.items():
            scenario(browser, name, viewport, guide)
        for name in ("wide", "mid"):
            print(f"■ {name}（{VIEWPORTS[name]['width']}×{VIEWPORTS[name]['height']}）答えのあとに選択が変わる")
            asked_with_station(browser, name, VIEWPORTS[name], guide)
            asked_without_selection(browser, name, VIEWPORTS[name], guide)
        browser.close()

    print()
    print(f"==== {'ALL PASS' if not failures else str(len(failures)) + ' FAILED'} ====")
    for failure in failures:
        print(" - " + failure)
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()

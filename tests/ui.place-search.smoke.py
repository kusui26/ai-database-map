#!/usr/bin/env python3
"""駅名・住所で探す（検索欄）を実ブラウザで確かめる（2026-12-09・`docs/261208_PLAN_point_area.md` §9・§12・PR-5）。

使い方:
    pnpm build && pnpm start -p 3399     # 別プロセスで
    pip install playwright && playwright install chromium
    python3 tests/ui.place-search.smoke.py [出力ディレクトリ] [BASE]
    PLACE_SMOKE_ONLY=wide,phone python3 tests/ui.place-search.smoke.py …   # 幅を絞る

検索（`POST /api/places/search`）・町丁目（`GET /api/towns/[code]`）・地点のカードは本物のサーバを通す（DB は本番）。
`/api/chat` だけは差し替え、送られた本文（地図の文脈）を記録して短い答えを返す（Gemini を使わない）。

## 見ること（PC は 1440・1024、携帯は 390・360・320）

1. **打った言葉はどこの URL にも出ない**：ページの URL・ブラウザが出したすべての要求の URL（自前の API・地図のタイル・外の
   サービス）に、言葉もその符号化も無い。検索は `POST /api/places/search` の本文だけ。外の地図サービス（国土地理院など）への
   要求の本文にも出ない
2. 候補：見出し「駅」「住所（町丁目）」。「日吉本町3-1-1」→ 町丁目に「日吉本町三丁目」（都道府県と市区町村つき）
3. 町丁目を選ぶ：URL に `?pt=139.6375,35.54986`（代表点を小数 5 桁）と `?town=141090030003`。カードの見出しは
   「日吉本町三丁目の代表点」、その下に「横浜市港北区・番地の位置ではありません」。チャットの対象も同じ呼び名で、送った本文に
   `selectedTown`（URL と同じコード）
4. 再読み込み（共有リンク）でも見出しは町丁目の名前（`GET /api/towns/[code]`）。地図で別の所を選ぶと町丁目は外れ（`?town` が
   消える）、見出しは「選んだ地点」。「戻る」で町丁目に戻る
5. 駅を選ぶ（検索欄の「駅」）：`?grp` になり、地点と町丁目は外れる。「霞が関」と打っても霞ヶ関の 2 駅が出て、選べる。書き方だけが
   違う別の駅（自由ヶ丘と自由が丘）は、打ったとおりの駅が先頭で、Enter でその駅が開く
   （2026-12-25・`docs/261001_fix_user_feedback_ui.md` §6.9.2。DB に migration 20261225090000 を当てる前は出ない）。
   人がふつうに書く形（「東京駅」「虎の門」「新宿３丁目」「四谷駅」「お茶の水」「上本町」）でも目当ての駅が先頭に出て、「津」と
   打って Enter で津が開く。**2 回に分けて打っても**（「船」の一覧が出てから「橋」）、強調しているのは先頭の行で、Enter でそれが開く。
   **答えを待たずに Enter を押しても**、前の一覧の行ではなく、打った言葉の答えの先頭が開く
   （同 §6.9.3。migration 20261225122000 を当てる前は出ない）。
   会社名つき（「JR東京」「阪急梅田」「尼崎（阪神）」）・旧字の違い（「独協大学前」）・かな（「しんじゅく」）でも出る。かなは、**漢字に
   変換している途中**から候補が出て（「しんj」「しんじゅくえk」のような打ちかけでも消えない）、変換の確定の Enter では開かず、取り消しの
   Escape でも一覧は閉じない。確定したあとの Enter で先頭の駅が開く（同 §6.9.4。migration 20261225200200 と、駅の読みを入れる前は出ない）
6. **ページを開き直さずに、続けて次の言葉を探せる**：Enter で駅を開いたあと（漢字に変換しながらでも）と、Escape で一覧を閉じたあとも、
   打てば候補が出て、Enter で開く。Escape と、欄を離れたときに一覧は閉じ、欄を押すか、押さずに戻ると、また出る（同 §6.9.5）
7. 見つからない言葉は「該当する駅・町丁目がありません」、探せなかった（サーバの誤り）は「検索できませんでした」
8. 候補の一覧は画面の幅に収まる（横にはみ出さない）。画面のエラーなし
"""

import json
import os
import sys
import time
from urllib.parse import parse_qs, quote, urlparse

from playwright.sync_api import Browser, Page, Request, sync_playwright

OUT = sys.argv[1] if len(sys.argv) > 1 else "."
BASE = sys.argv[2] if len(sys.argv) > 2 else "http://localhost:3399"

DESKTOP = {"wide": {"width": 1440, "height": 900}, "mid": {"width": 1024, "height": 800}}
PHONE = {
    "phone": {"width": 390, "height": 844},
    "phone360": {"width": 360, "height": 780},
    "phone320": {"width": 320, "height": 640},
}
CARD = "aside[aria-label='選んだ地点']"
PLACEHOLDER = "駅名・住所で検索…"
WAIT_MS = 30_000
STREAM_HEADERS = {"content-type": "text/event-stream", "x-vercel-ai-ui-message-stream": "v1", "cache-control": "no-cache"}

#: 打つ住所（購入予定の場所の例）と、URL に出てはいけない形（打った形・そろえた形・鍵・符号化）。
ADDRESS = "日吉本町3-1-1"
SECRET_FORMS = ["日吉本町", "日吉本町3-1-1", "3-1-1", "日吉本町三丁目"]
TOWN_CODE = "141090030003"
TOWN_POINT = "139.6375,35.54986"
TOWN_TITLE = "日吉本町三丁目の代表点"
TOWN_SUBLINE = "横浜市港北区・番地の位置ではありません"

ONLY = [name for name in os.environ.get("PLACE_SMOKE_ONLY", "").split(",") if name]

failures: list[str] = []


def check(label: str, condition: bool, detail: str = "") -> None:
    print(f"  {'OK  ' if condition else 'FAIL'} {label}" + (f" — {detail}" if detail else ""))
    if not condition:
        failures.append(f"{label}{' — ' + detail if detail else ''}")


def params(page: Page) -> dict[str, str]:
    """いまの URL の値（同期版の Playwright は、待っている間の pushState を `page.url` に反映しないので、ページから読む）。"""
    href = page.evaluate("() => location.href")
    return {key: values[0] for key, values in parse_qs(urlparse(href).query).items()}


def href(page: Page) -> str:
    return page.evaluate("() => location.href")


def wait_until(page: Page, predicate, timeout_s: float = 10.0) -> bool:
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        if predicate():
            return True
        page.wait_for_timeout(100)
    return predicate()


def wait_map(page: Page) -> None:
    page.locator("canvas.maplibregl-canvas").wait_for(state="visible", timeout=WAIT_MS)
    page.locator(".maplibregl-ctrl-zoom-in").wait_for(state="visible", timeout=WAIT_MS)
    time.sleep(2.0)


def encoded_forms(words: list[str]) -> list[str]:
    """URL に出うる形（そのまま・パーセント符号化・＋の符号化）。"""
    return sorted({form for word in words for form in (word, quote(word), quote(word, safe="").replace("%20", "+"))})


def mock_chat(page: Page, bodies: list[dict]) -> None:
    """`/api/chat` を差し替える（送られた本文を記録し、短い答えを返す）。"""

    def handle(route):
        if route.request.method == "POST":
            bodies.append(json.loads(route.request.post_data or "{}"))
        chunks = [
            {"type": "start"},
            {"type": "start-step"},
            {"type": "text-start", "id": "t"},
            {"type": "text-delta", "id": "t", "delta": "答えました。"},
            {"type": "text-end", "id": "t"},
            {"type": "finish-step"},
            {"type": "finish"},
        ]
        body = "".join(f"data: {json.dumps(chunk, ensure_ascii=False)}\n\n" for chunk in chunks) + "data: [DONE]\n\n"
        route.fulfill(status=200, headers=STREAM_HEADERS, body=body)

    page.route("**/api/chat", handle)


def search_box(page: Page):
    return page.get_by_placeholder(PLACEHOLDER)


def type_query(page: Page, text: str) -> None:
    box = search_box(page)
    box.click()
    box.fill("")
    box.type(text, delay=40)


def options_text(page: Page) -> list[str]:
    return page.evaluate("() => [...document.querySelectorAll('[cmdk-item]')].map((item) => item.textContent ?? '')")


def card_title(page: Page) -> str:
    heading = page.locator(f"{CARD} h2").first
    return heading.inner_text() if heading.count() > 0 else ""


def list_box(page: Page) -> dict | None:
    lst = page.locator("[cmdk-list]")
    return lst.bounding_box() if lst.count() > 0 and lst.is_visible() else None


# --- 確かめる ----------------------------------------------------------------------------------------------


def check_search_and_select(page: Page, name: str, requests: list[Request], bodies: list[dict]) -> None:
    type_query(page, ADDRESS)
    found = wait_until(page, lambda: any("日吉本町三丁目" in text for text in options_text(page)), 15)
    check(f"[{name}] 「{ADDRESS}」で町丁目「日吉本町三丁目」が出る", found, json.dumps(options_text(page)[:6], ensure_ascii=False))
    group = page.locator("[cmdk-group-heading]").all_inner_texts()
    check(f"[{name}] 見出し「住所（町丁目）」", "住所（町丁目）" in group, str(group))
    town_texts = [text for text in options_text(page) if text.startswith("日吉本町三丁目")]
    check(f"[{name}] 町丁目の行に都道府県と市区町村", any("神奈川県横浜市港北区" in text for text in town_texts), str(town_texts))
    box, viewport = list_box(page), page.viewport_size or {"width": 0, "height": 0}
    check(f"[{name}] 候補の一覧は画面の幅に収まる", box is not None and box["x"] >= 0 and box["x"] + box["width"] <= viewport["width"] + 1, str(box))
    overflow = page.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth")
    check(f"[{name}] ページが横にはみ出さない", overflow <= 0, f"{overflow}px")
    page.screenshot(path=f"{OUT}/place-search-{name}-list.png")

    searches = [req for req in requests if urlparse(req.url).path == "/api/places/search"]
    check(f"[{name}] 検索は POST /api/places/search だけ", len(searches) > 0 and all(req.method == "POST" for req in searches), f"{len(searches)} 回")
    check(f"[{name}] 検索の本文に言葉（URL ではなく）", any(ADDRESS in (req.post_data or "") for req in searches))
    check(f"[{name}] 駅名の GET 検索（/api/stations?q=）は使わない", not any("/api/stations" in req.url and "q=" in req.url for req in requests))

    page.locator("[cmdk-item]").filter(has_text="日吉本町三丁目").first.click()
    selected = wait_until(page, lambda: params(page).get("town") == TOWN_CODE, 10)
    check(f"[{name}] 選ぶと ?town={TOWN_CODE}", selected, href(page))
    check(f"[{name}] 地点は代表点（?pt={TOWN_POINT}）", params(page).get("pt") == TOWN_POINT, href(page))
    check(f"[{name}] 駅（?grp）は選ばない", "grp" not in params(page))
    page.locator(CARD).wait_for(state="visible", timeout=WAIT_MS)
    check(f"[{name}] カードの見出しは「{TOWN_TITLE}」", wait_until(page, lambda: card_title(page) == TOWN_TITLE, 10), card_title(page))
    check(f"[{name}] 見出しの下に「{TOWN_SUBLINE}」", page.locator(CARD).get_by_text(TOWN_SUBLINE).count() == 1)
    check(f"[{name}] 検索欄は空に戻る", search_box(page).input_value() == "")
    page.screenshot(path=f"{OUT}/place-search-{name}-card.png")


def check_chat_subject(page: Page, name: str, phone: bool, bodies: list[dict]) -> None:
    if phone:
        page.get_by_role("button", name="AI チャットを開閉（⌘K）").click()
        wait_until(page, lambda: page.locator(CARD).count() == 0, 5)
    subject = page.get_by_text(f"現在の対象：{TOWN_TITLE}")
    try:
        subject.first.wait_for(state="visible", timeout=WAIT_MS)
        shown = True
    except Exception:  # noqa: BLE001 — 出なければ失敗として記録する
        shown = False
    check(f"[{name}] チャットの対象は「{TOWN_TITLE}」", shown)
    # 「この場所の周りの人口は？」を聞く。会話の前は、できることのボタンが聞く（チップはボタンと重ねない・2026-12-19・
    # `docs/261219_user_feedback_chat_station_bug.md` §6）。
    ask = page.locator('button[title="「この場所の周りの人口は？」と聞く"]')
    if ask.count() > 0:
        ask.first.click()
        wait_until(page, lambda: len(bodies) > 0, 10)
    body = bodies[-1] if bodies else {}
    check(f"[{name}] 送った本文に selectedTown（URL と同じコード）と代表点", body.get("selectedTown") == TOWN_CODE and body.get("selectedPoint") == [139.6375, 35.54986], json.dumps({k: body.get(k) for k in ("selectedTown", "selectedPoint")}))
    if phone:
        page.get_by_text("答えました。").first.wait_for(state="visible", timeout=WAIT_MS)
        page.get_by_role("button", name="チャットを閉じる").click()
        back = wait_until(page, lambda: page.locator(CARD).count() > 0, 5)
        check(f"[{name}] 携帯：チャットを閉じるとカードが戻る", back)


def check_reload_and_history(page: Page, name: str, phone: bool) -> None:
    page.reload(wait_until="networkidle")
    wait_map(page)
    page.locator(CARD).wait_for(state="visible", timeout=WAIT_MS)
    check(f"[{name}] 再読み込みでも見出しは「{TOWN_TITLE}」", wait_until(page, lambda: card_title(page) == TOWN_TITLE, 15), card_title(page))
    viewport = page.viewport_size or {"width": 0, "height": 0}
    # 地図の別の所を選ぶ（PC はチャット〔左 432px〕とカードの間を右クリック、携帯はカードの上を CDP で長押し）。
    card = page.locator(CARD).bounding_box()
    card_left = card["x"] if card is not None else viewport["width"]
    card_top = card["y"] if card is not None else viewport["height"]
    x, y = ((432 + card_left) / 2, viewport["height"] * 0.4) if not phone else (viewport["width"] * 0.3, card_top * 0.45)
    if phone:
        cdp = page.context.new_cdp_session(page)
        cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": x, "y": y}]})
        time.sleep(0.8)
        cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
    else:
        page.mouse.click(x, y, button="right")
    moved = wait_until(page, lambda: params(page).get("pt") not in (None, TOWN_POINT), 8)
    check(f"[{name}] 地図で別の所を選ぶと、町丁目は外れる（?town が消える）", moved and "town" not in params(page), href(page))
    check(f"[{name}] 見出しは「選んだ地点」", wait_until(page, lambda: card_title(page) == "選んだ地点", 8), card_title(page))
    page.go_back()
    back = wait_until(page, lambda: params(page).get("town") == TOWN_CODE and params(page).get("pt") == TOWN_POINT, 8)
    check(f"[{name}] 「戻る」で町丁目に戻る", back, href(page))
    check(f"[{name}] 戻ると見出しも「{TOWN_TITLE}」", wait_until(page, lambda: card_title(page) == TOWN_TITLE, 8), card_title(page))


def check_station(page: Page, name: str) -> None:
    # 住所の言葉（日吉本町）と重ならない駅で確かめる（駅の grp は URL に載ってよい）。
    type_query(page, "綱島")
    found = wait_until(page, lambda: "駅" in page.locator("[cmdk-group-heading]").all_inner_texts(), 15)
    check(f"[{name}] 駅の見出し「駅」", found, str(page.locator("[cmdk-group-heading]").all_inner_texts()))
    page.locator("[cmdk-item][data-value^='station:']").filter(has_text="綱島").first.click()
    chosen = wait_until(page, lambda: params(page).get("grp", "").startswith("綱島"), 10)
    check(f"[{name}] 駅を選ぶと ?grp、地点と町丁目は外れる", chosen and "pt" not in params(page) and "town" not in params(page), href(page))


def typed_stations(page: Page, word: str) -> list[str]:
    """地図を開き直して打ったときの、駅の候補（駅を選んだあとは駅詳細〔携帯はシート〕が検索欄を覆う）。"""
    page.goto(f"{BASE}/", wait_until="networkidle")
    wait_map(page)
    type_query(page, word)
    stations = page.locator("[cmdk-item][data-value^='station:']")
    wait_until(page, lambda: stations.count() > 0, 15)
    return stations.all_inner_texts()


def check_spelling(page: Page, name: str) -> None:
    texts = typed_stations(page, "霞が関")
    check(f"[{name}] 「霞が関」と打つと、霞ヶ関の 2 駅が出る", texts == ["霞ヶ関（東京地下鉄・東京都）", "霞ヶ関（東武鉄道・埼玉県）"], str(texts))
    if texts:
        page.locator("[cmdk-item][data-value^='station:']").first.click()
    chosen = wait_until(page, lambda: params(page).get("grp") == "霞ヶ関#0", 10)
    check(f"[{name}] 選ぶと、その駅になる（?grp=霞ヶ関#0）", chosen, href(page))
    pair = typed_stations(page, "自由ヶ丘")
    check(f"[{name}] 「自由ヶ丘」と打つと、打ったとおりの駅が先頭", pair == ["自由ヶ丘（愛知県）", "自由が丘（東京都）"], str(pair))
    page.keyboard.press("Enter")
    opened = wait_until(page, lambda: params(page).get("grp") == "自由ヶ丘#0", 10)
    check(f"[{name}] Enter で、打ったとおりの駅が開く（?grp=自由ヶ丘#0）", opened, href(page))


#: 打つ言葉 → 先頭に出る駅（人がふつうに書く形・2026-12-25・`docs/261001_fix_user_feedback_ui.md` §6.9.3）。
WRITTEN = {
    "東京駅": "東京（東京都）",
    "虎の門": "虎ノ門（東京都）",
    "新宿３丁目": "新宿三丁目（東京都）",
    "四谷駅": "四ツ谷（東京都）",
    "お茶の水": "御茶ノ水（東京都）",
    "上本町": "大阪上本町（大阪府）",
    # 会社名つき・旧字の違い・かな（同 §6.9.4）
    "JR東京": "東京（東京都）",
    "阪急梅田駅": "大阪梅田（大阪府）",
    "尼崎（阪神）": "尼崎（阪神電気鉄道・兵庫県）",
    "独協大学前": "獨協大学前（埼玉県）",
    "しんじゅく": "新宿（東京都）",
}
#: 打って Enter で開く駅。2 つに分けたものは、前半の一覧が出てから後半を打つ（cmdk に任せると、前の一覧の行を選んだままで、「船橋」は
#: 先頭の船橋ではなく西船橋が開き、「天王寺」は選んでいた行が消えて何も開かない）。
OPENED_BY_ENTER = {
    ("津",): "津#0", ("船", "橋"): "船橋#0", ("天王", "寺"): "天王寺#0", ("東京", "駅"): "東京#0", ("JR小", "岩"): "小岩#0", ("しん", "じゅく"): "新宿#0",
}

#: 前半の一覧が出ているうちに、後半を打って、答えを待たずに Enter（預からないと、前の一覧の先頭——秋田県の天王・長野県の飯田——が開く）。
ENTER_AT_ONCE = (("天王", "寺", "天王寺#0"), ("飯田", "橋", "飯田橋#0"))


def station_texts(page: Page) -> list[str]:
    return page.locator("[cmdk-item][data-value^='station:']").all_inner_texts()


def chosen_rows(page: Page) -> list[int]:
    """強調している行が、上から何番目か（0 から）。"""
    return page.evaluate("() => [...document.querySelectorAll('[cmdk-item]')].flatMap((row, i) => (row.getAttribute('aria-selected') === 'true' ? [i] : []))")


def first_station_after(page: Page, word: str, previous: list[str]) -> list[str]:
    """検索欄を打ち直して、駅の候補が入れ替わるまで待つ（同じ画面のまま続けて打つ）。"""
    type_query(page, word)
    wait_until(page, lambda: station_texts(page) not in ([], previous), 15)
    return station_texts(page)


def check_written_forms(page: Page, name: str) -> None:
    texts = typed_stations(page, "綱島")
    for word, top in WRITTEN.items():
        texts = first_station_after(page, word, texts)
        check(f"[{name}] 「{word}」と打つと、先頭は {top}", texts[:1] == [top], str(texts[:3]))
    for parts, grp in OPENED_BY_ENTER.items():
        word = "".join(parts)
        texts = typed_stations(page, parts[0])
        for part in parts[1:]:
            search_box(page).type(part, delay=40)
            wait_until(page, lambda before=texts: station_texts(page) != before, 15)
        first_chosen = wait_until(page, lambda: chosen_rows(page) == [0], 3)
        check(f"[{name}] 「{'・'.join(parts)}」と打つと、強調しているのは先頭の行だけ", first_chosen, f"強調 {chosen_rows(page)} 行目・{station_texts(page)[:2]}")
        page.keyboard.press("Enter")
        opened = wait_until(page, lambda grp=grp: params(page).get("grp") == grp, 10)
        check(f"[{name}] 「{word}」と打って Enter で、その駅が開く（?grp={grp}）", opened, href(page))
    for head, tail, grp in ENTER_AT_ONCE:
        typed_stations(page, head)
        search_box(page).type(tail)
        page.keyboard.press("Enter")
        opened = wait_until(page, lambda: "grp" in params(page), 10)
        check(f"[{name}] 「{head}」の一覧のうちに「{tail}」と打ってすぐ Enter でも、打った言葉の駅が開く", opened and params(page).get("grp") == grp, href(page))


def press_while_composing(cdp, key: str) -> None:
    """変換の途中に押すキー（ブラウザには、変換中〔isComposing〕・キーコード 229 で届く）。"""
    for kind in ("rawKeyDown", "keyUp"):
        cdp.send("Input.dispatchKeyEvent", {"type": kind, "key": key, "code": key, "windowsVirtualKeyCode": 229})


def check_composing(page: Page, name: str) -> None:
    """かな漢字変換の途中：変換を決める前の字（「しんj」のような打ちかけの字も）で候補が出る。変換のためのキーは、一覧に効かない。"""
    typed_stations(page, "綱島")
    type_query(page, "")
    cdp = page.context.new_cdp_session(page)
    shown = {}
    for text in ("し", "しんj", "しんじゅ", "しんじゅくえk", "しんじゅく"):
        before = station_texts(page)
        cdp.send("Input.imeSetComposition", {"text": text, "selectionStart": len(text), "selectionEnd": len(text)})
        wait_until(page, lambda before=before: station_texts(page) not in ([], before), 5)
        page.wait_for_timeout(600)
        shown[text] = station_texts(page)[:1]
    shinjuku = ["新宿（東京都）"]
    expected = {"し": ["渋谷（東京都）"], "しんj": shinjuku, "しんじゅ": shinjuku, "しんじゅくえk": shinjuku, "しんじゅく": shinjuku}
    check(f"[{name}] 変換の途中から、候補が出る（「えき」の打ちかけでも消えない）", shown == expected, str(shown))
    press_while_composing(cdp, "Escape")
    page.wait_for_timeout(300)
    check(f"[{name}] 変換を取り消す Escape では、一覧は閉じない", station_texts(page)[:1] == ["新宿（東京都）"], str(station_texts(page)[:1]))
    press_while_composing(cdp, "ArrowDown")
    press_while_composing(cdp, "Enter")
    page.wait_for_timeout(600)
    check(f"[{name}] 変換の候補を選ぶ ↓ と、確定の Enter では、行も動かず、駅も開かない", chosen_rows(page) == [0] and "grp" not in params(page), f"{chosen_rows(page)} {href(page)}")
    cdp.send("Input.insertText", {"text": "しんじゅく"})  # 確定
    wait_until(page, lambda: station_texts(page)[:1] == ["新宿（東京都）"], 5)
    page.keyboard.press("Enter")
    opened = wait_until(page, lambda: params(page).get("grp") == "新宿#0", 10)
    check(f"[{name}] 確定したあとの Enter で、先頭の駅が開く（?grp=新宿#0）", opened, href(page))
    cdp.detach()


def box_focused(page: Page) -> bool:
    return search_box(page).evaluate("(box) => document.activeElement === box")


def close_station_sheet(page: Page, phone: bool) -> None:
    """携帯は、駅のシートが検索欄を覆うので、Escape で閉じる（フォーカスは検索欄に残る）。PC の駅詳細は検索欄を覆わない。"""
    if phone:
        page.keyboard.press("Escape")
        wait_until(page, lambda: page.locator("[data-vaul-overlay]").count() == 0, 5)


def top_after_typing(page: Page, text: str, top: str) -> bool:
    """欄を押し直さずに、キーボードだけで打ち足す（フォーカスがいまある所に入る）。先頭が目当ての駅になるまで待つ。"""
    page.keyboard.type(text, delay=40)
    return wait_until(page, lambda: station_texts(page)[:1] == [top], 5)


def check_next_word(page: Page, name: str, phone: bool) -> None:
    """ページを開き直さずに、続けて次の駅を探す。Enter で駅を開いたあとも、フォーカスは検索欄に残っている。"""
    typed_stations(page, "新宿")
    page.keyboard.press("Enter")
    wait_until(page, lambda: params(page).get("grp") == "新宿#0", 10)
    check(f"[{name}] Enter で駅を開くと、検索欄は空になり、一覧も消える", search_box(page).input_value() == "" and list_box(page) is None, f"「{search_box(page).input_value()}」・{station_texts(page)[:2]}")
    close_station_sheet(page, phone)
    check(f"[{name}] Enter で駅を開いたあとも、フォーカスは検索欄に残る", box_focused(page))
    shown = top_after_typing(page, "横浜", "横浜（神奈川県）")
    check(f"[{name}] そのまま続けて「横浜」と打つと、候補が出る", shown, str(station_texts(page)[:2]))
    page.keyboard.press("Enter")
    opened = wait_until(page, lambda: params(page).get("grp") == "横浜#0", 5)
    check(f"[{name}] 続けて打った言葉でも、Enter でその駅が開く（?grp=横浜#0）", opened, href(page))
    close_station_sheet(page, phone)
    cdp = page.context.new_cdp_session(page)
    cdp.send("Input.imeSetComposition", {"text": "うえの", "selectionStart": 3, "selectionEnd": 3})
    shown = wait_until(page, lambda: station_texts(page)[:1] == ["上野（東京都）"], 5)
    check(f"[{name}] 続けて打つ言葉も、漢字に変換する前から候補が出る（「うえの」）", shown, str(station_texts(page)[:2]))
    cdp.send("Input.insertText", {"text": "上野"})  # 確定
    wait_until(page, lambda: station_texts(page)[:1] == ["上野（東京都）"], 5)
    page.keyboard.press("Enter")
    opened = wait_until(page, lambda: params(page).get("grp") == "上野#0", 5)
    check(f"[{name}] 変換して続けて打った言葉でも、Enter でその駅が開く（?grp=上野#0）", opened, href(page))
    cdp.detach()


def check_closed_list(page: Page, name: str) -> None:
    """Escape か、欄を離れると、一覧は閉じる。続けて打つか、欄を押すと、また出る。"""
    yokosuka = ["横須賀（神奈川県）"]
    before = typed_stations(page, "横")[:1]
    page.keyboard.press("Escape")
    closed = wait_until(page, lambda: list_box(page) is None, 3)
    check(f"[{name}] Escape で一覧は閉じ、打った言葉は残る", closed and search_box(page).input_value() == "横", search_box(page).input_value())
    shown = top_after_typing(page, "須賀", yokosuka[0])
    check(f"[{name}] Escape のあと、続けて打つと、打った言葉の候補が出る", shown and before != yokosuka, f"{before} → {station_texts(page)[:2]}")
    page.keyboard.press("Escape")
    wait_until(page, lambda: list_box(page) is None, 3)
    search_box(page).click()
    shown = wait_until(page, lambda: station_texts(page)[:1] == yokosuka, 3)
    check(f"[{name}] Escape のあと、欄を押しても、また候補が出る", shown, str(station_texts(page)[:2]))
    search_box(page).blur()
    closed = wait_until(page, lambda: list_box(page) is None, 3)
    check(f"[{name}] 欄を離れると、一覧は閉じる", closed)
    search_box(page).focus()
    shown = wait_until(page, lambda: station_texts(page)[:1] == yokosuka, 3)
    check(f"[{name}] 押さずに（Tab などで）欄に戻っても、また候補が出る", shown, str(station_texts(page)[:2]))
    page.keyboard.press("Enter")
    opened = wait_until(page, lambda: params(page).get("grp") == "横須賀#0", 5)
    check(f"[{name}] 戻った一覧でも、Enter で先頭の駅が開く（?grp=横須賀#0）", opened, href(page))


def check_empty_and_error(page: Page, name: str) -> None:
    # 駅を選んだあとは駅詳細（携帯はシート）が検索欄を覆うので、地図を開き直してから。
    page.goto(f"{BASE}/", wait_until="networkidle")
    wait_map(page)
    type_query(page, "ほげほげ存在しない地名")
    empty = wait_until(page, lambda: page.get_by_text("該当する駅・町丁目がありません").count() > 0, 15)
    check(f"[{name}] 見つからない言葉は「該当する駅・町丁目がありません」", empty)
    page.route("**/api/places/search", lambda route: route.fulfill(status=500, body="{}"))
    type_query(page, "日吉")
    failed = wait_until(page, lambda: page.get_by_text("検索できませんでした").count() > 0, 15)
    check(f"[{name}] 探せなかったときは「検索できませんでした」（「該当なし」と言わない）", failed)
    page.unroute("**/api/places/search")
    search_box(page).fill("")
    page.keyboard.press("Escape")


def check_no_leak(page: Page, name: str, requests: list[Request]) -> None:
    forms = encoded_forms(SECRET_FORMS)
    leaked = [req.url for req in requests if any(form in req.url for form in forms)]
    check(f"[{name}] 打った住所は、どの要求の URL にも出ない（{len(requests)} 要求）", not leaked, "; ".join(leaked[:3]))
    outside = [req for req in requests if urlparse(req.url).netloc not in (urlparse(BASE).netloc, "")]
    outside_bodies = [req.url for req in outside if any(form in (req.post_data or "") for form in forms)]
    check(f"[{name}] 外のサービスへの要求（{len(outside)} 件）の本文にも出ない", not outside_bodies, "; ".join(outside_bodies[:3]))
    history = page.evaluate("() => location.href")
    check(f"[{name}] ページの URL に住所が無い", not any(form in history for form in forms), history)


# --- 画面幅ごと ----------------------------------------------------------------------------------------------


def run(browser: Browser, name: str, size: dict, phone: bool) -> None:
    print(f"\n== {name} ({size['width']}×{size['height']})")
    extra = {"has_touch": True, "is_mobile": True, "device_scale_factor": 2} if phone else {}
    context = browser.new_context(viewport=size, locale="ja-JP", **extra)
    # 携帯の初回の案内は閉じておく（地図の下を覆う・この確かめの外・point-card と同じ）。
    context.add_init_script("try { localStorage.setItem('ai-database-map:guide-hint', 'done') } catch (e) {}")
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    requests: list[Request] = []
    page.on("request", lambda request: requests.append(request))
    bodies: list[dict] = []
    mock_chat(page, bodies)
    page.goto(f"{BASE}/", wait_until="networkidle")
    wait_map(page)
    check_search_and_select(page, name, requests, bodies)
    check_chat_subject(page, name, phone, bodies)
    check_reload_and_history(page, name, phone)
    check_no_leak(page, name, requests)
    check_station(page, name)
    check_spelling(page, name)
    check_written_forms(page, name)
    check_composing(page, name)
    check_next_word(page, name, phone)
    check_closed_list(page, name)
    check_empty_and_error(page, name)
    check(f"[{name}] 画面のエラーなし", not errors, "; ".join(errors[:3]))
    context.close()


def main() -> int:
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        for name, size in DESKTOP.items():
            if not ONLY or name in ONLY:
                run(browser, name, size, phone=False)
        for name, size in PHONE.items():
            if not ONLY or name in ONLY:
                run(browser, name, size, phone=True)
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

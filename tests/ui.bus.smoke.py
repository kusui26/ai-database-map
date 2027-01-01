#!/usr/bin/env python3
"""バスの画面（`/bus`：全国 → まち）を実ブラウザで確かめる（2026-12-31・PR-3・`docs/transit_data.md` §11）。

使い方:
    pnpm build && pnpm start -p 3399     # 別プロセスで（DB にバスの表が入っていること）
    pip install playwright pillow && playwright install chromium
    python3 tests/ui.bus.smoke.py [BASE] [--only 名前]

値は共通 API（`/api/transit…`）の答えと比べる。地図の色は、画面を撮って画素を数える（WebGL の中は読めないため）。

## 見ること

- はじめの HTML（JavaScript の前）に、問いと全国の数が入っている
- 全国：問い・数・人口の割合・「廃止の予定という意味ではありません」・凡例・出典の 1 行・問い合わせ先。チャットと半径は出ない。四角の 4 色が
  地図に出る。指すとまちの名前、押すとそのまち。災害のバナーは引かない（日本の真ん中は、だれの場所でもない）
- 自分のまちで見る：打つと候補・Enter と「見る」と例のまち。答えの前の Enter も、その言葉の答えを開く。見つからない・取れない。キーボードで
  開いても、フォーカスは札に残る。開いているまちをもう一度選んでも、履歴は増えない
- ヘッダの検索：市区町村も出る。「東京」「横浜」は駅が上。矢印で選んだまちは、駅の答えが届いても選んだまま
- まち：名前・人口・1 路線だけの人・75 歳以上・2050 年・内訳・交通カバー率が API と同じ。マスの色が出る。題（タブ）・戻る・進む・✕・まちを変える
- 地区の一覧：8 地区 → すべて・並べ替え 3 とおり・押すと地図がそこへ寄る・CSV・印刷の紙
- 0 人のまち 2 とおり・バス停のデータがほとんど無いまち・国の一覧表の行（届けのあるまちだけ）・知らないコード・形の違うコード
- 駅・地点・チャット・図と同時に使っても、札が戻り、まちの色が残る。駅を選んでいるあいだは、まちへ寄せない。駅の色分けのあいだは、
  バスの地図と札を休む。ふだんの地図で頼んだ移動（現在地など）を、バスの画面に持ち込まない
- チャット（2027-01-01・PR-4。どれも AI を呼ばない質問で）：最初の画面の質問と断り・下書き（表・すべて見る・コピー・CSV・印刷の紙）・
  続けて聞ける候補・ほかのまちを聞くとそのまちが開く・戻る・地区の名前で地図が寄る・ふだんの地図で聞いたときのバスの地図への入口・
  サーバへ送る画面の様子・失敗の文
- 携帯：引き出し（半分 → 広げる）・地図の上の凡例と出典・検索で広がる・引いた地図は先に寄り、同じ所をもう一度押すとそこのまちが開く
- ふだんの地図（`/`）は前と同じ：バスのファイルも API も読まず、`?m=` があっても何も出さない
- 画面のエラーなし
"""

import contextlib
import csv
import io
import json
import math
import re
import sys
import time
import urllib.parse
import urllib.request
from collections.abc import Callable
from pathlib import Path
from typing import Any

from PIL import Image
from playwright.sync_api import Browser, BrowserContext, Locator, Page, Route, sync_playwright

ARGS = [arg for arg in sys.argv[1:] if not arg.startswith("--")]
ONLY = sys.argv[sys.argv.index("--only") + 1] if "--only" in sys.argv else None
BASE = ARGS[0] if ARGS and ARGS[0].startswith("http") else "http://localhost:3399"
WIDE, PHONE, SMALL = {"width": 1440, "height": 900}, {"width": 390, "height": 664}, {"width": 375, "height": 553}
WAIT_MS = 30_000
TOSA, SHIMADA, KOHOKU = "39209", "22209", "14109"
#: 1 路線だけの場所が無いまちと、時刻表の公開されていないまち。
SHINJUKU, TOTSUKAWA = "13104", "29449"
# 場所によって違う路線が来る地区（中津川）の一部だけが、日曜に来ないまち・地区の多いまち
NAKATSUGAWA, FUJIEDA = "21206", "22214"
QUESTION = ("駅は遠く、バスは 1 路線だけ。", "そこに、何人が暮らしている？")
CARD = 'aside[aria-label^="バスが 1 路線だけの場所"]'
SEARCH = "市区町村の名前"
HEADER_SEARCH = "市区町村・駅名・住所で検索…"
CHAT = "AI チャットを開閉（⌘K）"
#: バスの画面のチャットの、最初の画面（質問のボタン）。
BUS_FIRST = 'section[aria-label="バスについて聞けること"]'
#: 決まった質問（`src/shared/bus-questions.ts`）。この文どおりなら、AI を使わずに答える（ここの確かめは、どれも AI を呼ばない）。
ASK_LIST, ASK_DRAFT, ASK_FUTURE = "このまちで、バスが 1 路線だけの地区は？", "国の調査の下調べ用に、候補の一覧を作って", "2050 年にはどうなる？"
ASK_FEW, ASK_OVER75, ASK_SUNDAY, ASK_METHOD = "平日の本数が少ない地区は？", "75 歳以上の割合が高い地区は？", "日曜に 1 本も来ない地区は？", "「1 路線だけ」は、どうやって数えているの？"
ASK_NATION, ASK_NATION_SUNDAY = "全国では、何人が暮らしている？", "日曜にバスが来ない所は、増えているの？"
FROM_DATA = "元のデータから直接作った答え"
#: 地図の色（四角・マスの色を、濃さ〈0.95・0.82〉で背景 #f4f6f9 に重ねたもの）。
SQUARES = {"60%": (182, 73, 22), "30%": (244, 121, 58), "10%": (249, 180, 137), "0%": (218, 224, 232)}
CELLS = {"one": (244, 138, 84), "many": (74, 147, 229), "booked": (248, 195, 165), "none": (142, 137, 133), "rail": (196, 217, 245)}
COLOR_TOLERANCE = 10
CONTACT = "ai.database.map@gmail.com"
#: 現在地にする場所（千葉市の千葉駅のあたり）。
HERE = (140.1131, 35.6131)

#: まちの名前と置き場所（画面が読むものと同じファイル）。
PLACES_FILE: dict[str, Any] = json.loads(Path(__file__).resolve().parents[1].joinpath("public/transit/places.json").read_text(encoding="utf-8"))

failures: list[str] = []


def check(label: str, condition: bool, detail: str = "") -> None:
    print(f"  {'OK  ' if condition else 'FAIL'} {label}" + (f" — {detail}" if detail else ""))
    if not condition:
        failures.append(f"{label}{' — ' + detail if detail else ''}")


# --- 道具 ------------------------------------------------------------------------------------------------


def api(path: str) -> dict[str, Any]:
    with urllib.request.urlopen(BASE + path, timeout=30) as response:
        return json.loads(response.read())


def relay(route: Route) -> None:
    """外の地図（タイルと文字の形）は、ブラウザの代わりに取って渡す（手元の Chromium は外へ出られないことがある）。取れなければ、無いまま進む。"""
    try:
        route.fulfill(response=route.fetch(timeout=20_000))
    except Exception:  # noqa: BLE001 — 地図の背景が無くても、確かめたいものは見える
        with contextlib.suppress(Exception):  # 画面を閉じたあとの通信は、もう扱えない
            route.abort()


def open_context(browser: Browser, size: dict[str, int], phone: bool = False) -> tuple[BrowserContext, Page, list[str]]:
    context = browser.new_context(viewport=size, device_scale_factor=2 if phone else 1, is_mobile=phone, has_touch=phone, locale="ja-JP", accept_downloads=True)
    context.route(re.compile(r"^https://(?!localhost)"), relay)
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    # 次の画面へ移ると、読みかけの通信は「Failed to fetch」で終わる（画面の誤りではない）
    page.on("console", lambda message: errors.append(message.text) if message.type == "error" and not re.search("Failed to (load resource|fetch)", message.text) else None)
    return context, page, errors


def wait_until(page: Page, condition: Callable[[], bool], seconds: float = 15) -> bool:
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if condition():
            return True
        page.wait_for_timeout(100)
    return condition()


def colors(page: Page, palette: dict[str, tuple[int, int, int]], box: tuple[float, float, float, float]) -> dict[str, int]:
    """画面の `box`（左・上・右・下の割合）の中の、色ごとの画素の数（倍率 1 の画素に直す）。"""
    size = page.viewport_size or WIDE
    image = Image.open(io.BytesIO(page.screenshot())).convert("RGB").resize((size["width"], size["height"]), Image.Resampling.NEAREST)
    left, top, right, bottom = box
    pixels = list(image.crop((int(size["width"] * left), int(size["height"] * top), int(size["width"] * right), int(size["height"] * bottom))).getdata())
    near = lambda pixel, want: all(abs(a - b) <= COLOR_TOLERANCE for a, b in zip(pixel, want, strict=True))  # noqa: E731
    return {name: sum(near(pixel, want) for pixel in pixels) for name, want in palette.items()}


def wait_colors(page: Page, palette: dict[str, tuple[int, int, int]], box: tuple[float, float, float, float], names: list[str], least: int) -> dict[str, int]:
    found: dict[str, int] = {}

    def enough() -> bool:
        found.update(colors(page, palette, box))
        return all(found[name] >= least for name in names)

    wait_until(page, enough, 15)
    return found


def params(page: Page) -> dict[str, str]:
    return dict(urllib.parse.parse_qsl(urllib.parse.urlparse(page.url).query))


def path_of(page: Page) -> str:
    return urllib.parse.urlparse(page.url).path


def card(page: Page) -> Locator:
    return page.locator(CARD)


def open_town(page: Page, code: str) -> dict[str, Any]:
    page.goto(f"{BASE}/bus?m={code}")
    town = api(f"/api/transit/municipalities/{code}")
    card(page).get_by_role("heading", name=town["nameJa"], exact=True).wait_for(timeout=WAIT_MS)
    return town


def map_center(page: Page) -> tuple[float, float]:
    """地図の中心（経度・緯度）。ヘッダの検索が、近い町丁目から並べるために添えて送る中心を読む。"""
    header = page.get_by_placeholder(re.compile("駅名・住所で検索…"))
    with page.expect_request(lambda request: request.url.endswith("/api/places/search")) as waiting:
        header.fill("駅")
    header.fill("")
    lon, lat = json.loads(waiting.value.post_data or "{}")["center"]
    return lon, lat


def km_between(a: tuple[float, float], b: tuple[float, float]) -> float:
    """2 地点のおよその距離（km・日本の中で比べるだけなので、平らな面で測る）。"""
    return math.hypot((a[0] - b[0]) * math.cos(math.radians((a[1] + b[1]) / 2)), a[1] - b[1]) * 111.2


def station_at(query: str) -> tuple[float, float]:
    """駅の位置（検索のいちばん上の駅）。"""
    request = urllib.request.Request(f"{BASE}/api/places/search", data=json.dumps({"q": query}).encode(), headers={"content-type": "application/json"})
    with urllib.request.urlopen(request, timeout=30) as response:
        first = json.loads(response.read())["stations"][0]
    return first["lon"], first["lat"]


def label_point(code: str) -> tuple[float, float]:
    """まちの名前の置き場所（住む人のいちばん多い所）。"""
    lon, lat = PLACES_FILE["municipalities"][code][2:4]
    return lon, lat


def focused(page: Page) -> str:
    """いまフォーカスのあるものの名前（読み上げの名前か、見える文字）。"""
    return page.evaluate("(document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent ?? '').trim()")


def slowly(page: Page, pattern: str, delay_ms: int) -> None:
    """`pattern` に当たる通信の答えを、`delay_ms` 遅らせる。"""

    def answer(route: Route) -> None:
        response = route.fetch()
        page.wait_for_timeout(delay_ms)
        route.fulfill(response=response)

    page.route(pattern, answer)


def rows(page: Page) -> list[list[str]]:
    return page.evaluate(f"""() => [...document.querySelectorAll('{CARD} tbody tr')].map((row) => [...row.children].map((cell) => cell.innerText.replace(/\\s+/g, ' ').trim()))""")


def comma(value: float) -> str:
    return f"{round(value):,}"


# --- 全国 ------------------------------------------------------------------------------------------------

LEFT_MAP = (0.0, 0.08, 0.68, 0.94)


def nation_first_html() -> None:
    print("== はじめの HTML")
    nation = api("/api/transit")
    with urllib.request.urlopen(f"{BASE}/bus", timeout=30) as response:
        html = response.read().decode()
    body = html[html.index("<body"):]
    check("問いと全国の数が、JavaScript の前から読める", all(text in body for text in (*QUESTION, nation["oneLine"]["peopleJa"])))
    check("題と説明文に、問いと「市区町村ごと」", "".join(QUESTION) in html[: html.index("<body")] and "市区町村ごと" in html[: html.index("<body")])


def nation_wide(browser: Browser) -> None:
    print("== 全国（広い画面）")
    context, page, errors = open_context(browser, WIDE)
    asked: list[str] = []
    page.on("request", lambda request: asked.append(request.url))
    with page.expect_response(lambda response: "/api/stations/geojson" in response.url, timeout=WAIT_MS):
        page.goto(f"{BASE}/bus")
    nation = api("/api/transit")
    one = nation["oneLine"]
    card(page).wait_for(timeout=WAIT_MS)
    text = card(page).inner_text()
    check("問い・数・人口の割合・断り", all(part in text for part in (*QUESTION, one["peopleJa"], f"人口の {one['shareJa']}", "廃止の予定という意味ではありません。")), text[:160].replace("\n", " "))
    check("平日の本数と日曜の 1 行（API の文のまま）", one["trips"]["shortJa"] in text)
    check("凡例 4 つ・時刻表を取った日・正確とは限らない", all(part in text for part in ("10% 未満", "10〜30%", "30〜60%", "60% 以上", "正確・完全とは限りません")) and "2026 年" in text)
    card(page).get_by_text("数え方と出典・問い合わせ先").click()
    notes = card(page).inner_text()
    check("開くと、数え方・公共交通オープンデータセンターの断り・問い合わせ先・出典", all(part in notes for part in (*nation["notesJa"], "公共交通オープンデータセンターにおいて提供される", "公共交通事業者への直接の問合せは行わないでください", CONTACT, "国土数値情報")))
    check("問い合わせ先はメールのリンク", page.locator(f'{CARD} a[href="mailto:{CONTACT}"]').count() == 1)
    check("チャットは閉じている・半径の切り替えは出ない", page.locator("form textarea").count() == 0 and page.locator('[aria-label*="半径"]').count() == 0)
    found = wait_colors(page, SQUARES, LEFT_MAP, list(SQUARES), 300)
    check("地図に、四角の 4 つの色が出る", all(count >= 300 for count in found.values()), str(found))
    check("題は、問い", page.title().startswith("".join(QUESTION)), page.title())
    page.wait_for_timeout(4_000)  # 駅の印は、一覧が届いてから足される（足されたあとに見る）
    clusters = colors(page, {"cluster": (122, 136, 155)}, LEFT_MAP)["cluster"]
    check("ふだんの駅の印（まとめた数の丸）は、駅の一覧が届いても出ない", clusters < 300, f"{clusters} 画素")
    check("災害のいまの発表は引かない（日本の真ん中は、だれの場所でもない）", not any("/api/hazard/alerts" in url for url in asked))
    check("画面のエラーなし", errors == [], str(errors[:3]))
    context.close()


def nation_pointing(browser: Browser) -> None:
    print("== 全国の図を指す・押す")
    context, page, errors = open_context(browser, WIDE)
    page.goto(f"{BASE}/bus")
    wait_colors(page, SQUARES, LEFT_MAP, ["30%"], 300)
    tooltip = page.locator("div.-translate-y-full.rounded-md")
    spot = None
    for x, y in ((500, 440), (560, 420), (470, 500), (600, 330), (420, 560)):
        page.mouse.move(x, y)
        page.mouse.move(x + 1, y)
        if wait_until(page, lambda: tooltip.count() > 0, 1.5):
            spot = (x + 1, y)
            break
    check("四角を指すと、まちの名前と割合と「押すと、まちの地図を開きます」", spot is not None and "%" in tooltip.inner_text() and "押すと、まちの地図を開きます" in tooltip.inner_text(), tooltip.inner_text().replace("\n", "｜") if spot else "")
    if spot is None:
        return
    name = tooltip.inner_text().split("\n")[0]
    page.mouse.click(*spot)
    check("押すと、そのまちが開く", wait_until(page, lambda: "m" in params(page)))
    town = api(f"/api/transit/municipalities/{params(page)['m']}")
    check("開いたのは、指していた名前のまち", town["labelJa"] == name, f"{name} → {town['labelJa']}")
    card(page).get_by_role("heading", name=town["nameJa"], exact=True).wait_for(timeout=WAIT_MS)
    check("開いたら、指していた名前は消える", tooltip.count() == 0 or name not in tooltip.inner_text())
    page.go_back()
    check("戻るで全国に戻る", wait_until(page, lambda: "m" not in params(page)) and card(page).get_by_text(QUESTION[1]).is_visible())
    check("画面のエラーなし", errors == [], str(errors[:3]))
    context.close()


# --- 自分のまちで見る ------------------------------------------------------------------------------------


def searching(browser: Browser) -> None:
    print("== 自分のまちで見る")
    context, page, errors = open_context(browser, WIDE)
    page.goto(f"{BASE}/bus")
    box = card(page).get_by_placeholder(SEARCH)
    options = card(page).get_by_role("option")
    box.click()
    box.type("港北")
    check("打つと、候補が下に並ぶ", wait_until(page, lambda: options.count() > 0) and "横浜市港北区" in options.first.inner_text() and "神奈川県" in options.first.inner_text(), str(options.all_inner_texts()[:3]))
    check("候補に、人の数は並べない（まちの順位に見せない）", not any(re.search(r"\d", text) for text in options.all_inner_texts()))
    page.keyboard.press("Enter")
    check("Enter で、いちばん上の候補が開く", wait_until(page, lambda: params(page).get("m") == KOHOKU), page.url)
    page.go_back()

    # 答えの前の Enter：前の言葉の候補ではなく、打った言葉の答えを開く
    box = card(page).get_by_placeholder(SEARCH)
    box.click()
    box.type("島")
    wait_until(page, lambda: options.count() > 0)
    box.type("田市")
    page.keyboard.press("Enter")
    check("答えを待っているあいだの Enter は、答えが届いてから、その先頭を開く", wait_until(page, lambda: params(page).get("m") == SHIMADA), page.url)
    page.go_back()

    box = card(page).get_by_placeholder(SEARCH)
    box.click()
    box.type("土佐清水")
    wait_until(page, lambda: options.count() > 0)
    card(page).get_by_role("button", name="見る", exact=True).click()
    check("「見る」で開く", wait_until(page, lambda: params(page).get("m") == TOSA), page.url)
    page.go_back()

    box = card(page).get_by_placeholder(SEARCH)
    box.click()
    box.type("ないまち")
    check("見つからないとき、打った言葉を添えて言う", wait_until(page, lambda: card(page).get_by_text("「ないまち」という市区町村は見つかりませんでした。").count() == 1))
    check("そのとき「見る」は押せない", card(page).get_by_role("button", name="見る", exact=True).is_disabled())
    page.route("**/api/transit/municipalities?q=*", lambda route: route.fulfill(status=503, body="{}"))
    box.fill("")
    box.type("青森")
    check("取れなかったときは「見つからない」と言わない", wait_until(page, lambda: card(page).get_by_text("検索できませんでした").count() == 1, 25))
    page.unroute("**/api/transit/municipalities?q=*")

    for name, code in (("土佐清水市", TOSA), ("島田市", SHIMADA), ("横浜市港北区", KOHOKU), ("西東京市", "13229")):
        page.goto(f"{BASE}/bus")
        card(page).get_by_role("button", name=name, exact=True).click()
        opened = wait_until(page, lambda code=code: params(page).get("m") == code)
        check(f"例の「{name}」で、そのまちが開く", opened and wait_until(page, lambda name=name: card(page).get_by_role("heading", name=name, exact=True).count() == 1))
    page.goto(f"{BASE}/bus")
    card(page).get_by_role("button", name="西東京市", exact=True).focus()
    page.keyboard.press("Enter")
    check("例のまちは、キーボードの Enter でも開く", wait_until(page, lambda: params(page).get("m") == "13229"), page.url)
    card(page).get_by_role("heading", name="西東京市", exact=True).wait_for(timeout=WAIT_MS)
    check("開いたら、フォーカスは新しい札にある", wait_until(page, lambda: focused(page) == "バスが 1 路線だけの場所（まち）"), focused(page))
    page.keyboard.press("Tab")
    check("次の Tab は、札のはじめのボタン", focused(page) == "まちを変える", focused(page))
    page.keyboard.press("Enter")
    entries = page.evaluate("history.length")
    page.keyboard.type("西東京")
    wait_until(page, lambda: options.count() > 0)
    page.keyboard.press("Enter")
    check("開いているまちをもう一度選ぶと、欄が閉じるだけ（履歴は増えない）", wait_until(page, lambda: card(page).get_by_placeholder(SEARCH).count() == 0) and page.evaluate("history.length") == entries and params(page) == {"m": "13229"})
    card(page).get_by_role("button", name="全国の地図に戻る").focus()
    page.keyboard.press("Enter")
    check("キーボードで全国に戻っても、フォーカスは札にある", wait_until(page, lambda: focused(page) == "バスが 1 路線だけの場所（全国）"), focused(page))
    expected = [error for error in errors if "503" not in error]
    check("画面のエラーなし", expected == [], str(expected[:3]))
    context.close()


# --- まち ------------------------------------------------------------------------------------------------


def town_values(browser: Browser) -> None:
    print("== まちの値と地図")
    context, page, errors = open_context(browser, WIDE)
    asked: list[str] = []
    page.on("request", lambda request: asked.append(request.url))
    for code, seen in ((TOSA, ["one", "many", "booked", "none"]), (SHIMADA, ["one", "many", "none", "rail"])):
        town = open_town(page, code)
        one, text = town["oneLine"], card(page).inner_text()
        future = next(year["people"] for year in one["byYear"] if year["year"] == 2050)
        parts = [one["peopleJa"], f"人口の {one['shareJa']}", one["over75"]["shareJa"], f"{comma(future)} 人", town["populationJa"], f"バス全 {len(town['lines'])} 路線", town["coverage"]["shareJa"], one["trips"]["shortJa"], "廃止の予定という意味ではありません。"]
        check(f"{town['nameJa']}：数がどれも API と同じ", all(part in text for part in parts), str([part for part in parts if part not in text]))
        shown = {each["id"] for each in town["classes"] if f"{each['labelJa']}\n{each['peopleJa']}\n{each['shareJa']}" in text}
        check(f"{town['nameJa']}：内訳は、地図に出ている分け方だけ（人と割合は API と同じ）", shown == {name for name, cells in town["cells"].items() if cells}, str(sorted(shown)))
        untimed = town["timetabledLineCount"] < len(town["lines"])
        check(f"{town['nameJa']}：時刻表の無い路線の断りは、あるまちだけ", ("2022 年度の国のデータで数えています" in text) == untimed, f"無い路線 {len(town['lines']) - town['timetabledLineCount']}")
        found = wait_colors(page, CELLS, LEFT_MAP, seen, 60)
        check(f"{town['nameJa']}：地図に、分け方の色が出る", all(found[name] >= 60 for name in seen), str(found))
        check(f"{town['nameJa']}：題にまちの名前", page.title().startswith(f"{town['nameJa']}：バスが 1 路線だけの場所"), page.title())
        check(f"{town['nameJa']}：国の一覧表の行は、届けのあるまちだけ", (town["official"]["textJa"] in text) == town["official"]["listed"])
    check("災害のいまの発表は引かない（画面の真ん中は、札の裏やとなりのまちになる）", not any("/api/hazard/alerts" in url for url in asked))
    page.go_back()
    check("戻るで前のまち", wait_until(page, lambda: params(page).get("m") == TOSA) and wait_until(page, lambda: card(page).get_by_role("heading", name="土佐清水市", exact=True).count() == 1))
    page.go_forward()
    check("進むで次のまち", wait_until(page, lambda: params(page).get("m") == SHIMADA))
    card(page).get_by_role("button", name="まちを変える").click()
    check("「まちを変える」で、欄が開いて打てる", wait_until(page, lambda: card(page).get_by_placeholder(SEARCH).count() == 1) and page.evaluate("document.activeElement?.getAttribute('placeholder')") == SEARCH)
    page.keyboard.type("西東京")
    wait_until(page, lambda: card(page).get_by_role("option").count() > 0)
    page.keyboard.press("Enter")
    check("そのまま、ほかのまちへ移れる", wait_until(page, lambda: params(page).get("m") == "13229"))
    check("移ったら、欄は閉じる", wait_until(page, lambda: card(page).get_by_placeholder(SEARCH).count() == 0))
    card(page).get_by_role("button", name="全国の地図に戻る").click()
    check("✕ で全国に戻る", wait_until(page, lambda: "m" not in params(page)) and wait_until(page, lambda: card(page).get_by_text(QUESTION[1]).count() == 1))
    found = wait_colors(page, SQUARES, LEFT_MAP, ["30%", "0%"], 300)
    check("全国の図も戻る", found["30%"] >= 300 and found["0%"] >= 300, str(found))
    check("画面のエラーなし", errors == [], str(errors[:3]))
    context.close()


def town_table(browser: Browser) -> None:
    print("== 地区の一覧")
    context, page, errors = open_context(browser, WIDE)
    town = open_town(page, SHIMADA)
    districts = town["districts"]
    shown = rows(page)
    check("はじめは、人の多い 8 地区", [row[0] for row in shown] == [each["nameJa"] for each in districts[:8]] and [row[2] for row in shown] == [comma(each["people"]) for each in districts[:8]], str([row[0] for row in shown]))
    check("75 歳以上と平日の本数も API と同じ", all(row[3] == each["over75"]["shareJa"] and row[4].replace(" ", "") == each["weekdayTripsJa"].replace(" ", "") for row, each in zip(shown, districts, strict=False)))
    check("会社が 2 つ以上のまちでは、路線に会社の名前を添える", all(line["operatorJa"] in row[1] for row, each in zip(shown, districts, strict=False) for line in each["lines"]))
    card(page).get_by_role("button", name=f"{len(districts)} 地区をすべて見る").click()
    check("すべて見る", len(rows(page)) == len(districts), f"{len(rows(page))} / {len(districts)}")
    card(page).get_by_role("button", name=re.compile("75歳〜")).click()
    shares = {each["nameJa"]: each["over75"]["share"] for each in districts}
    order = [shares[row[0]] for row in rows(page)]
    check("75 歳以上の割合の高い順", order == sorted(order, reverse=True) and card(page).locator("th[aria-sort=descending]").inner_text().startswith("75歳"))
    card(page).get_by_role("button", name=re.compile("平日")).click()
    fewest = {each["nameJa"]: min((line["trips"]["weekday"] for line in each["lines"] if line["trips"]["weekday"] is not None), default=float("inf")) for each in districts}
    order = [fewest[row[0]] for row in rows(page)]
    check("平日の本数の少ない順（分からない地区は最後）", order == sorted(order) and card(page).locator("th[aria-sort=ascending]").count() == 1)
    before = colors(page, CELLS, LEFT_MAP)
    card(page).get_by_role("button", name=districts[0]["nameJa"], exact=True).click()
    page.wait_for_timeout(1_800)
    after = colors(page, CELLS, LEFT_MAP)
    check("地区の名前を押すと、地図がそこへ寄る（1 路線だけの色が大きくなる）", after["one"] > before["one"] * 2, f"{before['one']} → {after['one']}")
    check("押しても URL は変わらない", params(page) == {"m": SHIMADA})
    with page.expect_download() as waiting:
        card(page).get_by_role("link", name="CSV").click()
    file = waiting.value
    table = list(csv.reader(io.StringIO(open(file.path(), encoding="utf-8-sig", newline="").read())))
    check("CSV：名前にまちと取った日・1 地区 1 行・数が同じ", file.suggested_filename == f"バスが1路線だけの地区_{town['nameJa']}_{town['timetablesTakenOn']}.csv" and len(table) == len(districts) + 1 and [row[3] for row in table[1:]] == [each["nameJa"] for each in districts] and [int(row[6]) for row in table[1:]] == [each["people"] for each in districts], file.suggested_filename)
    check("画面のエラーなし", errors == [], str(errors[:3]))
    context.close()


def printing(browser: Browser) -> None:
    print("== 印刷")
    context, page, errors = open_context(browser, WIDE)
    page.add_init_script("window.__printed = 0; window.print = () => { window.__printed += 1 }")
    town = open_town(page, TOSA)
    wait_colors(page, CELLS, LEFT_MAP, ["one"], 60)
    page.wait_for_timeout(1_200)
    card(page).get_by_role("button", name="印刷").click()
    check("印刷の画面を 1 回だけ開く", wait_until(page, lambda: page.evaluate("window.__printed") == 1))
    paper = page.locator(".transit-print")
    check("画面には、紙を出さない", paper.count() == 1 and not paper.is_visible())
    page.emulate_media(media="print")
    check("紙に出すのは紙だけ（地図の画面は出さない）", paper.is_visible() and not page.locator("body > main").is_visible())
    text = paper.inner_text()
    check("紙に、まちの文・全部の地区・出典・問い合わせ先", all(part in text for part in (*town["summaryJa"], CONTACT, "国土地理院")) and paper.locator("tbody tr").count() == len(town["districts"]))
    source = paper.locator("img").get_attribute("src") or ""
    picture = Image.open(io.BytesIO(__import__("base64").b64decode(source.split(",", 1)[1]))).convert("RGB")
    near = sum(all(abs(a - b) <= COLOR_TOLERANCE for a, b in zip(pixel, CELLS["one"], strict=True)) for pixel in picture.getdata())
    check("地図の絵が写っている（1 路線だけの色がある）", near > 100, f"{picture.size}・{near} 画素")
    page.emulate_media(media="screen")
    page.evaluate("window.dispatchEvent(new Event('afterprint'))")
    check("印刷のあと、紙は残らない", wait_until(page, lambda: paper.count() == 0))
    check("画面のエラーなし", errors == [], str(errors[:3]))
    context.close()


def special_towns(browser: Browser) -> None:
    print("== 0 人のまち・データの少ないまち・開けないまち")
    context, page, errors = open_context(browser, WIDE)
    for code, reason in (("13105", "served"), ("04361", "other")):
        town = open_town(page, code)
        text = card(page).inner_text()
        check(f"{town['nameJa']}：0 人のわけ（{reason}）を API の文で言う", town["zeroReason"] == reason and all(sentence in text for sentence in town["summaryJa"]))
        check(f"{town['nameJa']}：「0 人」の大きな数字と一覧は出さない", "バスが 1 路線だけの場所に住む人" not in text and page.locator(f"{CARD} table").count() == 0)
        check(f"{town['nameJa']}：バス停のデータがほとんど無い断りは、そのまちだけ", (town["fewStopsJa"] is not None and town["fewStopsJa"] in text) if code == "04361" else "バス停がほとんどありません" not in text)
    page.goto(f"{BASE}/bus?m=99999")
    check("知らないコードは、サーバの断りを出し、全国の図を見せる", wait_until(page, lambda: "市区町村が見つかりません" in card(page).inner_text()) and wait_colors(page, SQUARES, LEFT_MAP, ["30%"], 300)["30%"] >= 300)
    card(page).get_by_role("button", name="全国の地図に戻る").click()
    check("そこから全国に戻れる", wait_until(page, lambda: card(page).get_by_text(QUESTION[1]).count() == 1))
    open_town(page, SHIMADA)
    card(page).get_by_role("button", name="全国の地図に戻る").click()
    wait_until(page, lambda: card(page).get_by_text(QUESTION[1]).count() == 1)
    page.route(f"**/api/transit/municipalities/{SHIMADA}", lambda route: route.fulfill(status=502, body="{}"))
    page.go_back()
    card(page).get_by_role("heading", name="島田市", exact=True).wait_for(timeout=WAIT_MS)
    page.wait_for_timeout(2_500)
    found = colors(page, CELLS, LEFT_MAP)
    check("一度読めたまちは、読み直しに失敗しても、数も地図もそのまま", "取得できませんでした" not in card(page).inner_text() and "人口の" in card(page).inner_text() and found["many"] >= 60, str(found))
    page.unroute(f"**/api/transit/municipalities/{SHIMADA}")
    broken = {"left": 2}

    def cut(route: Route) -> None:
        broken["left"] -= 1
        if broken["left"] >= 0:
            route.abort()
        else:
            route.continue_()

    page.route("**/transit/squares-10km.json", cut)
    page.goto(f"{BASE}/bus")
    found = wait_colors(page, SQUARES, LEFT_MAP, ["30%", "10%"], 300)
    check("全国の図の通信が 2 度切れても、地図に触らずに出る", broken["left"] < 0 and found["30%"] >= 300, str(found))
    page.unroute("**/transit/squares-10km.json")
    page.goto(f"{BASE}/bus?m=abc")
    check("形の違うコードは、選んでいないのと同じ", wait_until(page, lambda: card(page).get_by_text(QUESTION[1]).count() == 1))
    expected = [error for error in errors if "全国の四角を地図に描けませんでした" not in error]
    check("画面のエラーなし", expected == [], str(expected[:3]))
    context.close()


# --- ヘッダの検索 -----------------------------------------------------------------------------------------


def header_search(browser: Browser) -> None:
    print("== ヘッダの検索（市区町村・駅・住所）")
    context, page, errors = open_context(browser, WIDE)
    header = page.get_by_placeholder(HEADER_SEARCH)
    options = page.get_by_role("option")
    chosen = page.locator('[role="option"][aria-selected="true"]')
    page.goto(f"{BASE}/bus")
    for query in ("東京", "横浜"):
        header.fill(query)
        page.get_by_text("ほかの駅", exact=True).wait_for(timeout=WAIT_MS)
        texts = options.all_inner_texts()
        check(f"「{query}」：同じ名前の駅がいちばん上、市区町村がその次、ほかの駅は下", texts[0].startswith(f"{query}（") and chosen.inner_text() == texts[0] and "区" in texts[1] and query in texts[1] and texts[-1] != texts[1], str(texts[:4]))
        box = options.nth(1).bounding_box() or {"y": 0, "height": 0}
        check(f"「{query}」：市区町村が、送らなくても見える", box["y"] + box["height"] < 330, f"{box['y']:.0f}")
    page.keyboard.press("Enter")
    check("「横浜」の Enter は、横浜駅を開く", wait_until(page, lambda: params(page).get("grp", "").startswith("横浜#")), page.url)
    page.goto(f"{BASE}/bus")
    slowly(page, "**/api/places/search", 1_500)
    header.fill("東京")
    page.wait_for_timeout(700)
    check("「東京」：駅の答えを待つあいだは「検索中…」（まちを先に出して、あとから下へ動かさない）", options.count() == 0 and page.get_by_text("検索中…").count() == 1)
    header.fill("")
    header.fill("中央区")
    wait_until(page, lambda: options.count() >= 3)
    header.press("ArrowDown")
    header.press("ArrowDown")
    before, count = chosen.inner_text(), options.count()
    wait_until(page, lambda: options.count() > count)
    page.wait_for_timeout(300)
    check("「中央区」：まちは待たずに出て、矢印で選んだまちは、駅の答えが届いても選んだまま", "中央区" in before and chosen.count() == 1 and chosen.inner_text() == before, f"{before} → {chosen.all_inner_texts()}")
    page.keyboard.press("Enter")
    opened = wait_until(page, lambda: "m" in params(page))
    name = api(f"/api/transit/municipalities/{params(page)['m']}")["labelJa"] if opened else ""
    check("「中央区」：Enter で、選んだまちが開く", opened and sorted(name) == sorted(re.sub(r"\s", "", before)), name)
    page.goto(f"{BASE}/bus")
    header.fill("島田")
    page.keyboard.press("Enter")
    check("答えを待っているあいだの Enter は、答えが届いてから、いちばん上のまちを開く", wait_until(page, lambda: params(page) == {"m": SHIMADA}), page.url)
    slowly(page, "**/transit/places.json", 4_000)
    page.goto(f"{BASE}/bus")
    header.fill("島田")
    options.first.wait_for(timeout=WAIT_MS)
    header.press("ArrowDown")
    header.press("ArrowUp")
    first = options.first.inner_text()
    wait_until(page, lambda: options.first.inner_text().startswith("島田市"))
    check("まちの名前の一覧があとから届いても、選んであるのは、いちばん上の行（矢印で先頭に戻していても）", first.startswith("島田（") and options.first.inner_text().startswith("島田市") and chosen.all_inner_texts() == [options.first.inner_text()], f"{first} → {chosen.all_inner_texts()}")
    page.unroute("**/transit/places.json")
    header.fill("ないまち")
    check("何も当たらないとき、市区町村も探したことが分かる", wait_until(page, lambda: page.get_by_text("該当する市区町村・駅・町丁目がありません").count() == 1))
    page.unroute("**/api/places/search")
    check("画面のエラーなし", errors == [], str(errors[:3]))
    context.close()


# --- ほかの機能と一緒に ------------------------------------------------------------------------------------


def station_dots(page: Page, box: tuple[int, int, int, int] = (30, 100, 960, 780)) -> list[tuple[int, int]]:
    """まちの地図の駅の印（白い丸に濃い縁）のありそうな所（`box` は左・上・右・下の px）。左右の同じ距離に、縁の色がある白い画素を探す。"""
    size = page.viewport_size or WIDE
    image = Image.open(io.BytesIO(page.screenshot())).convert("RGB").resize((size["width"], size["height"]), Image.Resampling.NEAREST)
    dark = lambda pixel: max(pixel) < 110  # noqa: E731
    found: list[tuple[int, int]] = []
    left, top, right, bottom = box
    for y in range(top, bottom):
        for x in range(left, right):
            if image.getpixel((x, y)) != (255, 255, 255) or any(abs(x - a) < 12 and abs(y - b) < 12 for a, b in found):
                continue
            if any(dark(image.getpixel((x - r, y))) and dark(image.getpixel((x + r, y))) and dark(image.getpixel((x, y - r))) and dark(image.getpixel((x, y + r))) for r in (3, 4, 5)):
                found.append((x, y))
    return found


def together(browser: Browser) -> None:
    print("== 駅・地点・チャット・図と一緒に")
    context, page, errors = open_context(browser, WIDE)
    open_town(page, SHIMADA)
    page.wait_for_timeout(2_500)
    tooltip = page.locator("div.-translate-y-full.rounded-md")
    for x, y in station_dots(page):
        page.mouse.move(x, y)
        page.mouse.move(x + 1, y)
        if wait_until(page, lambda: tooltip.count() > 0 and tooltip.inner_text().endswith("駅"), 0.4):
            name = tooltip.inner_text()
            page.mouse.click(x + 1, y)
            check("まちの地図の駅を指すと名前、押すと駅詳細", wait_until(page, lambda name=name: params(page).get("grp", "").split("#")[0] in (name, name.removesuffix("駅"))), f"{name} → {params(page).get('grp')}")
            page.go_back()
            wait_until(page, lambda: card(page).count() == 1)
            break
    else:
        check("まちの地図の駅を指すと名前、押すと駅詳細", False, "駅の印が見つからない")
    header = page.get_by_placeholder(HEADER_SEARCH)
    header.click()
    page.keyboard.type("島田")
    station = page.get_by_role("option").filter(has_text=re.compile("^島田（"))
    station.first.wait_for(timeout=WAIT_MS)
    check("ヘッダの検索にも、市区町村が（駅より上に）出る", page.get_by_role("option").first.inner_text().startswith("島田市"), str(page.get_by_role("option").all_inner_texts()[:3]))
    station.first.click()
    check("検索で駅を選ぶと、駅詳細が札の代わりに出る", wait_until(page, lambda: "grp" in params(page) and card(page).count() == 0) and params(page).get("m") == SHIMADA, page.url)
    check("半径の切り替えも出る", wait_until(page, lambda: page.locator('[aria-label*="半径"]').count() > 0))
    page.wait_for_timeout(1_500)
    check("まちの色は残る", colors(page, CELLS, LEFT_MAP)["many"] >= 60, str(colors(page, CELLS, LEFT_MAP)))
    page.get_by_role("button", name="閉じる", exact=True).last.click()
    check("駅詳細を閉じると、札が戻る", wait_until(page, lambda: "grp" not in params(page) and card(page).get_by_role("heading", name="島田市", exact=True).count() == 1))
    header.click()
    header.fill("")
    page.keyboard.type("島田")
    station.first.wait_for(timeout=WAIT_MS)
    station.first.click()
    wait_until(page, lambda: "grp" in params(page))
    header.click()
    page.keyboard.type("土佐清水市")
    page.keyboard.press("Enter")
    check("駅を選んだままヘッダで市区町村を選ぶと、駅は外れて、そのまちの札が出る", wait_until(page, lambda: params(page) == {"m": TOSA} and card(page).get_by_role("heading", name="土佐清水市", exact=True).count() == 1), page.url)
    page.go_back()
    check("戻る 1 回で、前のまちと駅に戻る", wait_until(page, lambda: params(page).get("m") == SHIMADA and "grp" in params(page)), page.url)
    page.wait_for_timeout(2_500)
    away = km_between(map_center(page), station_at("島田"))
    check("地図も、まちの全体ではなく、選んでいる駅にある", away < 1, f"駅から {away:.1f} km")
    page.go_back()
    wait_until(page, lambda: "grp" not in params(page) and card(page).count() == 1)
    page.mouse.click(500, 500, button="right")
    check("右クリックで地点を選ぶと、地点のカードが札の代わりに出る", wait_until(page, lambda: "pt" in params(page) and card(page).count() == 0 and page.locator('aside[aria-label="選んだ地点"]').count() == 1))
    page.go_back()
    check("戻るで札が戻る", wait_until(page, lambda: "pt" not in params(page) and card(page).count() == 1))
    page.get_by_role("button", name=CHAT).click()
    chat = page.locator(BUS_FIRST)
    chat.wait_for(timeout=WAIT_MS)
    check("チャットを開いても、広い画面では札も出ている", card(page).is_visible())
    left, right = chat.bounding_box(), card(page).bounding_box()
    check("チャットと札は重ならない", left is not None and right is not None and left["x"] + left["width"] <= right["x"])
    page.get_by_role("button", name="ランキング").click()
    check("図（ランキング）も、前と同じように開く", wait_until(page, lambda: "fig" in params(page)))
    check("画面のエラーなし", errors == [], str(errors[:3]))
    context.close()


def station_first(browser: Browser) -> None:
    print("== 先に選んだ駅・駅の色分け")
    context, page, errors = open_context(browser, WIDE)
    header = page.get_by_placeholder(HEADER_SEARCH)
    slowly(page, f"**/api/transit/municipalities/{KOHOKU}", 3_500)
    page.goto(f"{BASE}/bus?m={KOHOKU}")
    header.click()
    page.keyboard.type("博多")
    page.get_by_role("option").filter(has_text=re.compile("^博多（")).first.click(timeout=WAIT_MS)
    wait_until(page, lambda: "grp" in params(page))
    page.wait_for_timeout(6_000)
    away = km_between(map_center(page), station_at("博多"))
    check("まちの答えを待たずに駅を選んだら、答えが届いても、地図は駅にある", away < 1, f"駅から {away:.1f} km")
    page.unroute(f"**/api/transit/municipalities/{KOHOKU}")
    page.goto(f"{BASE}/bus?color=pop_gr_2020_2015_1km&colorIn=muni:14130")
    legend = page.locator('section[aria-label="色分けの凡例"]')
    legend.wait_for(timeout=WAIT_MS)
    page.wait_for_timeout(2_500)
    found = colors(page, SQUARES, LEFT_MAP)
    check("駅の色分けのあいだは、バスの札も四角も出さない", card(page).count() == 0 and found["60%"] < 40, str(found))
    legend.get_by_role("button", name="色分けを消す").click()
    found = wait_colors(page, SQUARES, LEFT_MAP, ["30%", "10%"], 300)
    check("色分けを消すと、札と全国の図が戻る", wait_until(page, lambda: card(page).count() == 1) and found["30%"] >= 300, str(found))
    page.goto(f"{BASE}/bus")
    wait_colors(page, SQUARES, LEFT_MAP, ["30%"], 300)
    header.click()
    page.keyboard.type("島田")
    page.get_by_role("option").filter(has_text=re.compile("^島田（")).first.click(timeout=WAIT_MS)
    wait_until(page, lambda: "grp" in params(page) and card(page).count() == 0)
    page.wait_for_timeout(2_500)
    found = colors(page, SQUARES, LEFT_MAP)
    check("全国の画面で駅を選ぶと、四角は隠れて、ふだんの地図になる", found["30%"] < 40 and found["60%"] < 40, str(found))
    page.go_back()
    found = wait_colors(page, SQUARES, LEFT_MAP, ["30%"], 300)
    check("戻ると、全国の図も戻る", card(page).count() == 1 and found["30%"] >= 300, str(found))
    check("画面のエラーなし", errors == [], str(errors[:3]))
    context.close()


def between_maps(browser: Browser) -> None:
    print("== ふだんの地図との行き来")
    context, page, errors = open_context(browser, WIDE)
    context.grant_permissions(["geolocation"])
    context.set_geolocation({"longitude": HERE[0], "latitude": HERE[1]})
    page.goto(f"{BASE}/bus")
    wait_colors(page, SQUARES, LEFT_MAP, ["30%"], 300)
    card(page).get_by_role("link", name=re.compile("駅のまわり")).click()
    check("「駅のまわり…を見る」で、ふだんの地図へ", wait_until(page, lambda: path_of(page) == "/") and card(page).count() == 0)
    check("題も、ふだんの題に戻る", not page.title().startswith(QUESTION[0]), page.title())
    check("ふだんの地図は、チャットが開いて始まる", wait_until(page, lambda: page.locator('section[aria-label="このアプリでできること"]').count() == 1))
    here = page.get_by_role("button", name="現在地", exact=True)
    here.click()
    wait_until(page, lambda: page.get_by_role("heading", name="現在地の災害リスク").count() == 1)
    page.wait_for_timeout(4_000)
    check("（ふだんの地図で、現在地に寄せておく）", km_between(map_center(page), HERE) < 1)
    page.go_back()
    check("戻るとバスの画面（チャットは閉じる）", wait_until(page, lambda: path_of(page) == "/bus" and card(page).count() == 1) and wait_until(page, lambda: page.get_by_role("button", name=CHAT).get_attribute("aria-pressed") == "false"))
    found = wait_colors(page, SQUARES, LEFT_MAP, ["30%", "10%"], 300)
    page.wait_for_timeout(2_000)
    away = km_between(map_center(page), HERE)
    check("前の地図で頼んだ「現在地へ」は持ち込まない（全国の図のまま・現在地も止まる）", away > 100 and found["30%"] >= 300 and here.get_attribute("aria-pressed") != "true", f"現在地から {away:.0f} km")
    check("画面のエラーなし", errors == [], str(errors[:3]))
    context.close()


def beside_chat(browser: Browser) -> None:
    print("== 縦のタブレットで、チャットと一緒に")
    context, page, errors = open_context(browser, {"width": 820, "height": 1180})
    page.goto(f"{BASE}/bus")
    wait_colors(page, SQUARES, LEFT_MAP, ["30%"], 100)
    page.get_by_role("button", name=CHAT).click()
    page.locator(BUS_FIRST).wait_for(timeout=WAIT_MS)
    page.get_by_placeholder(HEADER_SEARCH).fill("土佐清水市")
    page.keyboard.press("Enter")
    wait_until(page, lambda: params(page).get("m") == TOSA)
    page.wait_for_timeout(3_000)
    away = km_between(map_center(page), label_point(TOSA))
    check("チャットと札で地図がほとんど隠れる幅でも、選んだまちへ寄る", away < 60, f"まちから {away:.0f} km")
    check("画面のエラーなし", errors == [], str(errors[:3]))
    context.close()


def usual_map(browser: Browser) -> None:
    print("== ふだんの地図は前と同じ")
    context, page, errors = open_context(browser, WIDE)
    asked: list[str] = []
    page.on("request", lambda request: asked.append(request.url))
    page.goto(f"{BASE}/?m={TOSA}")
    page.locator('section[aria-label="このアプリでできること"]').wait_for(timeout=WAIT_MS)
    page.wait_for_timeout(5_000)
    check("バスのファイルも API も読まない（?m= があっても）", not any("/transit/" in url or "/api/transit" in url for url in asked), str([url for url in asked if "transit" in url][:3]))
    page.get_by_placeholder("駅名・住所で検索…").click()
    page.keyboard.type("島田市")
    check("ヘッダの検索も前と同じ（市区町村は出さない）", wait_until(page, lambda: page.get_by_text("該当する駅・町丁目がありません").count() == 1) and page.get_by_role("option").count() == 0)
    check("検索しても、バスのファイルは読まない", not any("/transit/" in url for url in asked))
    check("札も凡例も出ない・半径は出る", card(page).count() == 0 and page.locator('[aria-label*="半径"]').count() > 0)
    check("画面のエラーなし", errors == [], str(errors[:3]))
    context.close()


# --- チャット（AI を呼ばない、決まった質問で） -------------------------------------------------------------


def chat_of(page: Page) -> Locator:
    """チャットの中（広い画面は左の札、携帯は下のシート）。"""
    return page.locator('aside[aria-label="AI チャット"], [role="dialog"]').last


def last_answer(page: Page) -> Locator:
    """いちばん新しい答え（だれが書いたかの 1 行があるもの）。"""
    return chat_of(page).locator("div.mr-auto").filter(has_text=re.compile(f"{FROM_DATA}|AI ")).last


def ask(page: Page, question: str) -> float:
    """入力欄に打って送り、答えの文が出るまで待つ。かかった秒数。"""
    before = chat_of(page).get_by_text(FROM_DATA, exact=True).count()
    box = chat_of(page).get_by_label("チャット入力")
    box.fill(question)
    box.press("Enter")
    return answered(page, before)


def press(page: Page, name: str) -> float:
    """質問のボタンか候補を押し、答えが出るまで待つ。"""
    before = chat_of(page).get_by_text(FROM_DATA, exact=True).count()
    chat_of(page).get_by_role("button", name=name, exact=True).click()
    return answered(page, before)


def answered(page: Page, before: int) -> float:
    start = time.monotonic()
    wait_until(page, lambda: chat_of(page).get_by_text(FROM_DATA, exact=True).count() > before, 20)
    return time.monotonic() - start


def chat_rows(page: Page) -> list[list[str]]:
    """いちばん新しい表の行（下書きは、名前・人口・面積の行と、わけの行が交互）。"""
    table = chat_of(page).locator("table").last
    return table.evaluate("(table) => [...table.querySelectorAll('tbody tr')].map((row) => [...row.children].map((cell) => cell.innerText.replace(/\\s+/g, ' ').trim()))")


def chips(page: Page) -> list[str]:
    return [text for text in chat_of(page).locator("button.rounded-full").all_inner_texts() if text != "最新の回答へ"]


def spilling(page: Page) -> list[str]:
    """表の中で、列からはみ出している字（「分からない」が右の端を越えた・2027-01-01）。"""
    return chat_of(page).locator("table").last.evaluate(
        """(table) => { const right = table.getBoundingClientRect().right + 1; const over = [];
        for (const cell of table.querySelectorAll('th, td')) { const range = document.createRange(); range.selectNodeContents(cell);
          const text = range.getBoundingClientRect(), box = cell.getBoundingClientRect();
          if (text.width > 0 && (text.right > right || text.right > box.right + 1 || text.left < box.left - 1)) over.push(cell.innerText.trim()); }
        return over }"""
    )


def chatting(browser: Browser) -> None:
    print("== チャット（広い画面）")
    context, page, errors = open_context(browser, WIDE)
    context.grant_permissions(["clipboard-read", "clipboard-write"], origin=BASE)
    page.add_init_script("window.__printed = 0; window.print = () => { window.__printed += 1 }")
    sent: list[dict[str, Any]] = []
    page.on("request", lambda request: sent.append(json.loads(request.post_data or "{}")) if request.url.endswith("/api/chat") else None)
    town = open_town(page, TOSA)
    districts = api(f"/api/transit/municipalities/{TOSA}/districts")
    page.get_by_role("button", name=CHAT).click()
    first = chat_of(page).locator(BUS_FIRST)
    first.wait_for(timeout=WAIT_MS)
    check("最初の画面：まちの名前と、3 つの質問・自分の言葉の例", first.get_by_text(f"{town['nameJa']}のことを聞く").count() == 1 and [button for button in first.locator("li button").all_inner_texts()] == [ASK_LIST, ASK_DRAFT, ASK_FUTURE] and "自分の言葉でも聞けます" in first.inner_text(), str(first.locator("li button").all_inner_texts()))
    check("質問の送り先と、個人の情報を書かないでほしいこと", "Google の AI（Gemini）に送られます" in first.inner_text() and "個人の情報は書かないでください" in first.inner_text())
    check("何についての質問かを、入力欄の上に出す", chat_of(page).get_by_text(f"現在の対象：{town['nameJa']}").is_visible())
    check("最初の画面には、候補を重ねない", chips(page) == [], str(chips(page)))

    card(page).get_by_role("button", name="国の調査の下調べ用に、候補の一覧を下書きする").click()
    seconds = answered(page, 0)
    check("札のボタンで、下書きが出る（AI を待たない）", seconds < 5 and all(text in last_answer(page).inner_text() for text in districts["draftJa"]), f"{seconds:.1f} 秒")
    check("送ったのは、質問と、開いているまちのコード", sent[-1].get("bus") == {"municipality": TOSA} and sent[-1]["messages"][-1]["parts"][0]["text"] == ASK_DRAFT, str(sent[-1])[:120])
    shown = chat_rows(page)
    want = [[each["nameJa"], comma(each["people"]), f"{each['areaKm2']:g} km²"] for each in districts["districts"]]
    check("表：人の多い 8 地区の、人口・面積・わけが API と同じ", shown[0::2] == want[:8] and [row[0] for row in shown[1::2]] == [each["reasonJa"] for each in districts["districts"][:8]], str(shown[:2]))
    check("候補を選ぶのは市区町村だと、表の下に書く", "候補を選ぶのは市区町村です。" in last_answer(page).inner_text() and districts["notListedJa"] in last_answer(page).inner_text())
    chat_of(page).get_by_role("button", name=f"{districts['total']} 地区を見る").click()
    check("すべて見る", len(chat_rows(page)) == districts["total"] * 2, str(len(chat_rows(page))))
    check("字が列からはみ出さない", spilling(page) == [], str(spilling(page)[:3]))
    last_answer(page).get_by_role("button", name="コピー").click()
    check("コピー：貼れる形で、全部の地区", wait_until(page, lambda: last_answer(page).get_by_role("button", name="コピーしました").count() == 1) and (lambda lines: lines[0] == "地区\t人口\t面積（km²）\tわけ" and len(lines) == districts["total"] + 1)(page.evaluate("navigator.clipboard.readText()").split("\n")))
    with page.expect_download() as waiting:
        last_answer(page).get_by_role("link", name="CSV").click()
    table = list(csv.reader(io.StringIO(open(waiting.value.path(), encoding="utf-8-sig", newline="").read())))
    check("CSV：同じ地区", [row[3] for row in table[1:]] == [each["nameJa"] for each in districts["districts"]], waiting.value.suggested_filename)
    last_answer(page).get_by_role("button", name="印刷").click()
    paper = page.locator(".transit-print")
    check("印刷：下書きの題・書き込む欄・全部の地区", wait_until(page, lambda: page.evaluate("window.__printed") == 1) and (lambda text: "候補の一覧（下書き）" in text and "メモ" in text and "候補を選ぶのは市区町村です。" in text)(paper.text_content() or "") and paper.locator("tbody tr").count() == districts["total"])
    page.evaluate("window.dispatchEvent(new Event('afterprint'))")
    before = colors(page, CELLS, (0.32, 0.08, 0.68, 0.94))
    chat_of(page).locator("table").last.get_by_role("button", name="中浜", exact=True).click()
    page.wait_for_timeout(2_000)
    after = colors(page, CELLS, (0.32, 0.08, 0.68, 0.94))
    check("表の地区の名前を押すと、地図がそこへ寄り、札の一覧でも選ばれる", after["one"] > before["one"] * 2 and "bg-indigo-50" in (card(page).locator("tbody tr").filter(has_text="中浜").first.get_attribute("class") or ""), f"{before['one']} → {after['one']}")

    check("続けて聞ける候補（いま答えたものは出さない）", chips(page) == [ASK_FEW, ASK_SUNDAY, ASK_OVER75, ASK_FUTURE], str(chips(page)))
    press(page, ASK_FEW)
    fewest = api(f"/api/transit/municipalities/{TOSA}/districts?order=trips")
    check("候補を押すと、その並べ方の一覧", [row[0] for row in chat_rows(page)] == [each["nameJa"] for each in fewest["districts"][:8]] and "平日の本数の少ない順" in last_answer(page).inner_text())
    check("CSV は、表と同じ条件と並べ方", last_answer(page).get_by_role("link", name="CSV").get_attribute("href") == f"/api/transit/municipalities/{TOSA}/districts.csv?order=trips")
    check("一覧も、字が列からはみ出さない", spilling(page) == [], str(spilling(page)[:3]))
    page.route("**/districts?order=trips", lambda route: route.fulfill(status=502, json={"error": {"code": "UPSTREAM", "message": "読めない"}}))
    last_answer(page).get_by_role("button", name="印刷").click()
    check("印刷の中身を読めなければ、ボタンがそう言い、あとで戻る", wait_until(page, lambda: last_answer(page).get_by_role("button", name="印刷できません").count() == 1, 5) and wait_until(page, lambda: last_answer(page).get_by_role("button", name="印刷", exact=True).count() == 1, 5) and page.evaluate("window.__printed") == 1)
    page.unroute("**/districts?order=trips")
    ask(page, ASK_FUTURE)
    check("2050 年：図と、いまの路線のままの数だという断り", last_answer(page).locator("svg[role=img], svg").count() > 0 and "1 本も変わらなかったときの数です" in last_answer(page).inner_text() and f"2050 年には {town['oneLine']['byYear'][-1]['people']:,} 人" in last_answer(page).inner_text())

    length = page.evaluate("history.length")
    ask(page, "島田市で、バスが 1 路線だけの地区は？")
    check("ほかのまちを聞くと、そのまちが開く（履歴は 1 つだけ積む）", wait_until(page, lambda: params(page) == {"m": SHIMADA} and card(page).get_by_role("heading", name="島田市", exact=True).count() == 1) and page.evaluate("history.length") == length + 1, f"{page.url} {page.evaluate('history.length') - length}")
    check("一覧も、字が列からはみ出さない（時刻表の無い路線のあるまち）", chat_of(page).get_by_role("button", name=re.compile("地区を見る")).last.click() is None and "分からない" in str(chat_rows(page)) and spilling(page) == [], str(spilling(page)[:3]))
    page.go_back()
    check("戻る 1 回で、前のまちに戻る。候補は、まちに限らないものに替わる", wait_until(page, lambda: params(page) == {"m": TOSA}) and wait_until(page, lambda: chips(page) == [ASK_LIST, ASK_DRAFT, ASK_FUTURE, ASK_METHOD]), f"{page.url} {chips(page)}")
    chat_of(page).locator("table").last.get_by_role("button", name="伊太", exact=True).click()
    picked = card(page).locator("tbody tr").filter(has_text="伊太").first
    check("前の答えの表（ほかのまち）の地区を押すと、そのまちを開いてから、地区を選ぶ", wait_until(page, lambda: params(page) == {"m": SHIMADA} and "bg-indigo-50" in (picked.get_attribute("class") or "")), page.url)
    page.go_back()
    wait_until(page, lambda: params(page) == {"m": TOSA} and card(page).get_by_role("heading", name=town["nameJa"], exact=True).count() == 1)
    ask(page, "土佐清水市中浜で、バスが 1 路線だけの地区は？")
    page.wait_for_timeout(2_000)
    check("1 つの地区を聞くと、答えと一緒に、地図がその地区へ寄る", "中浜では" in last_answer(page).inner_text() and "bg-indigo-50" in (card(page).locator("tbody tr").filter(has_text="中浜").first.get_attribute("class") or ""))
    ask(page, "島田市伊太で、バスが 1 路線だけの地区は？")
    chosen = card(page).locator("tbody tr").filter(has_text="伊太").first
    opened = wait_until(page, lambda: params(page) == {"m": SHIMADA} and "bg-indigo-50" in (chosen.get_attribute("class") or ""))
    page.wait_for_timeout(2_500)
    near = colors(page, CELLS, (0.32, 0.08, 0.68, 0.94))
    check("開いていないまちの地区を聞くと、まちを開いてから、その地区へ寄る（まちの全体で止まらない）", opened and near["one"] > 60_000, f"{page.url} {near}")
    ask(page, "東町は、2050 年にはどうなる？")
    check("開いているまちの地区の名前は、よその似た名前のまち（熊本県玉東町）にしない", "静岡県島田市の東町で、" in last_answer(page).inner_text() and params(page) == {"m": SHIMADA}, f"{page.url} {last_answer(page).inner_text()[:80]}")
    chat_of(page).get_by_role("button", name="地図をリセット").click()
    check("地図をリセットすると、全国に戻る。まちのことを聞く候補は出さない", wait_until(page, lambda: params(page) == {}) and wait_until(page, lambda: chips(page) == [ASK_NATION, ASK_NATION_SUNDAY, ASK_METHOD]), f"{page.url} {chips(page)}")
    press(page, ASK_NATION)
    nation = api("/api/transit")
    check("全国の答えは、画面の数と同じ。表は出さない", nation["summaryJa"][0] in last_answer(page).inner_text() and last_answer(page).locator("table").count() == 0)
    ask(page, ASK_LIST)
    check("まちを開いていなければ、どのまちかを聞く", "どのまちのことですか？" in last_answer(page).inner_text())
    ask(page, "広島県三次市で、バスが 1 路線だけの地区は？")
    chat_of(page).get_by_role("button", name=re.compile("地区を見る")).last.click()
    longest = max((row[0] for row in chat_rows(page)), key=len)
    check("とても長い地区の名前も、列の中で折り返す", len(longest) >= 15 and spilling(page) == [], f"{longest} {spilling(page)[:3]}")
    chat_of(page).get_by_role("button", name="地図をリセット").click()
    wait_until(page, lambda: params(page) == {})
    chat_of(page).get_by_role("button", name="会話をクリア").click()
    check("会話をクリアすると、全国の最初の画面", chat_of(page).locator(BUS_FIRST).locator("li button").all_inner_texts() == [ASK_NATION, ASK_NATION_SUNDAY, ASK_METHOD])
    partly = open_town(page, NAKATSUGAWA)
    page.get_by_role("button", name=CHAT).click()
    chat_of(page).locator(BUS_FIRST).wait_for(timeout=WAIT_MS)
    ask(page, "このまちで、日曜に 1 本も来ない地区は？")
    chat_of(page).get_by_role("button", name=re.compile("地区を見る")).last.click()
    whole = {each["nameJa"]: each["people"] for each in partly["districts"]}
    some = [each for each in api(f"/api/transit/municipalities/{NAKATSUGAWA}/districts?sunday=none")["districts"] if each["wholePeople"] is not None]
    under = [row[0] for row in chat_rows(page) if "人のうち" in row[0]]
    check("地区の一部だけが条件に合う行は、札の一覧と同じ、地区の全部の人の数も書く", len(some) > 0 and under == [f"{each['nameJa']} {whole[each['nameJa']]:,} 人のうち" for each in some] and spilling(page) == [], str(under))
    last_answer(page).get_by_role("button", name="印刷").click()
    wait_until(page, lambda: page.locator(".transit-print tbody tr").count() > 0)
    paper = page.locator(".transit-print").text_content() or ""
    check("印刷した紙にも、条件・地区の数と、地区の全部の人の数", "条件：日曜に 1 本も来ない" in paper and "地区・" in paper and all(f"{whole[each['nameJa']]:,} 人のうち" in paper for each in some), paper[:60])
    page.evaluate("window.dispatchEvent(new Event('afterprint'))")
    for code, example, questions in ((SHINJUKU, "島田市で、日曜に来ない地区は？", [ASK_LIST, ASK_METHOD, ASK_NATION]), (TOTSUKAWA, "75 歳以上が半分以上の地区だけで、候補の一覧を作って", [ASK_LIST, ASK_DRAFT, ASK_FUTURE])):
        name = open_town(page, code)["nameJa"]
        page.get_by_role("button", name=CHAT).click()
        first = chat_of(page).locator(BUS_FIRST)
        wait_until(page, lambda first=first, name=name: first.get_by_text(f"{name}のことを聞く").count() == 1)
        check(f"まちの様子に合わせた質問と例：{name}", first.locator("li button").all_inner_texts() == questions and first.get_by_role("button", name=example, exact=True).count() == 1, str(first.locator("button").all_inner_texts()))
    check("画面のエラーなし", errors == [], str(errors[:3]))
    context.close()


def stream(*parts: dict[str, Any]) -> str:
    """`/api/chat` の応答の形（SSE）。"""
    return "".join(f"data: {json.dumps(part, ensure_ascii=False)}\n\n" for part in ({"type": "start"}, *parts, {"type": "finish"})) + "data: [DONE]\n\n"


def chat_origins(browser: Browser) -> None:
    print("== チャット（だれが書いたか・失敗の文）")
    context, page, errors = open_context(browser, WIDE)
    replies: list[str] = []
    page.route("**/api/chat", lambda route: route.fulfill(status=200, headers={"content-type": "text/event-stream", "x-vercel-ai-ui-message-stream": "v1"}, body=replies.pop(0)))
    open_town(page, TOSA)
    page.get_by_role("button", name=CHAT).click()
    chat_of(page).locator(BUS_FIRST).wait_for(timeout=WAIT_MS)
    box = chat_of(page).get_by_label("チャット入力")
    words = {"ai": "AI の答え・数字は元のデータと照合済み", "read": "AI が質問を読み、元のデータから直接作った答え", "data": FROM_DATA}
    for origin, label in words.items():
        replies.append(stream({"type": "text-start", "id": "a"}, {"type": "text-delta", "id": "a", "delta": f"答え {origin}"}, {"type": "text-end", "id": "a"}, {"type": "data-origin", "id": "origin", "data": origin}))
        box.fill(f"質問 {origin}")
        box.press("Enter")
        check(f"答えの下の 1 行：{label}", wait_until(page, lambda label=label: chat_of(page).get_by_text(label, exact=True).count() == 1))
    check("バスの画面では、バスの地図への入口は出さない", chat_of(page).get_by_role("link", name=re.compile("バスの地図を開く")).count() == 0)
    shown = {"type": "data-map", "id": "map", "data": {"messages": [], "mapActions": [{"type": "showMunicipality", "code": SHIMADA, "districtJa": None}], "panels": []}}
    length = page.evaluate("history.length")
    replies.append(stream(shown, shown, {"type": "text-start", "id": "a"}, {"type": "text-delta", "id": "a", "delta": "島田市では…"}, {"type": "text-end", "id": "a"}, shown, {"type": "data-origin", "id": "origin", "data": "ai"}))
    box.fill("島田市は？")
    box.press("Enter")
    opened = wait_until(page, lambda: params(page) == {"m": SHIMADA})
    page.wait_for_timeout(800)
    check("AI の答えが、まちを開く操作を何度送っても、積む履歴は 1 つ", opened and page.evaluate("history.length") == length + 1, f"{page.url} {page.evaluate('history.length') - length}")
    top = api(f"/api/transit/municipalities/{FUJIEDA}/districts?limit=5")
    table = {"type": "busDistricts", "title": "藤枝市：候補の一覧（下書き）", "draft": True, "code": FUJIEDA, "nameJa": "藤枝市", "conditionsJa": None, "orderJa": top["orderJa"], "countJa": f"{top['total']} 地区のうち、{top['orderJa']}に 5 地区・{top['shown']['peopleJa']}", "total": top["total"], "listed": 5, "rows": [{"nameJa": each["nameJa"], "people": each["people"], "over75Ja": each["over75"]["shareJa"], "areaKm2": each["areaKm2"], "linesJa": [line["nameJa"] for line in each["lines"]], "weekdayTripsJa": each["weekdayTripsJa"], "reasonJa": each["reasonJa"], "wholePeople": None, "partlyJa": None, "lon": each["lon"], "lat": each["lat"]} for each in top["districts"]], "notesJa": [], "queryString": "?limit=5"}
    context.grant_permissions(["clipboard-read", "clipboard-write"], origin=BASE)
    replies.append(stream({"type": "data-map", "id": "map", "data": {"messages": [], "mapActions": [], "panels": [table]}}, {"type": "text-start", "id": "a"}, {"type": "text-delta", "id": "a", "delta": "5 地区の下書き"}, {"type": "text-end", "id": "a"}, {"type": "data-origin", "id": "origin", "data": "read"}))
    box.fill("人の多い順に 5 地区だけで、候補の一覧を作って")
    box.press("Enter")
    wait_until(page, lambda: chat_of(page).get_by_text("5 地区の下書き").count() == 1)
    answer = last_answer(page)
    answer.get_by_role("button", name="コピー").click()
    wait_until(page, lambda: answer.get_by_role("button", name="コピーしました").count() == 1)
    copied = page.evaluate("navigator.clipboard.readText()").split("\n")
    rows_of_file = list(csv.reader(io.StringIO(urllib.request.urlopen(f"{BASE}{answer.get_by_role('link', name='CSV').get_attribute('href')}").read().decode("utf-8-sig"))))
    check("「5 地区だけ」の下書き：見出し・コピー・CSV のどれも、全部のうちの 5 地区だと分かる", table["countJa"] in answer.inner_text() and copied[-1] == f"（{top['total']} 地区のうち、人の多い順に 5 地区）" and len(rows_of_file) == 6 and rows_of_file[1][-1].startswith(f"{top['total']} 地区のうち、人の多い順に 5 地区。") and "CSV にあります" not in answer.inner_text(), f"{copied[-1]} {len(rows_of_file)}")
    failed = "バスのデータを読めませんでした。少し時間をおいて再度お試しください。"
    replies.append(stream({"type": "error", "errorText": failed}))
    box.fill("質問")
    box.press("Enter")
    check("データを読めなかったら、そう言う", wait_until(page, lambda: page.get_by_role("alert").filter(has_text=failed).count() == 1))
    check("画面のエラーなし", errors == [], str(errors[:3]))
    context.close()


#: 間をあけて届く答え（`/api/chat` だけを差し替える。Playwright の代わりの応答は、少しずつ送れない）。
SLOW_ANSWER = """([first, second, waitMs]) => {
  const original = window.fetch.bind(window), encoder = new TextEncoder()
  window.fetch = async (input, init) => {
    if (!String(input?.url ?? input).endsWith('/api/chat')) return original(input, init)
    const body = new ReadableStream({ async start(controller) {
      controller.enqueue(encoder.encode(first))
      await new Promise((resolve) => setTimeout(resolve, waitMs))
      controller.enqueue(encoder.encode(second)); controller.close() } })
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' } })
  }
}"""


def opening(*codes: str) -> dict[str, Any]:
    """まちを開く地図の操作（答えが送るもの）。"""
    return {"type": "data-map", "id": "map", "data": {"messages": [], "mapActions": [{"type": "showMunicipality", "code": code, "districtJa": None} for code in codes], "panels": []}}


def leave_while_waiting(browser: Browser) -> None:
    """答えを待つあいだに、別のまち・全国へ移る（移った先にいて、履歴も壊れない）。"""
    done = stream({"type": "text-start", "id": "a"}, {"type": "text-delta", "id": "a", "delta": "島田市では…"}, {"type": "text-end", "id": "a"}, opening(SHIMADA), {"type": "data-origin", "id": "origin", "data": "ai"})
    for name, first, goal in (("答えを待つあいだに別のまちへ移ったら、届いた答えで引き戻さない", stream(), {"m": KOHOKU}), ("表が先に届いていても、移った先の履歴を上書きしない", stream(opening(SHIMADA)), {"m": KOHOKU}), ("全国へ戻っていても、引き戻さない", stream(), {})):
        context, page, errors = open_context(browser, WIDE)
        open_town(page, SHIMADA)
        page.get_by_role("button", name=CHAT).click()
        chat_of(page).locator(BUS_FIRST).wait_for(timeout=WAIT_MS)
        page.evaluate(SLOW_ANSWER, [first.replace('data: {"type": "finish"}\n\n', "").replace("data: [DONE]\n\n", ""), done.replace('data: {"type": "start"}\n\n', ""), 4_000])
        box = chat_of(page).get_by_label("チャット入力")
        box.fill("このまちはどう？")
        box.press("Enter")
        if goal == {}:
            chat_of(page).get_by_role("button", name="地図をリセット").click()
        else:
            header = page.get_by_placeholder(HEADER_SEARCH)
            header.fill("港北区")
            page.get_by_role("option").filter(has_text="港北区").first.click()
        moved = wait_until(page, lambda goal=goal: params(page) == goal, 3)
        wait_until(page, lambda: chat_of(page).get_by_text("島田市では…").count() == 1, 10)
        page.wait_for_timeout(700)
        check(name, moved and params(page) == goal, f"{moved} {page.url}")
        page.go_back()
        check("戻ると、はじめのまち（移った先が、履歴から消えない）", wait_until(page, lambda: params(page) == {"m": SHIMADA}, 3), page.url)
        check("画面のエラーなし", errors == [], str(errors[:3]))
        context.close()


def close_while_waiting(browser: Browser) -> None:
    """携帯で、答えを待つあいだにチャットを閉じ、別のまちへ移る（閉じたチャットに届いた答えが、移った先から引き戻さない）。"""
    done = stream({"type": "text-start", "id": "a"}, {"type": "text-delta", "id": "a", "delta": "横浜市港北区では…"}, {"type": "text-end", "id": "a"}, opening(KOHOKU), {"type": "data-origin", "id": "origin", "data": "ai"})
    for name, moves, goal in (("携帯：チャットを閉じて別のまちへ移ったら、あとから届いた答えで引き戻さない", True, TOSA), ("携帯：チャットを閉じただけなら、聞いたまちが開く", False, KOHOKU)):
        context, page, errors = open_context(browser, PHONE, phone=True)
        open_town(page, SHIMADA)
        page.get_by_role("button", name=CHAT).click()
        chat_of(page).locator(BUS_FIRST).wait_for(timeout=WAIT_MS)
        page.evaluate(SLOW_ANSWER, ['data: {"type": "start"}\n\n', done.replace('data: {"type": "start"}\n\n', ""), 6_000])
        box = chat_of(page).get_by_label("チャット入力")
        box.fill("横浜市港北区はどう？")
        box.press("Enter")
        chat_of(page).get_by_role("button", name="チャットを閉じる").click()
        wait_until(page, lambda: page.get_by_label("チャット入力").count() == 0, 3)
        if moves:
            header = page.get_by_placeholder(HEADER_SEARCH)
            header.fill("土佐清水市")
            page.get_by_role("option").filter(has_text="土佐清水市").first.click()
            wait_until(page, lambda: params(page) == {"m": TOSA}, 3)
        page.wait_for_timeout(7_000)
        check(name, params(page) == {"m": goal}, page.url)
        check("画面のエラーなし", errors == [], str(errors[:3]))
        context.close()


def chat_slowly(browser: Browser) -> None:
    print("== チャット（答えが少しずつ届くとき）")
    leave_while_waiting(browser)
    close_while_waiting(browser)
    for name, back in (("2 つのまちを比べる答えは、あとのまちを開き、積む履歴は 1 つ", False), ("答えの途中で「戻る」を押したら、そのあと届いた操作で、戻った先を上書きしない", True)):
        context, page, errors = open_context(browser, WIDE)
        page.goto(f"{BASE}/bus")
        wait_until(page, lambda: card(page).count() == 1)
        open_town(page, TOSA)
        page.get_by_role("button", name=CHAT).click()
        chat_of(page).locator(BUS_FIRST).wait_for(timeout=WAIT_MS)
        whole = stream(opening(SHIMADA), {"type": "marker"}, opening(SHIMADA, KOHOKU), {"type": "text-start", "id": "a"}, {"type": "text-delta", "id": "a", "delta": "くらべると…"}, {"type": "text-end", "id": "a"}, {"type": "data-origin", "id": "origin", "data": "ai"})
        first, second = whole.split('data: {"type": "marker"}\n\n')
        page.evaluate(SLOW_ANSWER, [first, second, 2_500])
        length = page.evaluate("history.length")
        chat_of(page).get_by_label("チャット入力").fill("島田市と横浜市港北区を比べて")
        page.keyboard.press("Enter")
        chat_of(page).get_by_label("チャット入力").press("Enter")
        opened = wait_until(page, lambda: params(page) == {"m": SHIMADA}, 2)
        if back:
            page.go_back()
        wait_until(page, lambda: chat_of(page).get_by_text("くらべると…").count() == 1, 8)
        page.wait_for_timeout(700)
        if back:
            check(name, opened and params(page) == {"m": TOSA}, page.url)
        else:
            check(name, opened and params(page) == {"m": KOHOKU} and page.evaluate("history.length") == length + 1, f"{page.url} {page.evaluate('history.length') - length}")
        check("画面のエラーなし", errors == [], str(errors[:3]))
        context.close()


def chat_on_usual_map(browser: Browser) -> None:
    print("== ふだんの地図のチャットで、バスのことを聞く")
    context, page, errors = open_context(browser, WIDE)
    sent: list[dict[str, Any]] = []
    page.on("request", lambda request: sent.append(json.loads(request.post_data or "{}")) if request.url.endswith("/api/chat") else None)
    page.goto(f"{BASE}/")
    page.locator('section[aria-label="このアプリでできること"]').wait_for(timeout=WAIT_MS)
    check("最初の画面は、前と同じ（バスの質問は出さない）", page.locator(BUS_FIRST).count() == 0)
    ask(page, "島田市で、バスが 1 路線だけの地区は？")
    check("送るものに、バスの画面の様子は付けない", "bus" not in sent[-1], str(list(sent[-1])))
    answer = last_answer(page)
    link = answer.get_by_role("link", name=re.compile("バスの地図を開く"))
    check("答えの下に、そのまちのバスの地図への入口", link.get_attribute("href") == f"/bus?m={SHIMADA}")
    check("表は出るが、地図へ寄せるボタンと印刷は出さない", answer.locator("table").count() == 1 and answer.locator("table button").count() == 0 and answer.get_by_role("button", name="印刷").count() == 0)
    check("答えの地図の操作で、ふだんの地図は動かない", params(page) == {} and path_of(page) == "/")
    chip = "島田市は、2050 年にはどうなる？"
    check("候補には、まちの名前が入る", all("島田市" in text for text in chips(page)), str(chips(page)))
    ask(page, chip)
    check("続けて押す候補も、バスの答え", "静岡県島田市の、バスが 1 路線だけの場所に住む人は" in last_answer(page).inner_text())
    last_answer(page).get_by_role("link", name=re.compile("バスの地図を開く")).click()
    check("入口から、そのまちのバスの地図へ", wait_until(page, lambda: path_of(page) == "/bus" and params(page) == {"m": SHIMADA} and card(page).get_by_role("heading", name="島田市", exact=True).count() == 1), page.url)
    check("画面のエラーなし", errors == [], str(errors[:3]))
    context.close()


def chat_on_phone(browser: Browser) -> None:
    for name, size in (("390×664", PHONE), ("375×553", SMALL)):
        print(f"== チャット（携帯 {name}）")
        context, page, errors = open_context(browser, size, phone=True)
        open_town(page, SHIMADA)
        page.wait_for_timeout(1_500)
        page.get_by_role("button", name=CHAT).click()
        first = chat_of(page).locator(BUS_FIRST)
        first.wait_for(timeout=WAIT_MS)
        page.wait_for_timeout(700)
        bottom = (chat_of(page).get_by_label("チャット入力").bounding_box() or {"y": 0, "height": 0})
        buttons = [button.bounding_box() or {"y": 0, "height": 0} for button in first.locator("li button").all()]
        check("開いてすぐ、3 つの質問と入力欄が見える", bottom["y"] + bottom["height"] <= size["height"] and all(box["y"] + box["height"] <= bottom["y"] for box in buttons), f"{[round(box['y'] + box['height']) for box in buttons]} 入力欄 {bottom['y']:.0f}")
        press(page, ASK_DRAFT)
        page.wait_for_timeout(900)
        edge = (chat_of(page).get_by_text("現在の対象：", exact=False).bounding_box() or {"y": 0})["y"]
        # 背の低い携帯では、答えの文だけで埋まる（表は送って見る）
        what, target = ("表のはじめ", chat_of(page).locator("table thead").last) if size is PHONE else ("答えのはじめの文", last_answer(page).locator("p").first)
        box = target.bounding_box() or {"y": 9_999, "height": 0}
        check(f"下書きの答えは、{what}まで見えている", 0 < box["y"] and box["y"] + box["height"] <= edge, f"{box['y']:.0f}〜{box['y'] + box['height']:.0f} / {edge:.0f}")
        check("字が列からはみ出さず、画面も横にはみ出さない", spilling(page) == [] and page.evaluate("document.documentElement.scrollWidth <= window.innerWidth"), str(spilling(page)[:3]))
        check("携帯では、印刷を出さない", not last_answer(page).get_by_role("button", name="印刷").is_visible())
        chat_of(page).locator("table").last.get_by_role("button", name="伊太", exact=True).tap()
        half = lambda: (chat_of(page).bounding_box() or {"y": 0})["y"] > size["height"] * 0.55  # noqa: E731
        check("地区の名前を押すと、チャットが半分に下がって、地図が見える", wait_until(page, half, 4), str(chat_of(page).bounding_box()))
        page.wait_for_timeout(1_500)
        found = colors(page, CELLS, (0.0, 0.17, 1.0, 0.6))
        check("地図は、その地区へ寄っている（1 路線だけの色が大きい）", found["one"] > 8_000, str(found))
        check("会話は残っている", last_answer(page).count() == 1)
        check("画面のエラーなし", errors == [], str(errors[:3]))
        context.close()


# --- 携帯 ------------------------------------------------------------------------------------------------


def press_long(page: Page, x: float, y: float) -> None:
    """指で長押しして離す（離した指が出す click も待つ）。"""
    client = page.context.new_cdp_session(page)
    client.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": x, "y": y}]})
    page.wait_for_timeout(900)
    client.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
    wait_until(page, lambda: "pt" in params(page), 5)
    page.wait_for_timeout(700)


def place_under(page: Page, spot: tuple[float, float], zoom: float) -> tuple[float, float]:
    """画面の `spot`（px）の下の経度・緯度（地図の中心とズームから、メルカトルで計る）。"""
    lon, lat = map_center(page)
    size = page.viewport_size or PHONE
    world = 512 * 2**zoom
    y = math.log(math.tan(math.pi / 4 + math.radians(lat) / 2)) - (spot[1] - size["height"] / 2) * 2 * math.pi / world
    return lon + (spot[0] - size["width"] / 2) * 360 / world, math.degrees(2 * math.atan(math.exp(y)) - math.pi / 2)


def phone(browser: Browser) -> None:
    for name, size in (("390×664", PHONE), ("375×553", SMALL)):
        print(f"== 携帯（{name}）")
        context, page, errors = open_context(browser, size, phone=True)
        page.goto(f"{BASE}/bus")
        card(page).wait_for(timeout=WAIT_MS)
        height, width = size["height"], size["width"]
        sheet = card(page).bounding_box() or {"y": 0, "height": 0}
        check("札は画面の下半分", abs(sheet["y"] - height / 2) <= 2 and abs(sheet["y"] + sheet["height"] - height) <= 2, str(sheet))
        box = card(page).get_by_placeholder(SEARCH).bounding_box() or {"y": 0, "height": 0}
        check("開いてすぐ、入力欄が見える", box["y"] + box["height"] <= height + (0 if height > 600 else 12), f"下端 {box['y'] + box['height']:.0f} / {height}")
        legend = page.get_by_text("1 路線だけの場所の人", exact=True).first
        credit = page.locator(".maplibregl-ctrl-attrib").bounding_box() or {"y": 0, "height": 0}
        check("地図の上に、色の見方と地図の出典が見える", legend.is_visible() and credit["height"] > 0 and credit["y"] + credit["height"] <= sheet["y"], str(credit))
        found = wait_colors(page, SQUARES, (0.34, 0.12, 1.0, 0.45), ["30%", "10%"], 60)
        check("全国の図が見える", found["30%"] >= 60 and found["10%"] >= 60, str(found))
        check("横にはみ出さない", page.evaluate("document.documentElement.scrollWidth <= window.innerWidth"))
        for dx, dy in ((0.5, 0.31), (0.55, 0.28), (0.45, 0.33), (0.6, 0.25)):
            spot = (width * dx, height * dy)
            page.goto(f"{BASE}/bus")
            wait_colors(page, SQUARES, (0.34, 0.12, 1.0, 0.45), ["30%"], 60)
            page.wait_for_timeout(1_000)  # 駅の一覧が届くと、長押しも効く
            press_long(page, *spot)
            pressed = params(page)
            place = tuple(float(value) for value in pressed.get("pt", "0,0").split(","))
            page.goto(f"{BASE}/bus")
            wait_colors(page, SQUARES, (0.34, 0.12, 1.0, 0.45), ["30%"], 60)
            page.touchscreen.tap(*spot)
            page.wait_for_timeout(1_500)
            stayed = "m" not in params(page)
            moved = km_between(place_under(page, spot, zoom=7.6), (place[0], place[1]))
            page.touchscreen.tap(*spot)
            if wait_until(page, lambda: "m" in params(page), 1.5):
                break  # 開かなければ、指の下に人の住む四角が無かった。別の所で試す
        check("長押しは、地点を選ぶ（指を離しても、まちは開かない）", "pt" in pressed and "m" not in pressed, str(pressed))
        check("引いた地図を押しても、まちは開かず、先に寄る（押した所は、指の下から動かない）", stayed and moved < 15, f"{moved:.1f} km（引いた地図の 1px は約 10km）")
        opened = params(page).get("m")
        away = km_between(label_point(opened), (place[0], place[1])) if opened else math.inf
        check("同じ所をもう一度押すと、そこのまちが開く", away < 45, f"{opened}・{away:.0f} km")
        page.goto(f"{BASE}/bus?m=99999")
        check("開けないまちの代わりの全国の図には、全国の凡例を添える", wait_until(page, lambda: page.get_by_text("1 路線だけの場所の人", exact=True).count() == 1 and page.get_by_text("1 路線だけの場所の人", exact=True).is_visible()) and page.locator("[data-transit-strip]").count() == 0)
        page.goto(f"{BASE}/bus?color=pop_gr_2020_2015_1km&colorIn=muni:14130")
        legend = page.locator('section[aria-label="色分けの凡例"]')
        legend.wait_for(timeout=WAIT_MS)
        check("駅の色分けのあいだは札を隠し、色分けの凡例が見える", card(page).count() == 0 and legend.is_visible())
        if height > 600:
            open_town(page, SHIMADA)
            page.wait_for_timeout(3_000)
            dots = station_dots(page, (10, 110, 380, 300))
            press_long(page, *(dots[0] if dots else (195, 200)))
            check("まちの地図の駅の上を長押ししても、駅ではなく地点を選ぶ", len(dots) > 0 and "pt" in params(page) and "grp" not in params(page), f"{dots[:3]} {page.url}")
        page.goto(f"{BASE}/bus")
        handle = card(page).get_by_role("button", name="札を広げる")
        handle.click()
        check("つまみで広がり、もう一度でたたむ", wait_until(page, lambda: (card(page).bounding_box() or {"height": 0})["height"] > height * 0.85) and (card(page).get_by_role("button", name="札をたたむ").click() or wait_until(page, lambda: abs((card(page).bounding_box() or {"height": 0})["height"] - height / 2) <= 2)))
        card(page).get_by_placeholder(SEARCH).tap()
        check("入力欄に触れると、札が広がる（キーボードに隠れない）", wait_until(page, lambda: (card(page).bounding_box() or {"height": 0})["height"] > height * 0.85))
        page.keyboard.type("土佐清水")
        option = card(page).get_by_role("option").first
        option.wait_for(timeout=WAIT_MS)
        place = option.bounding_box() or {"y": height}
        check("候補が、キーボードの上に出る", place["y"] + 36 <= height * 0.6 if height > 600 else place["y"] <= height * 0.72, f"{place['y']:.0f}")
        option.tap()
        check("選ぶと、札は半分に戻り、まちの地図が見える", wait_until(page, lambda: params(page).get("m") == TOSA) and wait_until(page, lambda: abs((card(page).bounding_box() or {"height": 0})["height"] - height / 2) <= 2))
        found = wait_colors(page, {**CELLS}, (0.0, 0.17, 1.0, 0.45), ["one", "booked"], 40)
        check("まちの色が、凡例の下に見える", found["one"] >= 40 and found["booked"] >= 40, str(found))
        check("分け方の凡例が地図の上に見える", page.locator("[data-transit-strip]").is_visible() and "見つからない" in page.locator("[data-transit-strip]").inner_text())
        card(page).get_by_role("button", name="札を広げる").click()
        wait_until(page, lambda: (card(page).bounding_box() or {"height": 0})["height"] > height * 0.85)
        card(page).get_by_role("button", name="中浜", exact=True).tap()
        check("地区の名前を押すと、札がたたまれて地図が見える", wait_until(page, lambda: abs((card(page).bounding_box() or {"height": 0})["height"] - height / 2) <= 2))
        check("印刷は出さない（CSV は出す）", card(page).get_by_role("button", name="印刷").count() == 0 or not card(page).get_by_role("button", name="印刷").is_visible())
        page.get_by_role("button", name=CHAT).click()
        check("チャットを開くと、札は隠れる", wait_until(page, lambda: card(page).count() == 0))
        check("画面のエラーなし", errors == [], str(errors[:3]))
        context.close()


def main() -> int:
    steps: dict[str, Callable[..., None]] = {
        "nation": nation_wide, "pointing": nation_pointing, "search": searching, "town": town_values, "table": town_table, "print": printing,
        "special": special_towns, "header": header_search, "together": together, "station": station_first, "maps": between_maps, "tablet": beside_chat, "usual": usual_map, "phone": phone,
        "chat": chatting, "chat-origin": chat_origins, "chat-slow": chat_slowly, "chat-usual": chat_on_usual_map, "chat-phone": chat_on_phone,
    }
    print(f"BASE={BASE}")
    if ONLY is None:
        nation_first_html()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        for name, step in steps.items():
            if ONLY in (None, name):
                step(browser)
        browser.close()
    print(f"\n==== {len(failures)} failed ====")
    for failure in failures:
        print(f"  ✗ {failure}")
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())

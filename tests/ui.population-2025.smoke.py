#!/usr/bin/env python3
"""2025 年の人口の画面を実ブラウザで確かめる（2026-12-23・`docs/261222_PLAN_population_2025_update.md` §6・§13・§18・PR-2）。

使い方:
    pnpm build && pnpm start -p 3399     # 別プロセスで（本物の DB を使う。2025 年の人口を投入済みであること）
    pip install playwright && playwright install chromium
    python3 tests/ui.population-2025.smoke.py [出力ディレクトリ] [BASE]

国の 2025 年のメッシュが出るまで、駅・地点・沿線の 2025 年は当サイトで割り振った値。値のすぐ下の 1 行（駅の概要・エリアの図・地点の
カード）は `ui.station-profile`・`ui.area-summary`・`ui.point-area` が見る。ここは、ほかのスモークが見ない所を見る。

## 見ること（1440・1024・390）

1. 人口タブの推移の図（勝どき）：2025 年に乗せると、実績の値の下の 2 行に作り方が出る。字は図の端で切れない。推計の値には付かない
2. 参考値の印：桃山台の 1km だけ、図の下に ⚠ の 1 行。印の無い 2km では消える
3. 既定と指標の一覧（1440 だけ）：ランキング・散布を開くと 2020→2025 年（PR-3）。人口・人口増減率とも 2025 年が先頭。「人口」を選び直した
   既定は 2025 年
4. 2020 年より後に人が住んだ所（晴海の、選手村だった街区・地点のカード）：500m は 2025 年の人口だけ（「2050年 0 人」と言わない）で、
   エリアの図は推計と年齢が無い理由を言う。1km は、推計（2020年比で増える）が 2025 年の人口より少ないので、推計の土台が 2020 年だと断る
5. 画面のどこにも「2025 年は無い」「未公表」が無い・横にはみ出さない・画面のエラーなし
6. もとの国勢調査の年に人のいなかった駅（2026-12-24・計画書 §20）：双葉の 1km は実績の線だけで、推計と年齢が無い理由を 1 行で言う
   （「2050年 0 人」の線も、0 人の年齢の図も出さない）。5km に変えると、推計と年齢が出て、その 1 行は消える。浪江の 10km は R6 だけで、
   「H30推計は…-100.0% 乖離」と言わない。2 人から 0 人になる推計（土合）は、そのまま出す
7. 推計が 2025 年の人口と食い違う駅（計画書 §20）：安比高原の 1km（5 人 → 2025年 406 人・推計は 2050年 0 人）と堺筋本町では、推計が
   2025 年を反映していないと 1 行で言う。ふつうの駅（勝どき）には出さない
"""

import re
import sys
from urllib.parse import parse_qs, quote, urlparse

from playwright.sync_api import Browser, BrowserContext, Locator, Page, sync_playwright

OUT = sys.argv[1] if len(sys.argv) > 1 else "."
BASE = sys.argv[2] if len(sys.argv) > 2 else "http://localhost:3399"

VIEWPORTS = {
    "wide": {"width": 1440, "height": 900},
    "mid": {"width": 1024, "height": 800},
    "phone": {"width": 390, "height": 844},
}
WAIT_MS = 40_000
SETTLE_MS = 1_500

KACHIDOKI = "勝どき#0"
#: 1km だけ参考値の印（`pop_pooled_2025_1km`）が 1 の駅。
MOMOYAMADAI = "桃山台#0"
#: 2020 年（R6 推計と年齢のもとの年）に 1km 圏の人口が 0 人の駅・2015 年（H30 推計のもとの年）だけ 0 人の駅（10km 圏）・2 人いた駅。
FUTABA, NAMIE, DOAI = "双葉#0", "浪江#0", "土合#0"
#: 2020 年から大きく動いた駅（5 人 → 406 人）・増える推計が 2025 年の人口より少ない駅（どちらも 1km 圏）。
APPI, SAKAISUJI = "安比高原#0", "堺筋本町#0"
#: 晴海の、東京 2020 大会の選手村だった街区（2020 年の人口は 0 人）。
HARUMI = (139.77656, 35.64688)
CARD = "aside[aria-label='選んだ地点']"
#: カタログの文（`pipeline/pop_2025_wording.py`）と、推計の土台の断り（`src/domain/area-summary/totals.ts`）。
PROVISIONAL_JA = "2025年は国勢調査の小地域の人口を当サイトで割り振った値です。"
FLAG_LINE_JA = "2025年の人口：この駅の周りは町の番号や区切りが変わったため、参考値です"
NO_PROJECTION_JA = "将来推計人口と、2020年以降の年齢別の人口は無い（2020年に人が住んでいなかったため）"
#: 推計が 2025 年の人口と食い違う駅だけに出る 1 行（文は区域・地点の値の下と同じ・`futureBaseNoteJa`）。
NOT_REFLECTED_JA = "R6推計：2020年の人口をもとにした推計で、2025年の人口は反映していません"
FUTURE_BASE_JA = "2020年の人口をもとにした推計で、2025年の人口は反映していません。"
NO_BASE_JA = "将来推計人口と年齢（2020 年に人の住んでいた区画だけにある統計）は無い。"
#: ツールチップの字が収まる余白（字の幅の測り方の揺れ・px）。
EDGE_SLACK_PX = 1

#: canvas に描いた字を、位置と幅つきで残す（canvas の CSS 座標・`ui.condo.smoke.py` と同じ作法）。
CAPTURE_SCRIPT = """
(() => {
  const original = CanvasRenderingContext2D.prototype.fillText;
  window.__texts = [];
  CanvasRenderingContext2D.prototype.fillText = function (text, x, y, ...rest) {
    const t = this.getTransform();
    const ratio = window.devicePixelRatio || 1;
    const width = this.measureText(String(text)).width * t.a / ratio;
    const left = (t.a * x + t.e) / ratio;
    window.__texts.push({ text: String(text), left, right: left + width, align: this.textAlign, canvas: this.canvas });
    return original.call(this, text, x, y, ...rest);
  };
})();
"""

failures: list[str] = []


def check(label: str, condition: bool, detail: str = "") -> None:
    print(f"  {'OK  ' if condition else 'FAIL'} {label}" + (f" — {detail}" if detail else ""))
    if not condition:
        failures.append(f"{label}{' — ' + detail if detail else ''}")


def open_page(browser: Browser, viewport: dict) -> tuple[BrowserContext, Page, list[str]]:
    phone = viewport["width"] < 640
    context = browser.new_context(viewport=viewport, is_mobile=phone, has_touch=phone, device_scale_factor=2)
    context.add_init_script(CAPTURE_SCRIPT)
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    return context, page, errors


def detail_root(page: Page) -> Locator:
    """駅詳細（広い画面は右のパネル・携帯はシート）。"""
    return page.locator("aside, [role='dialog']").filter(has=page.locator("button.border-b-2")).first


def goto(page: Page, query: str, text: str) -> None:
    """開いて、その字が出るまで待つ（地図のタイルは外のサーバなので、通信が静かになるのは待たない）。"""
    page.goto(f"{BASE}/?{query}", wait_until="domcontentloaded")
    page.get_by_text(text).first.wait_for(state="visible", timeout=WAIT_MS)
    page.wait_for_timeout(SETTLE_MS)


def overflows(page: Page) -> bool:
    return bool(page.evaluate("() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1"))


def texts_on(page: Page, canvas: Locator) -> list[dict]:
    handle = canvas.element_handle()
    return page.evaluate(
        "(c) => window.__texts.filter((t) => t.canvas === c).map(({ text, left, right, align }) => ({ text, left, right, align }))", handle)


def hover_year(page: Page, canvas: Locator, year: str) -> list[dict]:
    """横軸の年の真上に乗せ、そのあと描き直した字（ツールチップを含む）を返す。"""
    canvas.scroll_into_view_if_needed()
    page.wait_for_timeout(300)
    ticks = [t for t in texts_on(page, canvas) if t["text"] == year]
    box = canvas.bounding_box()
    if not ticks or box is None:
        return []
    page.evaluate("() => { window.__texts = [] }")
    x = (ticks[-1]["left"] + ticks[-1]["right"]) / 2 if ticks[-1]["align"] == "left" else ticks[-1]["left"]
    page.mouse.move(box["x"] + x, box["y"] + box["height"] * 0.4)
    page.wait_for_timeout(500)
    return texts_on(page, canvas)


# --- 1・2 人口タブ --------------------------------------------------------------------------


def scenario_chart(browser: Browser, name: str, viewport: dict) -> None:
    context, page, errors = open_page(browser, viewport)
    goto(page, f"grp={quote(KACHIDOKI)}&tab=population&r=1000", "人口の推移（実績・将来推計・1km圏）")
    canvas = detail_root(page).locator("canvas").first
    drawn = hover_year(page, canvas, "2025")
    lines = [each["text"] for each in drawn]
    at = next((index for index, text in enumerate(lines) if text.startswith("実績: ")), -1)
    check(f"[{name}] 2025 年に乗せると、実績の値の下の 2 行に作り方", at >= 0 and lines[at:at + 3] == [
        "実績: 74,888 人", "（2025年は国勢調査の小地域の人口を", "当サイトで割り振った値です）"], " / ".join(lines[at:at + 4]))
    check(f"[{name}] 推計の値には付かない", any(text.startswith("R6推計: ") for text in lines)
          and sum("割り振った" in text for text in lines) == 1)
    width = canvas.bounding_box()["width"]
    tooltip = [each for each in drawn if "実績: " in each["text"] or "2025年は" in each["text"] or "割り振った" in each["text"]]
    check(f"[{name}] ツールチップの字が図の端で切れない（図の幅 {width:.0f}px）", bool(tooltip) and all(
        each["left"] >= -EDGE_SLACK_PX and each["right"] <= width + EDGE_SLACK_PX for each in tooltip),
        "・".join(f"{each['left']:.0f}〜{each['right']:.0f}" for each in tooltip))
    page.screenshot(path=f"{OUT}/population-2025-tooltip-{name}.png")
    check(f"[{name}] 印の無い駅（勝どき）には参考値の行も、推計の断りも無い", not any(
        line in detail_root(page).inner_text() for line in (FLAG_LINE_JA, NOT_REFLECTED_JA, NO_PROJECTION_JA)))
    check(f"[{name}] 横にはみ出さない（人口タブ）", not overflows(page))
    check(f"[{name}] 画面のエラーなし（勝どき）", not errors, "; ".join(errors))
    context.close()


def scenario_reference(browser: Browser, name: str, viewport: dict) -> None:
    context, page, errors = open_page(browser, viewport)
    goto(page, f"grp={quote(MOMOYAMADAI)}&tab=population&r=1000", "人口の推移（実績・将来推計・1km圏）")
    root = detail_root(page)
    check(f"[{name}] 桃山台 1km：図の下に ⚠ の 1 行（1 回だけ）", root.inner_text().count(FLAG_LINE_JA) == 1)
    root.get_by_role("button", name="2km", exact=True).click()
    page.get_by_text("人口の推移（実績・将来推計・2km圏）").first.wait_for(state="visible", timeout=WAIT_MS)
    check(f"[{name}] 印の無い 2km では消える", FLAG_LINE_JA not in detail_root(page).inner_text())
    check(f"[{name}] 画面のエラーなし（桃山台）", not errors, "; ".join(errors))
    context.close()


# --- 3 指標の一覧 ---------------------------------------------------------------------------


def selected_text(page: Page, label: str) -> str:
    return page.get_by_label(label, exact=True).first.evaluate("(el) => el.selectedOptions[0]?.textContent.trim() ?? ''")


def scenario_defaults(browser: Browser) -> None:
    """ランキング・散布を、指標を選ばずに開いた直後（PR-3・D-3）。"""
    context, page, errors = open_page(browser, VIEWPORTS["wide"])
    for figure, label, param, heading in (("ranking", "指標", "figM", "ランキング"), ("scatter", "X軸 指標", "figX", "散布図")):
        goto(page, f"fig={figure}", heading)
        page.wait_for_function(f"() => (new URL(location.href)).searchParams.get('{param}') !== null", timeout=WAIT_MS)
        key = parse_qs(urlparse(page.url).query).get(param)
        check(f"[wide] {heading}を開いた既定は 2020→2025 年", key == ["pop_gr_2025_2020_1km"] and selected_text(page, label) == "2020→2025",
              f"{key} {selected_text(page, label)}")
        page.wait_for_timeout(SETTLE_MS)
        page.screenshot(path=f"{OUT}/population-2025-default-{figure}.png")
    check("[wide] 画面のエラーなし（既定）", not errors, "; ".join(errors))
    context.close()


def scenario_picker(browser: Browser) -> None:
    context, page, errors = open_page(browser, VIEWPORTS["wide"])
    goto(page, "fig=ranking&figM=pop_gr_2020_2015_1km", "ランキング")
    metric = page.get_by_label("指標", exact=True).first
    metric.wait_for(state="visible", timeout=WAIT_MS)
    options = [text.strip() for text in metric.locator("option").all_inner_texts()]
    check("[wide] 人口は 2025年 → 2020年 …、増減率は 2020→2025 から始まる",
          options[:2] == ["2025年", "2020年"] and next((text for text in options if "→" in text), "") == "2020→2025", " ".join(options[:9]))
    category = page.get_by_label("カテゴリ", exact=True).first
    category.select_option("land_price")
    page.wait_for_timeout(500)
    category.select_option("population")
    page.wait_for_function("() => (new URL(location.href)).searchParams.get('figM')?.startsWith('pop_')", timeout=WAIT_MS)
    chosen = parse_qs(urlparse(page.url).query).get("figM")
    check("[wide] 「人口」を選び直した既定は 2025 年", chosen == ["pop_2025_1km"], str(chosen))
    check("[wide] 画面のエラーなし（指標の一覧）", not errors, "; ".join(errors))
    context.close()


# --- 4 2020 年より後に人が住んだ所 -------------------------------------------------------------


def around_lines(page: Page) -> dict[str, str]:
    """地点のカードの「このまわり」（名前 → 値と断りの字）。"""
    section = page.locator(CARD).locator("section").filter(has=page.get_by_role("heading", name=re.compile("^このまわり")))
    return dict(zip(section.locator("dt").all_inner_texts(), section.locator("dd").all_inner_texts()))


def scenario_new_town(browser: Browser, name: str, viewport: dict) -> None:
    lon, lat = HARUMI
    context, page, errors = open_page(browser, viewport)
    goto(page, f"pt={lon},{lat}&r=500", "人（2025年）")
    near = around_lines(page)
    check(f"[{name}] 晴海 500m：2025 年の人口だけ（推計・高齢化率の行は無い）", list(near) == ["人口"]
          and near["人口"] == f"6,279 人（2025年）\n{PROVISIONAL_JA}", str(near))
    text = page.inner_text("body")
    check(f"[{name}] 晴海 500m：「0 人」とも「人の住む区画はありません」とも言わない",
          not re.search(r"(?<![\d,])0 人", text) and "人の住む区画はありません" not in text)
    page.screenshot(path=f"{OUT}/population-2025-harumi-{name}.png")
    page.locator(CARD).get_by_role("button", name=re.compile("^くわしく")).click()
    page.get_by_text("エリア全体の値").first.wait_for(state="visible", timeout=WAIT_MS)
    figure = page.inner_text("body")
    check(f"[{name}] エリアの図：推計と年齢が無い理由を言う", NO_BASE_JA in figure)
    check(f"[{name}] エリアの図：「2050年」の推計の値を出さない", "（推計・2020年比" not in figure)
    page.screenshot(path=f"{OUT}/population-2025-harumi-figure-{name}.png")
    context.close()

    context, page, errors_1km = open_page(browser, viewport)
    goto(page, f"pt={lon},{lat}&r=1000", "人（2025年）")
    wide = around_lines(page)
    future = wide.get("将来の人口", "")
    check(f"[{name}] 晴海 1km：推計が 2025 年の人口より少ないとき、推計の土台が 2020 年だと断る",
          "（推計・2020年比 +" in future and future.endswith(FUTURE_BASE_JA), str(wide))
    check(f"[{name}] 横にはみ出さない（地点）", not overflows(page))
    page.screenshot(path=f"{OUT}/population-2025-harumi-1km-{name}.png")
    check(f"[{name}] 「2025 年は無い」「未公表」が画面に無い", not re.search(r"2025 ?年[^。]*は無い|未公表", page.inner_text("body") + figure))
    check(f"[{name}] 画面のエラーなし（晴海）", not errors and not errors_1km, "; ".join([*errors, *errors_1km]))
    context.close()


# --- 6 もとの年に人のいなかった駅 ------------------------------------------------------------------


def lines_at_2025(page: Page) -> list[str]:
    """人口の推移の図で、2025 年に値のある線（吹き出しの字「R6推計: 4,770 人」。折れ線の図は凡例を出さない）。"""
    drawn = [each["text"] for each in hover_year(page, detail_root(page).locator("canvas").first, "2025")]
    lines = [text for text in drawn if text.startswith(("実績: ", "R6推計: ", "H30推計: "))]
    return list(dict.fromkeys(lines))  # 吹き出しは、動くあいだ何度か描き直す


def names_of(lines: list[str]) -> list[str]:
    return [line.split(": ")[0] for line in lines]


def scenario_no_base(browser: Browser, name: str, viewport: dict) -> None:
    context, page, errors = open_page(browser, viewport)
    goto(page, f"grp={quote(FUTABA)}&tab=population&r=1000", "人口の推移（実績・1km圏）")
    text = detail_root(page).inner_text()
    lines = lines_at_2025(page)
    check(f"[{name}] 双葉 1km：線は実績だけ・年齢の図は無い", lines == ["実績: 194 人"] and "年齢別の人口（" not in text, str(lines))
    check(f"[{name}] 双葉 1km：推計と年齢が無い理由を 1 行で言う", text.count(NO_PROJECTION_JA) == 1)
    page.screenshot(path=f"{OUT}/population-2025-futaba-{name}.png")
    detail_root(page).get_by_role("button", name="5km", exact=True).click()
    page.get_by_text("人口の推移（実績・将来推計・5km圏）").first.wait_for(state="visible", timeout=WAIT_MS)
    page.get_by_text("年齢別の人口（5km圏）").first.wait_for(state="visible", timeout=WAIT_MS)
    page.wait_for_timeout(SETTLE_MS)
    lines = lines_at_2025(page)
    check(f"[{name}] 双葉 5km：R6 と年齢が出て、「無い」の行が消える（H30 は無い）", names_of(lines) == ["実績", "R6推計"]
          and NO_PROJECTION_JA not in detail_root(page).inner_text(), str(lines))
    check(f"[{name}] 横にはみ出さない（双葉）", not overflows(page))

    goto(page, f"grp={quote(NAMIE)}&tab=population&r=10000", "人口の推移（実績・将来推計・10km圏）")
    lines = lines_at_2025(page)
    check(f"[{name}] 浪江 10km：R6 だけ・「乖離」と言わない", lines == ["実績: 6,492 人", "R6推計: 4,770 人"]
          and "乖離" not in detail_root(page).inner_text(), str(lines))
    goto(page, f"grp={quote(DOAI)}&tab=population&r=1000", "人口の推移（実績・将来推計・1km圏）")
    lines = lines_at_2025(page)
    check(f"[{name}] 土合 1km：0 人になる推計はそのまま（無いとは言わない）", names_of(lines) == ["実績", "R6推計", "H30推計"]
          and "R6推計: 0 人" in lines and NO_PROJECTION_JA not in detail_root(page).inner_text(), str(lines))
    check(f"[{name}] 画面のエラーなし（もとの年に人のいない駅）", not errors, "; ".join(errors))
    context.close()


# --- 7 推計が 2025 年の人口と食い違う駅 ----------------------------------------------------------


def scenario_not_reflected(browser: Browser, name: str, viewport: dict) -> None:
    context, page, errors = open_page(browser, viewport)
    for grp, now in ((APPI, "実績: 406 人"), (SAKAISUJI, "実績: 56,058 人")):
        goto(page, f"grp={quote(grp)}&tab=population&r=1000", "人口の推移（実績・将来推計・1km圏）")
        lines = lines_at_2025(page)
        check(f"[{name}] {grp} 1km：推計が 2025 年を反映していないと 1 行で言う",
              now in lines and detail_root(page).inner_text().count(NOT_REFLECTED_JA) == 1, str(lines))
        page.screenshot(path=f"{OUT}/population-2025-{'appi' if grp == APPI else 'sakaisuji'}-{name}.png")
    check(f"[{name}] 横にはみ出さない（食い違う駅）", not overflows(page))
    check(f"[{name}] 画面のエラーなし（食い違う駅）", not errors, "; ".join(errors))
    context.close()


with sync_playwright() as playwright:
    browser = playwright.chromium.launch()
    scenario_defaults(browser)
    scenario_picker(browser)
    for viewport_name, size in VIEWPORTS.items():
        print(f"■ {viewport_name}（{size['width']}×{size['height']}）")
        scenario_chart(browser, viewport_name, size)
        scenario_reference(browser, viewport_name, size)
        scenario_new_town(browser, viewport_name, size)
        scenario_no_base(browser, viewport_name, size)
        scenario_not_reflected(browser, viewport_name, size)
    browser.close()

print()
print(f"==== {'ALL PASS' if not failures else str(len(failures)) + ' FAILED'} ====")
for failure in failures:
    print(" - " + failure)
sys.exit(1 if failures else 0)

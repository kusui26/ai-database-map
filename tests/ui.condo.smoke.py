#!/usr/bin/env python3
"""中古マンション（2026-12-10・PR-2・`docs/261210_user_feedback_real_estate.md` §5.5）を実ブラウザで確かめる。

使い方:
    pnpm build && pnpm start -p 3399     # 別プロセスで（本物の DB を使う・中古マンションの列を入れたあと）
    pip install playwright pillow && playwright install chromium
    python3 tests/ui.condo.smoke.py [出力ディレクトリ] [BASE]

図（Chart.js）は canvas に字を描くので、ページの `CanvasRenderingContext2D.fillText` を包んで**描いた字を残す**
（軸の目盛り・凡例・ツールチップの字をそのまま読む）。色は canvas の画素を数える。

## 見ること（広い画面 1440・携帯 390・狭い携帯 320）

1. 日吉の「中古マンション」タブ：タブがある・選ばれる・半径の切り替えは出ない（半径に依らない）。表の行（10 万円に丸めた 70㎡換算・
   中央値・平均築年数・平均面積・件数・期間）と内訳の注記
2. 推移の図：凡例（取引価格情報・成約価格情報・今の値）・縦軸は万円のまま 3 桁区切り（「万」を書かない）・2 本の線の色
   （カテゴリ色と灰色）・2026 年に乗せるとツールチップに 3 つの値と件数・平均築年数。凡例の「今の値」を押して隠すと、印のぶん
   カテゴリ色の画素が減る（印が描かれている）
3. くぬぎ山（13 件）：表の ⚠ と参考値の注記、図の注意。2015 年（前後に値の無い年）に乗せると値と「13件⚠」
4. JR俊徳道（4 件）：「出せません（10件未満）」と件数。図は無い
5. 概要：「地価・マンション」の節に「中古マンション（70㎡換算）」の 1 行（値・期間・件数と平均築年数・県内の位置）
6. ランキング（東京都 × 70㎡換算）：単位は万円・値は万円のまま（「億」を書かない）。⚠ の行がある
7. 散布（70㎡換算 × 5 年の増減率・東京都）：x の目盛りは万円のまま 3 桁区切り
8. 色分け（東京都 × 70㎡換算）：凡例の段は「万円」・「億」を書かない
9. タブ帯の実測（`tests/panel-layout.test.ts` の幅の根拠）・どの幅でも横にはみ出さない・ページの JS エラーが無い
10. 説明用ページの出典の一覧：不動産情報ライブラリのトップページへのリンク（利用規約 第 7 条）と、使ったコンテンツの名前・加工した旨
"""

import json
import re
import sys
import urllib.parse

from playwright.sync_api import Browser, BrowserContext, Locator, Page, sync_playwright

OUT = sys.argv[1] if len(sys.argv) > 1 else "."
BASE = sys.argv[2] if len(sys.argv) > 2 else "http://localhost:3399"

WIDE = {"width": 1440, "height": 900}
PHONE = {"width": 390, "height": 844}
SMALL = {"width": 320, "height": 640}
DSF = 2
WAIT_MS = 30_000
SETTLE_MS = 1_500

HIYOSHI = "日吉#1"
KUNUGIYAMA = "くぬぎ山#0"
SHUNTOKUMICHI = "JR俊徳道#0"
TOKYO = "pref:13"  # 東京都（JIS の 2 桁）
CONDO_COLOR = (0xBE, 0x12, 0x3C)  # rose-700（CATEGORY_COLORS.condo）
GRAY_COLOR = (0x64, 0x74, 0x8B)  # slate-500（DEEMPHASIS_COLOR）
MARKER_LABEL = "今の値（両方の取引の平均）"

#: canvas に描いた字を残す（位置は canvas の CSS 座標）。
CAPTURE_SCRIPT = """
(() => {
  const original = CanvasRenderingContext2D.prototype.fillText;
  window.__texts = [];
  CanvasRenderingContext2D.prototype.fillText = function (text, x, y, ...rest) {
    const t = this.getTransform();
    const ratio = window.devicePixelRatio || 1;
    window.__texts.push({ text: String(text), x: (t.a * x + t.e) / ratio, y: (t.d * y + t.f) / ratio, canvas: this.canvas });
    return original.call(this, text, x, y, ...rest);
  };
})();
"""

failures: list[str] = []


def check(label: str, condition: bool, detail: str = "") -> None:
    mark = "OK  " if condition else "FAIL"
    print(f"  {mark} {label}" + (f" — {detail}" if detail else ""))
    if not condition:
        failures.append(f"{label}{' — ' + detail if detail else ''}")


def open_page(browser: Browser, viewport: dict) -> tuple[BrowserContext, Page, list[str]]:
    phone = viewport["width"] < 640
    context = browser.new_context(viewport=viewport, is_mobile=phone, has_touch=phone, device_scale_factor=DSF)
    context.add_init_script(CAPTURE_SCRIPT)
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    # 読み込みの失敗は URL つきで数える（console の「Failed to load resource」は URL を持たない）。
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" and "Failed to load resource" not in m.text else None)
    # 429（アプリの IP ごとの上限）は、この台本が短い間に何度も開くために起きる（地図が開くたびに警報を引く）。画面の誤りとは数えない。
    page.on("response", lambda r: errors.append(f"HTTP {r.status} {r.url}") if r.status >= 400 and r.status != 429 else None)
    return context, page, errors


def detail_url(grp: str, tab: str) -> str:
    return f"{BASE}/?{urllib.parse.urlencode({'grp': grp, 'tab': tab})}"


def goto_detail(page: Page, grp: str, tab: str) -> Locator:
    """駅詳細をタブつきで開き、タブの本文（パネル）が出るまで待つ。"""
    with page.expect_response(lambda r: "/api/stations/" in r.url and r.status == 200, timeout=WAIT_MS):
        page.goto(detail_url(grp, tab), wait_until="domcontentloaded")
    page.locator("button.border-b-2", has_text="中古マンション").first.wait_for(state="attached", timeout=WAIT_MS)
    page.wait_for_timeout(SETTLE_MS)
    # 広い画面は横の aside、携帯は下から出る引き出し（vaul の role="dialog"）。
    return page.locator('aside, [role="dialog"]').filter(has=page.locator("button.border-b-2")).first


def overflows(page: Page) -> bool:
    return bool(page.evaluate("() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1"))


def texts_on(page: Page, canvas: Locator) -> list[dict]:
    """その canvas に描いた字（新しい順に重なるので、最後に描いた分を見る）。"""
    handle = canvas.element_handle()
    return page.evaluate("(c) => window.__texts.filter((t) => t.canvas === c).map(({ text, x, y }) => ({ text, x, y }))", handle)


def clear_texts(page: Page) -> None:
    page.evaluate("() => { window.__texts = [] }")


def census(canvas: Locator, colors: list[tuple[int, int, int]], tolerance: int = 24) -> list[int]:
    """canvas の画素のうち、それぞれの色に近いものの数。"""
    return canvas.evaluate(
        """(c, args) => {
          const [colors, tol] = args;
          const data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
          const counts = colors.map(() => 0);
          for (let i = 0; i < data.length; i += 4) {
            if (data[i + 3] < 200) continue;
            colors.forEach(([r, g, b], k) => {
              if (Math.abs(data[i] - r) <= tol && Math.abs(data[i + 1] - g) <= tol && Math.abs(data[i + 2] - b) <= tol) counts[k] += 1;
            });
          }
          return counts;
        }""",
        [[list(color) for color in colors], tolerance],
    )


def stat_rows(scope: Locator) -> dict[str, str]:
    rows = scope.locator("dl > div").all()
    return {row.locator("dt").inner_text().strip(): row.locator("dd").inner_text().strip() for row in rows}


def hover_year(page: Page, canvas: Locator, year: str) -> list[str]:
    """横軸の年の目盛りの真上（図の中ほど）に乗せ、ツールチップに描いた字を返す（図は画面の中へ送ってから）。"""
    canvas.scroll_into_view_if_needed()
    page.wait_for_timeout(300)
    ticks = [t for t in texts_on(page, canvas) if t["text"] == year]
    box = canvas.bounding_box()
    if not ticks or box is None:
        return []
    clear_texts(page)
    page.mouse.move(box["x"] + ticks[-1]["x"], box["y"] + box["height"] * 0.4)
    page.wait_for_timeout(400)
    return [t["text"] for t in texts_on(page, canvas)]


# --- 1・2 日吉のタブと図 ---------------------------------------------------------------------


def check_hiyoshi(browser: Browser, name: str, viewport: dict) -> None:
    print(f"[{name}] 日吉の中古マンションのタブ")
    context, page, errors = open_page(browser, viewport)
    aside = goto_detail(page, HIYOSHI, "condo")
    active = page.evaluate(
        "() => [...document.querySelectorAll('button.border-b-2')].find((b) => b.className.includes('border-indigo-600'))?.textContent.trim()"
    )
    check(f"{name}: タブ「中古マンション」が選ばれる", active == "中古マンション", str(active))
    check(f"{name}: 半径の切り替えは出ない（半径に依らない）", aside.get_by_text("集計半径").count() == 0)
    rows = stat_rows(aside)
    check(f"{name}: 70㎡換算は 10 万円に丸める", rows.get("70㎡換算（平均）") == "6,060 万円", str(rows.get("70㎡換算（平均）")))
    check(f"{name}: 中央値・平均築年数・平均面積・件数", [rows.get(k) for k in ("中央値", "平均築年数", "平均面積", "件数")]
          == ["5,640 万円", "25.7 年", "67.1 ㎡", "250 件"], json.dumps(rows, ensure_ascii=False))
    check(f"{name}: 期間は 2 年分", rows.get("期間", "").endswith("年6月") and "〜" in rows.get("期間", ""), str(rows.get("期間")))
    check(f"{name}: 件数の内訳の注記", aside.get_by_text("件数の内訳：取引価格情報 76 件・成約価格情報 174 件").count() == 1)
    canvas = aside.locator("canvas").first
    canvas.wait_for(state="visible", timeout=WAIT_MS)
    drawn = [t["text"] for t in texts_on(page, canvas)]
    check(f"{name}: 凡例に 2 本の線と今の値", all(label in drawn for label in ["取引価格情報", "成約価格情報", MARKER_LABEL]),
          "・".join(sorted(set(drawn)))[:200])
    numeric = [t for t in drawn if t.replace(",", "").isdigit() and len(t) >= 4 and not t.startswith("20")]
    check(f"{name}: 縦軸は万円のまま 3 桁区切り（「万」を書かない）", bool(numeric) and not any("万" in t for t in drawn),
          "・".join(numeric[:6]))
    condo, gray = census(canvas, [CONDO_COLOR, GRAY_COLOR])
    check(f"{name}: 取引価格情報の線（カテゴリ色）と成約価格情報の線（灰色）が描かれる", condo > 200 and gray > 50, f"{condo}px・{gray}px")
    tooltip = hover_year(page, canvas, "2026")
    check(f"{name}: 2026 年のツールチップ：3 つの値と件数・平均築年数",
          "取引価格情報: 6,430 万円（76件・平均築25.3年）" in tooltip
          and "成約価格情報: 5,900 万円（174件・平均築25.9年）" in tooltip
          and f"{MARKER_LABEL}: 6,060 万円（250件・平均築25.7年）" in tooltip, " / ".join(tooltip)[:300])
    page.mouse.move(0, 0)
    page.wait_for_timeout(300)
    check_marker_toggle(page, canvas, name)
    check(f"{name}: 横にはみ出さない", not overflows(page))
    page.screenshot(path=f"{OUT}/condo-hiyoshi-{name}.png")
    check(f"{name}: ページの JS エラーが無い", not errors, " / ".join(errors)[:300])
    context.close()


def check_marker_toggle(page: Page, canvas: Locator, name: str) -> None:
    """凡例の「今の値」を押して隠すと、印のぶんカテゴリ色の画素が減る（印が描かれている）。"""
    canvas.scroll_into_view_if_needed()
    page.wait_for_timeout(300)
    legend = [t for t in texts_on(page, canvas) if t["text"] == MARKER_LABEL]
    box = canvas.bounding_box()
    if not legend or box is None:
        check(f"{name}: 凡例の今の値の位置", False)
        return
    before = census(canvas, [CONDO_COLOR])[0]
    page.mouse.click(box["x"] + legend[-1]["x"] + 8, box["y"] + legend[-1]["y"])
    page.wait_for_timeout(400)
    after = census(canvas, [CONDO_COLOR])[0]
    check(f"{name}: 今の値の印が描かれている（隠すとカテゴリ色が減る）", before - after > 40, f"{before}px → {after}px")
    page.mouse.click(box["x"] + legend[-1]["x"] + 8, box["y"] + legend[-1]["y"])
    page.wait_for_timeout(300)


# --- 3・4 くぬぎ山・JR俊徳道 ---------------------------------------------------------------------


def check_short_stations(browser: Browser, name: str, viewport: dict) -> None:
    print(f"[{name}] 件数の少ない駅")
    context, page, errors = open_page(browser, viewport)
    aside = goto_detail(page, KUNUGIYAMA, "condo")
    rows = stat_rows(aside)
    check(f"{name}: くぬぎ山：70㎡換算に ⚠", rows.get("70㎡換算（平均）") == "1,930 万円 ⚠", str(rows.get("70㎡換算（平均）")))
    check(f"{name}: くぬぎ山：参考値の注記", aside.get_by_text("件数が20件未満のため参考値です", exact=False).count() == 1)
    check(f"{name}: くぬぎ山：図の注意", aside.get_by_text("件数が20件未満の値は参考値").count() == 1)
    canvas = aside.locator("canvas").first
    canvas.wait_for(state="visible", timeout=WAIT_MS)
    tooltip = hover_year(page, canvas, "2015")
    if tooltip:
        check(f"{name}: くぬぎ山：2015 年（前後に値の無い年）の値と ⚠", "取引価格情報: 1,570 万円（13件⚠・平均築14.0年）" in tooltip,
              " / ".join(tooltip)[:200])
    else:
        # 目盛りが間引かれて 2015 の字が無い幅（携帯）は、乗せる場所が決まらないので見ない
        print(f"  (skip) {name}: 2015 年の目盛りが間引かれている")
    page.screenshot(path=f"{OUT}/condo-kunugiyama-{name}.png")
    aside = goto_detail(page, SHUNTOKUMICHI, "condo")
    rows = stat_rows(aside)
    check(f"{name}: JR俊徳道：出せないと言い、件数を出す", rows.get("70㎡換算（平均）") == "出せません（10件未満）" and rows.get("件数") == "4 件",
          json.dumps(rows, ensure_ascii=False))
    check(f"{name}: JR俊徳道：図は無い", aside.locator("canvas").count() == 0)
    check(f"{name}: 横にはみ出さない", not overflows(page))
    check(f"{name}: ページの JS エラーが無い", not errors, " / ".join(errors)[:300])
    context.close()


# --- 5 概要 ----------------------------------------------------------------------------------------


def check_overview(browser: Browser, name: str, viewport: dict) -> None:
    print(f"[{name}] 概要の 1 行")
    context, page, errors = open_page(browser, viewport)
    aside = goto_detail(page, HIYOSHI, "overview")
    section = aside.locator("section, div").filter(has_text="地価・マンション").last
    item = aside.locator("li").filter(has_text="中古マンション（70㎡換算）").first
    item.wait_for(state="visible", timeout=WAIT_MS)
    text = item.inner_text()
    check(f"{name}: 節の題は「地価・マンション」", section.count() > 0 and aside.get_by_text("地価・マンション").count() >= 1)
    check(f"{name}: 値・期間・件数と平均築年数", "6,060 万円" in text and "年6月" in text and "250件・平均築25.7年の取引の平均です。" in text,
          text.replace("\n", " ")[:200])
    check(f"{name}: 県内の位置", "県内" in text, text.replace("\n", " ")[:200])
    item.screenshot(path=f"{OUT}/condo-overview-item-{name}.png")
    check(f"{name}: 横にはみ出さない", not overflows(page))
    check(f"{name}: ページの JS エラーが無い", not errors, " / ".join(errors)[:300])
    context.close()


# --- 6・7・8 ランキング・散布・色分け ---------------------------------------------------------------


def check_figures(browser: Browser, name: str, viewport: dict) -> None:
    print(f"[{name}] ランキング・散布・色分け")
    context, page, errors = open_page(browser, viewport)
    query = urllib.parse.urlencode({"fig": "ranking", "figM": "condo70", "figPref": "東京都"})
    with page.expect_response(lambda r: "/api/ranking" in r.url, timeout=WAIT_MS) as info:
        page.goto(f"{BASE}/?{query}", wait_until="domcontentloaded")
    body = info.value.json()
    page.get_by_text("単位: 万円").first.wait_for(state="visible", timeout=WAIT_MS)
    page.wait_for_timeout(SETTLE_MS)
    panel = page.locator("section, div").filter(has=page.get_by_text("単位: 万円")).last
    text = panel.inner_text()
    first = (body.get("rows") or body.get("panel", {}).get("rows") or [{}])[0] if isinstance(body, dict) else {}
    check(f"{name}: ランキング：単位は万円・「億」を書かない", "単位: 万円" in text and "億" not in text, text.replace("\n", " ")[:160])
    rows = body.get("rows", []) if isinstance(body, dict) else []
    check(f"{name}: ランキング：既定は ⚠（20 件未満）を除く", bool(rows) and not any(row.get("flagged") for row in rows),
          f"{len(rows)} 行")
    check(f"{name}: ランキング：1 位の値は 10 万円に丸めた万円", bool(first) and str(first.get("formatted", "")).endswith("0"),
          json.dumps(first, ensure_ascii=False)[:160])
    category = page.locator('select[aria-label$="カテゴリ"]').first
    check(f"{name}: ランキング：指標の選び方に分類「中古マンション」があり、選ばれている",
          category.count() > 0 and category.locator("option", has_text="中古マンション").count() == 1
          and category.evaluate("(s) => s.options[s.selectedIndex].textContent") == "中古マンション")
    metric = page.locator('select[aria-label$="指標"]').first
    groups = metric.evaluate("(s) => [...s.querySelectorAll('optgroup')].map((g) => [g.label, [...g.querySelectorAll('option')].map((o) => o.textContent)])") if metric.count() > 0 else []
    check(f"{name}: ランキング：指標は 70㎡換算（期間で言う）と増減率（5・10・15 年）",
          [g[0] for g in groups] == ["中古マンションの取引価格（70㎡換算）", "中古マンションの取引価格の増減率（70㎡換算）"]
          and len(groups[0][1]) == 1 and "〜" in groups[0][1][0] and len(groups[1][1]) == 3
          and all(re.fullmatch(r"\d{4}→\d{4}", option) for option in groups[1][1]),
          json.dumps(groups, ensure_ascii=False))
    page.screenshot(path=f"{OUT}/condo-ranking-{name}.png")

    clear_texts(page)
    query = urllib.parse.urlencode({"fig": "scatter", "figX": "condo70", "figY": "condo70_gr_5y", "figPref": "東京都"})
    with page.expect_response(lambda r: "/api/growth" in r.url, timeout=WAIT_MS):
        page.goto(f"{BASE}/?{query}", wait_until="domcontentloaded")
    page.wait_for_timeout(SETTLE_MS * 2)
    drawn = page.evaluate("() => window.__texts.map((t) => t.text)")
    ticks = [t for t in drawn if t.replace(",", "").isdigit() and len(t) >= 5]
    check(f"{name}: 散布：x の目盛りは万円のまま 3 桁区切り（「万」を書かない）", bool(ticks) and not any(t.endswith("万") for t in drawn),
          "・".join(sorted(set(ticks)))[:160])
    page.screenshot(path=f"{OUT}/condo-scatter-{name}.png")

    query = urllib.parse.urlencode([("color", "condo70"), ("colorIn", TOKYO)])
    with page.expect_response(lambda r: "/api/stations/classes" in r.url, timeout=WAIT_MS) as info:
        page.goto(f"{BASE}/?{query}", wait_until="domcontentloaded")
    classes = info.value.json()
    legend = page.locator('section[aria-label="色分けの凡例"]')
    legend.wait_for(state="visible", timeout=WAIT_MS)
    toggle = legend.locator("button[aria-expanded]")
    if toggle.count() > 0 and toggle.get_attribute("aria-expanded") == "false":
        toggle.click()
    page.wait_for_timeout(SETTLE_MS)
    rows = [t.replace("\n", " ") for t in legend.locator('ul[aria-label="色の段"] li').all_inner_texts()]
    expected = classes.get("legend", {})
    bands = [row for row in rows if "⚠" not in row]
    flagged = [row for row in rows if "⚠" in row]
    check(f"{name}: 色分け：段は万円で「億」を書かない", bool(bands) and all("万円" in r for r in bands) and not any("億" in r for r in rows),
          " | ".join(rows))
    check(f"{name}: 色分け：段の数と駅の数が共通 API と同じ",
          [int(re.sub(r"\D", "", band.rsplit(" ", 2)[-2])) for band in bands] == [c["count"] for c in expected.get("classes", [])],
          " | ".join(bands))
    flagged_count = expected.get("flagged", {}).get("count", 0)
    check(f"{name}: 色分け：⚠（20 件未満）の駅は段に入れず別に数える", (flagged_count > 0) == bool(flagged)
          and (not flagged or flagged[0].endswith(f"{flagged_count} 駅") or flagged[0].endswith(f"{flagged_count}駅")), " | ".join(flagged))
    page.screenshot(path=f"{OUT}/condo-coloring-{name}.png")
    check(f"{name}: 横にはみ出さない", not overflows(page))
    check(f"{name}: ページの JS エラーが無い", not errors, " / ".join(errors)[:300])
    context.close()


# --- 9 タブ帯の実測 ------------------------------------------------------------------------------


def measure_tabs(browser: Browser) -> None:
    print("[wide] タブ帯の実測（tests/panel-layout.test.ts の根拠）")
    context, page, _ = open_page(browser, WIDE)
    goto_detail(page, HIYOSHI, "overview")
    widths = page.evaluate(
        "() => [...document.querySelectorAll('button.border-b-2')].map((b) => [b.textContent.trim(), b.getBoundingClientRect().width])"
    )
    strip = page.evaluate("() => document.querySelector('button.border-b-2').parentElement.scrollWidth")
    print("  タブの幅: " + json.dumps(widths, ensure_ascii=False))
    print(f"  帯の幅（scrollWidth）: {strip}")
    check("中古マンションのタブは地価の右", [w[0] for w in widths].index("中古マンション") == [w[0] for w in widths].index("地価") + 1)
    context.close()


# --- 10 出典 -------------------------------------------------------------------------------------


def check_sources(browser: Browser) -> None:
    print("[phone] 説明用ページの出典")
    context, page, errors = open_page(browser, PHONE)
    page.goto(f"{BASE}/about", wait_until="domcontentloaded")
    page.locator("summary", has_text="出典の一覧").click()
    link = page.locator('a[href="https://www.reinfolib.mlit.go.jp/"]')
    link.first.wait_for(state="visible", timeout=WAIT_MS)
    card = page.locator("li").filter(has=link).first
    text = card.inner_text()
    check("出典：トップページへのリンク（字は URL）・新しいタブで開く", link.count() == 1 and link.first.inner_text() == "https://www.reinfolib.mlit.go.jp/"
          and link.first.get_attribute("target") == "_blank", str(link.count()))
    check("出典：不動産情報ライブラリの名前・コンテンツの名前・加工した旨・利用規約・分類",
          all(part in text for part in ["国土交通省 不動産情報ライブラリ（", "「不動産取引価格情報」「成約価格情報」（国土交通省）",
                                        "をもとに AI Database Map が作成", "公共データ利用規約（第1.0版）", "中古マンション"]),
          text.replace("\n", " ")[:200])
    check("出典：ページの JS エラーが無い", not errors, " / ".join(errors)[:300])
    context.close()


def main() -> int:
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        measure_tabs(browser)
        for name, viewport in (("wide", WIDE), ("phone", PHONE), ("small", SMALL)):
            check_hiyoshi(browser, name, viewport)
            check_short_stations(browser, name, viewport)
            check_overview(browser, name, viewport)
        for name, viewport in (("wide", WIDE), ("phone", PHONE)):
            check_figures(browser, name, viewport)
        check_sources(browser)
        browser.close()
    print(f"\n{'ALL PASS' if not failures else f'{len(failures)} FAIL'}")
    for failure in failures:
        print(f"  - {failure}")
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())

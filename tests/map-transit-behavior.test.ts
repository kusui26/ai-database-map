/**
 * バスの地図の決まり（純関数の部分・2026-12-31・PR-3）：寄せる余白・細かさの切り替え・指したときの言い方・押したときにすること・
 * 印刷に写す範囲。レイヤそのものと実際の色は `tests/ui.bus.smoke.py`。
 */

import { readFileSync } from 'node:fs'
import type maplibregl from 'maplibre-gl'
import { describe, expect, it, vi } from 'vitest'
import { captureInsets } from '@/components/map/capture'
import { FIT_DURATION_MS, fitBoundsInView, type CameraMap } from '@/components/map/camera'
import { TRANSIT_EDGE_PX, TRANSIT_SHEET_RATIO, transitPadding } from '@/components/map/padding'
import {
  addTransitPointer,
  hoverTextOf,
  OPEN_HINT_JA,
  pressActionOf,
  TOUCH_OPEN_ZOOM,
  TOUCH_ZOOM_IN,
} from '@/components/map/transitPointer'
import { levelsFor } from '@/components/map/transitSquares'
import { MIN_VISIBLE_WIDTH_PX } from '@/components/map/visibleBounds'
import { PANEL_GAP_PX, PANEL_WIDTH_PX } from '@/shared/constants'
import { type TransitPlaces } from '@/shared/transit-map'

const CARD_PX = PANEL_GAP_PX + PANEL_WIDTH_PX

describe('寄せる余白', () => {
  it('広い画面：右は札のぶんだけ空け、チャットを開いていれば左も空ける', () => {
    const closed = transitPadding({ isDesktop: true, chatOpen: false }, 1440, 900)
    expect(closed.right).toBe(TRANSIT_EDGE_PX + CARD_PX)
    expect(closed.left).toBe(TRANSIT_EDGE_PX)
    const open = transitPadding({ isDesktop: true, chatOpen: true }, 1440, 900)
    expect(open.left).toBe(TRANSIT_EDGE_PX + CARD_PX)
    expect(open.right).toBe(closed.right)
  })

  it('チャットも避けると見える幅が残らない画面（820px など）では、チャットは避けない（余白の和が地図より広いと、寄せられない）', () => {
    for (const widthPx of [640, 820, 1024, 1180, 1440]) {
      const { left, right } = transitPadding({ isDesktop: true, chatOpen: true }, widthPx, 900)
      expect(widthPx - left - right).toBeGreaterThanOrEqual(MIN_VISIBLE_WIDTH_PX)
    }
    const { left } = transitPadding({ isDesktop: true, chatOpen: true }, 820, 900)
    expect(left).toBe(TRANSIT_EDGE_PX)
  })

  it('携帯：ヘッダ（か凡例の帯）の下から、引き出しの上まで。チャットは数えない（開くと札が隠れる）', () => {
    const phone = { isDesktop: false, chatOpen: true, headerBottomPx: 100 }
    const padding = transitPadding(phone, 390, 664)
    expect(padding.top).toBeGreaterThan(100)
    expect(padding.top).toBeLessThan(120)
    expect(padding.bottom).toBeGreaterThan(664 * TRANSIT_SHEET_RATIO)
    expect(padding.left).toBe(padding.right)
    expect(padding.left).toBeLessThan(CARD_PX)
    // いちばん小さい画面でも、地図の見える所が残る
    const small = transitPadding({ ...phone, headerBottomPx: 104 }, 375, 553)
    expect(553 - small.top - small.bottom).toBeGreaterThan(120)
  })

  it('引き出しの高さは、地図の出典を上げる CSS と同じ割合', () => {
    const css = readFileSync('src/app/globals.css', 'utf8')
    const rule = css.slice(css.indexOf("[data-map-sheet='transit']"))
    expect(rule).toContain(`calc(${TRANSIT_SHEET_RATIO * 100}dvh + 6px)`)
  })
})

describe('寄せる動きの長さ', () => {
  const durationOf = (durationMs?: number): number | undefined => {
    const durations: number[] = []
    const map: CameraMap = {
      getContainer: () => ({ clientWidth: 1440, clientHeight: 900 }),
      unproject: ([x, y]) => ({ lng: x, lat: y }),
      jumpTo: () => undefined,
      fitBounds: (_bounds, { duration }) => durations.push(duration),
    }
    const padding = { top: 0, bottom: 0, left: 0, right: 0 }
    fitBoundsInView(
      map,
      [0, 0, 1, 1],
      padding,
      13,
      ...(durationMs === undefined ? [] : [durationMs]),
    )
    return durations[0]
  }

  it('言わなければふだんの長さ・0 なら動かさずに置く（開いてはじめの 1 回）', () => {
    expect(durationOf()).toBe(FIT_DURATION_MS)
    expect(durationOf(0)).toBe(0)
  })
})

describe('四角の細かさ', () => {
  it('引いた地図では粗い 1 枚だけ。切り替えの少し手前から、次の細かさも読む', () => {
    const sides = (zoom: number) => levelsFor(zoom).map(({ cellsPerSide }) => cellsPerSide)
    expect(sides(3)).toEqual([40])
    expect(sides(4.1)).toEqual([40])
    expect(sides(4.2)).toEqual([40, 20])
    expect(sides(5.6)).toEqual([40, 20])
    expect(sides(5.7)).toEqual([40, 20, 10])
    expect(sides(12)).toEqual([40, 20, 10])
  })
})

describe('指したときの言い方', () => {
  const places: TransitPlaces = {
    takenOn: '2026-12-27',
    municipalities: { '22209': ['静岡県', '島田市', 138.17, 34.83, 92] },
    closedStations: [],
  }

  it('四角：まちの名前・そのあたりの割合・押せること', () => {
    expect(hoverTextOf({ code: '22209', percent: 42, color: '#fff' }, places)).toEqual({
      name: '静岡県島田市',
      detailJa: `この四角に住む人の 42% が、1 路線だけの場所\n${OPEN_HINT_JA}`,
    })
    const share = (percent: number) => hoverTextOf({ code: '22209', percent }, places)?.detailJa
    expect(share(0)).toContain('の 0% が')
    // いるのに「0%」と言わない（ファイルは、0 より大きく 1 に届かない割合を 0.5 と書く）
    expect(share(0.5)).toContain('の 1% 未満が')
    expect(share(1)).toContain('の 1% が')
  })

  it('まちの名前の上：割合は言わない', () => {
    expect(hoverTextOf({ code: '22209', name: '島田市', order: -92 }, places)).toEqual({
      name: '静岡県島田市',
      detailJa: OPEN_HINT_JA,
    })
  })

  it('名前がまだ届いていない・知らないまちなら、何も出さない', () => {
    expect(hoverTextOf({ code: '22209', percent: 42 }, null)).toBeNull()
    expect(hoverTextOf({ code: '99999', percent: 42 }, places)).toBeNull()
  })

  it('まちの地図の駅：駅の名前だけ', () => {
    expect(hoverTextOf({ grp: '島田#1', name: '島田', labelJa: '島田駅' }, places)).toEqual({
      name: '島田駅',
      detailJa: null,
    })
  })

  it('まちのマス：分け方の名前だけ', () => {
    expect(hoverTextOf({ kind: 'one' }, places)).toEqual({
      name: 'バスが 1 路線だけ',
      detailJa: null,
    })
    expect(hoverTextOf({ kind: 'none' }, null)?.name).toBe('歩いて行けるバス停が見つからない')
    expect(hoverTextOf({ kind: '知らない分け方' }, places)).toBeNull()
    expect(hoverTextOf({}, places)).toBeNull()
  })
})

describe('押したときにすること', () => {
  it('マウスでは、どのズームでもまちを開く', () => {
    expect([3, 6.4, 12].map((zoom) => pressActionOf(true, zoom))).toEqual(['open', 'open', 'open'])
  })

  it('指では、引いた地図は先に寄る。寄った先では開く（押しても寄るだけ、が続かない）', () => {
    expect(pressActionOf(false, TOUCH_OPEN_ZOOM - 0.1)).toBe('zoomIn')
    expect(pressActionOf(false, TOUCH_OPEN_ZOOM)).toBe('open')
    expect(pressActionOf(false, TOUCH_ZOOM_IN)).toBe('open')
  })
})

describe('地図を押す', () => {
  type Handler = (event: unknown) => void

  /** 押したときの動きだけを試す、小さな地図（`zoom` のズーム・押した所に `properties` のものがある）。 */
  function pressed(properties: Record<string, unknown>, zoom: number, canHover: boolean) {
    const handlers = new Map<string, Handler>()
    const easeTo = vi.fn()
    const map = {
      on: (type: string, _layers: unknown, handler: Handler) => handlers.set(type, handler),
      off: () => undefined,
      getZoom: () => zoom,
      getCanvas: () => ({ style: { cursor: '' } }),
      easeTo,
    }
    const actions = {
      places: () => null,
      hover: vi.fn(),
      open: vi.fn(),
      openStation: vi.fn(),
      justPicked: vi.fn(() => false),
    }
    // @ts-expect-error 使う操作だけの、小さな地図
    const typed: maplibregl.Map = map
    addTransitPointer(typed, actions, canHover)
    const press = (): void =>
      handlers.get('click')?.({ features: [{ properties }], lngLat: { lng: 133.0, lat: 33.5 } })
    return { ...actions, easeTo, press }
  }

  it('指で引いた地図を押すと、押した所を動かさずに寄る（真ん中へ運ばない）。まちはまだ開かない', () => {
    const { press, easeTo, open } = pressed({ code: '39209', percent: 40 }, 4, false)
    press()
    expect(easeTo).toHaveBeenCalledWith({
      zoom: TOUCH_ZOOM_IN,
      around: { lng: 133.0, lat: 33.5 },
      duration: FIT_DURATION_MS,
    })
    expect(open).not.toHaveBeenCalled()
  })

  it('マウスで押す・寄ってから指で押すと、まちを開く。駅は、駅を開く', () => {
    for (const [zoom, canHover] of [
      [4, true],
      [TOUCH_ZOOM_IN, false],
    ] as const) {
      const { press, easeTo, open } = pressed({ code: '39209', percent: 40 }, zoom, canHover)
      press()
      expect(open).toHaveBeenCalledWith('39209')
      expect(easeTo).not.toHaveBeenCalled()
    }
    const station = pressed({ grp: '島田#1', labelJa: '島田駅' }, 10, true)
    station.press()
    expect(station.openStation).toHaveBeenCalledWith('島田#1')
    expect(station.open).not.toHaveBeenCalled()
  })

  it('長押しで地点を選んだ指を離しても、まちも駅も開かない', () => {
    for (const properties of [{ code: '39209', percent: 40 }, { grp: '島田#1' }]) {
      const { press, easeTo, open, openStation, justPicked } = pressed(properties, 10, false)
      justPicked.mockReturnValue(true)
      press()
      expect([open, openStation, easeTo].map((each) => each.mock.calls.length)).toEqual([0, 0, 0])
    }
  })
})

describe('印刷に写す範囲', () => {
  it('寄せた余白より少し外側まで写す。画面の外にははみ出さない', () => {
    const insets = captureInsets({ top: 84, bottom: 84, left: 16, right: 448 })
    expect(insets).toEqual({ top: 60, bottom: 60, left: 0, right: 424 })
    // 右は、札の裏（端から 12＋420px）まで入り込まない
    expect(insets.right).toBeGreaterThanOrEqual(PANEL_WIDTH_PX)
  })
})

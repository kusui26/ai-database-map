/**
 * 地点のまわりの画面（2026-12-09・`docs/261208_PLAN_point_area.md` §6・PR-3）——部品の決まり。
 *
 * 部品は React で、このリポジトリの単体（node）では描けない。見え方と動きは実ブラウザ（`tests/ui.point-area.smoke.py`・5 幅）が
 * 見て、ここは決まり（ヘッダの半径の言い方・段の順・「くわしく」の開き先・キャンバスと地図の円・ピンの置き方）をソースで固定する
 * （`screen-text-density.test.ts` と同じ作法。カードの文字の量の決まりは、そちらの「地点のカード」が見る）。
 */

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { radiusWordsJa } from '@/components/RadiusControl'

/** 画面に出る側だけ（コメントと import を落とす・`screen-text-density.test.ts` と同じ）。 */
function rendered(path: string): string {
  return readFileSync(path, 'utf-8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/^import[\s\S]*?from '[^']+'$/gm, '')
}

const CARD = rendered('src/components/point/PointCard.tsx')
const CANVAS = rendered('src/components/canvas/ChatCanvas.tsx')
const MAP = rendered('src/components/map/MapView.tsx')
const PIN = rendered('src/components/map/selectedPointMarker.ts')

describe('ヘッダの半径の言い方（title・読み上げだけ。画面の文字は増やさない）', () => {
  it('地点を選んでいる間は「地点から」——地図の円とカードの「このまわり」がこの半径', () => {
    const words = radiusWordsJa(true)
    expect(words.groupJa).toBe('地点からの範囲（半径）')
    expect(words.buttonJa(1000)).toBe('地点から 1km の範囲')
  })

  it('駅を選んでいる・何も選んでいないときは前のまま「駅から」', () => {
    const words = radiusWordsJa(false)
    expect(words.groupJa).toBe('駅からの範囲（半径）')
    expect(words.buttonJa(20000)).toBe('駅から 20km の範囲')
  })
})

describe('地点のカード', () => {
  it('段は近くの駅 → このまわり → 災害の順', () => {
    const nearby = CARD.indexOf('<NearbySection')
    const around = CARD.indexOf('<AroundSection')
    const hazard = CARD.indexOf('<HazardSection')
    expect([nearby, around, hazard].every((at) => at >= 0)).toBe(true)
    expect(nearby < around && around < hazard).toBe(true)
  })

  it('「このまわり」は地図の地点＠ヘッダの半径の要約を読む（地点のエリアの文字列）', () => {
    expect(CARD).toContain("formatAreaRef({ type: 'point', point, withinM: radiusM })")
  })

  it('「くわしく」は地点のエリアの図（地図の地点＠ヘッダの半径）を開く', () => {
    expect(CARD).toContain("openFigure({ kind: 'area', areas: [ref], radiusM, colorBy: null })")
  })
})

describe('キャンバスと地図', () => {
  it('キャンバス（エリアの図の列・ランキング・散布）は右の枠を避ける——駅詳細だけでなく地点のカードも', () => {
    expect(CANVAS).toContain('const rightPanelOpen = grp !== null || point !== null')
    expect(CANVAS).toContain('right: rightPanelOpen ? RIGHT_WITH_DETAIL_PX : RIGHT_PX')
  })

  it('地図の半径の円は、選んだ駅が無ければ選んだ地点に描く（地点が替われば描き直す）', () => {
    expect(MAP).toContain('const center = grp === null ? pointRef.current')
    expect(MAP).toMatch(/\}, \[ready, grp, pointKey, radiusM\]\)/)
  })

  it('ピンは MapLibre の既定の置き方（anchor を替えない）——既定のずらし [0, -14] が、先を地点に置く', () => {
    expect(PIN).toContain('new maplibregl.Marker({ color: ACCENT_COLOR })')
    expect(PIN).not.toContain('anchor')
  })
})

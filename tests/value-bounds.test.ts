/**
 * 値の範囲（上限・下限）の比べ方と言い方（`src/domain/metrics/bounds.ts`・2026-12-11・不動産 PR-3）。
 *
 * 固定すること（計画書 261210 §11.1 の「境目：上限ちょうど・0・負・単位」）：
 * - **画面に出る値で比べる**：表示が上限以下・下限以上の駅だけが範囲の中。どの書式でも、範囲の中か外かと、`formatNumber` の
 *   表示が上限・下限を満たすかが食い違わない（境目のまわりの値を総当たりで確かめる）
 * - 上限・下限ちょうどは入る。0 と負（増減率）も同じ規則。浮動小数の割り算の端数（0.3 ÷ 0.1）で刻みを 1 つ取り違えない
 * - 言い方（「6,000 万円以下」「3,000〜6,000 万円」「+5.0%以上」）は表示の書式で書く。刻みに乗らない上限・下限は、比べ方と同じく
 *   刻みに乗せて書く（上限は下へ・下限は上へ）——言い方の数の駅は入り、その 1 刻み外の駅は入らない
 */

import { describe, expect, it } from 'vitest'
import {
  boundsLabelJa,
  displayStepOf,
  hasBounds,
  shownMaxOf,
  shownMinOf,
  storedBoundsOf,
  valueBelowOf,
  valueMinOf,
  withinStoredBounds,
} from '@/domain/metrics/bounds'
import { requireEntry } from '@/shared/catalog'
import { formatNumber, type MetricFormat } from '@/shared/format'

const CONDO = requireEntry('condo70') // 万円・man_yen
const CONDO_GROWTH = requireEntry('condo70_gr_5y') // %・percent1・増減
const POP = requireEntry('pop_2020_1km') // 人・int
const LAND = requireEntry('lp_med_2026_1km') // 円/㎡・yen
const INCOME = requireEntry('inc_pc_2025_1km') // 万円/人・decimal1

/** 表示の文字 → 数（3 桁区切り・% を外す）。 */
function shown(value: number, format: MetricFormat): number {
  return Number(formatNumber(value, format).replace(/[,%+]/g, ''))
}

/**
 * 境目のまわりの値。DB と同じ real（float4）の値にする——値は float4 で持つので、float8 の「−4.95」（刻みの半分ちょうど・表示は
 * 0 から遠い側へ丸める）は DB には無い（`bounds.ts` の注記）。細かい刻みの値と、DB と同じ小数 1 桁の値の両方を見る。
 */
function around(center: number, span: number, steps: number): number[] {
  const fine = Array.from({ length: steps * 2 + 1 }, (_, index) =>
    Math.fround(center + (span * (index - steps)) / steps),
  )
  const tenths = Array.from({ length: 41 }, (_, index) =>
    Math.fround((Math.round(center * 10) + index - 20) / 10),
  )
  return [...fine, ...tenths]
}

describe('表示の刻み', () => {
  it('書式の丸めと同じ（万円は 10・整数と円は 1・小数 1 桁と % は 0.1・書式なしは 1）', () => {
    expect(displayStepOf('man_yen')).toBe(10)
    expect(displayStepOf('int')).toBe(1)
    expect(displayStepOf('yen')).toBe(1)
    expect(displayStepOf('decimal1')).toBe(0.1)
    expect(displayStepOf('percent1')).toBe(0.1)
    expect(displayStepOf(null)).toBe(1)
  })
})

describe('閾値（DB に渡す値）', () => {
  it('上限 6,000 万円 → 6,005 より小さい（6,004.5 は 6,000 と出るので入る・6,005 は 6,010 と出るので入らない）', () => {
    expect(valueBelowOf(6000, 10)).toBe(6005)
    expect(storedBoundsOf({ min: null, max: 6000 }, 'man_yen')).toEqual({
      valueMin: null,
      valueBelow: 6005,
    })
  })

  it('下限 3,000 万円 → 2,995 以上（2,995 は 3,000 と出るので入る）', () => {
    expect(valueMinOf(3000, 10)).toBe(2995)
  })

  it('刻みに乗らない上限（6,003）は、表示が上限以下＝6,000 までと同じ', () => {
    expect(valueBelowOf(6003, 10)).toBe(6005)
    expect(valueMinOf(6003, 10)).toBe(6005)
  })

  it('0 と負（増減率）', () => {
    expect(valueBelowOf(0, 0.1)).toBeCloseTo(0.05, 12)
    expect(valueMinOf(0, 0.1)).toBeCloseTo(-0.05, 12)
    expect(valueBelowOf(-5, 0.1)).toBeCloseTo(-4.95, 12)
    expect(valueMinOf(-5, 0.1)).toBeCloseTo(-5.05, 12)
  })

  it('浮動小数の割り算の端数で刻みを取り違えない（0.3 ÷ 0.1 は 2.9999…）', () => {
    expect(valueBelowOf(0.3, 0.1)).toBeCloseTo(0.35, 12)
    expect(valueMinOf(0.3, 0.1)).toBeCloseTo(0.25, 12)
    expect(valueBelowOf(0.7, 0.1)).toBeCloseTo(0.75, 12)
  })

  it('範囲が無ければ両方 null（絞らない）', () => {
    expect(storedBoundsOf({ min: null, max: null }, 'int')).toEqual({
      valueMin: null,
      valueBelow: null,
    })
  })
})

describe('範囲の中か＝表示が範囲を満たすか（境目のまわりを総当たり）', () => {
  it.each<[string, MetricFormat, number, number]>([
    ['万円の上限 6,000', 'man_yen', 6000, 20],
    ['万円の上限 0', 'man_yen', 0, 20],
    ['人の上限 10,000', 'int', 10000, 2],
    ['円/㎡の上限 300,000', 'yen', 300000, 2],
    ['% の上限 5.0', 'percent1', 5, 0.2],
    ['% の上限 0', 'percent1', 0, 0.2],
    ['% の上限 −5.0', 'percent1', -5, 0.2],
    ['小数 1 桁の上限 450.0', 'decimal1', 450, 0.2],
  ])('%s', (_label, format, max, span) => {
    const stored = storedBoundsOf({ min: null, max }, format)
    for (const value of around(max, span, 200)) {
      expect(withinStoredBounds(value, stored), `${value} → ${formatNumber(value, format)}`).toBe(
        shown(value, format) <= max,
      )
    }
  })

  it.each<[string, MetricFormat, number, number]>([
    ['万円の下限 3,000', 'man_yen', 3000, 20],
    ['% の下限 +5.0', 'percent1', 5, 0.2],
    ['% の下限 −5.0', 'percent1', -5, 0.2],
    ['人の下限 1', 'int', 1, 2],
  ])('%s', (_label, format, min, span) => {
    const stored = storedBoundsOf({ min, max: null }, format)
    for (const value of around(min, span, 200)) {
      expect(withinStoredBounds(value, stored), `${value} → ${formatNumber(value, format)}`).toBe(
        shown(value, format) >= min,
      )
    }
  })

  it('上限・下限ちょうどは入る（以下・以上）', () => {
    const stored = storedBoundsOf({ min: 3000, max: 6000 }, 'man_yen')
    expect(withinStoredBounds(6000, stored)).toBe(true)
    expect(withinStoredBounds(3000, stored)).toBe(true)
    expect(withinStoredBounds(6010, stored)).toBe(false)
    expect(withinStoredBounds(2990, stored)).toBe(false)
  })
})

describe('範囲の検め', () => {
  it('範囲があるか（0 も範囲）', () => {
    expect(hasBounds({ min: null, max: null })).toBe(false)
    expect(hasBounds({ min: 0, max: null })).toBe(true)
    expect(hasBounds({ min: null, max: 0 })).toBe(true)
  })
})

describe('刻みに乗せた上限・下限（言い方の数）＝比べ方の境目', () => {
  it('上限は下へ・下限は上へ（6,007 → 6,000・6,003 → 6,010・刻みちょうどはそのまま）', () => {
    expect(shownMaxOf(6007, 10)).toBe(6000)
    expect(shownMinOf(6003, 10)).toBe(6010)
    expect(shownMaxOf(6000, 10)).toBe(6000)
    expect(shownMinOf(6000, 10)).toBe(6000)
    expect(shownMaxOf(-4.97, 0.1)).toBeCloseTo(-5, 12)
    expect(shownMinOf(-4.97, 0.1)).toBeCloseTo(-4.9, 12)
  })

  it.each<[string, MetricFormat]>([
    ['万円', 'man_yen'],
    ['人', 'int'],
    ['円/㎡', 'yen'],
    ['小数 1 桁', 'decimal1'],
    ['%', 'percent1'],
  ])(
    '%s：言い方の数の駅は入り、1 刻み外の駅は入らない（刻みに乗らない上限・下限を総当たり）',
    (_label, format) => {
      const step = displayStepOf(format)
      const bounds = Array.from({ length: 401 }, (_, index) => (index - 200) * step * 0.37)
      for (const bound of bounds) {
        const max = storedBoundsOf({ min: null, max: bound }, format)
        const shownMax = shownMaxOf(bound, step)
        expect(withinStoredBounds(shownMax, max), `上限 ${bound} → ${shownMax}`).toBe(true)
        expect(withinStoredBounds(shownMax + step, max), `上限 ${bound} → ${shownMax}`).toBe(false)
        const min = storedBoundsOf({ min: bound, max: null }, format)
        const shownMin = shownMinOf(bound, step)
        expect(withinStoredBounds(shownMin, min), `下限 ${bound} → ${shownMin}`).toBe(true)
        expect(withinStoredBounds(shownMin - step, min), `下限 ${bound} → ${shownMin}`).toBe(false)
      }
    },
  )
})

describe('範囲の言い方（題と凡例）', () => {
  it('万円：以下・以上・両方（単位は 1 回）', () => {
    expect(boundsLabelJa({ min: null, max: 6000 }, CONDO)).toBe('6,000 万円以下')
    expect(boundsLabelJa({ min: 3000, max: null }, CONDO)).toBe('3,000 万円以上')
    expect(boundsLabelJa({ min: 3000, max: 6000 }, CONDO)).toBe('3,000〜6,000 万円')
  })

  it('表示の書式で書く（1 億円以上も万円のまま）', () => {
    expect(boundsLabelJa({ min: null, max: 12000 }, CONDO)).toBe('12,000 万円以下')
  })

  it('刻みに乗らない上限・下限は、比べ方と同じく乗せて書く（上限は下へ・下限は上へ）', () => {
    expect(boundsLabelJa({ min: null, max: 6003 }, CONDO)).toBe('6,000 万円以下')
    expect(boundsLabelJa({ min: null, max: 6007 }, CONDO)).toBe('6,000 万円以下')
    expect(boundsLabelJa({ min: 6003, max: null }, CONDO)).toBe('6,010 万円以上')
    expect(boundsLabelJa({ min: 2995, max: 6007 }, CONDO)).toBe('3,000〜6,000 万円')
    expect(boundsLabelJa({ min: 5.21, max: null }, CONDO_GROWTH)).toBe('+5.3%以上')
    expect(boundsLabelJa({ min: null, max: 5.29 }, CONDO_GROWTH)).toBe('+5.2%以下')
  })

  it('増減は符号つき・% は数に付く（「+5.0%以上」「-5.0%以下」「+5.0%〜+20.0%」）', () => {
    expect(boundsLabelJa({ min: 5, max: null }, CONDO_GROWTH)).toBe('+5.0%以上')
    expect(boundsLabelJa({ min: null, max: -5 }, CONDO_GROWTH)).toBe('-5.0%以下')
    expect(boundsLabelJa({ min: 5, max: 20 }, CONDO_GROWTH)).toBe('+5.0%〜+20.0%')
    expect(boundsLabelJa({ min: 0, max: null }, CONDO_GROWTH)).toBe('+0.0%以上')
  })

  it('ほかの単位（人・円/㎡・万円/人）', () => {
    expect(boundsLabelJa({ min: null, max: 10000 }, POP)).toBe('10,000 人以下')
    expect(boundsLabelJa({ min: 300000, max: null }, LAND)).toBe('300,000 円/㎡以上')
    expect(boundsLabelJa({ min: 400, max: 500 }, INCOME)).toBe('400.0〜500.0 万円/人')
  })

  it('範囲が無ければ null', () => {
    expect(boundsLabelJa({ min: null, max: null }, CONDO)).toBeNull()
  })
})

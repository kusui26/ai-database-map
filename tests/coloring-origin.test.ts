/**
 * よく行く場所（起点の駅）からの色分けの条件（`src/domain/style/origin.ts`・2026-12-12・不動産 PR-4・計画書 261210 §5・§10）と、
 * 色分けの条件を URL に書き直すかの比べ方（`sameColoring` の上限）。
 *
 * - 起点の色分け＝エリアが `near:` 1 つだけ（新しい状態を別に持たない・§5.7）
 * - 「よく行く場所にする」：70㎡換算・30km。同じ指標の起点の色分けなら、半径と上限を保って起点だけ替える
 * - 上限の ±：刻みはエリアの値の桁の 1/10 以下の切りのよい数（大手町から 30km の 70㎡換算は 500 万円）。刻みに乗せて動く
 */

import { describe, expect, it } from 'vitest'
import {
  boundReferenceOf,
  boundStartOf,
  boundStepOf,
  isOriginOf,
  niceStepNear,
  originColoring,
  originOf,
  parseBoundInput,
  stepDown,
  stepUp,
  withMax,
  withOriginRadius,
} from '@/domain/style/origin'
import { sameColoring } from '@/domain/style/coloring'
import { type StationColoring, type StationLegend } from '@/shared/area-summary'
import { DEFAULT_ORIGIN_RADIUS_M, ORIGIN_METRIC_KEY } from '@/shared/constants'
import { getEntry } from '@/shared/catalog'

const OTEMACHI = '大手町#1'
const near = (grp: string, m: number): string => `near:${grp}@${m}`

describe('起点の色分けか', () => {
  it.each<[string, StationColoring | null, ReturnType<typeof originOf>]>([
    [
      'near: 1 つ',
      { metricKey: 'condo70', areas: [near(OTEMACHI, 30000)] },
      { grp: OTEMACHI, withinM: 30000 },
    ],
    [
      'AI の「竹橋から 5km の人口」も',
      { metricKey: 'pop_2020_1km', areas: [near('竹橋#0', 5000)] },
      { grp: '竹橋#0', withinM: 5000 },
    ],
    [
      'near: が 2 つ',
      { metricKey: 'condo70', areas: [near(OTEMACHI, 30000), near('横浜#0', 30000)] },
      null,
    ],
    ['市区町村', { metricKey: 'condo70', areas: ['muni:14100'] }, null],
    [
      '地点の円（point:）は起点にしない',
      { metricKey: 'condo70', areas: ['point:139.6375,35.54986@1000'] },
      null,
    ],
    ['読めないエリア', { metricKey: 'condo70', areas: ['near:大手町#1'] }, null],
    ['色分けなし', null, null],
  ])('%s', (_label, coloring, expected) => {
    expect(originOf(coloring)).toEqual(expected)
  })

  it('この駅が起点か', () => {
    const coloring = { metricKey: 'condo70', areas: [near(OTEMACHI, 30000)] }
    expect(isOriginOf(coloring, OTEMACHI)).toBe(true)
    expect(isOriginOf(coloring, '大島#0')).toBe(false)
    expect(isOriginOf(null, OTEMACHI)).toBe(false)
  })
})

describe('「よく行く場所にする」', () => {
  it('既定：中古マンション（70㎡換算）・30km・上限なし（指標はカタログにある）', () => {
    expect(originColoring(OTEMACHI, null)).toEqual({
      metricKey: 'condo70',
      areas: [near(OTEMACHI, 30000)],
    })
    expect(ORIGIN_METRIC_KEY).toBe('condo70')
    expect(DEFAULT_ORIGIN_RADIUS_M).toBe(30000)
    expect(getEntry(ORIGIN_METRIC_KEY)?.kind).toBe('level')
  })

  it('同じ指標の起点の色分けなら、半径と上限を保って起点だけ替える', () => {
    const current = { metricKey: 'condo70', areas: [near(OTEMACHI, 20000)], max: 6000 }
    expect(originColoring('新宿#0', current)).toEqual({
      metricKey: 'condo70',
      areas: [near('新宿#0', 20000)],
      max: 6000,
    })
  })

  it('違う指標の起点の色分け・起点でない色分けからは、既定に戻す（単位の違う上限を持ち越さない）', () => {
    expect(
      originColoring('新宿#0', {
        metricKey: 'pop_2020_1km',
        areas: [near(OTEMACHI, 5000)],
        max: 30000,
      }),
    ).toEqual({ metricKey: 'condo70', areas: [near('新宿#0', 30000)] })
    expect(
      originColoring('新宿#0', { metricKey: 'condo70', areas: ['muni:13104'], max: 6000 }),
    ).toEqual({
      metricKey: 'condo70',
      areas: [near('新宿#0', 30000)],
    })
  })
})

describe('半径と上限を替える', () => {
  const base: StationColoring = { metricKey: 'condo70', areas: [near(OTEMACHI, 30000)], max: 6000 }

  it('半径を替えても指標と上限は保つ。起点の色分けでなければそのまま', () => {
    expect(withOriginRadius(base, 10000)).toEqual({ ...base, areas: [near(OTEMACHI, 10000)] })
    const muni = { metricKey: 'condo70', areas: ['muni:14100'] }
    expect(withOriginRadius(muni, 10000)).toBe(muni)
  })

  it('上限を替える・外す（外した条件に max の欄を残さない）', () => {
    expect(withMax(base, 5500)).toEqual({ ...base, max: 5500 })
    const removed = withMax(base, null)
    expect(removed).toEqual({ metricKey: 'condo70', areas: [near(OTEMACHI, 30000)] })
    expect(removed).not.toHaveProperty('max')
  })

  it('同じ条件か：上限も比べる（上限だけ替えたら書き直す・同じなら書かない）', () => {
    expect(sameColoring(base, { ...base })).toBe(true)
    expect(sameColoring(base, withMax(base, 5500))).toBe(false)
    expect(sameColoring(base, withMax(base, null))).toBe(false)
    expect(sameColoring(withMax(base, null), withMax(base, null))).toBe(true)
  })
})

describe('上限の ±', () => {
  it.each([
    [490, 500],
    [550, 500],
    [500, 500],
    [1200, 1000],
    [1500, 2000],
    [3000, 2000],
    [4000, 5000],
    [7500, 10000],
    [40000, 50000],
    [0.9, 1],
    [0.12, 0.1],
    [0, null],
    [-5, null],
  ])('切りのよい刻み：%s にいちばん近い（比で）→ %s', (x, expected) => {
    const step = niceStepNear(x)
    if (expected === null) expect(step).toBeNull()
    else expect(step).toBeCloseTo(expected, 9)
  })

  it('刻みは物差し（真ん中の段の下の端）の 1/10 にいちばん近い切りのよい数（大手町から 30km の 70㎡換算 → 500 万円）', () => {
    // 2026-12-12 の本番の段（大手町から 30km）：3,600・4,900・6,500・9,000 万円
    const legend = legendOf([null, 3600, 4900, 6500, 9000], [3600, 4900, 6500, 9000, null])
    expect(boundReferenceOf(legend)).toBe(4900)
    expect(boundStepOf(4900)).toBe(500)
    expect(boundStepOf(12000)).toBe(1000)
    expect(boundStepOf(null)).toBeNull()
  })

  it('段が無い（色分けしなかった）なら物差しは無い', () => {
    expect(boundReferenceOf(legendOf([], []))).toBeNull()
  })

  it('空から押したときの始まりは物差しを刻みに乗せた値（刻み 1 つより下にしない）', () => {
    expect(boundStartOf(5120, 500)).toBe(5000)
    expect(boundStartOf(5300, 500)).toBe(5500)
    expect(boundStartOf(100, 500)).toBe(500)
  })

  it('＋ と − は刻みに乗せて動く（6,007 → 6,500 / 6,000）。行って戻る。刻み 1 つより下へは行かない', () => {
    expect(stepUp(6007, 500)).toBe(6500)
    expect(stepDown(6007, 500)).toBe(6000)
    expect(stepUp(6000, 500)).toBe(6500)
    expect(stepDown(6500, 500)).toBe(6000)
    expect(stepDown(stepUp(6000, 500), 500)).toBe(6000)
    expect(stepDown(500, 500)).toBe(500)
    expect(stepDown(700, 500)).toBe(500)
    // 浮動小数の端数（0.1 刻み）でも 1 つずつ
    expect(stepUp(0.3, 0.1)).toBeCloseTo(0.4, 9)
    expect(stepDown(0.3, 0.1)).toBeCloseTo(0.2, 9)
  })

  it.each<[string, number | null | undefined]>([
    ['6000', 6000],
    [' 6,000 ', 6000],
    ['６，０００', 6000],
    ['5500.5', 5500.5],
    ['', null],
    ['  ', null],
    ['abc', undefined],
    ['-100', undefined],
    ['6000万円', undefined],
    ['1e4', undefined],
  ])('打った上限 %j → %s', (text, expected) => {
    expect(parseBoundInput(text)).toBe(expected)
  })
})

/** 段の下の端・上の端だけを持つ凡例（ほかの欄は色分けの応答の形に合わせた仮の値）。 */
function legendOf(lowers: (number | null)[], uppers: (number | null)[]): StationLegend {
  return {
    metricKey: 'condo70',
    titleJa: '70㎡換算',
    unit: '万円',
    scheme: 'sequential',
    classes: lowers.map((lower, index) => ({
      index,
      color: '#000000',
      lower,
      upper: uppers[index] ?? null,
      labelJa: '',
      count: 1,
    })),
    flagged: { color: '#9ca3af', labelJa: '参考値（⚠）', count: 0 },
    missingCount: 0,
    meaningJa: null,
    sourceJa: '',
    reasonJa: null,
  }
}

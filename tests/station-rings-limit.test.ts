/**
 * 色分けの**同心円**と**上限**（`src/domain/style/rings.ts`・`limit.ts`・2026-12-11・不動産 PR-3・計画書 261210 §5.4・§6）。
 *
 * - 同心円：10km ごと（10km は 5km ごと・50km を超えると 20km ごと・5km までは 1km ごと・1km までは外の円だけ）。いちばん外が
 *   エリアの端。端に近すぎる中の円（間隔の 1/4 未満）は描かない
 * - 上限：段は替えず、上限より高い駅に印。比べ方は順位表の上限と同じ（画面に出る値）。⚠ の参考値も数える
 */

import { describe, expect, it } from 'vitest'
import { type ResolvedArea } from '@/domain/area-summary/resolve'
import {
  ringLabelsJa,
  ringRadiiM,
  ringsOfArea,
  ringsOfAreas,
  ringStepM,
} from '@/domain/style/rings'
import { aboveLabelJa, markAboveMax, stationLimitOf } from '@/domain/style/limit'
import { type StationClassAssignment } from '@/shared/area-summary'
import { type StationRow } from '@/shared/api'
import { requireEntry } from '@/shared/catalog'

const KM = 1000
const CONDO = requireEntry('condo70')
const CONDO_GROWTH = requireEntry('condo70_gr_5y')

describe('同心円の間隔と半径', () => {
  it.each([
    [500, null, [500]],
    [1 * KM, null, [1 * KM]],
    [1.5 * KM, 1 * KM, [1 * KM, 1.5 * KM]],
    [3 * KM, 1 * KM, [1 * KM, 2 * KM, 3 * KM]],
    [5 * KM, 1 * KM, [1 * KM, 2 * KM, 3 * KM, 4 * KM, 5 * KM]],
    [7 * KM, 5 * KM, [5 * KM, 7 * KM]],
    [10 * KM, 5 * KM, [5 * KM, 10 * KM]],
    [20 * KM, 10 * KM, [10 * KM, 20 * KM]],
    [25 * KM, 10 * KM, [10 * KM, 20 * KM, 25 * KM]],
    [30 * KM, 10 * KM, [10 * KM, 20 * KM, 30 * KM]],
    [50 * KM, 10 * KM, [10 * KM, 20 * KM, 30 * KM, 40 * KM, 50 * KM]],
    [100 * KM, 20 * KM, [20 * KM, 40 * KM, 60 * KM, 80 * KM, 100 * KM]],
  ])('半径 %i m → 間隔 %s・円 %j', (withinM, step, radii) => {
    expect(ringStepM(withinM)).toBe(step)
    expect(ringRadiiM(withinM)).toEqual(radii)
  })

  it('端に近すぎる中の円は描かない（21km は 20km を外す・12km は 10km を外す・6km は 5km を外す）', () => {
    expect(ringRadiiM(21 * KM)).toEqual([10 * KM, 21 * KM])
    expect(ringRadiiM(12 * KM)).toEqual([12 * KM])
    expect(ringRadiiM(6 * KM)).toEqual([6 * KM])
    expect(ringRadiiM(23 * KM)).toEqual([10 * KM, 20 * KM, 23 * KM])
  })

  it('どの半径でも：小さい順・いちばん外は端・円は 6 つまで', () => {
    for (let withinM = 100; withinM <= 100 * KM; withinM += 100) {
      const radii = ringRadiiM(withinM)
      expect(radii.at(-1)).toBe(withinM)
      expect([...radii].sort((a, b) => a - b)).toEqual(radii)
      expect(radii.length).toBeLessThanOrEqual(6)
    }
  })

  it('円の言い方（「10km」「1.5km」「500m」）', () => {
    expect(ringLabelsJa([500, 1500, 10 * KM])).toEqual(['500m', '1.5km', '10km'])
  })
})

const OTEMACHI: StationRow = {
  grp: '大手町#1',
  stationName: '大手町',
  label: '大手町',
  searchLabel: '大手町（東京都）',
  prefecture: '東京都',
  municipality: '千代田区',
  lon: 139.764186,
  lat: 35.685174,
  nOp: 2,
  operators: null,
  paxLatest: null,
  lpNearUse: null,
  levelComplete: true,
}
const NEAR: ResolvedArea = {
  type: 'near',
  ref: 'near:大手町#1@30000',
  origin: OTEMACHI,
  withinM: 30 * KM,
}

describe('エリアの同心円', () => {
  it('起点の駅から N m のエリア：起点の座標と名前・半径・言い方', () => {
    expect(ringsOfArea(NEAR)).toEqual({
      area: 'near:大手町#1@30000',
      origin: { grp: '大手町#1', labelJa: '大手町', lon: 139.764186, lat: 35.685174 },
      radiiM: [10 * KM, 20 * KM, 30 * KM],
      labelsJa: ['10km', '20km', '30km'],
    })
  })

  it('ほかのエリアには円が無い（駅から N m のエリアだけ・エリアの順）', () => {
    const bbox: ResolvedArea = {
      type: 'bbox',
      ref: 'bbox:139.5,35.4,139.8,35.8',
      bbox: { west: 139.5, south: 35.4, east: 139.8, north: 35.8 },
    }
    expect(ringsOfArea(bbox)).toBeNull()
    expect(ringsOfAreas([bbox, NEAR]).map((rings) => rings.area)).toEqual(['near:大手町#1@30000'])
    expect(ringsOfAreas([bbox])).toEqual([])
  })
})

/** 色分けの行（段・値）。 */
function row(grp: string, value: number, cls: number | null = 0): StationClassAssignment {
  return { grp, cls, value, valueJa: `${value}` }
}

describe('上限（段は替えず、上限より高い駅に印）', () => {
  const rows = [
    row('a', 5999.9),
    row('b', 6004.5), // 6,000 万円と出る → 上限以下
    row('c', 6005), // 6,010 万円と出る → 上限より高い
    row('d', 7200, 3),
    row('e', 6800, null), // ⚠ の参考値も値で比べる
  ]

  it('上限が無ければそのまま（印も数も無い）', () => {
    expect(markAboveMax(rows, CONDO, null)).toEqual(rows)
    expect(stationLimitOf(rows, CONDO, null)).toBeNull()
  })

  it('画面に出る値で比べ、段（cls）は替えない', () => {
    const marked = markAboveMax(rows, CONDO, 6000)
    expect(marked.map((each) => [each.grp, each.aboveMax === true, each.cls])).toEqual([
      ['a', false, 0],
      ['b', false, 0],
      ['c', true, 0],
      ['d', true, 3],
      ['e', true, null],
    ])
    expect(
      marked.filter((each) => each.aboveMax !== true).every((each) => !('aboveMax' in each)),
    ).toBe(true)
  })

  it('数と言い方（「6,000 万円以下」「6,000 万円より高い」）', () => {
    expect(stationLimitOf(markAboveMax(rows, CONDO, 6000), CONDO, 6000)).toEqual({
      max: 6000,
      labelJa: '6,000 万円以下',
      aboveLabelJa: '6,000 万円より高い',
      withinCount: 2,
      aboveCount: 3,
    })
  })

  it('増減率の上限は符号つき（「+10.0%より高い」）', () => {
    expect(aboveLabelJa(10, CONDO_GROWTH)).toBe('+10.0%より高い')
    expect(aboveLabelJa(-5, CONDO_GROWTH)).toBe('-5.0%より高い')
  })

  it('刻みに乗らない上限は、比べ方と同じく下へ乗せて書く（6,007 万円 →「6,000 万円より高い」）', () => {
    expect(aboveLabelJa(6007, CONDO)).toBe('6,000 万円より高い')
    expect(stationLimitOf(markAboveMax(rows, CONDO, 6007), CONDO, 6007)).toMatchObject({
      max: 6007,
      labelJa: '6,000 万円以下',
      aboveLabelJa: '6,000 万円より高い',
      withinCount: 2,
      aboveCount: 3,
    })
  })
})

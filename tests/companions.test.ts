/**
 * 値に**添える**件数・平均築年数（`src/domain/metrics/companions.ts`）と、色分けの駅の行に足す添え書き・距離
 * （`src/domain/style/rows.ts` の `withStationExtras`）——2026-12-12・不動産 PR-4・計画書 261210 §5.4・D-12。
 */

import { describe, expect, it } from 'vitest'
import { companionNotes, companionOf, stationValuesOf } from '@/domain/metrics/companions'
import { withStationExtras } from '@/domain/style/rows'
import { type StationClassAssignment } from '@/shared/area-summary'
import { getEntry } from '@/shared/catalog'

describe('添える値', () => {
  it('70㎡換算は件数と平均築年数を添える（どちらの列もカタログにある）', () => {
    const companion = companionOf('condo70')
    expect(companion?.keys).toEqual(['condo_n', 'condo_age'])
    expect(companion?.keys.every((key) => getEntry(key) !== undefined)).toBe(true)
  })

  it.each(['condo70_med', 'condo70_gr_5y', 'pop_2020_1km', 'lp_near_price'])(
    '%s には添えない',
    (key) => {
      expect(companionOf(key)).toBeNull()
    },
  )

  it('言い方：件数と平均築年数（片方だけでも）。どちらも無ければ添えない。⚠ は付けない', () => {
    const companion = companionOf('condo70')
    if (companion === null) throw new Error('70㎡換算に添える値が無い')
    const notes = companionNotes(companion, {
      'a#0': { condo_n: 1208, condo_age: 31.04 },
      'b#0': { condo_n: 17 },
      'c#0': { condo_age: 9.96 },
      'd#0': {},
    })
    expect([...notes]).toEqual([
      ['a#0', '1,208件・平均築31.0年'],
      ['b#0', '17件'],
      ['c#0', '平均築10.0年'],
    ])
  })
})

describe('列ごとの値 → 駅ごとの値', () => {
  it('値の無い駅（null）は入れない。片方の列だけの駅も残す', () => {
    const merged = stationValuesOf(
      new Map([
        [
          'condo_n',
          new Map<string, number | null>([
            ['a#0', 208],
            ['b#0', 3],
            ['c#0', null],
          ]),
        ],
        [
          'condo_age',
          new Map<string, number | null>([
            ['a#0', 31.04],
            ['b#0', null],
            ['d#0', 40],
          ]),
        ],
      ]),
    )
    expect(merged).toEqual({
      'a#0': { condo_n: 208, condo_age: 31.04 },
      'b#0': { condo_n: 3 },
      'd#0': { condo_age: 40 },
    })
  })
})

describe('色分けの駅の行に添え書きと距離を足す', () => {
  const rows: StationClassAssignment[] = [
    { grp: 'a#0', cls: 0, value: 5328.4, valueJa: '5,330 万円' },
    { grp: 'b#0', cls: null, value: 5779.2, valueJa: '5,780 万円', aboveMax: true },
    { grp: 'c#0', cls: 4, value: 9000, valueJa: '9,000 万円' },
  ]

  it('ある駅にだけ足す（無い項目の欄は作らない）。並びと元の欄はそのまま', () => {
    const extended = withStationExtras(rows, {
      notes: new Map([
        ['a#0', '208件・平均築31.0年'],
        ['b#0', '17件・平均築21.2年'],
      ]),
      distances: new Map([
        ['a#0', '6.4km'],
        ['c#0', '0m'],
      ]),
    })
    expect(extended).toEqual([
      { ...rows[0], noteJa: '208件・平均築31.0年', distanceJa: '6.4km' },
      { ...rows[1], noteJa: '17件・平均築21.2年' },
      { ...rows[2], distanceJa: '0m' },
    ])
    expect(extended[1]).not.toHaveProperty('distanceJa')
    expect(extended[2]).not.toHaveProperty('noteJa')
  })

  it('どちらも空なら、行は以前と同じ形', () => {
    expect(withStationExtras(rows, { notes: new Map(), distances: new Map() })).toEqual(rows)
  })
})

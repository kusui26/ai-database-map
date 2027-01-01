/**
 * バスの画面のチャットの、自分の言葉で聞くときの例（`src/components/chat/busExample.ts`・2027-01-01・PR-4）。
 *
 * 例を押すと AI が読むので、そのまちで答えのある条件を勧める。
 */

import { describe, expect, it } from 'vitest'
import { NATION_EXAMPLE_JA, townExampleJa } from '@/components/chat/busExample'
import { municipalityOf } from '@/domain/transit/municipality'
import { type TransitDistrict } from '@/shared/transit'
import { busPresetOf } from '@/shared/bus-questions'
import { townRow } from './fixtures/transit'

const [GREEN, NAKAHAMA] = municipalityOf(townRow()).districts
if (GREEN === undefined || NAKAHAMA === undefined) throw new Error('見本に地区が無い')

/** 時刻表の無い路線だけの地区。 */
function untimed(district: TransitDistrict, over75 = 0.2): TransitDistrict {
  return {
    ...district,
    over75: { ...district.over75, share: over75 },
    lines: district.lines.map((line) => ({ ...line, trips: { ...line.trips, weekday: null } })),
  }
}

describe('まちの例', () => {
  it('平日 5 本以下の地区があれば、本数で絞る', () => {
    expect(townExampleJa([GREEN, NAKAHAMA])).toBe('平日 5 本以下の地区だけで、候補の一覧を作って')
  })

  it('本数が分からない・多い地区だけなら、75 歳以上で絞る（表で 50% と出る 49.6% もふくむ）', () => {
    const old = '75 歳以上が半分以上の地区だけで、候補の一覧を作って'
    expect(townExampleJa([untimed(GREEN), untimed(NAKAHAMA, 0.496)])).toBe(old)
    expect(townExampleJa([{ ...NAKAHAMA, over75: { ...NAKAHAMA.over75, share: 0.6 } }])).toBe(old)
  })

  it('どちらも無ければ、数で絞る', () => {
    expect(townExampleJa([untimed(GREEN), untimed(NAKAHAMA, 0.494)])).toBe(
      '人の多い順に 5 地区だけで、候補の一覧を作って',
    )
  })

  it('例は、どれも AI が読む質問（決まった質問ではない）', () => {
    const examples = [
      NATION_EXAMPLE_JA,
      ...[[GREEN], [untimed(GREEN, 0.9)], [untimed(GREEN)]].map(townExampleJa),
    ]
    expect(new Set(examples).size).toBe(4)
    for (const example of examples) expect(busPresetOf(example), example).toBeNull()
  })
})

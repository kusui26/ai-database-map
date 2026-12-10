import { describe, expect, it } from 'vitest'
import {
  formatCompact,
  formatNumber,
  formatOfUnit,
  formatTick,
  formatWithUnit,
  MISSING,
} from '@/shared/format'

describe('formatNumber', () => {
  it('int: 3桁区切り・丸め・負号', () => {
    expect(formatNumber(1234567, 'int')).toBe('1,234,567')
    expect(formatNumber(0, 'int')).toBe('0')
    expect(formatNumber(-1500, 'int')).toBe('-1,500')
    expect(formatNumber(6446.4, 'int')).toBe('6,446')
  })

  it('yen: int と同様の桁区切り', () => {
    expect(formatNumber(94600, 'yen')).toBe('94,600')
    expect(formatNumber(41500000, 'yen')).toBe('41,500,000')
  })

  it('decimal1: 小数1桁（四捨五入）', () => {
    expect(formatNumber(12.34, 'decimal1')).toBe('12.3')
    expect(formatNumber(12.86, 'decimal1')).toBe('12.9')
  })

  it('percent1: 既定は自然な符号', () => {
    expect(formatNumber(2.1, 'percent1')).toBe('2.1%')
    expect(formatNumber(-8.4, 'percent1')).toBe('-8.4%')
  })

  it('percent1: signed で正に + を付す・大きい値は桁区切り', () => {
    expect(formatNumber(2.1, 'percent1', { signed: true })).toBe('+2.1%')
    expect(formatNumber(-8.4, 'percent1', { signed: true })).toBe('-8.4%')
    expect(formatNumber(8100, 'percent1', { signed: true })).toBe('+8,100.0%')
  })

  it('ratio1: 0–1 の割合を ×100 して %', () => {
    expect(formatNumber(0.016, 'ratio1')).toBe('1.6%')
    expect(formatNumber(1, 'ratio1')).toBe('100.0%')
    expect(formatNumber(0, 'ratio1')).toBe('0.0%')
  })

  it('欠損（null/NaN/undefined）は —', () => {
    expect(formatNumber(null, 'int')).toBe(MISSING)
    expect(formatNumber(Number.NaN, 'percent1')).toBe(MISSING)
    expect(formatNumber(undefined, 'yen')).toBe(MISSING)
  })
})

describe('formatWithUnit', () => {
  it('単位を後置（% は数値に含むため重複回避）', () => {
    expect(formatWithUnit(94600, 'yen', '円/㎡')).toBe('94,600 円/㎡')
    expect(formatWithUnit(6000, 'int', '人')).toBe('6,000 人')
    expect(formatWithUnit(2.1, 'percent1', '%')).toBe('2.1%')
    expect(formatWithUnit(null, 'int', '人')).toBe(MISSING)
  })
})

// --- 万円の金額（中古マンションの 70㎡換算・2026-12-10） -------------------------------------

describe('man_yen（万円の金額・10 万円に丸める）', () => {
  it('10 万円に丸めて 3 桁区切り（日吉 6,064.5 → 6,060・中央値 5,643.8 → 5,640）', () => {
    expect(formatNumber(6064.5, 'man_yen')).toBe('6,060')
    expect(formatNumber(5643.8, 'man_yen')).toBe('5,640')
    expect(formatNumber(1932.6, 'man_yen')).toBe('1,930')
  })

  it('境目：5 万円ちょうどは切り上げ、それ未満は切り捨て（四捨五入）', () => {
    expect(formatNumber(6065, 'man_yen')).toBe('6,070')
    expect(formatNumber(6064.99, 'man_yen')).toBe('6,060')
    expect(formatNumber(4, 'man_yen')).toBe('0')
    expect(formatNumber(5, 'man_yen')).toBe('10')
    expect(formatNumber(0, 'man_yen')).toBe('0')
  })

  it('1 億円以上も万円のまま（「1億1,400」と書かない＝単位の「万円」と重ねて読み違えない）', () => {
    expect(formatNumber(11_436.2, 'man_yen')).toBe('11,440')
    expect(formatNumber(10_000, 'man_yen')).toBe('10,000')
    expect(formatNumber(123_456, 'man_yen')).toBe('123,460')
    expect(formatWithUnit(11_436.2, 'man_yen', '万円')).toBe('11,440 万円')
  })

  it('単位つき・欠損', () => {
    expect(formatWithUnit(6064.5, 'man_yen', '万円')).toBe('6,060 万円')
    expect(formatWithUnit(null, 'man_yen', '万円')).toBe(MISSING)
    expect(formatNumber(Number.NaN, 'man_yen')).toBe(MISSING)
  })
})

describe('formatTick（軸の目盛）', () => {
  it('万円の金額は 3 桁区切りのまま（「1.2万（万円）」と読ませない）', () => {
    expect(formatTick(12_000, 'man_yen')).toBe('12,000')
    expect(formatTick(2_500, 'man_yen')).toBe('2,500')
    expect(formatTick(null, 'man_yen')).toBe(MISSING)
  })

  it('ほかの書式は今までどおり万・億で桁を抑える（formatCompact と同じ）', () => {
    for (const value of [12_000, 950, 123_456_789, -25_000]) {
      expect(formatTick(value, 'int')).toBe(formatCompact(value))
      expect(formatTick(value, 'yen')).toBe(formatCompact(value))
      expect(formatTick(value, null)).toBe(formatCompact(value))
    }
    expect(formatTick(12_000, 'int')).toBe('1.2万')
  })
})

describe('formatOfUnit（書式を持たない散布の軸）', () => {
  it('単位から書式（万円は中古マンションの man_yen・ほかは今までどおり）', () => {
    expect(formatOfUnit('万円')).toBe('man_yen')
    expect(formatOfUnit('%')).toBe('percent1')
    expect(formatOfUnit('円/㎡')).toBe('yen')
    expect(formatOfUnit(null)).toBe('decimal1')
    expect(formatOfUnit('人')).toBe('int')
    expect(formatOfUnit('万円/人')).toBe('int')
  })
})

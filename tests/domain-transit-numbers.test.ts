/**
 * バスが 1 路線だけの場所：数・割合・本数・日付の書き方（2026-12-31・`src/domain/transit/numbers.ts`）。
 *
 * どれも画面と AI の答えにそのまま出る。境目（0 人・1% 未満・全部・週に何日かだけ走る路線・24 時を越える時刻）を固定する。
 */

import { describe, expect, it } from 'vitest'
import {
  aboutPeopleJa,
  afterShare,
  afterWordJa,
  dateJa,
  hoursJa,
  peopleJa,
  peopleOf,
  percentJa,
  shareJa,
  thousandPeopleJa,
  tripsJa,
  UNKNOWN_TRIPS_JA,
  weekdayShortJa,
} from '@/domain/transit/numbers'

describe('人の数', () => {
  it.each([
    [0, '0 人'],
    [0.49, '0 人'],
    [0.5, '1 人'],
    [3_072.727, '3,073 人'],
    [1_234_567.5, '1,234,568 人'],
  ])('%s → %s', (people, expected) => {
    expect(peopleJa(people)).toBe(expected)
  })

  it.each([
    [9_999, '9,999 人'],
    [10_000, '約 1 万人'],
    [403_495, '約 40 万人'],
    [451_840, '約 45 万人'],
    [2_249_877, '約 220 万人'],
    [11_141_157, '約 1,100 万人'],
    [39_599_595, '約 4,000 万人'],
    [99_600_000, '約 1 億人'],
    [114_090_414, '約 1 億 1,000 万人'],
    [123_262_450, '約 1 億 2,000 万人'],
  ])('全国の値は有効数字 2 桁：%s → %s', (people, expected) => {
    expect(aboutPeopleJa(people)).toBe(expected)
  })

  it.each([
    [0, '千人未満'],
    [4, '約 4 千人'],
    [10, '約 1 万人'],
    [11, '約 1 万 1 千人'],
    [328, '約 32 万 8 千人'],
    [12_340, '約 1,234 万人'],
  ])('国の一覧表の千人の数：%s → %s', (thousand, expected) => {
    expect(thousandPeopleJa(thousand)).toBe(expected)
  })

  it('言葉のあとに続けるとき、数字の前は空け、「約」の前は空けない', () => {
    expect(`場所に${afterWordJa(peopleJa(300))}`).toBe('場所に 300 人')
    expect(`場所に${afterWordJa(aboutPeopleJa(330_000))}`).toBe('場所に約 33 万人')
  })
})

describe('割合', () => {
  it.each([
    [0, '0%'],
    [0.2, '1% 未満'],
    [0.5, '1%'],
    [20.5, '21%'],
    [99.4, '99%'],
    [99.5, '99% 以上'],
    [99.99, '99% 以上'],
    [100, '100%'],
  ])('%s%% → %s', (percent, expected) => {
    expect(percentJa(percent)).toBe(expected)
  })

  it('人の数で 0 人・全員と書けるときは、割合も 0%・100% にそろえる', () => {
    expect(shareJa(0.3, 10_000)).toBe('0%')
    expect(shareJa(1, 10_000)).toBe('1% 未満')
    expect(shareJa(9_999.7, 10_000)).toBe('100%')
    expect(shareJa(9_999, 10_000)).toBe('99% 以上')
  })

  it('分母が 0 人なら「—」（0% とは言わない）', () => {
    expect(shareJa(0, 0)).toBe('—')
    expect(peopleOf(0, 0)).toEqual({ people: 0, peopleJa: '0 人', share: 0, shareJa: '—' })
  })

  it('割合は四捨五入する前の数で出し、1 を超えない', () => {
    expect(peopleOf(1.4, 2.8)).toEqual({ people: 1, peopleJa: '1 人', share: 0.5, shareJa: '50%' })
    expect(peopleOf(10.0004, 10).share).toBe(1)
  })

  it('並べ方と条件に使う数も、書き方と同じ分け方（「0%」「—」と書く所が、高い順の先頭に来ない）', () => {
    const shareOf = (part: number, whole: number) => {
      const { share, shareJa: written } = peopleOf(part, whole)
      return [share, written]
    }
    expect(shareOf(0.49, 0.52)).toEqual([0, '0%'])
    expect(shareOf(0.3, 0.4)).toEqual([0, '—'])
    expect(shareOf(1.1, 1.2)).toEqual([1, '100%'])
    expect(shareOf(0, 0)).toEqual([0, '—'])
    expect(shareOf(1, 3)).toEqual([0.3333, '33%'])
  })

  it('続ける言葉は、% のあとだけ 1 字あける', () => {
    expect(afterShare('31%', 'です。')).toBe('31% です。')
    expect(afterShare('1% 未満', 'です。')).toBe('1% 未満です。')
  })
})

describe('本数', () => {
  const trips = (weekday: number | null, saturday: number | null, sunday: number | null) => ({
    weekday,
    saturday,
    sunday,
  })

  it.each([
    [trips(9, 9, 8), 5, '平日は片道 9 本・土曜は 9 本・日曜は 8 本'],
    [trips(5, 5, 5), 5, '平日も土日も片道 5 本'],
    [trips(6, 4, 4), 5, '平日は片道 6 本・土日は 4 本'],
    [trips(5, 0, 0), 5, '平日は片道 5 本・土日は来ない'],
    [trips(5, 3, 0), 5, '平日は片道 5 本・土曜は 3 本・日曜は来ない'],
    [trips(4.4, 4, 4), 5, '平日は 1 日平均で片道 4.4 本・土日は 4 本'],
    [trips(3.2, 0, 8), 2, '平日は週 2 日だけ走り、その日は片道 8 本・土曜は来ない・日曜は 8 本'],
    [trips(0.2, 0, 0), 2, '平日は月〜金の合計で片道 1 本・土日は来ない'],
    [trips(0, 2, 2), 0, '平日は来ない・土日は 2 本'],
    [trips(0, 0, 0), 0, '平日は来ない・土日は来ない'],
    [trips(1, 1, 1), 1, '平日は週 1 日だけ走り、その日は片道 5 本・土日は 1 本'],
  ])('%j（平日のうち %s 日走る）→ %s', (value, days, expected) => {
    expect(tripsJa(value, days)).toBe(expected)
  })

  it('時刻表が無ければ「分からない」と言う（0 本とは言わない）', () => {
    expect(tripsJa(trips(null, null, null), null)).toBe(UNKNOWN_TRIPS_JA)
    expect(weekdayShortJa(null, null)).toBe('分からない')
  })

  it.each([
    [9, 5, '9 本'],
    [4.4, 5, '4.4 本'],
    [1.6, 2, '週 2 日・4 本'],
    [0.2, 2, '週に 1 本'],
    [0, 0, '0 本'],
    [3, null, '3 本'],
  ])('表の欄の短い書き方：%s 本・%s 日 → %s', (weekday, days, expected) => {
    expect(weekdayShortJa(weekday, days)).toBe(expected)
  })
})

describe('時刻と日付', () => {
  it.each([
    ['06:15:00', '20:54:00', '6:15〜20:54'],
    ['05:05:00', '24:00:00', '5:05〜翌 0:00'],
    ['07:00:00', '25:10:00', '7:00〜翌 1:10'],
  ])('%s・%s → %s', (first, last, expected) => {
    expect(hoursJa(first, last)).toBe(expected)
  })

  it('時刻表が無ければ null', () => {
    expect(hoursJa(null, null)).toBeNull()
  })

  it('日付は年月日で書く', () => {
    expect(dateJa('2026-12-27')).toBe('2026 年 12 月 27 日')
    expect(dateJa('2026-05-05')).toBe('2026 年 5 月 5 日')
  })
})

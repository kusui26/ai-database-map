/**
 * AI の答えに、サーバが足す文（`src/ai/bus/complete.ts`・2027-01-02・PR-4）。照合は、言ったことが合っているかしか見ない。**言わなかったこと**
 * ——数に入っていない地区・見つからないわけ・代わりに分かること——は、ここで足す。
 */

import { describe, expect, it } from 'vitest'
import { completedAnswer, type Extras, isOnlyUnknown, isSaid } from '@/ai/bus/complete'

const NOTHING: Extras = {
  ...{ notesJa: [], whyNoneJa: null, floodNote: '洪水だけです。' },
  ...{ futureNote: null, instead: [] },
}
const UNKNOWN_TRIPS_JA =
  '本数の分からない地区が 7 か所あり、この中には入っていません（時刻表のオープンデータが見つからないため）。'
const WHY_JA = '住む人の 90% は、駅か、2 路線以上のバスまで歩けます。'

describe('「分かりません」だけの答えか', () => {
  it.each([
    'ラーメン屋の場所や、バスで行けるかどうかは、このデータでは分かりません。',
    '「アウトレット」は、栃木県佐野市の、バスが 1 路線だけの地区の一覧に見つかりません。',
    '2050 年のバスの色は、このデータには入っていません。',
    '申し訳ありません。そのことは、お答えできません。',
    'The colors of the buses are not included in this data.',
    "I can't tell which bus goes there.",
  ])('「%s」は、そう', (answer) => expect(isOnlyUnknown(answer)).toBe(true))

  it.each([
    '廃止や減便の予定は、このデータでは分かりません。バス会社か市町村の案内で確かめてください。',
    '乗っている人の数は分かりません。住んでいる人は 3,073 人です。',
    '乗っている人の数は分かりませんが、住んでいる人は 3,073 人です。',
    '「甑島」という名前の地区は一覧にありませんが、下甑町や上甑町の地区が入っています。',
    '行き方は分かりません。地図で駅を選んで聞くと分かります。',
    '津波のことは入っていません。洪水の区域の数は、75 歳以上の数と一緒に見られます。',
    'いちばん多い地区は、グリーンハイツです。',
    '廃止の予定は分かりません。いちばん多い地区は、グリーンハイツです。',
    '市町村の案内を見てください、このデータには入っていません。',
    '住んでいる人は 3,073 人ですが、乗っている人の数は分かりません。',
    '数は、公開データを決まった手順で数えたもので、AI が作った数ではありません。',
    'Timetables are not included in this data. Please check with the bus company.',
    '',
  ])('「%s」は、違う', (answer) => expect(isOnlyUnknown(answer)).toBe(false))
})

describe('断りを、もう言っているか', () => {
  it('そのままでも、言い回しが少し違っても、言っているとみる', () => {
    expect(isSaid(UNKNOWN_TRIPS_JA, `327 人です。${UNKNOWN_TRIPS_JA}`)).toBe(true)
    const near =
      '327 人です。時刻表のオープンデータが見つからないため、本数の分からない地区が 7 か所あり、入っていません。'
    expect(isSaid(UNKNOWN_TRIPS_JA, near)).toBe(true)
  })

  it('まちの名前を省いて言っていても、同じことを 2 度言わない', () => {
    const lead = '高知県土佐清水市の「本通」は、バスが 1 路線だけの地区の一覧にはありません。'
    expect(isSaid(lead, '「本通」は、1 路線だけの地区の一覧にはありません。')).toBe(true)
  })

  it('言い回しが近くても、断りの中の数を言っていなければ、言っているとみない', () => {
    const center = '三根のまん中あたりでは、駅は遠く、歩いて行けるバスは 2 路線です。'
    const listed =
      '三根では、駅まで 1km より遠く、歩いて行けるバスが 1 路線だけの場所に 1,212 人が住んでいます。来るのは、場所によって、どれかだけです。'
    expect(isSaid(center, listed)).toBe(false)
    expect(isSaid(UNKNOWN_TRIPS_JA, '本数の分からない地区があり、この中には入っていません。')).toBe(
      false,
    )
  })

  it('同じ言葉があるだけの、別のことは、言っているとみない', () => {
    expect(isSaid(UNKNOWN_TRIPS_JA, '平日の本数が片道 3 本以下の地区は 2 か所あります。')).toBe(
      false,
    )
    expect(isSaid(WHY_JA, '坂井市では、バスが 1 路線だけの場所は見つかりませんでした。')).toBe(
      false,
    )
  })
})

describe('足す文', () => {
  const text = '条件に合う地区に住む人は、合わせて 327 人です。'

  it('落とした断りを、答えのあとに 1 度だけ足す。言っていれば足さない', () => {
    const extras = { ...NOTHING, notesJa: [UNKNOWN_TRIPS_JA, UNKNOWN_TRIPS_JA] }
    expect(completedAnswer(text, extras)).toBe(`${text}\n${UNKNOWN_TRIPS_JA}`)
    const whole = `${text}${UNKNOWN_TRIPS_JA}`
    expect(completedAnswer(whole, extras)).toBe(whole)
    expect(completedAnswer(text, NOTHING)).toBe(text)
  })

  it('1 路線だけの場所が無いと言ったら、わけを足す。ほかの話なら足さない', () => {
    const extras = { ...NOTHING, whyNoneJa: WHY_JA }
    for (const none of [
      '坂井市では、バスが 1 路線だけの場所は見つかりませんでした。',
      'バスが 1 路線だけの地区はありません。',
      'このまちに、1 路線だけの所は見つからないです。',
    ]) {
      expect(completedAnswer(none, extras), none).toBe(`${none}\n${WHY_JA}`)
    }
    const other = '坂井市の人口は、8 万 5 千人です。'
    expect(completedAnswer(other, extras)).toBe(other)
  })

  it('洪水の数を言ったら、安全という意味ではないと添える。数を言っていなければ添えない', () => {
    const flood = '洪水の浸水想定区域に住む人は 101 人です。'
    expect(completedAnswer(flood, NOTHING)).toBe(`${flood}\n洪水だけです。`)
    const without = '洪水のことは、ふだんの地図で見られます。'
    expect(completedAnswer(without, NOTHING)).toBe(without)
    expect(completedAnswer(text, NOTHING)).toBe(text)
  })

  it('先の年を聞かれて、先の数を言ったら、いまの路線のままなら、という前提を添える', () => {
    const note = 'いまの路線が 1 本も変わらなかったときの数です。'
    const asked = { ...NOTHING, futureNote: note }
    const future = '2050 年には約 850 万人になる推計です。'
    expect(completedAnswer(future, asked)).toBe(`${future}\n${note}`)
    expect(completedAnswer(`${future}${note}`, asked)).toBe(`${future}${note}`)
    // 先の年を聞かれていない・先の数を言っていない
    expect(completedAnswer(future, NOTHING)).toBe(future)
    expect(completedAnswer('路線の先の予定は、市町村に聞いてください。', asked)).not.toContain(note)
    expect(completedAnswer('いまは 3,073 人です。', asked)).not.toContain(note)
    expect(completedAnswer('2050 年の推計は、まちを開くと見られます。', asked)).not.toContain(note)
  })

  it('代わりに分かることが先で、断りはあと', () => {
    const extras = {
      ...NOTHING,
      notesJa: ['まん中あたりで見ました。'],
      instead: ['駅の近くです。'],
    }
    expect(completedAnswer('人数は、分かりません。', extras)).toBe(
      '人数は、分かりません。\n駅の近くです。\nまん中あたりで見ました。',
    )
  })

  it('「分かりません」だけなら、代わりに分かることを足す。同じことは 2 度言わない', () => {
    const instead = ['「里」は、一覧に見つかりません。', '地図でその場所を押すと分かります。']
    const extras = { ...NOTHING, instead }
    const unknown = '店の場所は、このデータでは分かりません。'
    expect(completedAnswer(unknown, extras)).toBe([unknown, ...instead].join('\n'))
    expect(completedAnswer('「里」は、一覧に見つかりません。', extras)).toBe(instead.join('\n'))
    expect(completedAnswer(text, extras)).toBe(text)
  })
})

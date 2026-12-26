/**
 * 質問に書かれた、これからの年（`src/ai/asked-year.ts`・2026-12-26・`docs/260728_chat_scatter_plot_timeout_mitigation.md` §10.9）。
 *
 * モデルが年を渡し忘れた将来推計は、この年で決める。間違えたときの重さは同じではない：拾えなければ既定の 2050 年（図の題に年が出る）だが、
 * **頼まれていない年を拾うと、聞かれたことと違う年の順位を、既定だと断らずに出す**。だから、1 つに決まらない言い方と、年でない数は拾わない。
 */

import { describe, expect, it } from 'vitest'
import { EVAL_CASES } from '@/ai/eval/cases'
import { askedFutureYear } from '@/ai/asked-year'

describe('askedFutureYear：1 つの質問に書かれた年', () => {
  it.each([
    ['福島県で、2050年の推計人口が少ない駅を5つ教えて', 2050],
    ['2070年の将来人口が少ない駅を教えて', 2070],
    ['横浜市で、2040年までに人口が増える駅は？', 2040],
    ['２０４０年の推計人口が多い駅は？', 2040],
    ['2040 年の推計人口が多い駅は？', 2040],
    ['2040年度の推計人口が多い駅は？', 2040],
    ['2030年代に人口が増える駅は？', 2030],
    // 値の無い年も拾う（無いことは、解決器が断る）
    ['2028年の推計人口が多い駅は？', 2028],
    ['2099年の人口は？', 2099],
    // 同じ年を 2 回言っても 1 つ
    ['2050年の人口が多い駅は？2050年に向けて増える駅も', 2050],
    // 実績の年は数えない
    ['2020年から2040年までに人口が増える駅は？', 2040],
    ['2020〜2040年の増減率が大きい駅は？', 2040],
    ['2025年と比べて、2050年に人口が減る駅は？', 2050],
    // 年でない数は数えない
    ['乗降が2060人以上の駅で、2040年の推計人口が多い順は？', 2040],
  ])('%s → %s', (question, year) => {
    expect(askedFutureYear([question])).toBe(year)
  })

  it.each([
    // 年を言っていない
    '千葉県で、将来の人口が多い駅は？',
    '20年後の人口が多い駅は？',
    '',
    // 実績の年だけ
    '2025年の人口が多い駅は？',
    '2025年の人口が多く、将来も増える駅は？',
    '2015年から2020年に人口が増えた駅は？',
    // 1 つに決まらない
    '2040年と2050年の推計人口を比べて',
    '2040〜2050年に人口が減る駅は？',
    '2040～2050年に人口が減る駅は？',
    '2040・2050年の推計人口は？',
    '2040から2050年の推計人口は？',
    '2040-2050年の推計人口は？',
    // 年でない数
    '乗降が2050人以上の駅は？',
    '地価が2050円/㎡より高い駅は？',
    '12040年の人口は？',
    '20500年の人口は？',
  ])('決めない：%s', (question) => {
    expect(askedFutureYear([question])).toBeNull()
  })
})

describe('askedFutureYear：続きの質問', () => {
  const FIRST = '東京都で、2040年の推計人口が多い駅は？'

  it('将来のことだと自分で言わない質問は、前の質問の年を引き継ぐ（いくつ続いても）', () => {
    expect(askedFutureYear([FIRST, 'じゃあ、千葉県は？'])).toBe(2040)
    expect(askedFutureYear([FIRST, 'じゃあ、千葉県は？', '埼玉県も', '2km 圏だと？'])).toBe(2040)
  })

  it('間にほかの話があっても、いちばん近い年（モデルが将来推計を選ばなければ使わない）', () => {
    expect(askedFutureYear([FIRST, '渋谷の水害リスクは？', '川崎市も教えて'])).toBe(2040)
    expect(askedFutureYear(['2030年の推計人口が多い駅は？', FIRST, '川崎市は？'])).toBe(2040)
  })

  it('新しい年を言えば、その年', () => {
    expect(askedFutureYear([FIRST, '2060年だと？'])).toBe(2060)
    expect(askedFutureYear([FIRST, '2060年だと？', '千葉県は？'])).toBe(2060)
  })

  it('将来のことだと言う質問は、引き継がない（年の指定が無い＝既定の年）', () => {
    expect(askedFutureYear([FIRST, '神奈川県で、将来の人口が多い駅は？'])).toBeNull()
    expect(askedFutureYear([FIRST, '今後、人口が増える駅は？'])).toBeNull()
    expect(askedFutureYear([FIRST, '20年後だと？'])).toBeNull()
    // その続きも、既定の年のまま（さかのぼりすぎない）
    expect(askedFutureYear([FIRST, '神奈川県で、将来の人口が多い駅は？', '千葉県は？'])).toBeNull()
  })

  it('前の質問の年が 1 つに決まらなければ、もっと前までさかのぼらない', () => {
    expect(askedFutureYear([FIRST, '2050年と2060年を比べて', '千葉県は？'])).toBeNull()
  })

  it('質問が無い・どこにも年が無いときは null', () => {
    expect(askedFutureYear([])).toBeNull()
    expect(askedFutureYear(['千葉県は？', '埼玉県は？'])).toBeNull()
  })
})

describe('askedFutureYear：評価の質問', () => {
  it('これからの年を書いた質問は、どれもその年になる（書いていない質問は null）', () => {
    const mismatched = EVAL_CASES.flatMap(({ id, query }) => {
      const written = [...new Set(query.match(/20[3-9]\d(?=年)/g) ?? [])]
      const expected = written.length === 1 ? Number(written[0]) : null
      return askedFutureYear([query]) === expected ? [] : [`${id}: ${query}`]
    })
    expect(mismatched).toEqual([])
  })
})

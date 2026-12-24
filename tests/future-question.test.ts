/**
 * これからの人口だけを聞いている問いか（`src/ai/future-question.ts`・2026-12-24・`docs/261222_PLAN_population_2025_update.md` §19.3）。
 *
 * 真の回は、2025 年の人口の断りの添え方を AI に渡さない。間違えたときの重さは同じではない：これからだけの問いを見落としても、前と同じ
 * （将来の答えに断りが付くことがある）だけだが、いまの人口の問いに当てると、**2025 年の数を、断りなしに言う**。だから、いま・これまでの
 * 言い方が混ざる問いと、迷う言い方には当てない。
 */

import { describe, expect, it } from 'vitest'
import { EVAL_CASES } from '@/ai/eval/cases'
import { asksOnlyAboutFuture } from '@/ai/future-question'

describe('asksOnlyAboutFuture', () => {
  it.each([
    'この駅のまわりの人口は、2050年までにどうなる？',
    '東急東横線の沿線の人口は、2050年までにどうなる？',
    '東急東横線沿線の人口は2050年までにどれだけ減る？',
    'この場所の周りの人口は 2050 年にどうなる？',
    '横浜市と川崎市の将来の人口を比べて',
    '２０４０年の人口は？',
    'この駅の 2050 年の人口は？',
    '2050年の人口は？今後も減る？',
    '2070年の人口は？',
    '10年後の人口は？',
    '20 年後、このあたりの人口は減る？',
    '今後の人口は？',
    'この駅の人口はどうなりますか？',
    '2020年から2050年までに、人口は何％減る？',
  ])('当てる：%s', (question) => {
    expect(asksOnlyAboutFuture(question)).toBe(true)
  })

  it.each([
    // これからのことを聞いていない
    '新宿駅の人口は？',
    '東急東横線の沿線の人口は増えている？',
    '東京駅の人口推移を教えて',
    '武蔵小杉駅の周辺はどんなエリア？',
    '2025年の人口は？',
    // いま・これまでのことも聞いている（2025 年の数を答える）
    'いまの人口と、2050年の人口を比べて',
    '今と2050年の人口は？',
    '現在の人口と将来の人口は？',
    '最新の人口と将来の人口は？',
    '最近の人口と、2050年の人口は？',
    '2025年と2050年の人口を比べて',
    '２０２５年から２０５０年までの変化は？',
    '人口は増えている？今後は？',
    '人口は減ってる？20年後は？',
    '人口は減っていますか？将来は？',
    '人口は減ってますか？20年後は？',
    'これまでと、2050年までの人口は？',
    '人口の推移を、2050年まで見せて',
    // 迷う言い方・似た言い方
    'これから住む駅の人口は？',
    '人口はどうなっている？',
    '人口はどうなった？',
    '2029年の人口は？',
  ])('当てない：%s', (question) => {
    expect(asksOnlyAboutFuture(question)).toBe(false)
  })

  it('続けて聞いても同じ答え（正規表現に前の回の位置を残さない）', () => {
    const question = '2050年の人口は？'
    expect([1, 2, 3].map(() => asksOnlyAboutFuture(question))).toEqual([true, true, true])
  })

  it('評価の問いで当たるのは、これからを聞く問だけ（ほかの問に渡す言葉は変わらない）', () => {
    const asked = EVAL_CASES.filter(({ query }) => asksOnlyAboutFuture(query)).map(({ id }) => id)
    expect(asked).toEqual([
      'rank-future-2050',
      'rank-working-age-line',
      'scatter-age-future',
      'area-summary-line',
      'guide-future',
      'guide-future-compare',
      'area-age-line',
      'point-future',
      'guide-station-future',
    ])
  })
})

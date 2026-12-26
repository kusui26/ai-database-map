/**
 * 質問に書かれた、これからの年（`src/ai/asked-year.ts`・2026-12-26・`docs/260728_chat_scatter_plot_timeout_mitigation.md` §10.9）。
 *
 * モデルが年を渡し忘れた将来推計は、この年で決める。間違えたときの重さは同じではない：拾えなければ既定の 2050 年（図の題に年が出る）だが、
 * **頼まれていない年を拾うと、聞かれたことと違う年の順位を、既定だと断らずに出す**。だから、年でない数・人口のことでない予定の年・打ち消した
 * 年は拾わない。
 */

import { describe, expect, it } from 'vitest'
import { getEntry } from '@/shared/catalog'
import { askedFutureYears, NEWEST_ACTUAL_YEAR } from '@/ai/asked-year'
import { resolveMetricKey } from '@/ai/metric-resolver'
import { ASKED_YEAR_CASES } from './fixtures/asked-year-cases'

const THIS_YEAR = 2026
const asked = (...questions: string[]): readonly number[] => askedFutureYears(questions, THIS_YEAR)

/** その会話で、モデルが年を渡さずに将来の人口を頼んだときの、図の年。 */
function shownYear(questions: readonly string[]): number | null {
  const askedYears = askedFutureYears(questions, THIS_YEAR)
  const resolution = resolveMetricKey({ metric: 'pop_pred', askedYears })
  return resolution.ok ? (getEntry(resolution.key)?.year ?? null) : null
}

describe('実装を見ずに書いた 404 の聞き方で、期待どおりの年になる', () => {
  /** 合わないと分かっているもの（まれな言い方か、質問だけからは決められないもの）。直ったら、ここから消す。 */
  const KNOWN_LEFT = [
    '2020年から20年間の人口増減率',
    '将来人口ランキング → これは2050年の？2040年が見たい',
    '半世紀後の人口ランキング',
    '2030年から10年後の人口が多い駅',
    '十五年後の人口が多い駅',
    // 人数は 2035 年の値がある（点検の人は、2030・2040・2050 年しか無い生産年齢人口の図で考えた）
    '10年後の生産年齢人口の増減率ランキング',
    'R12年の将来人口ランキング',
    'R22の将来人口ランキング',
    '令和二十二年の人口が多い駅',
    'Which stations will have the largest population in 20 years?',
    '二〇四〇年の人口が多い駅',
    // 指標ごとに年が違う。人数の図は 2050 年になり、note が「聞かれた 2040年は入っていない」と言う
    '2040年の将来人口と、2050年の高齢化率の散布図',
    '2050年の高齢化率と2040年の将来人口の散布図',
    '将来人口ランキング → 一番先の年で',
    '2035年まで賃貸に住む予定。そのあと家を買うなら将来人口が減らない駅は？',
    '2040年の将来人口ランキング → 年の指定なしで',
  ]

  it('合わないのは、分かっている 16 だけ', () => {
    expect(ASKED_YEAR_CASES).toHaveLength(404)
    const wrong = ASKED_YEAR_CASES.filter(([questions, years]) => {
      const shown = shownYear(questions)
      return shown === null || !years.includes(shown)
    })
    expect(wrong.map(([questions]) => questions.join(' → '))).toEqual(KNOWN_LEFT)
  })
})

describe('askedFutureYears：1 つの質問に書かれた年', () => {
  it.each<[string, readonly number[]]>([
    ['福島県で、2050年の推計人口が少ない駅を5つ教えて', [2050]],
    ['２０４０ 年度の推計人口が多い駅は？', [2040]],
    ['令和22年の推計人口が多い駅', [2040]],
    ['2050年の人口が多い駅は？2050年に向けて増える駅も', [2050]],
    ['2030年と2040年の推計人口が多い駅', [2030, 2040]],
    // 値の無い年も渡す（無いことは、解決器が言う）
    ['2036年の人口が多い駅', [2036]],
    ['2100年の人口が多い駅', [2100]],
    // 「年」の無い数は、推計の値がある年だけ
    ['2020-2040の人口増減率', [2040]],
    ['2050の人口', [2050]],
    ['2048の人口', []],
    // 今年から数える
    ['20年後の人口が多い駅', [2046]],
    ['二十年後の人口が多い駅', [2046]],
    ['今後10年で人口が増える駅', [2036]],
    ['30年たっても人口が減らない駅', [2056]],
    ['5年以内に人口が増える駅', [2031]],
    ['20年後の2046年', [2046]],
  ])('%s → %j', (question, years) => {
    expect(asked(question)).toEqual(years)
  })

  it.each([
    // 年を言っていない
    '千葉県で、将来の人口が多い駅は？',
    '数十年後の人口が多い駅',
    '',
    // 実績の年
    '2025年の人口が多く、将来も増える駅は？',
    '令和7年国勢調査の人口が多く、将来も増える駅',
    '2026年の地価と将来人口の散布図',
    '平成30年の人口と将来人口を比べて、増える駅',
    // 年でない数
    '人口が2050人以上の駅で、将来増える駅',
    '地価が2030円以上で将来人口が増える駅',
    '半径2030mで将来人口が多い駅',
    '20500年の人口',
    '12040年の人口',
    '24年後半に地価が上がった駅の将来人口',
    '築40年のマンションが多い駅の将来人口',
    '築20年以内のマンションが多い駅で、将来人口が増える駅',
    '過去20年で人口が増え、将来も増える駅',
    '35年ローンを組むので、将来人口が減らない駅',
    '30年は住むつもり。将来人口が減らない駅は？',
    // 人口のことでない予定の年
    '2030年までに引っ越したいのですが、将来人口が増える駅を教えて',
    '2037年にリニアが通るので、将来人口が増える駅は？',
    '5年後に家を買いたい。将来人口が減らない駅は？',
    // 打ち消した年だけ
    '2050年は先すぎる',
  ])('年の指定が無い：%s', (question) => {
    expect(asked(question)).toEqual([])
  })

  it.each<[string, number]>([
    ['2050年じゃなくて2040年で', 2040],
    ['2050年は遠すぎるから2035年くらいで', 2035],
    ['2050年から2040年に変えて', 2040],
    ['2050年になってるけど2040年で見たい', 2040],
    ['2050年より2030年が知りたい', 2030],
  ])('打ち消した年は選ばない：%s → %i', (question, year) => {
    expect(asked(question)).toEqual([year])
  })

  it.each<[string, number]>([
    ['2040年になっても人口が減らない駅', 2040],
    ['2040年になると人口が増える駅は？', 2040],
    ['2040年に人口が増える駅に引っ越したい', 2040],
    ['2040年に向けて家を買うなら、人口が増える駅は？', 2040],
    ['2040年にできるだけ人口が多い駅', 2040],
    ['2028年に入居予定です。2045年でも人口が多い駅は？', 2045],
  ])('打ち消しや予定に似ていても、人口の年は選ぶ：%s → %i', (question, year) => {
    expect(asked(question)).toEqual([year])
  })

  it('実績のある年は、推計の年として聞いているときだけ選ぶ', () => {
    expect(asked('2025年の将来推計人口が多い駅')).toEqual([2025])
    expect(asked('2025年は？')).toEqual([2025])
    expect(asked('2025年の国勢調査と比べて、将来増える駅')).toEqual([])
    // 地価の 2026 年まで実績がある。これが動いたら、2027 年の扱いを見直す
    expect(NEWEST_ACTUAL_YEAR).toBe(2026)
  })
})

describe('askedFutureYears：続きの質問', () => {
  const FIRST = '東京都で、2040年の推計人口が多い駅は？'

  it('時期の話が無ければ、前の質問の年（いくつ続いても・間にほかの話があっても）', () => {
    expect(asked(FIRST, 'じゃあ、千葉県は？')).toEqual([2040])
    expect(asked(FIRST, '千葉県だとどうなる？')).toEqual([2040])
    expect(asked(FIRST, '千葉県の将来人口が多い駅は？')).toEqual([2040])
    expect(asked(FIRST, 'じゃあ、千葉県は？', '埼玉県も', '2km 圏だと？')).toEqual([2040])
    expect(asked(FIRST, '渋谷の水害リスクは？', '川崎市も教えて')).toEqual([2040])
    expect(asked('20年後の人口が多い駅', '千葉県は？')).toEqual([2046])
  })

  it('前の質問の予定の年や、人数・実績の年は引き継がない・混ぜない', () => {
    expect(asked('2030年までに家を買いたいんだけど', '横浜市で人口が増える駅は？')).toEqual([])
    expect(asked(FIRST, '2050人以上の駅だけ')).toEqual([2040])
    expect(asked(FIRST, '2025年の人口と比べて増える駅は？')).toEqual([2040])
    expect(asked(FIRST, '2030年までに引っ越したいので、千葉県も見たい')).toEqual([2040])
  })

  it('新しい年を言えば、その年（「年」が無くても・2 桁でも・データの無い年でも）', () => {
    expect(asked(FIRST, '2060年だと？')).toEqual([2060])
    expect(asked(FIRST, '2050は？')).toEqual([2050])
    expect(asked(FIRST, '60年は？')).toEqual([2060])
    expect(asked(FIRST, '2100年だと？')).toEqual([2100])
    expect(asked(FIRST, '2060年だと？', '千葉県は？')).toEqual([2060])
  })

  it('前の質問の年から数える言い方', () => {
    expect(asked(FIRST, 'その10年後は？')).toEqual([2050])
    expect(asked(FIRST, 'その10年前は？')).toEqual([2030])
    expect(asked('将来人口が多い駅は？', 'その10年後は？')).toEqual([])
  })

  it('前の年を打ち消しただけなら、その年に戻さない（既定の年）', () => {
    expect(asked(FIRST, '2040年は近すぎる。別の年で')).toEqual([])
    expect(asked(FIRST, 'もっと先は？')).toEqual([])
  })

  it('質問が無い・どこにも年が無いときは空', () => {
    expect(asked()).toEqual([])
    expect(asked('千葉県は？', '埼玉県は？')).toEqual([])
  })
})

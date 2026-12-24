/**
 * 人口の増減の順位に、頼まれた向きの駅が 1 つも無いとき（2026-12-24・`docs/261222_PLAN_population_2025_update.md` §18.6・PR-3）。
 *
 * 奥多摩から 5km の 4 駅は、いちばん大きい白丸で +0.0%。順位表はそれでも「上位」を返すので、無いことをサーバが言い切る。
 * **言い切ってよい範囲だけ**を言うかを見る（最初の版は、値の範囲や ⚠ の除外を付けた順位で、増えた駅があるのに「無い」と言った・独立した点検）。
 */

import { describe, expect, it } from 'vitest'
import { noneChangedJa } from '@/ai/ranking-none'
import { buildRanking } from '@/domain/ranking/presenter'
import { type RankingResponse } from '@/shared/api'
import { entries } from '@/shared/catalog'

type Rows = readonly (readonly [string, number])[]

/** 駅と値（並びはサーバの順位のまま）→ 順位の応答。 */
function rankingOf(key: string, order: 'asc' | 'desc', values: Rows): RankingResponse {
  const rows = values.map(([name, value], index) => ({
    grp: `${name}#0`,
    stationName: name,
    prefecture: '東京都',
    value,
    flagValue: 0,
    rank: index + 1,
  }))
  return buildRanking(key, [], order, rows, rows.length, 0)
}

const TOP = { order: 'desc', excludeLowN: false } as const
const BOTTOM = { order: 'asc', excludeLowN: false } as const
const CHANGE = 'pop_gr_2025_2020_1km'
const OKUTAMA: Rows = [
  ['白丸', 0],
  ['古里', -9.7],
  ['鳩ノ巣', -14.4],
  ['奥多摩', -14.9],
]

describe('noneChangedJa', () => {
  it('上位の先頭が 0 以下なら、増えたと言える駅は無い（0.0% は四捨五入のあと——「増えた駅」とは言い切らない）', () => {
    expect(noneChangedJa(rankingOf(CHANGE, 'desc', OKUTAMA), TOP)).toBe(
      '人口が増えたと言える駅は 1 つもありません（増減率のある 4 駅のうち、いちばん上の白丸で +0.0%）。' +
        '「人口が増えた駅」を聞かれたら、最初にそう答える。',
    )
  })

  it('1 駅でも増えていれば、何も言わない（先頭が +0.1%）', () => {
    const rows: Rows = [['白丸', 0.1], ...OKUTAMA.slice(1)]
    expect(noneChangedJa(rankingOf(CHANGE, 'desc', rows), TOP)).toBe('')
  })

  it('下位は「減った」：先頭が 0 以上なら 1 つも無い・負なら言わない', () => {
    const grown: Rows = [
      ['関内', 0],
      ['新高島', 6.9],
    ]
    expect(noneChangedJa(rankingOf(CHANGE, 'asc', grown), BOTTOM)).toContain(
      '人口が減ったと言える駅は 1 つもありません（増減率のある 2 駅のうち、いちばん上の関内で +0.0%）',
    )
    expect(noneChangedJa(rankingOf(CHANGE, 'asc', [['奥多摩', -0.1]]), BOTTOM)).toBe('')
  })

  it('⚠ を除いた順位は、除いたあとの駅の話だと言う（除いた駅が増えていることがある：武田尾 16→20 人）', () => {
    const response = rankingOf(CHANGE, 'desc', [['雲雀丘花屋敷', -0.2]])
    expect(noneChangedJa(response, { order: 'desc', excludeLowN: true })).toContain(
      '（⚠ を除く、増減率のある 1 駅のうち、いちばん上の雲雀丘花屋敷で -0.2%）',
    )
  })

  it('値の範囲を付けた順位では言わない（「0% 以下」で絞れば、先頭はいつも 0 以下）', () => {
    const bounds = { min: null, max: 0, labelJa: '0% 以下' }
    expect(noneChangedJa({ ...rankingOf(CHANGE, 'desc', OKUTAMA), bounds }, TOP)).toBe('')
    const atLeast = { min: 0, max: null, labelJa: '0% 以上' }
    const grown = rankingOf(CHANGE, 'asc', [['関内', 0]])
    expect(noneChangedJa({ ...grown, bounds: atLeast }, BOTTOM)).toBe('')
  })

  it('将来推計は推計だと言い、これからのこととして言う（将来を断定しない）', () => {
    const future = noneChangedJa(
      rankingOf('pop_gr_pred_2024_2050_1km', 'desc', [['奥多摩', -52.1]]),
      TOP,
    )
    expect(future).toMatch(/^推計では、人口が増えると言える駅は 1 つもありません/)
    expect(future).not.toContain('増えた')
  })

  it('年齢の順位は、だれの増減かを言う', () => {
    const working = rankingOf('pop15_64_gr_pred_2024_2050_1km', 'desc', [['奥多摩', -60]])
    expect(noneChangedJa(working, TOP)).toMatch(/^推計では、生産年齢人口が増えると言える駅は/)
    const past = rankingOf('pop15_64_gr_2020_2015_1km', 'desc', [['奥多摩', -20]])
    expect(noneChangedJa(past, TOP)).toMatch(/^生産年齢人口が増えたと言える駅は/)
  })

  it('人口の増減率のファミリは、どれも呼び名を持つ（カタログに足したら、ここで落ちる）', () => {
    const families = new Map(
      entries
        .filter(
          ({ category, kind, rankable }) =>
            rankable && kind === 'growth' && category.startsWith('population'),
        )
        .map(({ baseMetric, key }) => [baseMetric, key]),
    )
    expect(families.size).toBeGreaterThanOrEqual(5)
    for (const [family, key] of families) {
      expect(noneChangedJa(rankingOf(key, 'desc', [['奥多摩', -1]]), TOP), family).not.toBe('')
    }
  })

  it('人口の増減でない順位（地価・乗降客数・人口の数）と、近い順・0 件では言わない', () => {
    for (const key of ['lp_gr_2026_2025_1km', 'rate_covid', 'pop_2025_1km']) {
      expect(noneChangedJa(rankingOf(key, 'desc', [['奥多摩', -3]]), TOP), key).toBe('')
    }
    const nearest: RankingResponse = { ...rankingOf(CHANGE, 'desc', OKUTAMA), sort: 'distance' }
    expect(noneChangedJa(nearest, TOP)).toBe('')
    expect(noneChangedJa(rankingOf(CHANGE, 'desc', []), TOP)).toBe('')
  })
})

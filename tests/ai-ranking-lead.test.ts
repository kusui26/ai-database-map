/**
 * 人口の順位で、答えの最初に書かせる 1 文（2026-12-24・`docs/261222_PLAN_population_2025_update.md` §18.6・§19.3・PR-3）。
 *
 * - 頼まれた向きの駅が 1 つも無い（`noneChangedJa`）：奥多摩から 5km の 4 駅は、いちばん大きい白丸で +0.0%。順位表はそれでも「上位」を
 *   返すので、無いことをサーバが言い切る
 * - いちばんの駅（`topStationJa`）：終わりの 1 文（いつの値か・作り方）も添えさせる順位で、駅の名前が答えから落ちないように
 *
 * どちらも**事実と違う言い切りをしないか**を見る。独立した点検で見つかった言い過ぎ：値の範囲や ⚠ の除外を付けた順位で、増えた駅があるのに
 * 「無い」と言う・期間を言わない（交野市は 2015→2020年に 1 つも無く、2020→2025年には 3 駅が増えた）。
 */

import { describe, expect, it } from 'vitest'
import { noneChangedJa, topStationJa } from '@/ai/ranking-lead'
import { buildRanking } from '@/domain/ranking/presenter'
import { type RankingResponse } from '@/shared/api'
import { entries } from '@/shared/catalog'

type Rows = readonly (readonly [string, number])[]

/** 駅と値（並びはサーバの順位のまま）→ 順位の応答。`total` は範囲の中の駅の数。 */
function rankingOf(
  key: string,
  order: 'asc' | 'desc',
  values: Rows,
  total = values.length,
): RankingResponse {
  const rows = values.map(([name, value], index) => ({
    grp: `${name}#0`,
    stationName: name,
    prefecture: '東京都',
    value,
    flagValue: 0,
    rank: index + 1,
  }))
  return buildRanking(key, [], order, rows, total, 0)
}

/** 値の範囲を付けた順位（範囲の外に `outside` 駅）。 */
function withBounds(
  response: RankingResponse,
  { min, max }: { readonly min: number | null; readonly max: number | null },
  outside: number,
): RankingResponse {
  return { ...response, bounds: { min, max, labelJa: '範囲' }, outOfBoundsCount: outside }
}

/** 渡す形：条件と置き場所を先に言い、答えに入れる 1 文だけを「」に入れる（文のあとに指示を続けると、指示ごと答えに写す）。 */
const firstSaid = (askedJa: string, sentenceJa: string): string =>
  `「${askedJa}」を聞かれたら、答えの最初に次の 1 文を書く：「${sentenceJa}」`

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
  it('上位がどれも増えていなければ、期間・範囲・いちばん大きい駅を添えて言い切る', () => {
    expect(noneChangedJa(rankingOf(CHANGE, 'desc', OKUTAMA.slice(1)), TOP)).toBe(
      firstSaid(
        '人口が増えた駅',
        '2020→2025年に人口が増えた駅は 1 つもありません（増減率のある 3 駅のうち、いちばん大きい古里で -9.7%）。',
      ),
    )
  })

  it('いちばん大きい駅が +0.0% なら、「0.1% 以上増えた駅」が無いと言う（四捨五入のあとなので、数人増えていることがある）', () => {
    expect(noneChangedJa(rankingOf(CHANGE, 'desc', OKUTAMA), TOP)).toBe(
      firstSaid(
        '人口が増えた駅',
        '2020→2025年に人口が 0.1% 以上増えた駅は 1 つもありません（増減率のある 4 駅のうち、いちばん大きい白丸で +0.0%）。',
      ),
    )
  })

  it('1 駅でも増えていれば、何も言わない（先頭が +0.1%）', () => {
    const rows: Rows = [['白丸', 0.1], ...OKUTAMA.slice(1)]
    expect(noneChangedJa(rankingOf(CHANGE, 'desc', rows), TOP)).toBe('')
  })

  it('下位は「減った」：どれも減っていなければ 1 つも無い（いちばん小さい駅で言う）・負の駅があれば言わない', () => {
    const grown: Rows = [
      ['柴又', 0.8],
      ['京成金町', 6.9],
    ]
    expect(noneChangedJa(rankingOf(CHANGE, 'asc', grown), BOTTOM)).toContain(
      '2020→2025年に人口が減った駅は 1 つもありません（増減率のある 2 駅のうち、いちばん小さい柴又で +0.8%）',
    )
    expect(noneChangedJa(rankingOf(CHANGE, 'asc', [['関内', 0]]), BOTTOM)).toContain(
      '人口が 0.1% 以上減った駅は',
    )
    expect(noneChangedJa(rankingOf(CHANGE, 'asc', [['奥多摩', -0.1]]), BOTTOM)).toBe('')
  })

  it('前の 5 年の順位では、その期間のことだと言う（今の 5 年には増えていることがある・交野市）', () => {
    const past = rankingOf('pop_gr_2020_2015_1km', 'desc', [['河内森', -1.2]])
    expect(noneChangedJa(past, TOP)).toContain('：「2015→2020年に人口が増えた駅は 1 つもありません')
  })

  it('⚠ を除いた順位は、除いたあとの駅の話だと言う（除いた駅が増えていることがある：武田尾 16→20 人）', () => {
    const response = rankingOf(CHANGE, 'desc', [['雲雀丘花屋敷', -0.2]], 11)
    expect(noneChangedJa(response, { order: 'desc', excludeLowN: true })).toContain(
      '（⚠ を除く、増減率のある 11 駅のうち、いちばん大きい雲雀丘花屋敷で -0.2%）',
    )
  })

  it('いちばん変わった駅が範囲の外に隠れる順位では言わない（「0% 以下」で絞れば、先頭はいつも 0 以下）', () => {
    const top = withBounds(rankingOf(CHANGE, 'desc', OKUTAMA), { min: null, max: 0 }, 75)
    expect(noneChangedJa(top, TOP)).toBe('')
    const bottom = rankingOf(CHANGE, 'asc', [['関内', 0]])
    expect(noneChangedJa(withBounds(bottom, { min: 0, max: null }, 3), BOTTOM)).toBe('')
  })

  it('反対側だけの範囲なら言い切れる：駅の数は範囲の外も数える（「0% 以上」で絞ると白丸だけが残る）', () => {
    const top = rankingOf(CHANGE, 'desc', OKUTAMA.slice(0, 1))
    expect(noneChangedJa(withBounds(top, { min: 0, max: null }, 3), TOP)).toContain(
      '人口が 0.1% 以上増えた駅は 1 つもありません（増減率のある 4 駅のうち、いちばん大きい白丸で +0.0%）',
    )
    const bottom = rankingOf(CHANGE, 'asc', [['東根', 0]])
    expect(noneChangedJa(withBounds(bottom, { min: null, max: 0 }, 2), BOTTOM)).toContain(
      '（増減率のある 3 駅のうち、いちばん小さい東根で +0.0%）',
    )
  })

  it('近い順は、全部の駅が並んでいるときだけ言う（並びの先頭でなく、いちばん大きい駅で）', () => {
    const near: Rows = [
      ['奥多摩', -14.9],
      ['白丸', -0.3],
      ['鳩ノ巣', -14.4],
    ]
    const all: RankingResponse = { ...rankingOf(CHANGE, 'desc', near), sort: 'distance' }
    expect(noneChangedJa(all, TOP)).toContain('いちばん大きい白丸で -0.3%')
    const cut: RankingResponse = { ...rankingOf(CHANGE, 'desc', near, 20), sort: 'distance' }
    expect(noneChangedJa(cut, TOP)).toBe('')
  })

  it('将来推計は推計だと言い、期間とともにこれからのこととして言う（将来を断定しない）', () => {
    const future = noneChangedJa(
      rankingOf('pop_gr_pred_2024_2050_1km', 'desc', [['奥多摩', -52.1]]),
      TOP,
    )
    expect(future).toMatch(
      /^「人口が増える駅」を聞かれたら、.+：「2020→2050年・R6推計で、人口が増える駅は 1 つもありません/,
    )
    expect(future).not.toContain('増えた')
    const aged = rankingOf('pop65_gr_pred_2024_2050_1km', 'asc', [['豊洲', 7.8]])
    expect(noneChangedJa(aged, BOTTOM)).toMatch(
      /：「2020→2050年・R6推計で、65歳以上の人口が減る駅は 1 つもありません/,
    )
  })

  it('年齢の順位は、だれの増減かを言う', () => {
    const working = rankingOf('pop15_64_gr_pred_2024_2050_1km', 'desc', [['奥多摩', -60]])
    expect(noneChangedJa(working, TOP)).toMatch(/推計で、生産年齢人口が増える駅は/)
    const past = rankingOf('pop15_64_gr_2020_2015_1km', 'desc', [['奥多摩', -20]])
    expect(noneChangedJa(past, TOP)).toMatch(/：「2015→2020年に生産年齢人口が増えた駅は/)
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

  it('人口の増減でない順位（地価・乗降客数・人口の数）と、0 件では言わない', () => {
    for (const key of ['lp_gr_2026_2025_1km', 'rate_covid', 'pop_2025_1km']) {
      expect(noneChangedJa(rankingOf(key, 'desc', [['奥多摩', -3]]), TOP), key).toBe('')
    }
    expect(noneChangedJa(rankingOf(CHANGE, 'desc', []), TOP)).toBe('')
  })
})

describe('topStationJa', () => {
  const PEOPLE = 'pop_2025_1km'
  const HONJO: Rows = [
    ['本庄早稲田', 12.7],
    ['神保原', -0.8],
    ['本庄', -2.9],
  ]
  /** 先頭の駅に ⚠（母数が小さい）を立てる。 */
  const flaggedTop = (response: RankingResponse): RankingResponse => ({
    ...response,
    rows: response.rows.map((row, index) => (index === 0 ? { ...row, flagged: true } : row)),
  })

  it('増減率：いつの・何が・どの駅で・いくつか。率の順位なので「高い・低い」（増えた人数の順ではない）', () => {
    expect(topStationJa(rankingOf(CHANGE, 'desc', HONJO), TOP)).toBe(
      firstSaid(
        '人口が増えた駅',
        '2020→2025年の人口増減率がいちばん高い駅は本庄早稲田（+12.7%）です。',
      ),
    )
    const falling = rankingOf(CHANGE, 'asc', [...HONJO].reverse())
    expect(topStationJa(falling, BOTTOM)).toBe(
      firstSaid('人口が減った駅', '2020→2025年の人口増減率がいちばん低い駅は本庄（-2.9%）です。'),
    )
  })

  it('人口：単位を付けて「多い・少ない」', () => {
    const many = rankingOf(PEOPLE, 'desc', [
      ['武蔵小杉', 78_961],
      ['阪東橋', 77_000],
    ])
    expect(topStationJa(many, TOP)).toBe(
      firstSaid('人口が多い駅', '2025年の人口がいちばん多い駅は武蔵小杉（78,961 人）です。'),
    )
    const few = rankingOf(PEOPLE, 'asc', [
      ['土合', 12],
      ['奥多摩', 900],
    ])
    expect(topStationJa(few, BOTTOM)).toBe(
      firstSaid('人口が少ない駅', '2025年の人口がいちばん少ない駅は土合（12 人）です。'),
    )
  })

  it('いちばんの駅が参考値（⚠）なら、そう言う（全国の 1 位は、2020 年に数人だった安比高原の +8,020.0%）', () => {
    const national = rankingOf(CHANGE, 'desc', [
      ['安比高原', 8020],
      ['愛・地球博記念公園', 207.6],
    ])
    expect(topStationJa(flaggedTop(national), TOP)).toContain(
      'いちばん高い駅は安比高原（+8,020.0%・⚠ 参考値）です。',
    )
    expect(topStationJa(national, TOP)).not.toContain('参考値')
  })

  it('同じ値の駅がほかにもあれば「など」を付ける（1 駅だけだと言い切らない）。見える桁で比べる', () => {
    const emptied = rankingOf(CHANGE, 'asc', [
      ['上厚内', -100],
      ['尺別', -100],
      ['夕張', -20],
    ])
    expect(topStationJa(emptied, BOTTOM)).toContain('いちばん低い駅は上厚内など（-100.0%）です。')
    const close = rankingOf(CHANGE, 'desc', [
      ['新丸子', 5.94],
      ['横浜', 5.9],
    ])
    expect(topStationJa(close, TOP)).toContain('いちばん高い駅は新丸子など（+5.9%）です。')
  })

  it('⚠ を除いた順位は、除いたあとの駅の話だと言う', () => {
    const asked = { order: 'desc', excludeLowN: true } as const
    expect(topStationJa(rankingOf(CHANGE, 'desc', HONJO), asked)).toContain(
      '：「⚠ を除くと、2020→2025年の人口増減率がいちばん高い駅は本庄早稲田',
    )
  })

  it('いちばんの駅が隠れうる順位（上位に上限・下位に下限・全部は並んでいない近い順）では言わない', () => {
    const top = rankingOf(CHANGE, 'desc', HONJO)
    expect(topStationJa(withBounds(top, { min: null, max: 20 }, 3), TOP)).toBe('')
    expect(topStationJa(withBounds(top, { min: 0, max: null }, 3), TOP)).toContain('本庄早稲田')
    const bottom = rankingOf(CHANGE, 'asc', [...HONJO].reverse())
    expect(topStationJa(withBounds(bottom, { min: -10, max: null }, 3), BOTTOM)).toBe('')
    const near: Rows = [
      ['本庄', -2.9],
      ['本庄早稲田', 12.7],
      ['神保原', -0.8],
    ]
    const all: RankingResponse = { ...rankingOf(CHANGE, 'desc', near), sort: 'distance' }
    expect(topStationJa(all, TOP)).toContain('いちばん高い駅は本庄早稲田（+12.7%）')
    const cut: RankingResponse = { ...rankingOf(CHANGE, 'desc', near, 20), sort: 'distance' }
    expect(topStationJa(cut, TOP)).toBe('')
  })

  it('人口の数と増減率でない順位（地価・乗降客数・高齢化率）と、0 件では言わない', () => {
    for (const key of ['lp_gr_2026_2025_1km', 'rate_covid', 'pop65_share_2020_1km']) {
      expect(topStationJa(rankingOf(key, 'desc', [['奥多摩', 3]]), TOP), key).toBe('')
    }
    expect(topStationJa(rankingOf(CHANGE, 'desc', []), TOP)).toBe('')
  })
})

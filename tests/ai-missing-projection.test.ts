/**
 * 順位・散布に、推計が無くて入らなかった駅を AI に言う（`src/ai/missing-projection.ts`・2026-12-26・
 * `docs/261222_PLAN_population_2025_update.md` §21）。
 *
 * もとの国勢調査の年に人のいなかった駅（双葉・大野など）には推計の行が無く、順位から黙って抜ける。福島県で少ない順に並べた回と、当てはまる駅が
 * 双葉だけの回（双葉町）で、抜けた駅と理由が渡り、「0 件」「0 人」と言わせないことを見る。DB は `@/db/queries` の関数だけを差し替える。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({
  rankByColumn: vi.fn(),
  scatterPoints: vi.fn(),
  stationMetricValues: vi.fn(),
  datasetRows: vi.fn(),
}))

vi.mock('@/db/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/db/queries')>()
  return { ...actual, ...db }
})

const { TOOL_SPECS } = await import('@/ai/tool-specs')

const CTX = { origin: 'http://localhost:3000' }
const FUKUSHIMA = { prefectures: ['福島県'] }
const LEFT_OUT =
  'には推計が無い（R6推計のもとになる2020年の人口が 0 人）ので、入っていない。「0 人になる」という推計ではない。'

/** もとの年の人数の列の、条件に当てはまる駅の値（値の無い駅は null）。 */
function stationsWith(values: Readonly<Record<string, number | null>>): void {
  db.stationMetricValues.mockResolvedValue({
    stationCount: Object.keys(values).length,
    values: Object.entries(values).map(([grp, value]) => ({ grp, value, flagged: false })),
  })
}

/** 順位の 1 ページ（空なら 0 件）。 */
function rankedWith(names: readonly string[]): void {
  db.rankByColumn.mockResolvedValue({
    rows: names.map((stationName, index) => ({
      grp: `${stationName}#0`,
      stationName,
      prefecture: '福島県',
      value: index + 4,
      flagValue: 0,
      rank: index + 1,
    })),
    total: names.length,
    outOfBounds: 0,
  })
}

/** 返却を JSON の形で読む。 */
async function ranked(input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const parsed = TOOL_SPECS.rankStations.inputSchema.parse(input)
  return JSON.parse(JSON.stringify((await TOOL_SPECS.rankStations.run(parsed, CTX)).forLlm))
}

beforeEach(() => {
  rankedWith(['赤岩', '早戸'])
  db.scatterPoints.mockResolvedValue([])
  db.datasetRows.mockResolvedValue({})
  stationsWith({ '双葉#0': null, '大野#0': null, '赤岩#0': 13, '早戸#0': 40 })
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('順位（rankStations）', () => {
  it('少ない順では、推計の無い駅の名前と理由を言う（もとの年の人数の列で見分ける）', async () => {
    const result = await ranked({ metric: 'pop_pred', order: 'asc', ...FUKUSHIMA })
    expect(result.missingStations).toBe(`双葉・大野 ${LEFT_OUT}`)
    expect(result.total).toBe(2)
    expect(db.stationMetricValues).toHaveBeenCalledTimes(1)
    expect(db.stationMetricValues.mock.calls[0]?.[0]).toBe('pop_pred_2024_2020_1km')
  })

  it('増減率・年齢の推計・前の版の誤差でも、その版のもとの年で見分ける', async () => {
    const baseOf = async (input: Record<string, unknown>): Promise<unknown> => {
      db.stationMetricValues.mockClear()
      await ranked({ order: 'asc', ...FUKUSHIMA, ...input })
      return db.stationMetricValues.mock.calls[0]?.[0]
    }
    expect(await baseOf({ metric: 'pop_gr_pred', radiusM: 2000 })).toBe('pop_pred_2024_2020_2km')
    expect(await baseOf({ metric: 'pop65_share_pred' })).toBe('pop_pred_2024_2020_1km')
    expect(await baseOf({ metric: 'pop_err', radiusM: 10_000 })).toBe('pop_pred_2018_2015_10km')
  })

  it('抜けた駅が無ければ何も言わない。0 で入っていたころの DB でも、挙げる駅は同じ', async () => {
    stationsWith({ '赤岩#0': 13, '早戸#0': 40 })
    expect(await ranked({ metric: 'pop_pred', order: 'asc', ...FUKUSHIMA })).not.toHaveProperty(
      'missingStations',
    )
    stationsWith({ '双葉#0': 0, '赤岩#0': 13 })
    const old = await ranked({ metric: 'pop_pred', order: 'asc', ...FUKUSHIMA })
    expect(old.missingStations).toBe(`双葉 ${LEFT_OUT}`)
  })

  it('多い順と、実績の指標では調べない（抜けた駅は話に出ない・問い合わせを増やさない）', async () => {
    for (const input of [
      { metric: 'pop_pred', order: 'desc' },
      { metric: 'pop_pred' },
      { metric: 'pop', order: 'asc' },
      { metric: 'lp_med', order: 'asc' },
    ]) {
      expect(await ranked({ ...FUKUSHIMA, ...input })).not.toHaveProperty('missingStations')
    }
    expect(db.stationMetricValues).not.toHaveBeenCalled()
  })

  it('10 駅を超えれば、名前を並べずに数で言う', async () => {
    const named = (count: number): Record<string, number | null> =>
      Object.fromEntries([
        ['赤岩#0', 13],
        ...Array.from({ length: count }, (_, i) => [`駅${i}#0`, null]),
      ])
    stationsWith(named(11))
    const many = await ranked({ metric: 'pop_pred', order: 'asc' })
    expect(many.missingStations).toBe(`空港や山の上など、11 駅 ${LEFT_OUT}`)
    stationsWith(named(10))
    const ten = await ranked({ metric: 'pop_pred', order: 'asc' })
    expect(String(ten.missingStations)).toContain('駅0・駅1・')
  })

  it('当てはまる駅がどれも推計の無い駅なら、0 件とは言わせず、推計が無いと言わせる', async () => {
    rankedWith([])
    stationsWith({ '双葉#0': null })
    const result = await ranked({ metric: 'pop_pred', ...FUKUSHIMA })
    expect(result).toMatchObject({
      total: 0,
      noFigure: expect.stringContaining(
        '：条件に当てはまる駅には推計が無いので、図は出していません。',
      ),
      hint: `双葉 ${LEFT_OUT}推計が無いことと、その理由を利用者に伝えてください。`,
    })
  })

  it('推計のある駅もある 0 件（値の範囲など）は、今までの説明に、抜けた駅を足す', async () => {
    rankedWith([])
    const result = await ranked({ metric: 'pop_pred', ...FUKUSHIMA })
    expect(result.noFigure).toContain('条件に当てはまる駅が 0 件だったので')
    expect(String(result.hint)).toMatch(
      /^双葉・大野 には推計が無い.*0 件だったことを利用者に伝えて/,
    )
  })

  it('当てはまる駅が 1 つも無い 0 件と、実績の指標の 0 件は、今までどおり', async () => {
    rankedWith([])
    stationsWith({})
    for (const metric of ['pop_pred', 'lp_med']) {
      const result = await ranked({ metric, ...FUKUSHIMA })
      expect(result.noFigure).toContain('条件に当てはまる駅が 0 件だったので')
      expect(String(result.hint)).toMatch(/^条件（場所・会社/)
    }
  })

  it('調べるのに失敗しても、順位は返す', async () => {
    db.stationMetricValues.mockRejectedValue(new Error('落ちた'))
    const result = await ranked({ metric: 'pop_pred', order: 'asc', ...FUKUSHIMA })
    expect(result.total).toBe(2)
    expect(result).not.toHaveProperty('missingStations')
  })
})

describe('散布（compareGrowth）', () => {
  it('点が 1 つも無い回に、推計の無い駅と理由を言う', async () => {
    stationsWith({ '双葉#0': null, '大野#0': null })
    const input = { x: 'pop_2025_1km', y: 'pop_pred', ...FUKUSHIMA }
    const { forLlm } = await TOOL_SPECS.compareGrowth.run(input, CTX)
    expect(forLlm).toMatchObject({
      total: 0,
      noFigure: expect.stringContaining('条件に当てはまる駅には推計が無い'),
      hint: expect.stringMatching(/^双葉・大野 には推計が無い/),
    })
  })

  it('点があれば調べない', async () => {
    db.scatterPoints.mockResolvedValue([
      { grp: '赤岩#0', stationName: '赤岩', x: 4, y: 1, xFlag: 0, yFlag: 0 },
    ])
    await TOOL_SPECS.compareGrowth.run({ x: 'pop_2025_1km', y: 'pop_pred', ...FUKUSHIMA }, CTX)
    expect(db.stationMetricValues).not.toHaveBeenCalled()
  })
})

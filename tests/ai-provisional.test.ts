/**
 * 2025 年の人口の作り方が、AI の返り値のどこにあるか（2026-12-23・`docs/261222_PLAN_population_2025_update.md` §8）。
 *
 * 国の 2025 年のメッシュが出るまで、2025 年の人口は国勢調査の小地域の人口を割り振った値。画面の値の下の 1 行と同じ文
 * （カタログの `provisionalJa`）を、順位と散布は `reading`、データセットは `notes` と meta.json に載せる。使わない指標の返却は
 * 以前と同じ形（知らない欄を足すと、関係の無い答えが変わる）。順位と散布の `reading` は、答えの終わりに添える 1 文（指標・期間・
 * 作り方・2026-12-24・PR-3・言葉は `tests/ai-provisional-guide.test.ts`）。順位は、答えの最初に書く 1 文（いちばんの駅か、頼まれた
 * 向きの駅が無いこと・言葉は `tests/ai-ranking-lead.test.ts`）が先に付く。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type StationListItem } from '@/shared/api'
import { datasetSecret, signDatasetToken } from '@/ai/dataset/token'
import { provisionalFigureReadingJa } from '@/ai/provisional-guide'
import { resetRateLimitStore } from '@/ai/rate-limit'

const db = vi.hoisted(() => ({
  rankByColumn: vi.fn(),
  scatterPoints: vi.fn(),
  datasetRows: vi.fn(),
  listStations: vi.fn(),
  stationHazardSummaries: vi.fn(),
}))

vi.mock('@/db/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/db/queries')>()
  return { ...actual, ...db }
})

const { TOOL_SPECS } = await import('@/ai/tool-specs')
const { GET } = await import('@/app/api/dataset/route')

const CTX = { origin: 'http://localhost:3000' }
const MADE_HOW = '2025年は国勢調査の小地域の人口を当サイトで割り振った値です。'
/** 期間（「2020→2025年」）と指標の呼び名ごとの、順位と散布の添え方。 */
const readingOf = (periodJa: string, metricJa = '1km圏の人口増減率'): string =>
  provisionalFigureReadingJa({ year: 2025, noteJa: MADE_HOW }, { metricJa, periodJa })
const KACHIDOKI: StationListItem = {
  grp: '勝どき#0',
  stationName: '勝どき',
  label: '勝どき',
  prefecture: '東京都',
  municipality: '中央区',
  municipalityCode: '13102',
  lon: 139.77748,
  lat: 35.65917,
  nOp: 1,
  operators: '東京都',
  paxLatest: 100_000,
}

/** 返却を JSON の形で読む（型の共用体を潰さずに中身を見る）。 */
function jsonOf(forLlm: unknown): Record<string, unknown> {
  return JSON.parse(JSON.stringify(forLlm))
}

beforeEach(() => {
  resetRateLimitStore()
  db.rankByColumn.mockResolvedValue({
    rows: [
      {
        grp: '市場前#0',
        stationName: '市場前',
        prefecture: '東京都',
        value: 78.7,
        flagValue: 0,
        rank: 1,
      },
    ],
    total: 1,
    outOfBounds: 0,
  })
  db.scatterPoints.mockResolvedValue([
    { grp: '市場前#0', stationName: '市場前', x: 78.7, y: 50, xFlag: 0, yFlag: 0 },
  ])
  db.listStations.mockResolvedValue([KACHIDOKI])
  db.datasetRows.mockResolvedValue({
    '勝どき#0': { pop_2025_1km: 74888, pop_gr_2025_2020_1km: 7.4, pop_pooled_2025_1km: 1 },
  })
  db.stationHazardSummaries.mockResolvedValue([])
})

afterEach(() => {
  vi.clearAllMocks()
})

/** 答えの最初に書かせる 1 文。 */
const firstSaid = (askedJa: string, sentenceJa: string): string =>
  `「${askedJa}」を聞かれたら、答えの最初に次の 1 文を書く：「${sentenceJa}」`

describe('順位（rankStations）', () => {
  it('既定の年（2020→2025 年・人口も 2025 年）の順位には、いちばんの駅を言う 1 文と、いつの値か・作り方を言う 1 文を reading に', async () => {
    for (const [metric, metricJa, periodJa, firstJa] of [
      [
        'pop_gr',
        '1km圏の人口増減率',
        '2020→2025年',
        firstSaid(
          '人口が増えた駅',
          '全国で、1km圏の人口増減率（2020→2025年）がいちばん高い駅は市場前（東京都・+78.7%）です。',
        ),
      ],
      [
        'pop',
        '1km圏の人口',
        '2025年',
        firstSaid(
          '人口が多い駅',
          '全国で、1km圏の人口（2025年）がいちばん多い駅は市場前（東京都・79 人）です。',
        ),
      ],
      [
        'pop_gr_2025_1995_5km',
        '5km圏の人口増減率',
        '1995→2025年',
        firstSaid(
          '人口が増えた駅',
          '全国で、5km圏の人口増減率（1995→2025年）がいちばん高い駅は市場前（東京都・+78.7%）です。',
        ),
      ],
    ] as const) {
      const { forLlm } = await TOOL_SPECS.rankStations.run({ metric }, CTX)
      expect(jsonOf(forLlm).reading, metric).toBe(`${firstJa}${readingOf(periodJa, metricJa)}`)
    }
  })

  describe('頼まれた向きの駅が 1 つも無い順位（2026-12-24・言い方は `tests/ai-ranking-lead.test.ts`）', () => {
    /** 先頭の駅（白丸）の値を決めた順位を頼む。2 番目の駅は、頼んだ向きに 10 ポイント劣る。 */
    async function readingAt(value: number, input: Record<string, unknown>): Promise<string> {
      const row = { prefecture: '東京都', flagValue: 0 }
      const next = input.order === 'asc' ? value + 10 : value - 10
      db.rankByColumn.mockResolvedValue({
        rows: [
          { ...row, grp: '白丸#0', stationName: '白丸', value, rank: 1 },
          { ...row, grp: '奥多摩#0', stationName: '奥多摩', value: next, rank: 2 },
        ],
        total: 4,
        outOfBounds: 0,
      })
      const parsed = TOOL_SPECS.rankStations.inputSchema.parse({ metric: 'pop_gr', ...input })
      const { forLlm } = await TOOL_SPECS.rankStations.run(parsed, CTX)
      return String(jsonOf(forLlm).reading)
    }

    it('答えの最初に書く 1 文（そのこと・いちばんの駅の 1 文は重ねない）と、終わりに添える 1 文を、この順に渡す', async () => {
      expect(await readingAt(0, {})).toBe(
        firstSaid(
          '人口が増えた駅',
          '全国で、2020→2025年に 1km圏の人口が 0.1% 以上増えた駅は 1 つもありません（増減率のある 4 駅のうち、いちばん大きい白丸で +0.0%）。',
        ) + readingOf('2020→2025年'),
      )
    })

    it('頼まれた向きで言う（下位なら「減った」）。その向きの駅があれば、いちばんの駅を言う', async () => {
      expect(await readingAt(0.4, { order: 'asc' })).toContain(
        '：「全国で、2020→2025年に 1km圏の人口が減った駅は 1 つも',
      )
      expect(await readingAt(-0.4, { order: 'asc' })).toBe(
        firstSaid(
          '人口が減った駅',
          '全国で、1km圏の人口増減率（2020→2025年）がいちばん低い駅は白丸（東京都・-0.4%）です。',
        ) + readingOf('2020→2025年'),
      )
      expect(await readingAt(0.4, { order: 'desc' })).toBe(
        firstSaid(
          '人口が増えた駅',
          '全国で、1km圏の人口増減率（2020→2025年）がいちばん高い駅は白丸（東京都・+0.4%）です。',
        ) + readingOf('2020→2025年'),
      )
    })

    it('⚠ を除いた順位は、除いたあとの駅の話だと言う（既定は除かない）', async () => {
      expect(await readingAt(-0.2, { excludeLowN: true })).toContain('（⚠ を除く、増減率のある')
      expect(await readingAt(-0.2, {})).toContain('（増減率のある')
    })

    it('値の範囲を付けた順位では、どちらも言わない（「0% 以下」で絞った先頭は、いつも 0 以下）', async () => {
      expect(await readingAt(-0.2, { maxValue: 0 })).toBe(readingOf('2020→2025年'))
      expect(await readingAt(0.2, { minValue: 0, order: 'asc' })).toBe(readingOf('2020→2025年'))
    })
  })

  it('2025 年の人口が参考値の駅には、印と意味を付け、いちばんの駅ならそう言う（増減率も・画面の順位には出さない）', async () => {
    db.datasetRows.mockResolvedValue({ '市場前#0': { pop_pooled_2025_1km: 1 } })
    for (const metric of ['pop', 'pop_gr']) {
      const { effects, forLlm } = await TOOL_SPECS.rankStations.run({ metric }, CTX)
      expect(db.datasetRows, metric).toHaveBeenLastCalledWith(['市場前#0'], ['pop_pooled_2025_1km'])
      const { reading, rows, notice } = jsonOf(forLlm)
      expect(rows, metric).toEqual([expect.objectContaining({ name: '市場前', noticed: true })])
      expect(notice, metric).toBe('この駅の周りは町の番号や区切りが変わったため、参考値です。')
      expect(reading, metric).toMatch(/市場前（東京都・[^（）]+・参考値）です。」/)
      expect(JSON.stringify(effects), metric).not.toMatch(/noticed|参考値/)
    }
  })

  it('参考値の印の無い順位は、印も意味も付けない。2025 年の人口でない順位では、印を引かない', async () => {
    const { forLlm } = await TOOL_SPECS.rankStations.run({ metric: 'pop_gr' }, CTX)
    expect(JSON.stringify(jsonOf(forLlm))).not.toMatch(/noticed|notice|参考値/)
    db.datasetRows.mockClear()
    for (const metric of ['pop_gr_2020_2015_1km', 'pop_gr_pred', 'pax']) {
      await TOOL_SPECS.rankStations.run({ metric }, CTX)
    }
    expect(db.datasetRows).not.toHaveBeenCalled()
  })

  it('2020 年までの人口・推計・ほかの指標の順位には、どちらの 1 文も付けない（返却は以前と同じ形）', async () => {
    for (const metric of ['pop_gr_2020_2015_1km', 'pop_2020_1km', 'pop_gr_pred', 'pax', 'lp_med']) {
      const { forLlm } = await TOOL_SPECS.rankStations.run({ metric }, CTX)
      expect(jsonOf(forLlm), metric).not.toHaveProperty('reading')
    }
  })
})

describe('散布（compareGrowth）', () => {
  it('どちらかの軸が 2025 年の人口なら 1 回だけ付ける（両方でも重ねない）', async () => {
    const figureReading = async (x: string, y: string): Promise<unknown> =>
      jsonOf((await TOOL_SPECS.compareGrowth.run({ x, y }, CTX)).forLlm).reading
    // もう片方の軸は期間が違う（コロナ前後の回復率は 2019→2022 年）ので、どちらの期間かを言う
    expect(await figureReading('pop_gr', 'rate_covid')).toBe(readingOf('2020→2025年'))
    expect(await figureReading('rate_covid', 'pop')).toBe(readingOf('2025年', '1km圏の人口'))
    expect(await figureReading('pop_gr', 'pop')).toBe(readingOf('2020→2025年'))
    expect(await figureReading('pop_gr_2020_2015_1km', 'rate_covid')).toBeUndefined()
    // 同じ指標の 2 つの期間を比べる回は、軸で言い分ける（2015→2020年の軸まで 2020→2025年と読ませない）
    expect(await figureReading('pop_gr', 'pop_gr_2020_2015_1km')).toBe(
      readingOf('2020→2025年', '横軸の1km圏の人口増減率'),
    )
    expect(await figureReading('pop_2020_1km', 'pop')).toBe(
      readingOf('2025年', '縦軸の1km圏の人口'),
    )
    // 半径が違えば、半径で見分けられる
    expect(await figureReading('pop_2020_5km', 'pop')).toBe(readingOf('2025年', '1km圏の人口'))
  })
})

describe('データセット（buildDataset・meta.json）', () => {
  async function build(metrics: string[]): Promise<Record<string, unknown>> {
    const input = TOOL_SPECS.buildDataset.inputSchema.parse({ grps: ['勝どき#0'], metrics })
    return jsonOf((await TOOL_SPECS.buildDataset.run(input, CTX)).forLlm)
  }

  it('作り方の文と、参考値の印の読み方（除外せず、注記して使う）・どの値の印かを渡す', async () => {
    const result = await build(['pop', 'pop_gr'])
    expect(result.notes).toEqual(
      expect.arrayContaining([
        `pop_2025_1km・pop_gr_2025_2020_1km：${MADE_HOW}`,
        '注意だけのフラグ列（pop_pooled_2025_1km）は 1=注意・0=該当なし。これだけが 1 の行は値を使えるので、除外せず、注記して使うこと（除外のフラグ列も 1 の行は、そちらに従う）。',
        'フラグが立つ駅: pop_pooled_2025_1km=1',
      ]),
    )
    expect(result.columns).toEqual([
      expect.objectContaining({
        key: 'pop_2025_1km',
        flag: null,
        noticeFlag: 'pop_pooled_2025_1km',
      }),
      expect.objectContaining({ key: 'pop_gr_2025_2020_1km', flag: 'pop_lowbase_2020_1km' }),
      expect.objectContaining({ key: 'pop_pooled_2025_1km', role: 'flag' }),
      expect.objectContaining({ key: 'pop_lowbase_2020_1km', role: 'flag' }),
    ])
  })

  it('除外と注意が同じフラグの列には、注意のフラグを重ねて書かない', async () => {
    const result = await build(['pop_gr_2020_2015_1km', 'lp_med'])
    expect(JSON.stringify(result.columns)).not.toContain('noticeFlag')
    expect(JSON.stringify(result.notes)).not.toContain('割り振った値')
    expect(JSON.stringify(result.notes)).not.toContain('除外せず')
  })

  it('meta.json にも同じ文・列の noticeFlagKey・出典', async () => {
    const signed = signDatasetToken(
      {
        grps: ['勝どき#0'],
        keys: ['pop_2025_1km', 'pop_pooled_2025_1km'],
        shape: 'wide',
      },
      { secret: datasetSecret(), now: Date.now() },
    )
    const response = await GET(
      new Request(`http://localhost/api/dataset?t=${signed.token}&kind=meta`),
    )
    expect(response.status).toBe(200)
    const meta = jsonOf(await response.json())
    expect(meta.notes).toEqual(expect.arrayContaining([`pop_2025_1km：${MADE_HOW}`]))
    expect(meta.columns).toEqual([
      expect.objectContaining({
        key: 'pop_2025_1km',
        reliabilityFlagKey: null,
        noticeFlagKey: 'pop_pooled_2025_1km',
      }),
      expect.objectContaining({ key: 'pop_pooled_2025_1km', noticeOnly: true }),
    ])
    expect(JSON.stringify(meta.sources)).toContain('令和7年国勢調査 小地域集計（基本単位区）')
  })
})

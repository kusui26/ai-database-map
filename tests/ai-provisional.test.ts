/**
 * 2025 年の人口の作り方が、AI の返り値のどこにあるか（2026-12-23・`docs/261222_PLAN_population_2025_update.md` §8）。
 *
 * 国の 2025 年のメッシュが出るまで、2025 年の人口は国勢調査の小地域の人口を割り振った値。画面の値の下の 1 行と同じ文
 * （カタログの `provisionalJa`）を、順位と散布は `reading`、データセットは `notes` と meta.json に載せる。使わない指標の返却は
 * 以前と同じ形（知らない欄を足すと、関係の無い答えが変わる）。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type StationListItem } from '@/shared/api'
import { datasetSecret, signDatasetToken } from '@/ai/dataset/token'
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

describe('順位（rankStations）', () => {
  it('既定の年（2020→2025 年・人口も 2025 年）の順位には、作り方の文を reading に', async () => {
    for (const metric of ['pop_gr', 'pop']) {
      const { forLlm } = await TOOL_SPECS.rankStations.run({ metric }, CTX)
      expect(jsonOf(forLlm).reading, metric).toBe(MADE_HOW)
    }
  })

  it('2020 年までの人口・推計・ほかの指標の順位には付けない（返却は以前と同じ形）', async () => {
    for (const metric of ['pop_gr_2020_2015_1km', 'pop_gr_pred', 'pax', 'lp_med']) {
      const { forLlm } = await TOOL_SPECS.rankStations.run({ metric }, CTX)
      expect(jsonOf(forLlm), metric).not.toHaveProperty('reading')
    }
  })
})

describe('散布（compareGrowth）', () => {
  it('どちらかの軸が 2025 年の人口なら 1 回だけ付ける（両方でも重ねない）', async () => {
    const readingOf = async (x: string, y: string): Promise<unknown> =>
      jsonOf((await TOOL_SPECS.compareGrowth.run({ x, y }, CTX)).forLlm).reading
    expect(await readingOf('pop_gr', 'rate_covid')).toBe(MADE_HOW)
    expect(await readingOf('rate_covid', 'pop')).toBe(MADE_HOW)
    expect(await readingOf('pop_gr', 'pop')).toBe(MADE_HOW)
    expect(await readingOf('pop_gr_2020_2015_1km', 'rate_covid')).toBeUndefined()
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

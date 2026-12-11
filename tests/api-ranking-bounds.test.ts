/**
 * 共通 API の**値の範囲・近い順・距離**（2026-12-11・不動産 PR-3・計画書 261210 §6・§11.1）を、DB を差し替えて本物のルートで確かめる。
 *
 * - `/api/ranking`：min・max（指標の単位・画面に出る値で比べる閾値にして SQL へ）・sort=distance（起点の駅と半径と組でだけ）。
 *   応答に範囲（bounds・言い方）と範囲の外の駅の数（outOfBoundsCount）・近い順（sort）。行に距離の言い方（distanceJa）。題に範囲と「近い順」。
 *   範囲も近い順も使わない応答は以前と同じ形（足した欄を載せない）
 * - 誤り（下限＞上限・数でない・近い順に起点が無い・知らない並べ方）は 400 で、集計を走らせない
 * - `/api/stations/classes`：max（上限より高い駅の印と数・段は替えない）と、`near:` のエリアの同心円
 *
 * SQL（rank_by_column_page）そのものは `pipeline/golden_rank_page_test.py` が本物の DB で確かめる。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type RankRow, type StationMetricValue } from '@/db/queries'
import { rankingResponseSchema, type StationRow } from '@/shared/api'
import { stationClassesResponseSchema } from '@/shared/area-summary'
import { rankingPanel } from '@/domain/ranking/panel'
import { buildRanking } from '@/domain/ranking/presenter'

const db = vi.hoisted(() => ({
  rankByColumn: vi.fn(),
  stationByGrp: vi.fn(),
  stationMetricValues: vi.fn(),
  datasetRows: vi.fn(),
}))

vi.mock('@/db/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/db/queries')>()
  return { ...actual, ...db }
})

const { GET: getRanking } = await import('@/app/api/ranking/route')
const { GET: getClasses } = await import('@/app/api/stations/classes/route')

const OTEMACHI: StationRow = {
  grp: '大手町#1',
  stationName: '大手町',
  label: '大手町',
  searchLabel: '大手町（東京都）',
  prefecture: '東京都',
  municipality: '千代田区',
  lon: 139.764186,
  lat: 35.685174,
  nOp: 2,
  operators: null,
  paxLatest: null,
  lpNearUse: null,
  levelComplete: true,
}

const ROWS: RankRow[] = [
  {
    grp: '荒川区役所前#0',
    stationName: '荒川区役所前',
    prefecture: '東京都',
    value: 5779.2,
    flagValue: 1,
    rank: 1,
    distM: 5912,
  },
  {
    grp: '大島#0',
    stationName: '大島',
    prefecture: '東京都',
    value: 5328.4,
    flagValue: null,
    rank: 2,
    distM: 6350,
  },
]

const OTEMACHI_30KM = `nearStation=${encodeURIComponent('大手町#1')}&withinM=30000`

function request(path: string): Request {
  return new Request(`http://localhost${path}`, { headers: { 'x-real-ip': '10.0.0.11' } })
}

/** ランキングが SQL に渡したページ（1 回目の呼び出しの 3 つ目の引数）。 */
function rankPage(): Record<string, unknown> {
  const page: unknown = db.rankByColumn.mock.calls[0]?.[2]
  if (typeof page !== 'object' || page === null) throw new Error('ランキングを呼んでいない')
  return Object.fromEntries(Object.entries(page))
}

async function errorOf(response: Response): Promise<{ status: number; message: string }> {
  const parsed: unknown = await response.json()
  const message =
    typeof parsed === 'object' && parsed !== null && 'error' in parsed
      ? JSON.stringify(parsed.error)
      : JSON.stringify(parsed)
  return { status: response.status, message }
}

beforeEach(() => {
  db.rankByColumn.mockResolvedValue({ rows: ROWS, total: 424, outOfBounds: 324 })
  db.stationByGrp.mockImplementation(async (grp: string) => (grp === '大手町#1' ? OTEMACHI : null))
  db.datasetRows.mockResolvedValue({})
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('GET /api/ranking：上限・下限・近い順', () => {
  it('上限は画面に出る値で比べる閾値にして SQL へ（6,000 万円 → 6,005 より小さい）。近い順も渡す', async () => {
    const response = await getRanking(
      request(`/api/ranking?metric=condo70&${OTEMACHI_30KM}&max=6000&sort=distance`),
    )
    expect(response.status).toBe(200)
    expect(rankPage()).toMatchObject({
      bounds: { valueMin: null, valueBelow: 6005 },
      sort: 'distance',
    })
    const ranking = rankingResponseSchema.parse(await response.json())
    expect(ranking.bounds).toEqual({ min: null, max: 6000, labelJa: '6,000 万円以下' })
    expect(ranking.outOfBoundsCount).toBe(324)
    expect(ranking.total).toBe(424)
    expect(ranking.sort).toBe('distance')
    expect(ranking.rows.map((row) => [row.name, row.distM, row.distanceJa, row.formatted])).toEqual(
      [
        ['荒川区役所前', 5912, '5.9km', '5,780'],
        ['大島', 6350, '6.4km', '5,330'],
      ],
    )
    expect(rankingPanel(ranking).title).toBe(
      '中古マンションの取引価格（70㎡換算・2024年7月〜2026年6月の平均）（大手町から 30km・6,000 万円以下・近い順）',
    )
  })

  it('下限・上限の両方（3,000〜6,000 万円）・値の順', async () => {
    const response = await getRanking(
      request(`/api/ranking?metric=condo70&min=3000&max=6000&order=asc`),
    )
    expect(rankPage()).toMatchObject({
      bounds: { valueMin: 2995, valueBelow: 6005 },
      sort: 'value',
    })
    const ranking = rankingResponseSchema.parse(await response.json())
    expect(ranking.bounds?.labelJa).toBe('3,000〜6,000 万円')
    expect(ranking.sort).toBeUndefined()
    expect(rankingPanel(ranking).title).toContain('（全国・3,000〜6,000 万円・下位）')
  })

  it('0 と負の上限・下限（増減率）', async () => {
    await getRanking(request(`/api/ranking?metric=condo70_gr_5y&min=-5&max=0`))
    const bounds = rankPage().bounds
    expect(bounds).toMatchObject({
      valueMin: expect.closeTo(-5.05, 9),
      valueBelow: expect.closeTo(0.05, 9),
    })
  })

  it('範囲も近い順も使わなければ、応答は以前と同じ形（足した欄が無い）・SQL は範囲なし・値の順', async () => {
    db.rankByColumn.mockResolvedValue({ rows: ROWS, total: 2, outOfBounds: 0 })
    const response = await getRanking(request(`/api/ranking?metric=condo70&${OTEMACHI_30KM}`))
    expect(rankPage()).toMatchObject({
      bounds: { valueMin: null, valueBelow: null },
      sort: 'value',
    })
    const body: unknown = await response.json()
    const ranking = rankingResponseSchema.parse(body)
    expect(body).not.toHaveProperty('bounds')
    expect(body).not.toHaveProperty('outOfBoundsCount')
    expect(body).not.toHaveProperty('sort')
    expect(rankingPanel(ranking).title).toContain('（大手町から 30km・上位）')
  })

  it('空の値（max=・sort=）は指定しないのと同じ', async () => {
    const response = await getRanking(request(`/api/ranking?metric=condo70&max=&min=&sort=`))
    expect(response.status).toBe(200)
    expect(rankPage()).toMatchObject({
      bounds: { valueMin: null, valueBelow: null },
      sort: 'value',
    })
  })

  it('空白だけの上限・下限も指定しないのと同じ（「0 以下」と読まない）。前後の空白は除いて読む', async () => {
    await getRanking(request(`/api/ranking?metric=condo70&max=%20&min=%09`))
    expect(rankPage()).toMatchObject({ bounds: { valueMin: null, valueBelow: null } })
    db.rankByColumn.mockClear()
    await getRanking(request(`/api/ranking?metric=condo70&max=%206000%20`))
    expect(rankPage()).toMatchObject({ bounds: { valueMin: null, valueBelow: 6005 } })
  })

  it('上限 0 は「0 以下」（0 も正しい上限）', async () => {
    const response = await getRanking(request(`/api/ranking?metric=condo70_gr_5y&max=0`))
    expect(rankPage()).toMatchObject({
      bounds: { valueMin: null, valueBelow: expect.closeTo(0.05, 9) },
    })
    const ranking = rankingResponseSchema.parse(await response.json())
    expect(ranking.bounds).toEqual({ min: null, max: 0, labelJa: '+0.0%以下' })
  })

  it.each([
    ['近い順に起点が無い', 'sort=distance', '近い順（sort=distance）は、起点の駅と半径'],
    ['下限が上限より大きい', 'min=6000&max=3000', '下限（min=6000）が上限（max=3000）より大きい'],
    ['上限が数でない', 'max=abc', 'max は数で指定してください'],
    ['下限が数でない', 'min=1e', 'min は数で指定してください'],
    ['知らない並べ方', 'sort=price', 'sort'],
  ])('%s → 400（集計を走らせない）', async (_label, query, message) => {
    const response = await getRanking(request(`/api/ranking?metric=condo70&${query}`))
    expect(await errorOf(response)).toEqual({
      status: 400,
      message: expect.stringContaining(message),
    })
    expect(db.rankByColumn).not.toHaveBeenCalled()
  })
})

describe('buildRanking：範囲の外の数は範囲を指定したときだけ', () => {
  it('範囲が空（上限も下限も null）なら載せない', () => {
    const response = buildRanking('condo70', [], 'desc', ROWS, 2, 0, {
      bounds: { min: null, max: null },
      outOfBounds: 0,
      sort: 'value',
    })
    expect(response).not.toHaveProperty('bounds')
    expect(response).not.toHaveProperty('outOfBoundsCount')
    expect(response).not.toHaveProperty('sort')
  })

  it('範囲の中の駅が 0 でも、範囲の外の数を返す（「上限以下 0 駅・上限より高い 748 駅」）', () => {
    const response = buildRanking('condo70', [], 'desc', [], 0, 0, {
      bounds: { min: null, max: 1000 },
      outOfBounds: 748,
      sort: 'distance',
    })
    expect(response.total).toBe(0)
    expect(response.outOfBoundsCount).toBe(748)
    expect(response.rows).toEqual([])
  })
})

/** 色分けの値（大手町から 30km の 6 駅・1 駅は値なし・1 駅は ⚠）。 */
const VALUES: StationMetricValue[] = [
  { grp: '大手町#1', value: 16665.2, flagged: false },
  { grp: '木場#0', value: 6998.1, flagged: false },
  { grp: '大島#0', value: 5328.4, flagged: false },
  { grp: '荒川区役所前#0', value: 5779.2, flagged: true },
  { grp: '江戸川台#0', value: 875.3, flagged: false },
  { grp: '鐘ヶ淵#0', value: 4986.7, flagged: false },
  { grp: '小村井#0', value: 5517.4, flagged: false },
  { grp: '値なし#0', value: null, flagged: false },
]

describe('GET /api/stations/classes：上限と同心円', () => {
  beforeEach(() => {
    db.stationMetricValues.mockResolvedValue({ stationCount: VALUES.length, values: VALUES })
  })

  it('上限より高い駅に印を付け、数と言い方を返す。段は上限で替えない。起点の駅からの同心円', async () => {
    const plain = stationClassesResponseSchema.parse(
      await (
        await getClasses(
          request(
            `/api/stations/classes?metric=condo70&area=${encodeURIComponent('near:大手町#1@30000')}`,
          ),
        )
      ).json(),
    )
    const limited = stationClassesResponseSchema.parse(
      await (
        await getClasses(
          request(
            `/api/stations/classes?metric=condo70&area=${encodeURIComponent('near:大手町#1@30000')}&max=6000`,
          ),
        )
      ).json(),
    )
    expect(limited.legend).toEqual(plain.legend)
    expect(limited.stations.map((station) => station.cls)).toEqual(
      plain.stations.map((station) => station.cls),
    )
    expect(
      limited.stations.filter((station) => station.aboveMax === true).map((station) => station.grp),
    ).toEqual(['大手町#1', '木場#0'])
    expect(limited.limit).toEqual({
      max: 6000,
      labelJa: '6,000 万円以下',
      aboveLabelJa: '6,000 万円より高い',
      withinCount: 5,
      aboveCount: 2,
    })
    expect(plain.limit).toBeUndefined()
    expect(limited.rings).toEqual([
      {
        area: 'near:大手町#1@30000',
        origin: { grp: '大手町#1', labelJa: '大手町', lon: 139.764186, lat: 35.685174 },
        radiiM: [10000, 20000, 30000],
        labelsJa: ['10km', '20km', '30km'],
      },
    ])
  })

  it('空白だけの上限は指定しないのと同じ（印も数も無い）', async () => {
    const response = await getClasses(
      request(
        `/api/stations/classes?metric=condo70&area=${encodeURIComponent('near:大手町#1@30000')}&max=%20`,
      ),
    )
    const body = stationClassesResponseSchema.parse(await response.json())
    expect(body.limit).toBeUndefined()
    expect(body.stations.some((station) => station.aboveMax === true)).toBe(false)
  })

  it('上限が数でなければ 400（色分けを走らせない）', async () => {
    const response = await getClasses(
      request(
        `/api/stations/classes?metric=condo70&area=${encodeURIComponent('near:大手町#1@30000')}&max=abc`,
      ),
    )
    expect(await errorOf(response)).toEqual({
      status: 400,
      message: expect.stringContaining('max は数で指定してください'),
    })
    expect(db.stationMetricValues).not.toHaveBeenCalled()
  })
})

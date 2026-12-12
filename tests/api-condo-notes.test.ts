/**
 * 共通 API の**値の添え書き**と**起点からの距離**（2026-12-12・不動産 PR-4・計画書 261210 §5.4・D-12）を、DB を差し替えて本物のルートで
 * 確かめる。
 *
 * - 添え書き（`noteJa`＝「208件・平均築31.2年」）：70㎡換算の順位表の行と色分けの駅に付く。ほかの指標には付かず、引きもしない
 * - 距離（`distanceJa`）：色分けのエリアが起点の駅から N m 1 つだけのとき、駅ごとに付く。順位表の近い順と同じ DB の関数
 *   （`rank_by_column_page`・近い順・⚠ も含めてすべて・範囲なし）から引く——地図のホバーと一覧の距離が食い違わない
 * - 使わない呼び出しの応答は以前と同じ形（足した欄が無い）
 *
 * 添え書きの言い方そのもの（`countAgeJa`）は `domain-condo.test.ts`、組み替えは `companions.test.ts` が見る。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type RankRow, type StationMetricValue } from '@/db/queries'
import { rankingResponseSchema, type StationRow } from '@/shared/api'
import { stationClassesResponseSchema } from '@/shared/area-summary'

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

/** 近い順の行（大手町から：大手町 0m・木場 4,349m・荒川区役所前 5,912m ⚠・大島 6,350m）。 */
const RANK_ROWS: RankRow[] = [
  {
    grp: '大手町#1',
    stationName: '大手町',
    prefecture: '東京都',
    value: 16665.2,
    flagValue: null,
    rank: 1,
    distM: 0,
  },
  {
    grp: '木場#0',
    stationName: '木場',
    prefecture: '東京都',
    value: 6998.1,
    flagValue: null,
    rank: 2,
    distM: 4349,
  },
  {
    grp: '荒川区役所前#0',
    stationName: '荒川区役所前',
    prefecture: '東京都',
    value: 5779.2,
    flagValue: 1,
    rank: 3,
    distM: 5912,
  },
  {
    grp: '大島#0',
    stationName: '大島',
    prefecture: '東京都',
    value: 5328.4,
    flagValue: null,
    rank: 4,
    distM: 6350,
  },
]

/** 列ごとのエリアの駅の値（70㎡換算・件数・平均築年数。値なしの駅は件数だけ 3 件）。 */
const COLUMNS: Readonly<Record<string, StationMetricValue[]>> = {
  condo70: [
    { grp: '大手町#1', value: 16665.2, flagged: false },
    { grp: '木場#0', value: 6998.1, flagged: false },
    { grp: '荒川区役所前#0', value: 5779.2, flagged: true },
    { grp: '大島#0', value: 5328.4, flagged: false },
    { grp: '値なし#0', value: null, flagged: false },
  ],
  condo_n: [
    { grp: '大手町#1', value: 41, flagged: false },
    { grp: '木場#0', value: 159, flagged: false },
    { grp: '荒川区役所前#0', value: 17, flagged: false },
    { grp: '大島#0', value: 208, flagged: false },
    { grp: '値なし#0', value: 3, flagged: false },
  ],
  condo_age: [
    { grp: '大手町#1', value: 9.4, flagged: false },
    { grp: '木場#0', value: 26.9, flagged: false },
    { grp: '荒川区役所前#0', value: 21.2, flagged: false },
    { grp: '大島#0', value: 31.04, flagged: false },
    { grp: '値なし#0', value: null, flagged: false },
  ],
  pop_2020_1km: [
    { grp: '大手町#1', value: 9000, flagged: false },
    { grp: '木場#0', value: 41000, flagged: false },
    { grp: '荒川区役所前#0', value: 52000, flagged: false },
    { grp: '大島#0', value: 47000, flagged: false },
    { grp: '値なし#0', value: 30000, flagged: false },
  ],
}

/** `dataset_rows` の値（順位表の並んだ駅の件数と平均築年数）。 */
const DATASET: Record<string, Record<string, number>> = {
  '荒川区役所前#0': { condo_n: 17, condo_age: 21.2 },
  '大島#0': { condo_n: 208, condo_age: 31.04 },
}

const OTEMACHI_30KM = encodeURIComponent('near:大手町#1@30000')

function request(path: string): Request {
  return new Request(`http://localhost${path}`, { headers: { 'x-real-ip': '10.0.0.12' } })
}

async function classesOf(query: string) {
  const response = await getClasses(request(`/api/stations/classes?${query}`))
  expect(response.status).toBe(200)
  const body: unknown = await response.json()
  return { body, classes: stationClassesResponseSchema.parse(body) }
}

/** 色分けが引いた列（`station_metric_values` の column_key・呼んだ順）。 */
function columnsRead(): string[] {
  return db.stationMetricValues.mock.calls.map((call) => String(call[0]))
}

beforeEach(() => {
  db.stationByGrp.mockImplementation(async (grp: string) => (grp === '大手町#1' ? OTEMACHI : null))
  db.stationMetricValues.mockImplementation(async (key: string) => {
    const values = COLUMNS[key] ?? []
    return { stationCount: values.length, values }
  })
  db.rankByColumn.mockResolvedValue({ rows: RANK_ROWS, total: 4, outOfBounds: 0 })
  db.datasetRows.mockResolvedValue(DATASET)
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('GET /api/ranking：70㎡換算の行に件数と平均築年数を添える', () => {
  it('並んだ駅の件数と平均築年数を 1 回で引き、行の noteJa にする（⚠ は値の側・添え書きには付けない）', async () => {
    db.rankByColumn.mockResolvedValue({ rows: RANK_ROWS.slice(2), total: 424, outOfBounds: 324 })
    const response = await getRanking(
      request(
        `/api/ranking?metric=condo70&nearStation=${encodeURIComponent('大手町#1')}&withinM=30000&max=6000&sort=distance&limit=3`,
      ),
    )
    const ranking = rankingResponseSchema.parse(await response.json())
    expect(db.datasetRows).toHaveBeenCalledTimes(1)
    expect(db.datasetRows).toHaveBeenCalledWith(
      ['荒川区役所前#0', '大島#0'],
      ['condo_n', 'condo_age'],
    )
    expect(ranking.rows.map((row) => [row.name, row.distanceJa, row.flagged, row.noteJa])).toEqual([
      ['荒川区役所前', '5.9km', true, '17件・平均築21.2年'],
      ['大島', '6.4km', false, '208件・平均築31.0年'],
    ])
  })

  it('件数も平均築年数も無い駅には添えない（欄を作らない）', async () => {
    db.rankByColumn.mockResolvedValue({ rows: RANK_ROWS, total: 4, outOfBounds: 0 })
    const response = await getRanking(request(`/api/ranking?metric=condo70`))
    const body: unknown = await response.json()
    const ranking = rankingResponseSchema.parse(body)
    expect(ranking.rows.map((row) => row.noteJa)).toEqual([
      undefined,
      undefined,
      '17件・平均築21.2年',
      '208件・平均築31.0年',
    ])
    expect(JSON.stringify(body)).not.toContain('"noteJa":null')
  })

  it('ほかの指標は引かない・添えない（応答は以前と同じ形）', async () => {
    const response = await getRanking(request(`/api/ranking?metric=condo70_gr_5y`))
    const body: unknown = await response.json()
    expect(db.datasetRows).not.toHaveBeenCalled()
    expect(JSON.stringify(body)).not.toContain('noteJa')
  })

  it('並んだ駅が無ければ引かない', async () => {
    db.rankByColumn.mockResolvedValue({ rows: [], total: 0, outOfBounds: 748 })
    await getRanking(request(`/api/ranking?metric=condo70&max=500`))
    expect(db.datasetRows).not.toHaveBeenCalled()
  })
})

describe('GET /api/stations/classes：駅の添え書きと起点からの距離', () => {
  it('起点の駅から N m 1 つ：値・件数・平均築年数を並べて引き、距離は近い順の関数から（⚠ も含めてすべて・範囲なし）', async () => {
    const { classes } = await classesOf(`metric=condo70&area=${OTEMACHI_30KM}&max=6000`)
    expect(columnsRead().sort()).toEqual(['condo70', 'condo_age', 'condo_n'])
    expect(db.rankByColumn).toHaveBeenCalledTimes(1)
    const [key, filter, page] = db.rankByColumn.mock.calls[0] ?? []
    expect(key).toBe('condo70')
    expect(filter).toEqual({ near: { lon: 139.764186, lat: 35.685174, radiusM: 30000 } })
    expect(page).toEqual({
      order: 'desc',
      limit: 10_000,
      offset: 0,
      excludeLowN: false,
      sort: 'distance',
    })
    const byGrp = new Map(classes.stations.map((station) => [station.grp, station]))
    expect(byGrp.get('大島#0')).toMatchObject({
      valueJa: '5,330 万円',
      noteJa: '208件・平均築31.0年',
      distanceJa: '6.4km',
    })
    expect(byGrp.get('大手町#1')).toMatchObject({
      noteJa: '41件・平均築9.4年',
      distanceJa: '0m',
      aboveMax: true,
    })
    expect(byGrp.get('荒川区役所前#0')).toMatchObject({ distanceJa: '5.9km', cls: null })
    // 値の無い駅は行が無い（件数だけあっても添え書きの行を作らない）。
    expect(byGrp.has('値なし#0')).toBe(false)
  })

  it('距離の無い駅（近い順の関数が返さなかった駅）には距離を付けない', async () => {
    db.rankByColumn.mockResolvedValue({ rows: RANK_ROWS.slice(0, 2), total: 2, outOfBounds: 0 })
    const { classes } = await classesOf(`metric=condo70&area=${OTEMACHI_30KM}`)
    const distances = classes.stations.map((station) => [station.grp, station.distanceJa])
    expect(distances).toEqual(
      expect.arrayContaining([
        ['大手町#1', '0m'],
        ['木場#0', '4.3km'],
        ['大島#0', undefined],
      ]),
    )
  })

  it.each([
    [
      'エリアが 2 つ（起点の駅から N m が 2 つ）',
      `area=${OTEMACHI_30KM}&area=${encodeURIComponent('near:大手町#1@10000')}`,
    ],
    [
      '起点の駅から N m でない（範囲）',
      `area=${encodeURIComponent('bbox:139.55,35.40,139.72,35.53')}`,
    ],
  ])('%s：距離は引かず、付けない（添え書きは付く）', async (_label, areas) => {
    const { body } = await classesOf(`metric=condo70&${areas}`)
    expect(db.rankByColumn).not.toHaveBeenCalled()
    expect(JSON.stringify(body)).not.toContain('distanceJa')
    expect(JSON.stringify(body)).toContain('noteJa')
  })

  it('添え書きの無い指標（人口）：件数・平均築年数を引かず、距離だけ付く', async () => {
    const { body, classes } = await classesOf(`metric=pop_2020_1km&area=${OTEMACHI_30KM}`)
    expect(columnsRead()).toEqual(['pop_2020_1km'])
    expect(JSON.stringify(body)).not.toContain('noteJa')
    expect(classes.stations.find((station) => station.grp === '大島#0')?.distanceJa).toBe('6.4km')
  })
})

/**
 * 共通 API の「地点から N m」（`point:経度,緯度@m`・2026-12-09・`docs/261208_PLAN_point_area.md` §5・PR-2）を、DB を差し替えて
 * 本物のルート（`/api/areas/summary`・`/api/stations/classes`・`/api/areas`）で確かめる。地点の値は本番の関数の返り値を写した
 * 固定データ（`tests/fixtures/point-mesh.ts`）。
 *
 * 見ること：
 * - 要約：地点の値は関数を 1 回呼んで作る（丸めた座標と半径で）。駅の分布は地点の座標と半径で絞る（駅から N m と同じ述語）。
 *   区域の行は引かない。6 段でない半径（800m）も区域の値を出す。応答は共通 API の Zod を通り、キャッシュは 1 時間
 * - 丸め：6 桁の座標は 5 桁に丸めて関数に渡し、応答のエリアの文字列は丸めた正規の形
 * - 400 で理由を返し、**関数も駅の分布も呼ばない**：日本の外・半径 100m 未満・20,000m 超・壊れた形
 * - 関数の返り値に区域の指標が欠けていれば 502（DB と食い違っている・黙って欠けた要約を出さない）
 * - 回数の上限：地点を含む要約は IP ごとに 1 分 30 回まで（31 回目は 429 と Retry-After）。地点の無い要約・ほかの IP・色分けには掛けない
 * - 色分け：地点の座標と半径で絞り、名前は「選んだ地点から 1km」
 * - 自己記述：`/api/areas` の書き方の一覧に地点がある
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resetRateLimitStore } from '@/ai/rate-limit'
import { type StationFilter } from '@/db/queries'
import {
  areaSummaryResponseSchema,
  areasResponseSchema,
  stationClassesResponseSchema,
} from '@/shared/area-summary'
import { POINT_MESH_CASES, type PointMeshCase } from './fixtures/point-mesh'
import { YOKOHAMA_POP_GR, YOKOHAMA_ROWS, YOKOHAMA_STATION_STATS } from './fixtures/area-summary'

const db = vi.hoisted(() => ({
  areaCatalogRows: vi.fn(),
  areaRows: vi.fn(),
  areaStationStats: vi.fn(),
  stationMetricValues: vi.fn(),
  lineStationsInOrder: vi.fn(),
  datasetRows: vi.fn(),
  stationByGrp: vi.fn(),
  stationAgeProfile: vi.fn(),
  pointMeshValues: vi.fn(),
  townsByCodes: vi.fn(),
}))

vi.mock('@/db/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/db/queries')>()
  return { ...actual, ...db }
})

const { GET: getAreas } = await import('@/app/api/areas/route')
const { GET: getSummary } = await import('@/app/api/areas/summary/route')
const { GET: getClasses } = await import('@/app/api/stations/classes/route')

const HIYOSHI = POINT_MESH_CASES[0]
const POINT = 'point:139.642,35.55@1000'
/** 地点から 1km の円の駅（固定データ：横浜市の駅の分布から 3 駅分）。 */
const POINT_STATION_COUNT = 3

function caseOf(each: PointMeshCase | undefined): PointMeshCase {
  if (each === undefined) throw new Error('固定データが空')
  return each
}

function meshOf(each: PointMeshCase) {
  return {
    cells250: each.cells250,
    cells500: each.cells500,
    values: new Map(Object.entries(each.values)),
  }
}

function summary(query: string, ip = '203.0.113.7'): Promise<Response> {
  return getSummary(
    new Request(`http://localhost/api/areas/summary?${query}`, { headers: { 'x-real-ip': ip } }),
  )
}

function classes(query: string): Promise<Response> {
  return getClasses(new Request(`http://localhost/api/stations/classes?${query}`))
}

function areaParam(...refs: readonly string[]): string {
  return refs.map((ref) => `area=${encodeURIComponent(ref)}`).join('&')
}

async function errorOf(response: Response): Promise<{ code: string; message: string }> {
  const body: unknown = await response.json()
  if (typeof body === 'object' && body !== null && 'error' in body) {
    const { error } = body
    if (typeof error === 'object' && error !== null && 'code' in error && 'message' in error) {
      return { code: String(error.code), message: String(error.message) }
    }
  }
  throw new Error('エラー封筒ではない')
}

beforeEach(() => {
  vi.resetAllMocks()
  resetRateLimitStore()
  db.areaCatalogRows.mockResolvedValue([])
  db.areaRows.mockImplementation(async (keys: readonly string[]) =>
    YOKOHAMA_ROWS.filter((row) => keys.includes(row.key)),
  )
  db.areaStationStats.mockImplementation(async (_keys: readonly string[], filter: StationFilter) =>
    filter.near === undefined
      ? YOKOHAMA_STATION_STATS
      : { stationCount: POINT_STATION_COUNT, stats: YOKOHAMA_STATION_STATS.stats },
  )
  db.stationMetricValues.mockImplementation(async (_key: string, filter: StationFilter) => {
    const values =
      filter.near === undefined ? YOKOHAMA_POP_GR : YOKOHAMA_POP_GR.slice(0, POINT_STATION_COUNT)
    return { stationCount: values.length, values }
  })
  db.stationAgeProfile.mockResolvedValue([])
  db.pointMeshValues.mockResolvedValue(meshOf(caseOf(HIYOSHI)))
  db.townsByCodes.mockImplementation(async (codes: readonly string[]) =>
    codes.includes(HONCHO3_ROW.code) ? [HONCHO3_ROW] : [],
  )
})

/** 日吉本町三丁目（位置参照情報の代表点・小数 6 桁のまま）。 */
const HONCHO3_ROW = {
  code: '141090030003',
  prefName: '神奈川県',
  muniCode: '14109',
  muniName: '横浜市港北区',
  name: '日吉本町三丁目',
  lon: 139.637497,
  lat: 35.549862,
}

describe('GET /api/areas/summary の町丁目の代表点から N m（town:コード@m・2026-12-09・PR-5）', () => {
  it('代表点を小数 5 桁に丸めて関数に渡し、名前は「日吉本町三丁目の代表点から 1km」・出典に位置参照情報', async () => {
    const response = await summary(`${areaParam('town:141090030003@1000')}&colorBy=none`)
    expect(response.status).toBe(200)
    const body = areaSummaryResponseSchema.parse(await response.json())
    expect(db.townsByCodes).toHaveBeenCalledWith(['141090030003'])
    expect(db.pointMeshValues).toHaveBeenCalledWith(139.6375, 35.54986, 1000)
    expect(db.areaStationStats.mock.calls[0]?.[1]).toEqual({
      near: { lon: 139.6375, lat: 35.54986, radiusM: 1000 },
    })
    expect(body.areas[0]).toMatchObject({
      ref: 'town:141090030003@1000',
      kind: 'point',
      nameJa: '日吉本町三丁目の代表点から 1km',
    })
    expect(body.sources.some((each) => each.source.startsWith('位置参照情報 国土交通省'))).toBe(
      true,
    )
  })

  it('知らない町丁目は 400（関数も駅の分布も呼ばない）', async () => {
    const response = await summary(areaParam('town:999999999999@1000'))
    expect(response.status).toBe(400)
    expect((await errorOf(response)).message).toContain(
      '知らない町丁目です: town:999999999999@1000',
    )
    expect(db.pointMeshValues).not.toHaveBeenCalled()
    expect(db.areaStationStats).not.toHaveBeenCalled()
  })

  it('町丁目の要約も、地点と同じ回数の上限に数える（31 回目は 429）', async () => {
    const statuses = await Array.from({ length: 31 }, (_, index) => index).reduce<
      Promise<number[]>
    >(
      async (done, index) => [
        ...(await done),
        (await summary(areaParam(`town:141090030003@${1000 + index}`), '198.51.100.77')).status,
      ],
      Promise.resolve([]),
    )
    expect(statuses.slice(0, 30).every((status) => status === 200)).toBe(true)
    expect(statuses[30]).toBe(429)
  })

  it('町丁目の無い要約（地点・市）は、町丁目のコードを渡さない（空の並びは DB を引かない：queries.ts）', async () => {
    await summary(areaParam('muni:14100', POINT))
    expect(db.townsByCodes).toHaveBeenCalledWith([])
  })
})

describe('GET /api/areas/summary の地点から N m', () => {
  it('関数を 1 回（地点の座標と半径で）呼び、駅の分布は同じ円で絞る・区域の行は引かない', async () => {
    const response = await summary(`${areaParam(POINT)}&colorBy=none`)
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toContain('s-maxage=3600')
    const body = areaSummaryResponseSchema.parse(await response.json())
    expect(db.pointMeshValues).toHaveBeenCalledTimes(1)
    expect(db.pointMeshValues).toHaveBeenCalledWith(139.642, 35.55, 1000)
    expect(db.areaStationStats.mock.calls[0]?.[1]).toEqual({
      near: { lon: 139.642, lat: 35.55, radiusM: 1000 },
    })
    expect(db.areaRows.mock.calls.flatMap(([keys]) => keys)).toEqual([])
    const area = body.areas[0]
    expect(area).toMatchObject({ ref: POINT, kind: 'point', nameJa: '選んだ地点から 1km' })
    expect(area?.stationCount).toBe(POINT_STATION_COUNT)
    expect(area?.totals.find((total) => total.id === 'population')?.lead).toMatchObject({
      year: 2025,
      value: 53_560,
    })
    expect(body.coloring).toBeNull()
  })

  it('6 桁の座標は 5 桁に丸めて関数に渡し、応答は丸めた正規の形', async () => {
    const response = await summary(areaParam('point:139.637497,35.549862@1000'))
    expect(response.status).toBe(200)
    const body = areaSummaryResponseSchema.parse(await response.json())
    expect(db.pointMeshValues).toHaveBeenCalledWith(139.6375, 35.54986, 1000)
    expect(body.areas[0]?.ref).toBe('point:139.6375,35.54986@1000')
  })

  it('6 段でない半径（800m）も区域の値を出す（駅の分布の半径は別の radiusM）', async () => {
    const response = await summary(`${areaParam('point:139.642,35.55@800')}&radiusM=2000`)
    expect(response.status).toBe(200)
    const body = areaSummaryResponseSchema.parse(await response.json())
    expect(db.pointMeshValues).toHaveBeenCalledWith(139.642, 35.55, 800)
    expect(body.areas[0]?.kindJa).toBe('地点から 800m の円')
    expect(body.areas[0]?.totals.length).toBeGreaterThan(0)
    expect(body.radiusM).toBe(2000)
  })

  it('地点と市を比べる（市の行は 1 回で引き、地点は関数）', async () => {
    const response = await summary(areaParam('muni:14100', POINT))
    expect(response.status).toBe(200)
    const body = areaSummaryResponseSchema.parse(await response.json())
    expect(body.areas.map((area) => area.kind)).toEqual(['city', 'point'])
    expect(body.comparison?.names[1]).toBe('選んだ地点から 1km')
    expect(db.areaRows).toHaveBeenCalledTimes(1)
    expect(db.pointMeshValues).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['point:121.9,35@1000', '地点は日本の範囲'],
    ['point:139.6,35.5@99', '距離は 100〜20000 m'],
    ['point:139.6,35.5@20001', '距離は 100〜20000 m'],
    ['point:139.6,35.5', '地点は「経度,緯度＠m」'],
    ['point:139.6;35.5@1000', '地点は「経度,緯度＠m」'],
  ])('%s は 400（関数も駅の分布も呼ばない）', async (ref, why) => {
    const response = await summary(areaParam(ref))
    expect(response.status).toBe(400)
    expect((await errorOf(response)).message).toContain(why)
    expect(db.pointMeshValues).not.toHaveBeenCalled()
    expect(db.areaStationStats).not.toHaveBeenCalled()
  })

  it('関数の返り値に区域の指標が欠けていれば 502（黙って欠けた要約を出さない）', async () => {
    const values = new Map(Object.entries(caseOf(HIYOSHI).values))
    values.delete('pop_pred_2024_2050')
    db.pointMeshValues.mockResolvedValue({ cells250: 65, cells500: 22, values })
    const response = await summary(areaParam(POINT))
    expect(response.status).toBe(502)
    const error = await errorOf(response)
    expect(error.code).toBe('DB_ERROR')
    expect(error.message).toContain('pop_pred_2024_2050')
  })
})

describe('地点の要約の回数の上限（IP ごと・1 分 30 回）', () => {
  it('31 回目は 429 と Retry-After。地点の無い要約・ほかの IP は通る', async () => {
    const statuses = []
    for (let index = 0; index < 30; index += 1) {
      statuses.push((await summary(areaParam(`point:139.642,35.55@${1000 + index}`))).status)
    }
    expect(new Set(statuses)).toEqual(new Set([200]))
    const limited = await summary(areaParam('point:139.642,35.55@2000'))
    expect(limited.status).toBe(429)
    expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0)
    expect((await errorOf(limited)).code).toBe('RATE_LIMITED')
    expect((await summary(areaParam('muni:14100'))).status).toBe(200)
    expect((await summary(areaParam(POINT), '198.51.100.9')).status).toBe(200)
  })

  it('壊れた地点の文字列は数えない（DB を引かないので 400 のまま）', async () => {
    for (let index = 0; index < 31; index += 1) {
      expect((await summary(areaParam('point:121.9,35@1000'))).status).toBe(400)
    }
    expect((await summary(areaParam(POINT))).status).toBe(200)
  })
})

describe('GET /api/stations/classes の地点から N m', () => {
  it('地点の座標と半径で駅を絞り、名前は「選んだ地点から 1km」（関数は呼ばない）', async () => {
    const response = await classes(`metric=pop_gr_2020_2015_1km&${areaParam(POINT)}`)
    expect(response.status).toBe(200)
    const body = stationClassesResponseSchema.parse(await response.json())
    expect(db.stationMetricValues.mock.calls[0]?.[1]).toEqual({
      near: { lon: 139.642, lat: 35.55, radiusM: 1000 },
    })
    expect(body.areas).toEqual([POINT])
    expect(body.areaLabelsJa).toEqual(['選んだ地点から 1km'])
    expect(db.pointMeshValues).not.toHaveBeenCalled()
  })
})

describe('GET /api/areas の書き方の一覧', () => {
  it('地点から N m の書き方がある（自己記述）', async () => {
    const response = await getAreas()
    const body = areasResponseSchema.parse(await response.json())
    expect(
      body.refFormatsJa.some((format) => format.startsWith('point:139.6375,35.54986@1000')),
    ).toBe(true)
  })
})

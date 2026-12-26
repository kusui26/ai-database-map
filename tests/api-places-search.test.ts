/**
 * `POST /api/places/search`（駅名・住所で検索・2026-12-09・`docs/261208_PLAN_point_area.md` §9.2・§12・PR-5）を、DB の関数を
 * 差し替えて本物のルートで確かめる。
 *
 * - POST だけ（GET は無い：`?q=` はサーバの記録に残る）。本文 `{ q, center? }` → `{ stations, towns }`・**no-store**
 * - 400：JSON でない・q が無い・空白だけ・長すぎる（100 字）・center の形が違う。DB は引かない
 * - center が経度・緯度として使えなければ、近さで並べない（null）
 * - 駅は 50 まで。回数の上限は IP ごとに 1 分 120 回（121 回目は 429）
 * - **言葉を記録に出さない**：成功・入力の誤り・DB の失敗のどれでも console を呼ばない
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetRateLimitStore } from '@/ai/rate-limit'
import { DbError } from '@/db/client'
import { type StationSummary } from '@/shared/api'
import { placeSearchResponseSchema } from '@/shared/town'

const db = vi.hoisted(() => ({
  searchStations: vi.fn(),
  lineNames: vi.fn(),
  operatorNames: vi.fn(),
  routeNames: vi.fn(),
  searchTowns: vi.fn(),
  townMunicipalities: vi.fn(),
}))

vi.mock('@/db/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/db/queries')>()
  return { ...actual, ...db }
})

const route = await import('@/app/api/places/search/route')
const { clearTownCache } = await import('@/domain/towns/search')
const { clearRouteNameCache } = await import('@/ai/routes/catalog')

/** 住所の言葉（購入予定の場所の例）。記録に出ないことを、この文字列で見る。 */
const ADDRESS = '横浜市港北区日吉本町3-1-1'

const HONCHO3 = {
  code: '141090030003',
  prefName: '神奈川県',
  muniCode: '14109',
  muniName: '横浜市港北区',
  name: '日吉本町三丁目',
  lon: 139.637497,
  lat: 35.549862,
}

function station(index: number): StationSummary {
  return {
    grp: `日吉${index}#0`,
    stationName: `日吉${index}`,
    label: `日吉${index}`,
    prefecture: '神奈川県',
    lon: 139.64,
    lat: 35.55,
    paxLatest: null,
  }
}

function post(body: unknown, ip = '203.0.113.21'): Promise<Response> {
  return route.POST(
    new Request('http://localhost/api/places/search', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-real-ip': ip },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  )
}

const CONSOLE_METHODS = ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const

function spyConsole() {
  return CONSOLE_METHODS.map((method) => vi.spyOn(console, method).mockImplementation(() => {}))
}

beforeEach(() => {
  resetRateLimitStore()
  clearTownCache()
  clearRouteNameCache()
  ;[db.lineNames, db.operatorNames, db.routeNames].forEach((names) => names.mockResolvedValue([]))
  db.searchStations.mockReset()
  db.searchStations.mockResolvedValue([station(1)])
  db.searchTowns.mockReset()
  db.searchTowns.mockResolvedValue([HONCHO3])
  db.townMunicipalities.mockReset()
  db.townMunicipalities.mockResolvedValue([
    { prefCode: '14', prefName: '神奈川県', muniCode: '14109', muniName: '横浜市港北区' },
  ])
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('POST だけ', () => {
  it('GET は無い（言葉を URL に載せる入口を作らない）', () => {
    expect(Object.keys(route)).not.toContain('GET')
    expect(route.POST).toBeTypeOf('function')
  })
})

describe('答え', () => {
  it('駅と町丁目を返し、キャッシュさせない（no-store）', async () => {
    const response = await post({ q: ADDRESS, center: [139.64, 35.55] })
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    const body = placeSearchResponseSchema.parse(await response.json())
    expect(body.stations.map((each) => each.grp)).toEqual(['日吉1#0'])
    expect(body.towns.map((each) => each.nameJa)).toEqual(['日吉本町三丁目'])
    expect(db.searchStations).toHaveBeenCalledWith(ADDRESS)
    expect(db.searchTowns.mock.calls[0]?.[0]).toMatchObject({ center: { lon: 139.64, lat: 35.55 } })
  })

  it('前後の空白は外して探す', async () => {
    await post({ q: '  日吉  ' })
    expect(db.searchStations).toHaveBeenCalledWith('日吉')
  })

  it('中心が無い・経度緯度として使えない → 近さで並べない（center は null）', async () => {
    await post({ q: '日吉' })
    await post({ q: '日吉', center: [200, 95] })
    const centers = db.searchTowns.mock.calls.map((call: unknown[]) =>
      typeof call[0] === 'object' && call[0] !== null && 'center' in call[0] ? call[0].center : 'x',
    )
    expect(centers).toEqual([null, null])
  })

  it('駅は 50 まで', async () => {
    db.searchStations.mockResolvedValue(Array.from({ length: 60 }, (_, index) => station(index)))
    const body = placeSearchResponseSchema.parse(await (await post({ q: '日吉' })).json())
    expect(body.stations).toHaveLength(50)
  })

  it('町丁目の部分が無い言葉（「神奈川県」）は町丁目を探さない（駅だけ）', async () => {
    const body = placeSearchResponseSchema.parse(await (await post({ q: '神奈川県' })).json())
    expect(body.towns).toEqual([])
    expect(db.searchTowns).not.toHaveBeenCalled()
  })
})

describe('町丁目を引けなくても、駅は返す（前からの駅名の検索を止めない）', () => {
  it('町丁目の失敗 → 200 で駅だけ（町丁目は空）', async () => {
    db.searchTowns.mockRejectedValue(new DbError('関数が見つからない'))
    const response = await post({ q: '日吉' })
    expect(response.status).toBe(200)
    const body = placeSearchResponseSchema.parse(await response.json())
    expect(body.stations.map((each) => each.grp)).toEqual(['日吉1#0'])
    expect(body.towns).toEqual([])
  })

  it('市区町村の索引の失敗も同じ（駅だけ）', async () => {
    db.townMunicipalities.mockRejectedValue(new DbError('関数が見つからない'))
    const body = placeSearchResponseSchema.parse(await (await post({ q: '日吉' })).json())
    expect(body.stations).toHaveLength(1)
    expect(body.towns).toEqual([])
  })

  it('駅名の検索の失敗は、前と同じく 502', async () => {
    db.searchStations.mockRejectedValue(new DbError('関数が見つからない'))
    expect((await post({ q: '日吉' })).status).toBe(502)
  })
})

describe('会社名の読み分けだけができないとき（会社の一覧が読めない）', () => {
  beforeEach(() => {
    db.searchStations.mockResolvedValue([])
    db.lineNames.mockRejectedValue(new DbError('時間切れ'))
  })

  it('町丁目が見つかっていれば、住所の検索を止めない（200 で町丁目だけ）', async () => {
    const response = await post({ q: ADDRESS })
    expect(response.status).toBe(200)
    const body = placeSearchResponseSchema.parse(await response.json())
    expect(body.stations).toEqual([])
    expect(body.towns.map((each) => each.nameJa)).toEqual(['日吉本町三丁目'])
  })

  it('町丁目も無ければ 502（「JR東京」を「該当なし」と言わない）', async () => {
    db.searchTowns.mockResolvedValue([])
    expect((await post({ q: 'JR東京' })).status).toBe(502)
  })
})

describe('400（DB は引かない）', () => {
  it.each([
    ['JSON でない', '{q:'],
    ['q が無い', { center: [139.64, 35.55] }],
    ['空白だけ', { q: '   ' }],
    ['長すぎる（101 字）', { q: 'あ'.repeat(101) }],
    ['q が文字でない', { q: 3 }],
    ['center の形が違う', { q: '日吉', center: [139.64] }],
    ['center が数でない', { q: '日吉', center: ['139.64', '35.55'] }],
  ])('%s', async (_label, body) => {
    const response = await post(body)
    expect(response.status).toBe(400)
    expect(db.searchStations).not.toHaveBeenCalled()
    expect(db.searchTowns).not.toHaveBeenCalled()
  })

  it('100 字ちょうどは通す', async () => {
    expect((await post({ q: 'あ'.repeat(100) })).status).toBe(200)
  })
})

describe('回数の上限', () => {
  it('同じ IP は 1 分 120 回まで（121 回目は 429・Retry-After）。ほかの IP は止めない', async () => {
    const statuses = await Array.from({ length: 121 }, () => null).reduce<Promise<number[]>>(
      async (done) => [...(await done), (await post({ q: '日吉' }, '198.51.100.40')).status],
      Promise.resolve([]),
    )
    expect(statuses.slice(0, 120).every((status) => status === 200)).toBe(true)
    const limited = await post({ q: '日吉' }, '198.51.100.40')
    expect(statuses[120]).toBe(429)
    expect(limited.headers.get('Retry-After')).not.toBeNull()
    expect((await post({ q: '日吉' }, '198.51.100.41')).status).toBe(200)
  })
})

describe('言葉を記録に出さない（計画 §9.2・§12）', () => {
  it('成功・入力の誤り・DB の失敗のどれでも console を呼ばない', async () => {
    const spies = spyConsole()
    await post({ q: ADDRESS, center: [139.64, 35.55] })
    await post({ q: `${ADDRESS}${'あ'.repeat(100)}` })
    await post('{"q":')
    db.searchTowns.mockRejectedValueOnce(new DbError('関数が見つからない'))
    expect((await post({ q: ADDRESS })).status).toBe(200)
    db.searchStations.mockRejectedValueOnce(new DbError('関数が見つからない'))
    expect((await post({ q: ADDRESS })).status).toBe(502)
    spies.forEach((spy) => expect(spy).not.toHaveBeenCalled())
  })

  it('入力の誤りの答えに、言葉をそのまま返さない（長すぎる住所）', async () => {
    const response = await post({ q: `${ADDRESS}${'あ'.repeat(100)}` })
    expect(await response.text()).not.toContain(ADDRESS)
  })
})

/**
 * 共通 API の駅名の検索（`GET /api/stations?q=`）が、検索欄・AI の道具と同じ入口（`src/ai/routes/station-search.ts`）を通る
 * （2026-12-26・`docs/261001_fix_user_feedback_ui.md` §6.9.4）。DB の読み口を差し替えて、会社名つきの言葉で確かめる。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { DbError } from '@/db/client'
import { stationSummarySchema, type StationSummary } from '@/shared/api'
import { LEGAL_ROUTES, LINES, OPERATORS } from './fixtures/line-catalog'

const queries = vi.hoisted(() => ({
  searchStations: vi.fn(),
  searchCompanyStations: vi.fn(),
  lineNames: vi.fn(),
  operatorNames: vi.fn(),
  routeNames: vi.fn(),
}))

vi.mock('@/db/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/db/queries')>()
  return { ...actual, ...queries }
})

const { GET } = await import('@/app/api/stations/route')
const { clearRouteNameCache } = await import('@/ai/routes/catalog')

const TOKYO: StationSummary = {
  grp: '東京#0',
  stationName: '東京',
  label: '東京',
  prefecture: '東京都',
  lon: 139.767,
  lat: 35.681,
  paxLatest: 1_262_604,
}

function search(q: string): Promise<Response> {
  return GET(new Request(`http://localhost/api/stations?q=${encodeURIComponent(q)}`))
}

beforeEach(() => {
  vi.resetAllMocks()
  clearRouteNameCache()
  queries.lineNames.mockResolvedValue(LINES)
  queries.operatorNames.mockResolvedValue(OPERATORS)
  queries.routeNames.mockResolvedValue(LEGAL_ROUTES)
  queries.searchStations.mockResolvedValue([])
})

describe('GET /api/stations?q=', () => {
  it('会社名つきの言葉（「JR東京」）でも、その会社の駅を返す', async () => {
    queries.searchCompanyStations.mockResolvedValue([
      { station: TOKYO, sameName: true, ofCompany: true },
    ])
    const response = await search('JR東京')
    expect(response.status).toBe(200)
    expect(z.array(stationSummarySchema).parse(await response.json())).toEqual([TOKYO])
    expect(queries.searchCompanyStations).toHaveBeenCalledWith(
      '東京',
      expect.arrayContaining(['東日本旅客鉄道']),
      ['じぇいあーる'],
    )
  })

  it('会社の駅の検索だけが失敗したら 502（「該当なし」の空の一覧にしない）', async () => {
    queries.searchCompanyStations.mockRejectedValue(new DbError('時間切れ', '57014'))
    expect((await search('JR東京')).status).toBe(502)
  })
})

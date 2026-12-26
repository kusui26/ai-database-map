/**
 * 検索欄の住所が、外への要求のどこに出るか（2026-12-09・`docs/261208_PLAN_point_area.md` §9.2・§12・§14・PR-5）。
 *
 * DB の関数は差し替えず、本物の Supabase のクライアント（`@/db/client`）を通す。外への要求（fetch）はテストで止めて記録し、
 * DB の代わりに答える。見ること：
 * - 外への要求は **自前の DB（Supabase）だけ**——外のジオコーダ・地図サービスには出ない
 * - 言葉と、そこから作った鍵（「日吉本町三丁目」）は **要求の URL に出ない**（本文だけ・POST）。URL はサーバ・途中の経路の
 *   記録に残る（Supabase の API の記録も、記録するのは URL）
 * - 本文には鍵が入る（DB は引いている＝止めた要求で確かめたことに意味がある）
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetRateLimitStore } from '@/ai/rate-limit'
import { placeSearchResponseSchema } from '@/shared/town'

const SUPABASE_URL = 'https://example-project.supabase.co'

type Captured = { readonly url: string; readonly method: string; readonly body: string }

const captured: Captured[] = []

/** 止めた要求の URL（文字列・URL・Request のどれでも）。 */
function urlOf(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input
  return input instanceof URL ? input.href : input.url
}

/** 会社の駅の中から探した答え（1 駅）。 */
const UMEDA = {
  grp: '大阪梅田#0',
  station_name: '大阪梅田',
  label: '大阪梅田',
  search_label: '大阪梅田（大阪府）',
  prefecture: '大阪府',
  municipality: '大阪市北区',
  lon: 135.498,
  lat: 34.704,
  pax_latest: 615_074,
  same_name: false,
  of_company: true,
}

/** DB の関数の代わりの答え（関数の名前で）。 */
function answerOf(url: string): unknown {
  if (url.includes('/rpc/search_stations')) return []
  if (url.includes('/rpc/search_company_stations')) return [UMEDA]
  if (url.includes('/rpc/operator_names')) {
    return [{ name: '阪急電鉄', station_count: 90, prefectures: ['大阪府'] }]
  }
  if (url.includes('/rpc/line_names') || url.includes('/rpc/route_names')) return []
  if (url.includes('/rpc/town_municipalities')) {
    return [
      { pref_code: '14', pref_name: '神奈川県', muni_code: '14109', muni_name: '横浜市港北区' },
    ]
  }
  if (url.includes('/rpc/search_towns')) {
    return [
      {
        code: '141090030003',
        pref_name: '神奈川県',
        muni_code: '14109',
        muni_name: '横浜市港北区',
        name: '日吉本町三丁目',
        kind: 2,
        lon: 139.637497,
        lat: 35.549862,
      },
    ]
  }
  return { message: `止めた要求の答えが無い: ${url}` }
}

async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = urlOf(input)
  const body = typeof init?.body === 'string' ? init.body : ''
  captured.push({ url, method: init?.method ?? 'GET', body })
  return new Response(JSON.stringify(answerOf(url)), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

beforeAll(() => {
  vi.stubEnv('SUPABASE_URL', SUPABASE_URL)
  vi.stubEnv('SUPABASE_ANON_KEY', 'anon-key-for-test')
  vi.stubGlobal('fetch', vi.fn(fakeFetch))
})

afterAll(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

beforeEach(() => {
  captured.length = 0
  resetRateLimitStore()
})

const { POST } = await import('@/app/api/places/search/route')

async function search(q: string): Promise<Response> {
  return POST(
    new Request('http://localhost/api/places/search', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-real-ip': '203.0.113.30' },
      body: JSON.stringify({ q, center: [139.64, 35.55] }),
    }),
  )
}

/** 言葉の、URL に出うる形（そのまま・URL の符号化・鍵）。 */
function leakedForms(words: readonly string[]): string[] {
  return words.flatMap((word) => [word, encodeURIComponent(word)])
}

describe('外への要求（止めて記録する）', () => {
  it('住所で探すと、要求は自前の DB だけ（POST）で、言葉も鍵も URL に出ない。本文には鍵が入る', async () => {
    const response = await search('横浜市港北区日吉本町３－１－１')
    expect(response.status).toBe(200)
    expect(captured.length).toBeGreaterThan(0)
    expect(captured.every((each) => new URL(each.url).origin === SUPABASE_URL)).toBe(true)
    expect(captured.every((each) => each.method === 'POST')).toBe(true)
    const forms = leakedForms([
      '横浜市港北区日吉本町',
      '日吉本町',
      '日吉本町三丁目',
      '港北区',
      '３－１－１',
      '3-1-1',
    ])
    captured.forEach((each) => forms.forEach((form) => expect(each.url).not.toContain(form)))
    const towns = captured.find((each) => each.url.includes('/rpc/search_towns'))
    expect(towns?.body).toContain('日吉本町三丁目')
    const stations = captured.find((each) => each.url.includes('/rpc/search_stations'))
    // 駅名の検索は打った言葉のまま（そろえるのは DB の関数 search_stations の中）
    expect(stations?.body).toContain('横浜市港北区日吉本町３－１－１')
  })

  it('会社名つきの駅名（「阪急電鉄梅田」）も同じ：会社の駅の検索には、本文で「梅田」と会社を渡す', async () => {
    const response = await search('阪急電鉄梅田')
    const { stations } = placeSearchResponseSchema.parse(await response.json())
    expect(stations.map(({ stationName }) => stationName)).toEqual(['大阪梅田'])
    expect(captured.every((each) => new URL(each.url).origin === SUPABASE_URL)).toBe(true)
    const forms = leakedForms(['阪急電鉄梅田', '梅田', '阪急電鉄'])
    captured.forEach((each) => forms.forEach((form) => expect(each.url).not.toContain(form)))
    const byCompany = captured.find((each) => each.url.includes('/rpc/search_company_stations'))
    const sent = { q: '梅田', companies: ['阪急電鉄'], spoken: [] } // 読みは、路線の一覧（ここでは空）の「阪急」から引く
    expect(JSON.parse(byCompany?.body ?? '')).toEqual(sent)
  })

  it('URL に問い合わせの文字列（?q=・?in_key=）を付けない', async () => {
    await search('日吉本町')
    captured.forEach((each) => {
      const { searchParams } = new URL(each.url)
      expect([...searchParams.keys()]).toEqual([])
    })
  })
})

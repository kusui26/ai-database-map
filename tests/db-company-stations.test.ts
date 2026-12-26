/**
 * `src/db/queries.ts` の、会社の駅の中から探す検索（`searchCompanyStations`・2026-12-25・
 * `docs/261001_fix_user_feedback_ui.md` §6.9.4）：RPC の名前と引数、返り値の読み替え。
 */

import { afterEach, describe, expect, it, vi } from 'vitest'

const client = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn() }))

vi.mock('@/db/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/db/client')>()
  return { ...actual, db: () => client }
})

const { searchCompanyStations } = await import('@/db/queries')

afterEach(() => {
  vi.resetAllMocks()
})

/** RPC の 1 行。 */
const TAKEFU = {
  grp: '武生#0',
  station_name: '武生',
  label: '武生',
  search_label: '武生（福井県）',
  prefecture: '福井県',
  municipality: '越前市',
  lon: 136.17,
  lat: 35.9,
  pax_latest: 3552,
  same_name: true,
  of_company: false,
}

describe('searchCompanyStations', () => {
  it('RPC search_company_stations を名前つきの引数（q・companies・spoken）で呼ぶ', async () => {
    client.rpc.mockResolvedValue({ data: [], error: null })
    await searchCompanyStations('武生', ['西日本旅客鉄道', '東海旅客鉄道'], ['じぇいあーる'])
    expect(client.rpc).toHaveBeenCalledWith('search_company_stations', {
      q: '武生',
      companies: ['西日本旅客鉄道', '東海旅客鉄道'],
      spoken: ['じぇいあーる'],
    })
  })

  it('駅と、同じ名前か・その会社の駅かの印を返す', async () => {
    client.rpc.mockResolvedValue({ data: [TAKEFU], error: null })
    expect(await searchCompanyStations('武生', ['西日本旅客鉄道'], [])).toEqual([
      {
        station: {
          grp: '武生#0',
          stationName: '武生',
          label: '武生',
          searchLabel: '武生（福井県）',
          prefecture: '福井県',
          municipality: '越前市',
          lon: 136.17,
          lat: 35.9,
          paxLatest: 3552,
        },
        sameName: true,
        ofCompany: false,
      },
    ])
  })

  it('関数がまだ無い（アプリが migration より先に出た）ときだけ、空を返す。ほかの失敗は、番号ごと伝える', async () => {
    const failure = (code: string) => ({ data: null, error: { message: '失敗', code } })
    client.rpc.mockResolvedValue(failure('PGRST202'))
    expect(await searchCompanyStations('東京', ['東日本旅客鉄道'], [])).toEqual([])
    client.rpc.mockResolvedValue(failure('57014'))
    await expect(searchCompanyStations('東京', ['東日本旅客鉄道'], [])).rejects.toMatchObject({
      name: 'DbError',
      message: '失敗',
      code: '57014',
    })
  })

  it('印の無い行（前の関数の形）は、黙って通さずに失敗する', async () => {
    const { of_company: _, ...withoutFlag } = TAKEFU
    client.rpc.mockResolvedValue({ data: [withoutFlag], error: null })
    await expect(searchCompanyStations('武生', ['西日本旅客鉄道'], [])).rejects.toThrow()
  })
})

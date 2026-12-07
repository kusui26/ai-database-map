/**
 * `src/db/queries.ts` の地点から近い駅（`nearestStations`・`GET /api/stations?near=`・2026-12・
 * `docs/261128_fix_PLAN_app_description.md` §7.2 ②-2）：RPC の名前と引数、近い順。
 *
 * RPC `nearest_stations` は経度・緯度の平面の近さで候補を取り（KNN）、距離は geography で測って返す。平面の近さの順と
 * 測った距離の順は、近い 2 駅で入れ替わることがある（緯度 35° では経度 1° が緯度 1° の約 0.81 倍）ので、測った距離で並べ直す。
 * 地点のカードと AI は、この順で近い 3 駅を挙げる。
 */

import { afterEach, describe, expect, it, vi } from 'vitest'

const client = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn() }))

vi.mock('@/db/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/db/client')>()
  return { ...actual, db: () => client }
})

const { nearestStations } = await import('@/db/queries')

afterEach(() => {
  vi.resetAllMocks()
})

/** RPC の 1 行（平面の近さの順に返る）。 */
function row(grp: string, distM: number) {
  return {
    grp,
    station_name: grp.split('#')[0],
    prefecture: '神奈川県',
    lon: 139.64,
    lat: 35.55,
    dist_m: distM,
  }
}

describe('nearestStations', () => {
  it('RPC nearest_stations を名前つきの引数（in_lon・in_lat・k）で呼ぶ', async () => {
    client.rpc.mockResolvedValue({ data: [], error: null })
    await nearestStations(139.642, 35.55)
    expect(client.rpc).toHaveBeenCalledWith('nearest_stations', {
      in_lon: 139.642,
      in_lat: 35.55,
      k: 10,
    })
  })

  it('測った距離で近い順に並べ直す（平面の近さの順のままにしない）', async () => {
    client.rpc.mockResolvedValue({
      data: [row('日吉本町#0', 835), row('日吉#1', 612), row('綱島#0', 1820)],
      error: null,
    })
    const stations = await nearestStations(139.642, 35.55)
    expect(stations.map((station) => [station.grp, station.distM])).toEqual([
      ['日吉#1', 612],
      ['日吉本町#0', 835],
      ['綱島#0', 1820],
    ])
  })

  it('駅名を表示名にもする（RPC は表示名を返さない）', async () => {
    client.rpc.mockResolvedValue({ data: [row('日吉#1', 612)], error: null })
    const [station] = await nearestStations(139.642, 35.55)
    expect(station).toMatchObject({ grp: '日吉#1', stationName: '日吉', label: '日吉' })
  })
})

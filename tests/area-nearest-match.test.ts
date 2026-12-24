/**
 * src/ai/area/nearest-match.ts：起点からの距離で 0 件になったときの説明（2026-12-25・
 * `docs/261001_fix_user_feedback_ui.md` §6.9.1）。
 *
 * ここで固定するのは：0 件になったのと同じ条件で引き直すこと（順位は、値の範囲・⚠ の除外も）・言う距離は切り上げ・いちばん近い
 * とは言い切れないときの引き直し・補助の照会が失敗しても止めないこと。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { type RankRow, type StationFilter } from '@/db/queries'
import { type StationListItem } from '@/shared/api'

const db = vi.hoisted(() => ({
  listStations: vi.fn(),
  rankByColumn: vi.fn(),
  datasetRows: vi.fn(),
}))

vi.mock('@/db/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/db/queries')>()
  return { ...actual, ...db }
})

const { nearestListedJa, nearestPlottedJa, nearestRankedJa } =
  await import('@/ai/area/nearest-match')

const TOKYO = { grp: '東京#0', label: '東京', lon: 139.767, lat: 35.681 }
const near = (radiusM: number) => ({ ...TOKYO, radiusM })
const POINT = { lon: TOKYO.lon, lat: TOKYO.lat }

/** 起点のほかの条件（どれも、引き直すときに落とさない）。 */
const FILTER: StationFilter = {
  prefectures: ['神奈川県'],
  municipality: '横浜市',
  operators: ['相模鉄道'],
  routeTypes: [1],
  lines: [24001],
  bbox: { west: 139, south: 35, east: 140, north: 36 },
}

function listed(stationName: string, distM: number): StationListItem {
  return {
    grp: `${stationName}#0`,
    stationName,
    label: stationName,
    prefecture: '神奈川県',
    municipality: '横浜市港北区',
    municipalityCode: '14109',
    lon: 139.6,
    lat: 35.5,
    nOp: 1,
    operators: null,
    paxLatest: 1,
    distM,
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  db.datasetRows.mockResolvedValue({})
})

describe('nearestListedJa（一覧・データセットの 0 件）', () => {
  const textOf = (radiusM: number, stations: readonly StationListItem[]) => {
    db.listStations.mockResolvedValue([...stations])
    return nearestListedJa(FILTER, near(radiusM))
  }

  it('起点にいちばん近い駅と、直線距離を言う（一覧の並びは乗降の多い順なので、先頭ではない）', async () => {
    expect(await textOf(10_000, [listed('横浜', 26_900), listed('日吉', 17_960)])).toBe(
      '距離のほかの条件に合う駅でいちばん近いのは 日吉（神奈川県横浜市港北区）で、東京から直線距離で約 18km です（10km 以内にはありません）。',
    )
  })

  it.each([
    // 四捨五入だと「20km 以内に無い。いちばん近い駅は約 20km」になり、20km で呼び直しても届かない
    [20_000, 20_020, '約 20.1km'],
    [20_000, 20_920, '約 21km'],
    [3000, 4320, '約 4.4km'],
    [300, 421, '約 430m'],
    [300, 995, '約 1km'],
  ])('%im 以内に無く、いちばん近い駅が %im → %s（切り上げ）', async (radiusM, distM, label) => {
    expect(await textOf(radiusM, [listed('日吉', distM)])).toContain(
      `東京から直線距離で${label} です（`,
    )
  })

  it('上限まで広げても無ければ、そう言う（距離を広げて呼び直しても 0 件）', async () => {
    expect(await textOf(3000, [])).toBe(
      '東京から 100km（上限）まで広げても、距離のほかの条件に合う駅はありません。',
    )
  })

  it.each([
    // 四捨五入だと「約 1.4km です（1.4km 以内にはありません）」と、食い違って読める
    [1360, 1372, '約 1.4km です（1.3km 以内にはありません）'],
    [858, 859, '約 860m です（850m 以内にはありません）'],
    [2500, 2510, '約 2.6km です（2.5km 以内にはありません）'],
  ])('頼まれた距離（%im）は切り捨てて言う', async (radiusM, distM, text) => {
    expect(await textOf(radiusM, [listed('日吉', distM)])).toContain(text)
  })

  it('距離だけを上限（100km）にし、ほかの条件はどれも落とさない', async () => {
    await textOf(10_000, [listed('新横浜', 23_500)])
    expect(db.listStations.mock.calls).toEqual([
      [{ ...FILTER, near: { ...POINT, radiusM: 100_000 }, limit: 1000 }],
    ])
  })

  it('応答が 1,000 行で切られていたら、その中でいちばん近い駅までの距離で引き直す', async () => {
    const capped = Array.from({ length: 1000 }, (_unused, index) =>
      listed(`多い${index}`, 30_000 + index),
    )
    db.listStations.mockResolvedValueOnce(capped)
    db.listStations.mockResolvedValueOnce([listed('多い0', 30_000), listed('用賀', 11_100)])
    expect(await nearestListedJa(FILTER, near(10_000))).toContain('いちばん近いのは 用賀（')
    expect(db.listStations.mock.calls[1]).toEqual([
      { ...FILTER, near: { ...POINT, radiusM: 30_000 }, limit: 1000 },
    ])
    // 引き直しが空でも（距離の端数）、はじめに見つけた駅で言う
    db.listStations.mockResolvedValueOnce(capped).mockResolvedValueOnce([])
    expect(await nearestListedJa(FILTER, near(10_000))).toContain('いちばん近いのは 多い0（')
    // 切られていなければ、引き直さない
    db.listStations.mockClear()
    await textOf(10_000, capped.slice(1))
    expect(db.listStations).toHaveBeenCalledTimes(1)
  })

  it('照会が失敗しても、0 件の返答は止めない', async () => {
    db.listStations.mockRejectedValue(new Error('timeout'))
    expect(await nearestListedJa(FILTER, near(10_000))).toBe('')
  })
})

describe('nearestPlottedJa（散布の 0 件）', () => {
  it('上限まで広げた散布で点になる駅だけを、近い順に見る（値の無い駅・⚠ で外れる駅を挙げない）', async () => {
    const plottedWithin = vi.fn(async () => ['土岐市#0', '中津川#0'])
    db.listStations.mockResolvedValue([listed('中津川', 60_000), listed('土岐市', 28_000)])
    expect(await nearestPlottedJa(FILTER, near(24_000), plottedWithin)).toBe(
      '距離のほかの条件に合い、両方の指標の値がある駅でいちばん近いのは 土岐市（神奈川県横浜市港北区）で、東京から直線距離で約 28km です（24km 以内にはありません）。',
    )
    const widened = { ...POINT, radiusM: 100_000 }
    expect(plottedWithin.mock.calls).toEqual([[{ ...FILTER, near: widened }]])
    expect(db.listStations.mock.calls).toEqual([
      [{ grps: ['土岐市#0', '中津川#0'], near: widened, limit: 1000 }],
    ])
  })

  it('点になる駅が 1 つも無ければ、そう言う（駅の指定が空の一覧＝全部、を引かない）', async () => {
    expect(await nearestPlottedJa(FILTER, near(24_000), async () => [])).toBe(
      '東京から 100km（上限）まで広げても、距離のほかの条件に合い、両方の指標の値がある駅はありません。',
    )
    expect(db.listStations).not.toHaveBeenCalled()
  })

  it('照会が失敗しても、0 件の返答は止めない', async () => {
    const failing = () => Promise.reject(new Error('timeout'))
    expect(await nearestPlottedJa(FILTER, near(24_000), failing)).toBe('')
  })
})

describe('nearestRankedJa（順位の 0 件）', () => {
  const PAGE = {
    order: 'asc' as const,
    limit: 20,
    offset: 0,
    excludeLowN: true,
    bounds: { min: null, max: 4000 },
  }
  const HIGASHI_URAWA: RankRow = {
    grp: '東浦和#0',
    stationName: '東浦和',
    prefecture: '埼玉県',
    value: 23_700_000,
    flagValue: 0,
    rank: 1,
    distM: 20_610,
  }

  it('値の範囲・⚠ の除外も効かせて、近い順に 1 駅だけ引き直す（一覧では引かない）', async () => {
    db.rankByColumn.mockResolvedValue({ rows: [HIGASHI_URAWA], total: 6, outOfBounds: 12 })
    const text = await nearestRankedJa('condo70', FILTER, PAGE, near(20_000))
    expect(text).toBe(
      '距離のほかの条件に合い、この指標の値がある駅でいちばん近いのは 東浦和（埼玉県）で、東京から直線距離で約 20.7km です（20km 以内にはありません）。',
    )
    const [key, filter, page] = db.rankByColumn.mock.calls[0] ?? []
    expect(key).toBe('condo70')
    expect(filter).toEqual({ ...FILTER, near: { ...POINT, radiusM: 100_000 } })
    expect(page).toMatchObject({ limit: 1, offset: 0, sort: 'distance', excludeLowN: true })
    expect(page.bounds.valueBelow).toBeGreaterThan(0)
    expect(db.listStations).not.toHaveBeenCalled()
  })

  it('上限まで広げても無ければ、そう言う', async () => {
    db.rankByColumn.mockResolvedValue({ rows: [], total: 0, outOfBounds: 0 })
    expect(await nearestRankedJa('condo70', FILTER, PAGE, near(20_000))).toBe(
      '東京から 100km（上限）まで広げても、距離のほかの条件に合い、この指標の値がある駅はありません。',
    )
  })

  it('照会が失敗しても、0 件の返答は止めない', async () => {
    db.rankByColumn.mockRejectedValue(new Error('timeout'))
    expect(await nearestRankedJa('condo70', FILTER, PAGE, near(20_000))).toBe('')
  })
})

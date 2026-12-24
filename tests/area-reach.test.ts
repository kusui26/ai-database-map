/**
 * src/ai/area/reach.ts：対象の場所（都道府県・市区町村）を手がかりに、同じ名前の起点を絞って決める（2026-12-25・
 * `docs/261001_fix_user_feedback_ui.md` §6.9.1）。
 *
 * 本物の駅での決まり方は `tests/area-origin.test.ts`。ここで固定するのは、決まりの境目：対象の駅の拾い方・届く／届かない・
 * 2 倍まで・乗降の 10 倍。
 */

import { describe, expect, it } from 'vitest'
import { buildAreaIndex } from '@/ai/area/place-index'
import {
  clearOrigin,
  distanceTo,
  originTargetOf,
  type OriginTarget,
  otherOrigins,
  plausibleOrigins,
  reaches,
} from '@/ai/area/reach'
import { type CatalogStation } from '@/db/queries'
import { AREA_STATIONS } from './fixtures/area-catalog'

const INDEX = buildAreaIndex(AREA_STATIONS)
const YOKOHAMA = { prefectures: ['神奈川県'], municipality: '横浜市' }

describe('originTargetOf（起点から見る相手）', () => {
  it('市区町村は前方一致（「横浜市」で全区・「横浜市港北区」はその区だけ）', () => {
    expect(originTargetOf(YOKOHAMA, 5000, INDEX)?.stations.length).toBe(7)
    const ward = originTargetOf({ ...YOKOHAMA, municipality: '横浜市港北区' }, 5000, INDEX)
    expect(ward?.stations.every((each) => each.municipality === '横浜市港北区')).toBe(true)
  })

  it('都道府県とは AND（「府中市」は東京都と広島県にある）。都道府県は 2 つ以上でもよい', () => {
    const fuchu = originTargetOf({ prefectures: ['広島県'], municipality: '府中市' }, 5000, INDEX)
    expect(fuchu?.stations.map(({ grp }) => grp)).toEqual(['府中#2'])
    const prefectures = ['東京都', '神奈川県']
    const two = originTargetOf({ prefectures, municipality: null }, 5000, INDEX)
    expect(new Set(two?.stations.map(({ prefecture }) => prefecture))).toEqual(new Set(prefectures))
  })

  it('都道府県の無い市区町村は、名前の頭から同じものだけ（「中央区」に大阪市中央区は入らない）', () => {
    const placesOf = (municipality: string) => {
      const target = originTargetOf({ prefectures: [], municipality }, 5000, INDEX)
      return [...new Set(target?.stations.map((each) => `${each.prefecture}${each.municipality}`))]
    }
    expect(placesOf('中央区')).toEqual(['東京都中央区'])
    expect(placesOf('府中市').sort()).toEqual(['広島県府中市', '東京都府中市'].sort())
  })

  it('場所の条件が無い（全国）・その場所に駅が無いときは null（起点を絞る手がかりが無い）', () => {
    expect(originTargetOf({ prefectures: [], municipality: null }, 5000, INDEX)).toBeNull()
    expect(originTargetOf({ prefectures: ['沖縄県'], municipality: null }, 5000, INDEX)).toBeNull()
  })
})

/** 緯度 1 度の長さ（球の上）。 */
const KM_PER_LAT_DEGREE = 111.195
const TARGET_POINT = { lon: 139.6, lat: 35.5 }

/** 対象の駅（1 つだけ・神奈川県）から真南に `km` 離れた駅。 */
function station(
  grp: string,
  km: number,
  paxLatest: number | null,
  prefecture = '東京都',
): CatalogStation {
  const lat = TARGET_POINT.lat - km / KM_PER_LAT_DEGREE
  const place = { prefecture, municipality: 'ある市', municipalityCode: null }
  return { grp, name: 'ある駅', label: 'ある駅', ...place, lon: TARGET_POINT.lon, lat, paxLatest }
}

function targetWithin(km: number): OriginTarget {
  const stations = [station('対象', 0, 100, '神奈川県')]
  return { prefectures: ['神奈川県'], stations, withinM: km * 1000 }
}

const LOCAL = '神奈川県'
const grpsOf = (stations: readonly CatalogStation[]) => stations.map(({ grp }) => grp)

describe('distanceTo・reaches（対象の場所に届くか）', () => {
  it('いちばん近い駅までの距離で見る。ちょうどまでは届く', () => {
    const near = station('近い駅', 3, 100, LOCAL)
    const target = { ...targetWithin(10), stations: [station('遠い駅', -5, 100, LOCAL), near] }
    expect(distanceTo(TARGET_POINT, target)).toBeCloseTo(3000, -1)
    const exact = distanceTo(station('a', 10, 1), targetWithin(10))
    expect(reaches(station('a', 10, 1), { ...targetWithin(10), withinM: exact })).toBe(true)
    expect(reaches(station('a', 10, 1), { ...targetWithin(10), withinM: exact - 1 })).toBe(false)
  })
})

describe('plausibleOrigins（起点としてありうる駅）', () => {
  it('届く駅があれば、頼まれた距離の 2 倍まで。順は渡したまま', () => {
    const found = [
      station('少し遠い', 19.9, 9),
      station('遠い', 20.1, 8),
      station('届く', 10 - 0.1, 7),
    ]
    expect(grpsOf(plausibleOrigins(found, targetWithin(10)))).toEqual(['少し遠い', '届く'])
  })

  it('対象と同じ県の駅でも、遠ければ入れない', () => {
    const found = [station('同じ県', 60, 9, LOCAL), station('届く', 5, 8)]
    expect(grpsOf(plausibleOrigins(found, targetWithin(10)))).toEqual(['届く'])
  })

  it('どの駅も届かなければ、いちばん近い駅までの距離の 2 倍まで', () => {
    const found = [station('29.9km', 29.9, 9), station('30.1km', 30.1, 8), station('15km', 15, 7)]
    expect(grpsOf(plausibleOrigins(found, targetWithin(10)))).toEqual(['29.9km', '15km'])
    expect(grpsOf(plausibleOrigins(found, targetWithin(15.1)))).toEqual([
      '29.9km',
      '30.1km',
      '15km',
    ])
  })
})

describe('clearOrigin（聞かずに決めてよい駅・候補は乗降の多い順）', () => {
  const clearGrp = (candidates: readonly CatalogStation[]) =>
    clearOrigin(candidates, targetWithin(10))?.grp ?? null

  it('どの候補も届かなければ、乗降のいちばん多い駅（近い駅ではない）', () => {
    expect(clearGrp([station('多い', 30, 900), station('近い', 11, 100)])).toBe('多い')
  })

  it('県の中の候補が 1 つで、届き、乗降もいちばん多ければ、それ', () => {
    const local = station('県の中', 5, 900, LOCAL)
    expect(clearGrp([local, station('県の外', 5, 800)])).toBe('県の中')
  })

  it.each([
    ['県の中の駅が届かず、県の外の駅が届く', [station('a', 11, 900, LOCAL), station('b', 5, 800)]],
    ['県の外の駅のほうが多い（届く）', [station('a', 5, 900), station('b', 5, 800, LOCAL)]],
    ['県の外の駅のほうが多い（届かない）', [station('a', 11, 900), station('b', 5, 8, LOCAL)]],
    ['県の中に 2 つ', [station('a', 5, 900, LOCAL), station('b', 5, 8, LOCAL)]],
    ['県の中に 2 つ（届くのは 1 つ）', [station('a', 5, 900, LOCAL), station('b', 11, 8, LOCAL)]],
    ['県の外で 2 つ届く（ちょうど 10 倍）', [station('a', 5, 1000), station('b', 5, 100)]],
    [
      '県の外で、多いほうが届かない（10 倍より多くても）',
      [station('a', 11, 9000), station('b', 5, 1)],
    ],
    ['乗降が分からない駅が 2 つ', [station('a', 5, null), station('b', 5, null)]],
  ])('決めない：%s', (_whyJa, candidates) => {
    expect(clearGrp(candidates)).toBeNull()
  })

  it('県の外で 2 つ届いても、乗降が 10 倍より離れていれば多いほう', () => {
    expect(clearGrp([station('a', 5, 1001), station('b', 5, 100)])).toBe('a')
    expect(clearGrp([station('a', 5, 1000), station('b', 5, null)])).toBe('a')
  })

  it('県の外で届くのが 1 つで、それがいちばん多ければ、それ（乗降が分からなくても）', () => {
    expect(clearGrp([station('a', 5, 900), station('b', 11, 800)])).toBe('a')
    expect(clearGrp([station('a', 5, null), station('b', 11, null)])).toBe('a')
  })

  it('候補が無ければ null', () => {
    expect(clearGrp([])).toBeNull()
  })
})

describe('otherOrigins（決めた駅のほかに、説明に挙げる駅）', () => {
  const othersOf = (chosen: CatalogStation, rest: readonly CatalogStation[]) =>
    grpsOf(otherOrigins(chosen, [chosen, ...rest], targetWithin(10)))

  it('ありうる駅と、対象と同じ県の駅（遠くても）。遠い県の外の駅は挙げない', () => {
    const rest = [
      station('ありうる', 19, 100),
      station('同じ県', 80, 100, LOCAL),
      station('遠い', 80, 100),
    ]
    expect(othersOf(station('決めた', 5, 100), rest)).toEqual(['ありうる', '同じ県'])
  })

  it('県の外の駅に決めたら、乗降が 10 倍より多い駅は、遠くても挙げる。県の中の駅に決めたら挙げない', () => {
    const rest = [station('10 倍', 80, 1000), station('10 倍より多い', 80, 1001)]
    expect(othersOf(station('県の外', 5, 100), rest)).toEqual(['10 倍より多い'])
    expect(othersOf(station('県の中', 5, 100, LOCAL), rest)).toEqual([])
  })
})

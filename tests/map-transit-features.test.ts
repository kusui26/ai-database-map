/**
 * バスの地図に描くもの（`src/components/map/transitFeatures.ts`・2026-12-31・PR-3）：四角・マス・名前・駅の GeoJSON。
 */

import { describe, expect, it } from 'vitest'
import {
  cellFeatures,
  districtFeatures,
  placeFeatures,
  runningStationFeatures,
  squareFeatures,
} from '@/components/map/transitFeatures'
import { meshCodeFromLonLat, meshIndicesFromLonLat } from '@/shared/mesh'
import { TRANSIT_CLASSES } from '@/shared/transit'
import { shareStepOf } from '@/shared/transit-map'

const colorOf = (id: string) => TRANSIT_CLASSES.find((each) => each.id === id)?.color

const TOSASHIMIZU = { lon: 132.9553, lat: 32.7816 }

/** 四角（輪の 4 隅）の西・南・東・北。 */
function boundsOf(ring: readonly (readonly number[])[] | undefined): number[] {
  const lons = (ring ?? []).map(([lon = NaN]) => lon)
  const lats = (ring ?? []).map(([, lat = NaN]) => lat)
  return [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)]
}

describe('全国の四角', () => {
  const side = 20
  const { latIndex, lonIndex } = meshIndicesFromLonLat(TOSASHIMIZU.lon, TOSASHIMIZU.lat)
  const [row, col] = [Math.floor(latIndex / side), Math.floor(lonIndex / side)]
  const { features } = squareFeatures({
    takenOn: '2026-12-27',
    cellsPerSide: side,
    municipalities: { '39209': [row, col, 42, row + 1, col, 60], '39210': [row, col + 1, 9] },
  })

  it('1 つの四角は、250m のマス 20 個ぶん（緯度 1/24 度・経度 1/16 度）で、もとの場所を含む', () => {
    const [west = 0, south = 0, east = 0, north = 0] = boundsOf(
      features[0]?.geometry.coordinates[0],
    )
    expect(east - west).toBeCloseTo(1 / 16, 9)
    expect(north - south).toBeCloseTo(1 / 24, 9)
    expect(west <= TOSASHIMIZU.lon && TOSASHIMIZU.lon < east).toBe(true)
    expect(south <= TOSASHIMIZU.lat && TOSASHIMIZU.lat < north).toBe(true)
  })

  it('まちのコードと割合と色を持ち、1 つのまちの四角を取り違えない', () => {
    expect(features.map(({ properties }) => properties)).toEqual([
      { code: '39209', percent: 42, color: shareStepOf(42).color },
      { code: '39209', percent: 60, color: shareStepOf(60).color },
      { code: '39210', percent: 9, color: shareStepOf(9).color },
    ])
    const [first, second] = features.map(({ geometry }) => boundsOf(geometry.coordinates[0]))
    expect(second?.[1]).toBeCloseTo(first?.[3] ?? NaN, 9) // 1 つ北の四角は、すぐ上に接する
  })
})

describe('まちのマス', () => {
  it('分け方ごとのメッシュコードを、その場所の四角にする', () => {
    const mesh = meshCodeFromLonLat(TOSASHIMIZU.lon, TOSASHIMIZU.lat)
    const { features } = cellFeatures({ rail: [], many: [], booked: [], one: [mesh], none: [] })
    expect(features).toHaveLength(1)
    expect(features[0]?.properties).toEqual({ kind: 'one', color: colorOf('one') })
    const [west = 0, south = 0, east = 0, north = 0] = boundsOf(
      features[0]?.geometry.coordinates[0],
    )
    expect(east - west).toBeCloseTo(1 / 320, 9)
    expect(north - south).toBeCloseTo(1 / 480, 9)
    expect(west <= TOSASHIMIZU.lon && TOSASHIMIZU.lon < east).toBe(true)
  })

  it('5 つの分け方のどれも描く', () => {
    const mesh = meshCodeFromLonLat(TOSASHIMIZU.lon, TOSASHIMIZU.lat)
    const one = [mesh]
    const { features } = cellFeatures({ rail: one, many: one, booked: one, one, none: one })
    const kinds = features.map(({ properties }) => properties.kind)
    expect(kinds).toEqual(['rail', 'many', 'booked', 'one', 'none'])
    expect(features.map(({ properties }) => properties.color)).toEqual(kinds.map(colorOf))
  })
})

describe('名前', () => {
  it('まちの名前は、人口の多いまちから置く（`order` の小さいほうが先）', () => {
    const { features } = placeFeatures({
      takenOn: '2026-12-27',
      municipalities: {
        '39209': ['高知県', '土佐清水市', 132.95, 32.78, 11],
        '39201': ['高知県', '高知市', 133.53, 33.56, 315],
      },
      closedStations: [],
    })
    const orders = new Map(features.map(({ properties }) => [properties?.name, properties?.order]))
    expect(orders.get('高知市')).toBeLessThan(orders.get('土佐清水市'))
    expect(features[0]?.properties?.code).toBe('39201')
    expect(features[0]?.geometry.coordinates).toEqual([133.53, 33.56])
  })

  it('地区の名前は、人の多い地区から置く', () => {
    const { features } = districtFeatures([
      { nameJa: '中浜', people: 369, lon: 132.94, lat: 32.74 },
      { nameJa: '窪津', people: 325, lon: 133.0, lat: 32.77 },
    ])
    expect(features.map(({ properties }) => properties)).toEqual([
      { name: '中浜', order: -369 },
      { name: '窪津', order: -325 },
    ])
  })

  it('駅は、いま列車の来る駅だけ。「駅」を付け、もう付いている名前には重ねない', () => {
    const coords = new Map([
      ['中村#0', { lon: 132.94, lat: 32.98, name: '中村' }],
      ['広島駅#0', { lon: 132.47, lat: 34.4, name: '広島駅' }],
      ['増毛#0', { lon: 141.52, lat: 43.85, name: '増毛' }],
    ])
    const { features } = runningStationFeatures(coords, new Set(['増毛#0']))
    expect(features.map(({ properties }) => [properties?.grp, properties?.labelJa])).toEqual([
      ['中村#0', '中村駅'],
      ['広島駅#0', '広島駅'],
    ])
  })
})

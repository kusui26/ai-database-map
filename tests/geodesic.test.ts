/**
 * 楕円体（WGS84）の上の測地線（`src/shared/geodesic.ts`・2026-12-12・不動産 PR-4）。
 *
 * 起点の駅からの同心円を、DB が駅の距離を測るのと同じ楕円体の上で描く——地図の円が DB の「円の中」とずれると、30km 以内の駅が
 * 円の外に描かれる。期待値は **PostGIS の `ST_Project`（geography・楕円体の上）** の答え（PostGIS 3.5.0・PROJ 9.5・2026-12-12 に
 * 手元の DB で求めた。`ST_Distance` で戻すと、どの点も指定の距離ちょうど）。
 */

import { describe, expect, it } from 'vitest'
import { circlePolygon } from '@/shared/geo'
import { destinationPoint, GEODESIC_CIRCLE_SEGMENTS, geodesicCircle } from '@/shared/geodesic'

/** 大手町（駅の代表点）。 */
const OTEMACHI = { lon: 139.764186, lat: 35.685174 }

/** PostGIS：`st_project(大手町::geography, d, radians(方位))` の経度・緯度（小数 9 桁・500m〜5,000km）。 */
const POSTGIS_ST_PROJECT: readonly (readonly [number, number, number, number])[] = [
  [0, 500, 139.764186, 35.689680404],
  [45, 500, 139.76809193, 35.688360446],
  [90, 500, 139.769709599, 35.685173873],
  [135, 500, 139.768091619, 35.681987426],
  [200, 500, 139.762296918, 35.680939348],
  [315, 500, 139.76028007, 35.688360446],
  [0, 30000, 139.764186, 35.955552239],
  [45, 30000, 139.999093346, 35.876132576],
  [90, 30000, 140.095600689, 35.684717842],
  [135, 30000, 139.997975091, 35.493753174],
  [200, 30000, 139.651192648, 35.431037388],
  [315, 30000, 139.529278654, 35.876132576],
  [0, 100000, 139.764186, 36.586387266],
  [45, 100000, 140.551618645, 36.319874601],
  [90, 100000, 140.868859246, 35.680105816],
  [135, 100000, 140.539193127, 35.045336753],
  [200, 100000, 139.390276064, 34.837604512],
  [315, 100000, 138.976753355, 36.319874601],
  // 遠い点（σ を何回か改めないと収まらない・5,000km の 30 度は日付変更線をまたぐ）。
  [30, 1000000, 145.916303286, 43.335471463],
  [135, 1000000, 147.016719149, 29.085647789],
  [250, 1000000, 129.790231699, 32.182747376],
  [30, 5000000, -162.087887529, 65.506027505],
  [135, 5000000, 169.70538877, 0.247025063],
  [250, 5000000, 96.977082688, 12.426436179],
]

/** 経度・緯度の差を、その緯度での m に直す（おおよそ・照合の許容に使う）。 */
function offsetM(a: { lon: number; lat: number }, lon: number, lat: number): number {
  const dx = (a.lon - lon) * 111_320 * Math.cos((lat * Math.PI) / 180)
  const dy = (a.lat - lat) * 110_950
  return Math.hypot(dx, dy)
}

describe('起点から方位・距離の点（Vincenty の順解）', () => {
  it.each(POSTGIS_ST_PROJECT)(
    '方位 %i 度・%i m → PostGIS の ST_Project と 1mm 未満で一致',
    (bearing, distance, lon, lat) => {
      const point = destinationPoint(OTEMACHI, bearing, distance)
      expect(offsetM(point, lon, lat)).toBeLessThan(0.001)
    },
  )

  it('距離 0 は起点そのもの', () => {
    expect(destinationPoint(OTEMACHI, 123, 0)).toEqual(OTEMACHI)
  })

  it('既存の平面の近似（circlePolygon）は 30km で約 0.1km ずれる——同心円には使わない理由', () => {
    // 北（方位 0）の点：近似は緯度 1 度を 111,320m とするので、楕円体の上の 30km より内側に来る。
    const north = circlePolygon(OTEMACHI.lon, OTEMACHI.lat, 30_000, 4).coordinates[0]?.[1]
    if (north === undefined) throw new Error('円の点が無い')
    const gap = offsetM({ lon: north[0], lat: north[1] }, 139.764186, 35.955552239)
    expect(gap).toBeGreaterThan(50)
  })
})

describe('同心円の線', () => {
  it('閉じた線（先頭と末尾が同じ）で、方位を等しく分けた点。どの点も PostGIS の同じ方位の点と同じ', () => {
    const ring = geodesicCircle(OTEMACHI, 30_000, 8)
    expect(ring).toHaveLength(9)
    expect(ring[0]).toEqual(ring[8])
    const east = ring[2]
    if (east === undefined) throw new Error('東の点が無い')
    expect(offsetM({ lon: east[0], lat: east[1] }, 140.095600689, 35.684717842)).toBeLessThan(0.001)
  })

  it('既定の点の数（128）', () => {
    expect(geodesicCircle(OTEMACHI, 10_000)).toHaveLength(GEODESIC_CIRCLE_SEGMENTS + 1)
  })
})

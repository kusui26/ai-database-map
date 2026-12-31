/**
 * バスの地図（`/bus`）に描くものを GeoJSON にする（純関数・2026-12-31・PR-3）。どこに・どう重ねるかは `transitSource.ts`。
 */

import type { Feature, FeatureCollection, Point, Polygon } from 'geojson'
import { meshBoundsOf, meshBoundsOfIndices, type MeshBounds } from '@/shared/mesh'
import {
  TRANSIT_CLASSES,
  type TransitCells,
  type TransitClassId,
  type TransitDistrict,
} from '@/shared/transit'
import { shareStepOf, type TransitPlaces, type TransitSquares } from '@/shared/transit-map'
import { type StationCoord } from './coloringSource'

/** 四角 1 つの属性：まちのコード・割合（%）・塗る色。 */
export type SquareProperties = {
  readonly code: string
  readonly percent: number
  readonly color: string
}
/** マス 1 つの属性：分け方と、塗る色。 */
export type CellProperties = { readonly kind: TransitClassId; readonly color: string }

function polygonOf({ west, south, east, north }: MeshBounds): Polygon {
  const ring = [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
    [west, south],
  ]
  return { type: 'Polygon', coordinates: [ring] }
}

/** 値を 3 つずつに分ける（[行, 列, 割合] の繰り返し）。 */
function triplesOf(values: readonly number[]): readonly (readonly [number, number, number])[] {
  return Array.from({ length: Math.floor(values.length / 3) }, (_, index) => [
    values[index * 3] ?? 0,
    values[index * 3 + 1] ?? 0,
    values[index * 3 + 2] ?? 0,
  ])
}

function squareFeature(
  code: string,
  [row, col, percent]: readonly [number, number, number],
  side: number,
): Feature<Polygon, SquareProperties> {
  const southWest = { latIndex: row * side, lonIndex: col * side }
  const northEast = {
    latIndex: southWest.latIndex + side - 1,
    lonIndex: southWest.lonIndex + side - 1,
  }
  return {
    type: 'Feature',
    properties: { code, percent, color: shareStepOf(percent).color },
    geometry: polygonOf(meshBoundsOfIndices(southWest, northEast)),
  }
}

/** 全国の四角。 */
export function squareFeatures(
  squares: TransitSquares,
): FeatureCollection<Polygon, SquareProperties> {
  const features = Object.entries(squares.municipalities).flatMap(([code, values]) =>
    triplesOf(values).map((square) => squareFeature(code, square, squares.cellsPerSide)),
  )
  return { type: 'FeatureCollection', features }
}

/** まちのマス（分け方つき）。 */
export function cellFeatures(cells: TransitCells): FeatureCollection<Polygon, CellProperties> {
  const features = TRANSIT_CLASSES.flatMap(({ id, color }) =>
    cells[id].map((mesh): Feature<Polygon, CellProperties> => ({
      type: 'Feature',
      properties: { kind: id, color },
      geometry: polygonOf(meshBoundsOf(mesh)),
    })),
  )
  return { type: 'FeatureCollection', features }
}

function pointFeature<P extends Record<string, string | number>>(
  lon: number,
  lat: number,
  properties: P,
): Feature<Point, P> {
  return { type: 'Feature', properties, geometry: { type: 'Point', coordinates: [lon, lat] } }
}

/** 全国の地図に置くまちの名前（重なるときは人口の多いまちから）。 */
export function placeFeatures(places: TransitPlaces): FeatureCollection<Point> {
  const features = Object.entries(places.municipalities).map(
    ([code, [, name, lon, lat, thousand]]) =>
      pointFeature(lon, lat, { code, name, order: -thousand }),
  )
  return { type: 'FeatureCollection', features }
}

/** まちの地図に置く、1 路線だけの地区の名前（重なるときは人の多い地区から）。 */
export function districtFeatures(
  districts: readonly Pick<TransitDistrict, 'nameJa' | 'people' | 'lon' | 'lat'>[],
): FeatureCollection<Point> {
  const features = districts.map(({ nameJa, people, lon, lat }) =>
    pointFeature(lon, lat, { name: nameJa, order: -people }),
  )
  return { type: 'FeatureCollection', features }
}

/** いま列車の来る駅。 */
export function runningStationFeatures(
  coords: ReadonlyMap<string, StationCoord>,
  closed: ReadonlySet<string>,
): FeatureCollection<Point> {
  const features = [...coords]
    .filter(([grp]) => !closed.has(grp))
    .map(([grp, { lon, lat, name }]) =>
      pointFeature(lon, lat, { grp, name, labelJa: name.endsWith('駅') ? name : `${name}駅` }),
    )
  return { type: 'FeatureCollection', features }
}

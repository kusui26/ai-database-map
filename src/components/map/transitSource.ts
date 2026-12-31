'use client'

/**
 * バスの地図（`/bus`）のレイヤ（2026-12-31・PR-3・`docs/transit_data.md` §11）。
 *
 * - **全国**：四角（住む人のうち、バスが 1 路線だけの場所に住む人の割合で塗る）。引くほど大きい四角にする（`SQUARE_LEVELS`）。
 *   指すとまちの名前が出て、押すとそのまちが開く。寄ると、まちの名前も置く
 * - **まち**：250m のマス（歩いて行ける公共交通の 5 つの分け方の色）・1 路線だけの地区の名前・いま列車の来る駅
 *
 * 背景の地図には地名が無いので、名前はここで置く。四角は海岸線と県の境の下、マスは道路と線路の下に敷く（どこの話かが読める）。
 * ふだんの駅の印（まとめた数の丸・乗降客数の丸）は、バスの地図のあいだは隠す。
 *
 * はじめてバスの地図を出すときにだけ、源とレイヤを足す——バスを開いていない地図は、前と同じもの。
 */

import type maplibregl from 'maplibre-gl'
import type { FeatureCollection } from 'geojson'
import { ACCENT_COLOR } from '@/shared/constants'
import { SQUARE_LEVELS, type SquareLevel } from '@/shared/transit-map'

const EMPTY: FeatureCollection = { type: 'FeatureCollection', features: [] }
const FONT = ['NotoSansJP-Regular']
const TEXT_COLOR = '#1e293b'
const HALO_COLOR = '#ffffff'

/** 背景の地図の中で、四角・マスを差し込む所（この線の下に敷く）。背景を替えて無ければ、いちばん上に足す。 */
const COASTLINE_LAYER = 'coastline'
const ROAD_LAYER = 'road'
/** 駅ごとのレイヤ群の先頭（`MapView.addLayers`）。名前はこの下に敷く＝選んだ駅と半径の円が上に出る。 */
const APP_FIRST_LAYER = 'radius-fill'
/** バスの地図のあいだ隠す、ふだんの駅の印。 */
const STATION_LAYERS = ['clusters', 'cluster-count', 'stations-circle', 'stations-label']

export const TRANSIT_SOURCE = {
  places: 'transit-places',
  cells: 'transit-cells',
  districts: 'transit-districts',
  stations: 'transit-stations',
  focus: 'transit-focus',
} as const

export const squareLayerId = ({ cellsPerSide }: SquareLevel): string =>
  `transit-squares-${cellsPerSide}`
export const SQUARE_LAYER_IDS: readonly string[] = SQUARE_LEVELS.map(squareLayerId)
export const PLACE_LAYER_ID = 'transit-places'
export const CELL_LAYER_ID = 'transit-cells'
export const STATION_LAYER_ID = 'transit-stations'

const NATION_LAYERS = [...SQUARE_LAYER_IDS, PLACE_LAYER_ID]
const MUNICIPALITY_LAYERS = [
  CELL_LAYER_ID,
  'transit-cells-grow',
  STATION_LAYER_ID,
  'transit-stations-label',
  'transit-districts',
  'transit-focus',
]

type Paint = maplibregl.ExpressionSpecification

/** 塗る色は、形を作るときに属性に入れてある（`transitFeatures.ts`）。 */
const OWN_COLOR: Paint = ['get', 'color']

/** 差し込む所（そのレイヤがまだ無ければ、いちばん上）。 */
function below(map: maplibregl.Map, layerId: string): string | undefined {
  return map.getLayer(layerId) === undefined ? undefined : layerId
}

function addSquares(map: maplibregl.Map): void {
  for (const level of SQUARE_LEVELS) {
    const id = squareLayerId(level)
    // 四角は小さい（1〜3px）ので、低いズームで形を間引かせない。
    map.addSource(id, { type: 'geojson', data: EMPTY, tolerance: 0 })
    map.addLayer(
      {
        id,
        type: 'fill',
        source: id,
        minzoom: level.minZoom,
        paint: {
          'fill-color': OWN_COLOR,
          'fill-antialias': false,
          'fill-opacity': ['interpolate', ['linear'], ['zoom'], 7, 0.95, 10, 0.7, 13, 0.4],
        },
      },
      below(map, COASTLINE_LAYER),
    )
  }
}

/** 地区の名前は、マスを隠さないように横か上下に置く（置ける所を MapLibre が選ぶ）。 */
const BESIDE: maplibregl.SymbolLayerSpecification['layout'] = {
  'text-variable-anchor': ['left', 'right', 'bottom', 'top'],
  'text-radial-offset': 0.7,
  'text-justify': 'auto',
}

/** 名前のレイヤ（白い縁つき・重なるものは `order` の小さいほうから置く）。 */
function nameLayer(
  id: string,
  source: string,
  minzoom: number,
  size: Paint | number,
  placement: maplibregl.SymbolLayerSpecification['layout'] = {},
): maplibregl.AddLayerObject {
  return {
    id,
    type: 'symbol',
    source,
    minzoom,
    layout: {
      'text-field': ['get', 'name'],
      'text-font': FONT,
      'text-size': size,
      'text-padding': 3,
      'symbol-sort-key': ['get', 'order'],
      ...placement,
    },
    paint: { 'text-color': TEXT_COLOR, 'text-halo-color': HALO_COLOR, 'text-halo-width': 1.8 },
  }
}

function addCells(map: maplibregl.Map): void {
  map.addSource(TRANSIT_SOURCE.cells, { type: 'geojson', data: EMPTY, tolerance: 0 })
  const under = below(map, ROAD_LAYER)
  map.addLayer(
    {
      id: CELL_LAYER_ID,
      type: 'fill',
      source: TRANSIT_SOURCE.cells,
      paint: { 'fill-color': OWN_COLOR, 'fill-antialias': false, 'fill-opacity': 0.82 },
    },
    under,
  )
  // 引いた地図では 250m のマスが 1〜2px になる。同じ色の縁を足して、離れた集落のマスも見えるようにする。
  map.addLayer(
    {
      id: 'transit-cells-grow',
      type: 'line',
      source: TRANSIT_SOURCE.cells,
      maxzoom: 11.5,
      paint: {
        'line-color': OWN_COLOR,
        'line-opacity': 0.82,
        'line-width': ['interpolate', ['linear'], ['zoom'], 8, 2.6, 10, 1.4, 11.5, 0],
      },
    },
    under,
  )
}

function addStations(map: maplibregl.Map, under: string | undefined): void {
  map.addSource(TRANSIT_SOURCE.stations, { type: 'geojson', data: EMPTY })
  map.addLayer(
    {
      id: STATION_LAYER_ID,
      type: 'circle',
      source: TRANSIT_SOURCE.stations,
      paint: {
        'circle-color': '#ffffff',
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, 1.8, 11, 3.6, 14, 5.5],
        'circle-stroke-color': TEXT_COLOR,
        'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 8, 1, 12, 2],
      },
    },
    under,
  )
  map.addLayer(
    {
      id: 'transit-stations-label',
      type: 'symbol',
      source: TRANSIT_SOURCE.stations,
      minzoom: 10,
      layout: {
        'text-field': ['get', 'labelJa'],
        'text-font': FONT,
        'text-size': 11,
        'text-offset': [0, 0.8],
        'text-anchor': 'top',
        'text-optional': true,
      },
      paint: { 'text-color': '#475569', 'text-halo-color': HALO_COLOR, 'text-halo-width': 1.6 },
    },
    under,
  )
}

function addNames(map: maplibregl.Map, under: string | undefined): void {
  map.addSource(TRANSIT_SOURCE.places, { type: 'geojson', data: EMPTY })
  map.addSource(TRANSIT_SOURCE.districts, { type: 'geojson', data: EMPTY })
  const placeSize: Paint = ['interpolate', ['linear'], ['zoom'], 7, 11, 11, 15]
  map.addLayer(nameLayer(PLACE_LAYER_ID, TRANSIT_SOURCE.places, 6.8, placeSize), under)
  map.addLayer(nameLayer('transit-districts', TRANSIT_SOURCE.districts, 8.5, 12, BESIDE), under)
}

/** 一覧で選んだ地区の印（輪）。 */
function addFocus(map: maplibregl.Map, under: string | undefined): void {
  map.addSource(TRANSIT_SOURCE.focus, { type: 'geojson', data: EMPTY })
  map.addLayer(
    {
      id: 'transit-focus',
      type: 'circle',
      source: TRANSIT_SOURCE.focus,
      paint: {
        'circle-radius': 18,
        'circle-opacity': 0,
        'circle-stroke-color': ACCENT_COLOR,
        'circle-stroke-width': 3,
      },
    },
    under,
  )
}

/** 源とレイヤを足す（もうあれば何もしない）。足したら true。 */
export function addTransitLayers(map: maplibregl.Map): boolean {
  if (map.getSource(TRANSIT_SOURCE.cells) !== undefined) return false
  addSquares(map)
  addCells(map)
  const under = below(map, APP_FIRST_LAYER)
  addStations(map, under)
  addNames(map, under)
  addFocus(map, under)
  return true
}

/** 源の中身を入れ替える（`null` は空にする）。 */
export function setTransitData(
  map: maplibregl.Map,
  source: string,
  data: FeatureCollection | null,
): void {
  map.getSource<maplibregl.GeoJSONSource>(source)?.setData(data ?? EMPTY)
}

function setVisible(map: maplibregl.Map, layerIds: readonly string[], visible: boolean): void {
  for (const id of layerIds) {
    if (map.getLayer(id) === undefined) continue
    map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none')
  }
}

/** 出すもの：まだ何も（待っている）・全国・まち・どれでもない（ふだんの地図）。 */
export type TransitScope = 'waiting' | 'nation' | 'municipality' | null

/** 出すレイヤを切り替える。 */
export function showTransitScope(map: maplibregl.Map, scope: TransitScope): void {
  setVisible(map, NATION_LAYERS, scope === 'nation')
  setVisible(map, MUNICIPALITY_LAYERS, scope === 'municipality')
  setVisible(map, STATION_LAYERS, scope === null)
}

'use client'

/**
 * よく行く場所（起点の駅）の**同心円**と**起点の印**の層（2026-12-12・不動産 PR-4・`docs/261210_user_feedback_real_estate.md` §5.4）。
 *
 * 円の数と半径は共通 API（`/api/stations/classes` の `rings`）が決め、ここは描くだけ。
 *
 * - 同心円：細い破線（中立の灰色・1.5px）。円の上（北）に「10km」。円周は楕円体の上の「起点から同じ距離」の線（`shared/geodesic.ts`）
 *   ——DB が円の中と数える駅は、線の内側に描かれる。線は駅の点より下（点を隠さない）、言い方は点の上（読める）
 * - 起点：**中を抜いた菱形の枠**（黒・白い縁）と駅の名前。選んだ駅（アクセントの円）・AI が指した地点（アクセントの円）・選んだ地点
 *   （ピン）・現在地（青の点）のどれとも形と色で分ける。枠は色分けの点の**上**に描き、中は抜く——起点の駅も色分けの点（値と段）を
 *   持つので、塗った菱形を上に描くと起点の駅の色が隠れ（竹橋から 500m の人口の色分けは、値のある駅が竹橋だけで、強調の点がすべて
 *   隠れた）、下に描くと都心ではまわりの駅の点に埋もれる（2026-12-12 に両方を写真で確かめた）。名前も点の上
 */

import type maplibregl from 'maplibre-gl'
import type { Feature, FeatureCollection, LineString, Point } from 'geojson'
import { type StationRings } from '@/shared/area-summary'
import { destinationPoint, geodesicCircle } from '@/shared/geodesic'

export const RINGS_SOURCE_ID = 'coloring-rings'
export const RING_LABELS_SOURCE_ID = 'coloring-ring-labels'
export const ORIGIN_SOURCE_ID = 'coloring-origin'
export const RINGS_LINE_LAYER_ID = 'coloring-rings-line'
export const RING_LABELS_LAYER_ID = 'coloring-rings-label'
export const ORIGIN_MARK_LAYER_ID = 'coloring-origin-mark'
export const ORIGIN_LABEL_LAYER_ID = 'coloring-origin-label'
const ORIGIN_IMAGE_ID = 'coloring-origin-diamond'

/** 同心円の線と言い方の色（slate-500・中立の灰色。段の色〈緑〜青〉・参考値の灰〈#9ca3af〉の点と取り違えない線）。 */
export const RING_COLOR = '#64748b'
/** 言い方の字の色（slate-600・淡色の地図の上で読める濃さ）。 */
export const RING_LABEL_COLOR = '#475569'
/** 起点の菱形の枠の色（slate-900）と、枠の両側の縁（白）。 */
export const ORIGIN_FILL = '#0f172a'
export const ORIGIN_OUTLINE = '#ffffff'

const EMPTY: FeatureCollection = { type: 'FeatureCollection', features: [] }
/** 円の言い方を置く方位（北＝円のいちばん上）。 */
const LABEL_BEARING_DEG = 0

/** 同心円の線（円ごとに 1 本）。 */
function ringLines(rings: readonly StationRings[]): Feature<LineString>[] {
  return rings.flatMap((ring) =>
    ring.radiiM.map((radiusM): Feature<LineString> => ({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: geodesicCircle(ring.origin, radiusM) },
      properties: { radiusM },
    })),
  )
}

/** 円の言い方（「10km」を円の上に）。 */
function ringLabels(rings: readonly StationRings[]): Feature<Point>[] {
  return rings.flatMap((ring) =>
    ring.radiiM.map((radiusM, index): Feature<Point> => {
      const at = destinationPoint(ring.origin, LABEL_BEARING_DEG, radiusM)
      return {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [at.lon, at.lat] },
        properties: { labelJa: ring.labelsJa[index] ?? '' },
      }
    }),
  )
}

/** 起点の印（起点ごとに 1 つ・同じ起点は 1 回）。 */
function originPoints(rings: readonly StationRings[]): Feature<Point>[] {
  const unique = new Map(rings.map((ring) => [ring.origin.grp, ring.origin]))
  return [...unique.values()].map((origin) => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [origin.lon, origin.lat] },
    properties: { grp: origin.grp, labelJa: origin.labelJa },
  }))
}

/** 同心円と起点 → 描く GeoJSON（線・言い方・起点）。 */
export function ringFeatures(rings: readonly StationRings[]): {
  readonly lines: FeatureCollection<LineString>
  readonly labels: FeatureCollection<Point>
  readonly origins: FeatureCollection<Point>
} {
  return {
    lines: { type: 'FeatureCollection', features: ringLines(rings) },
    labels: { type: 'FeatureCollection', features: ringLabels(rings) },
    origins: { type: 'FeatureCollection', features: originPoints(rings) },
  }
}

/** 経度・緯度の範囲 [西, 南, 東, 北]。 */
export type RingBox = readonly [number, number, number, number]

/** いちばん外の円が入る範囲（色分けを寄せる範囲・円が無ければ null）。 */
export function ringsBounds(rings: readonly StationRings[]): RingBox | null {
  const points = rings.flatMap((ring) => {
    const outer = ring.radiiM.at(-1)
    return outer === undefined ? [] : geodesicCircle(ring.origin, outer)
  })
  if (points.length === 0) return null
  const lons = points.map(([lon]) => lon)
  const lats = points.map(([, lat]) => lat)
  return [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)]
}

// --- 起点の菱形（画像） -----------------------------------------------------------------------

/**
 * 菱形の枠の大きさ（CSS の px・中心からの「縦＋横」の距離＝菱形の等高線）。中の穴は色分けの点（半径 4.5px・低いズーム）が
 * まるごと入る大きさ、枠は 2.5px、枠の両側に白い縁。
 */
const DIAMOND_HOLE_PX = 8.5
const DIAMOND_BAND_IN_PX = 9.5
const DIAMOND_BAND_OUT_PX = 12
const DIAMOND_HALO_OUT_PX = 13.5
/** 高解像度の画面でも角がつぶれないよう、2 倍の画素で描く。 */
const IMAGE_PIXEL_RATIO = 2

/** 16 進の色 → [R, G, B]。 */
function rgbOf(hex: string): readonly [number, number, number] {
  const value = Number.parseInt(hex.slice(1), 16)
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255]
}

/** 等高線の幅 [from, to] に、その画素がどれだけかかるか（境目は画素の重なりで半分・0〜1）。 */
function bandCoverage(distance: number, from: number, to: number): number {
  const clamp = (value: number): number => Math.min(1, Math.max(0, value))
  return clamp(distance - from + 0.5) * clamp(to - distance + 0.5)
}

/** 1 画素の色（枠は黒・枠の両側は白・中の穴と外は透明）。`distance` は中心からの「縦＋横」の距離（画像の画素）。 */
function diamondPixel(distance: number): readonly number[] {
  const at = (px: number): number => px * IMAGE_PIXEL_RATIO
  const shape = bandCoverage(distance, at(DIAMOND_HOLE_PX), at(DIAMOND_HALO_OUT_PX))
  const band = bandCoverage(distance, at(DIAMOND_BAND_IN_PX), at(DIAMOND_BAND_OUT_PX))
  const [fr, fg, fb] = rgbOf(ORIGIN_FILL)
  const [or, og, ob] = rgbOf(ORIGIN_OUTLINE)
  const mix = (a: number, b: number): number => Math.round(a * band + b * (1 - band))
  return [mix(fr, or), mix(fg, og), mix(fb, ob), Math.round(shape * 255)]
}

/** 起点の菱形の枠の画像（RGBA・MapLibre の `addImage` にそのまま渡せる形・DOM を使わない）。 */
export function originDiamondImage(): {
  readonly width: number
  readonly height: number
  readonly data: Uint8Array
} {
  const size = Math.ceil(DIAMOND_HALO_OUT_PX * IMAGE_PIXEL_RATIO) * 2 + 2
  const center = size / 2
  const pixels = Array.from({ length: size * size }, (_, index) => {
    const x = (index % size) + 0.5
    const y = Math.floor(index / size) + 0.5
    return diamondPixel(Math.abs(x - center) + Math.abs(y - center))
  })
  return { width: size, height: size, data: Uint8Array.from(pixels.flat()) }
}

// --- 層 -------------------------------------------------------------------------------------

/** 同心円の線（駅の点より下）。`MapView.addLayers` で駅の層より前に呼ぶ。 */
export function addRingLineLayer(map: maplibregl.Map): void {
  map.addSource(RINGS_SOURCE_ID, { type: 'geojson', data: EMPTY })
  map.addLayer({
    id: RINGS_LINE_LAYER_ID,
    type: 'line',
    source: RINGS_SOURCE_ID,
    paint: {
      'line-color': RING_COLOR,
      'line-width': 1.5,
      'line-dasharray': [3, 2],
    },
  })
}

/** 円の言い方（駅の点より上・いつも出す）。色分けの層のあとに呼ぶ。 */
export function addRingLabelLayer(map: maplibregl.Map): void {
  map.addSource(RING_LABELS_SOURCE_ID, { type: 'geojson', data: EMPTY })
  map.addLayer({
    id: RING_LABELS_LAYER_ID,
    type: 'symbol',
    source: RING_LABELS_SOURCE_ID,
    layout: {
      'text-field': ['get', 'labelJa'],
      'text-font': ['NotoSansJP-Regular'],
      'text-size': 11,
      'text-allow-overlap': true,
      'text-ignore-placement': true,
    },
    paint: { 'text-color': RING_LABEL_COLOR, 'text-halo-color': '#ffffff', 'text-halo-width': 1.5 },
  })
}

/** 起点の菱形の枠（色分けの点の上・中は抜く＝起点の駅の点が中に見える）。色分けの層のあとに呼ぶ。 */
export function addOriginMarkLayer(map: maplibregl.Map): void {
  map.addImage(ORIGIN_IMAGE_ID, originDiamondImage(), { pixelRatio: IMAGE_PIXEL_RATIO })
  map.addSource(ORIGIN_SOURCE_ID, { type: 'geojson', data: EMPTY })
  map.addLayer({
    id: ORIGIN_MARK_LAYER_ID,
    type: 'symbol',
    source: ORIGIN_SOURCE_ID,
    layout: {
      'icon-image': ORIGIN_IMAGE_ID,
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
    },
  })
}

/** 起点の駅の名前（選んだ駅の印より上＝いつも読める）。選んだ駅の層のあとに呼ぶ（菱形の層のあと）。 */
export function addOriginLabelLayer(map: maplibregl.Map): void {
  map.addLayer({
    id: ORIGIN_LABEL_LAYER_ID,
    type: 'symbol',
    source: ORIGIN_SOURCE_ID,
    layout: {
      'text-field': ['get', 'labelJa'],
      'text-font': ['NotoSansJP-Regular'],
      'text-size': 12,
      // 駅の名前（z≥12・点の下）と重ねないよう、菱形の上に置く。
      'text-anchor': 'bottom',
      'text-offset': [0, -1.1],
      'text-allow-overlap': true,
    },
    paint: { 'text-color': ORIGIN_FILL, 'text-halo-color': '#ffffff', 'text-halo-width': 2 },
  })
}

/** 同心円と起点を地図に反映する（空＝消す）。 */
export function syncRings(map: maplibregl.Map, rings: readonly StationRings[]): void {
  const { lines, labels, origins } = ringFeatures(rings)
  map.getSource<maplibregl.GeoJSONSource>(RINGS_SOURCE_ID)?.setData(lines)
  map.getSource<maplibregl.GeoJSONSource>(RING_LABELS_SOURCE_ID)?.setData(labels)
  map.getSource<maplibregl.GeoJSONSource>(ORIGIN_SOURCE_ID)?.setData(origins)
}

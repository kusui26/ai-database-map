/**
 * 地図のレポート（`render_map`・`/api/map`）の**同心円と起点の印**（純関数・2026-12-12・不動産 PR-5・
 * `docs/261210_user_feedback_real_estate.md` §18.4）。
 *
 * 色分けのエリアが起点の駅から N m のとき、共通 API の `rings`（起点と円の半径）から Leaflet で描く材料を作る。見た目は Web の地図
 * （`components/map/ringsSource.ts`・PR-4）と同じで、値は `domain/style/rings.ts` の 1 か所から引く：
 *
 * - 円は楕円体の上の測地線（`shared/geodesic.ts`・DB が円の中と数える駅は線の内側に描かれる）。円の上（北）に「10km」
 * - 起点は中を抜いた菱形の枠（黒・両側に白い縁）と駅名。枠の SVG は、Web の画像と同じ「縦＋横」の距離の帯を、線の太さに直したもの
 *   （菱形の辺に垂直な太さは、縦＋横の距離の差の 1/√2。角は miter で、帯の角とちょうど重なる）
 * - 寄せる範囲は、いちばん外の円が入る範囲（Web の地図と同じ `ringsBounds`）
 */

import { type StationRings } from '@/shared/area-summary'
import { destinationPoint, geodesicCircle } from '@/shared/geodesic'
import {
  ORIGIN_DIAMOND_PX,
  ORIGIN_FILL,
  ORIGIN_OUTLINE,
  RING_LABEL_BEARING_DEG,
  ringsBounds,
} from '@/domain/style/rings'

/** [緯度, 経度]（Leaflet の順）。 */
export type LatLng = readonly [number, number]

/** 同心円 1 本（円周の点の列と、円の上の言い方の位置）。 */
export type ReportRing = {
  readonly latLngs: readonly LatLng[]
  readonly labelJa: string
  readonly labelAt: LatLng
}

/** 起点の印（同じ起点は 1 回）。 */
export type ReportOrigin = { readonly lat: number; readonly lon: number; readonly labelJa: string }

/** 地図に描く同心円一式。 */
export type ReportRings = {
  readonly rings: readonly ReportRing[]
  readonly origins: readonly ReportOrigin[]
  /** いちばん外の円が入る範囲 [[南, 西], [北, 東]]（円が無ければ null）。 */
  readonly bounds: readonly [LatLng, LatLng] | null
}

/** 埋め込む座標の桁（小数 6 桁＝約 10cm。JSON を小さくする）。 */
const COORD_DIGITS = 6

function roundCoord(value: number): number {
  return Number(value.toFixed(COORD_DIGITS))
}

/** 起点の同心円 → 円ごとの線と言い方。 */
function ringLinesOf(ring: StationRings): ReportRing[] {
  return ring.radiiM.map((radiusM, index) => {
    const at = destinationPoint(ring.origin, RING_LABEL_BEARING_DEG, radiusM)
    const latLngs = geodesicCircle(ring.origin, radiusM).map(([lon, lat]): LatLng => [
      roundCoord(lat),
      roundCoord(lon),
    ])
    return {
      latLngs,
      labelJa: ring.labelsJa[index] ?? '',
      labelAt: [roundCoord(at.lat), roundCoord(at.lon)],
    }
  })
}

/** 起点の印（同じ起点の駅は 1 回）。 */
function originsOf(rings: readonly StationRings[]): ReportOrigin[] {
  const unique = new Map(rings.map((ring) => [ring.origin.grp, ring.origin]))
  return [...unique.values()].map((origin) => ({
    lat: origin.lat,
    lon: origin.lon,
    labelJa: origin.labelJa,
  }))
}

/** 共通 API の同心円 → 地図に描く同心円一式（同心円が無ければ空）。 */
export function reportRingsOf(rings: readonly StationRings[]): ReportRings {
  const box = ringsBounds(rings)
  return {
    rings: rings.flatMap(ringLinesOf),
    origins: originsOf(rings),
    bounds:
      box === null
        ? null
        : [
            [box[1], box[0]],
            [box[3], box[2]],
          ],
  }
}

// --- 起点の菱形の枠（SVG） ------------------------------------------------------------------------

/** 菱形の 1 本の線（SVG の path・色・太さ）。 */
export type DiamondStroke = { readonly d: string; readonly color: string; readonly width: number }

/** 菱形の枠の SVG（一辺 `size` px の正方形・白い縁の線を先に、黒い枠の線をその上に）。 */
export type DiamondSvg = { readonly size: number; readonly strokes: readonly DiamondStroke[] }

/** SVG の数の桁（小数 3 桁）。 */
const SVG_DIGITS = 3

function svgNumber(value: number): number {
  return Number(value.toFixed(SVG_DIGITS))
}

/** 中心から「縦＋横」の距離 r の菱形の path。 */
function diamondPath(center: number, r: number): string {
  const [c, lo, hi] = [center, center - r, center + r].map(svgNumber)
  return `M${c} ${lo}L${hi} ${c}L${c} ${hi}L${lo} ${c}Z`
}

/** 「縦＋横」の距離の帯 [from, to] → その帯をちょうど塗る線（帯の真ん中の菱形・辺に垂直な太さ）。 */
function bandStroke(center: number, from: number, to: number, color: string): DiamondStroke {
  return {
    d: diamondPath(center, (from + to) / 2),
    color,
    width: svgNumber((to - from) / Math.SQRT2),
  }
}

/** 起点の菱形の枠（Web の地図の画像 `originDiamondImage` と同じ帯：白い縁 → 黒い枠）。 */
export function originDiamondSvg(): DiamondSvg {
  const { hole, bandIn, bandOut, haloOut } = ORIGIN_DIAMOND_PX
  const size = Math.ceil(haloOut) * 2
  const center = size / 2
  return {
    size,
    strokes: [
      bandStroke(center, hole, haloOut, ORIGIN_OUTLINE),
      bandStroke(center, bandIn, bandOut, ORIGIN_FILL),
    ],
  }
}

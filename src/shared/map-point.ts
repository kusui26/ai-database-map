/**
 * 地図で選んだ地点（純関数・2026-12・`docs/261128_fix_PLAN_app_description.md` §7.2 ②-2・PR-4）。
 *
 * 地図を右クリック（PC）・長押し（携帯）した場所。駅ではない 1 点で、URL に `?pt=経度,緯度` として載せる——駅（`?grp`）と同じく、
 * 共有リンク・再読み込み・「戻る」で戻せる。現在地（`geoStore`）は URL に載せない（測った他人の居場所になる）が、こちらは利用者が
 * 自分で選んだ場所なので載せる。チャットの送信にも同送し（`selectedPoint`）、AI が「ここ」「この場所」をこの地点に解く（`/api/chat`）。
 *
 * 地点と駅は同時に選ばない（どちらかを選ぶと、もう片方は外れる・`components/map/useMapUrlState.ts`）。
 *
 * 初期バンドル（地図）から読まれるので zod は持ち込まない（検証は `isValidLonLat` で足りる）。
 */

import { distanceM, type LonLat } from './geo'
import { isValidLonLat } from './viewport'

/** 選んだ地点（経度・緯度）。 */
export type MapPoint = LonLat

/** 送る形（`[経度, 緯度]`）。 */
export type MapPointTuple = readonly [number, number]

/**
 * URL・送信の桁（小数 5 桁 ≒ 1.1m）。指で押した位置の誤差（数 m）より細かく、地図の最大の寄り（ズーム 18）でも
 * 印がずれて見えない。災害の照会は、この値をさらに 4 桁（約 11m）に丸めて引く（`hazard/useHazardPoint.ts`）。
 */
export const MAP_POINT_DECIMALS = 5

/** 地点の呼び名（カードの見出し・災害の照会の `placeJa`・AI に渡す呼び名で同じ）。 */
export const MAP_POINT_LABEL_JA = '選んだ地点'

/** URL の値の区切り。 */
const SEPARATOR = ','

/** 桁で丸める（浮動小数の端数を残さない）。 */
function round(value: number): number {
  return Number(value.toFixed(MAP_POINT_DECIMALS))
}

/** 小数 5 桁に丸める。 */
export function roundMapPoint(point: MapPoint): MapPoint {
  return { lon: round(point.lon), lat: round(point.lat) }
}

/** URL の形（`139.65123,35.55361`）。丸めてから書く。 */
export function formatMapPoint(point: MapPoint): string {
  const { lon, lat } = roundMapPoint(point)
  return [lon, lat].join(SEPARATOR)
}

/** 数として読める 1 つの値か（空・空白・`Infinity`・`1e3` のような書き方は受けない）。 */
const DECIMAL = /^-?\d+(?:\.\d+)?$/

/** 2 値 → 地点（経度・緯度として使えなければ null）。丸めて返す。 */
export function mapPointFromTuple(values: readonly number[]): MapPoint | null {
  const [lon, lat] = values
  if (values.length !== 2 || lon === undefined || lat === undefined) return null
  return isValidLonLat(lon, lat) ? roundMapPoint({ lon, lat }) : null
}

/** URL の値 → 地点。形が違う・範囲の外なら null（壊れたリンクは、地点を選んでいないのと同じに扱う）。 */
export function parseMapPoint(text: string): MapPoint | null {
  const parts = text.split(SEPARATOR)
  if (!parts.every((part) => DECIMAL.test(part))) return null
  return mapPointFromTuple(parts.map(Number))
}

/** 送る形（`[経度, 緯度]`・丸めたもの）。 */
export function mapPointToTuple(point: MapPoint): MapPointTuple {
  const { lon, lat } = roundMapPoint(point)
  return [lon, lat]
}

/** 同じ地点と見なす距離（m）。印を 2 つ重ねて描かないために使う（AI が同じ地点を指したとき）。 */
export const SAME_POINT_M = 15

/** 2 つの地点が同じ場所か（`SAME_POINT_M` 以内）。どちらかが無ければ false。 */
export function samePlace(a: MapPoint | null, b: MapPoint | null): boolean {
  if (a === null || b === null) return false
  return distanceM(a.lon, a.lat, b.lon, b.lat) <= SAME_POINT_M
}

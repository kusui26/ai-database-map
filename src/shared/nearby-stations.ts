/**
 * 地点の近くの駅（純関数・2026-12・`docs/261128_fix_PLAN_app_description.md` §7.2 ②-2・PR-4）。
 *
 * 地図で選んだ地点のカード（`components/point/PointCard.tsx`）と、その地点を AI に渡す文脈（`/api/chat` の
 * `pointContextPrompt`）が、**同じ駅を同じ順・同じ距離の言い方で**挙げるための 1 か所。
 *
 * 距離は**直線距離**（駅の代表点まで・道のりではない）。近い順は、DB が返した距離（geography で測ったメートル）で並べ直す——
 * DB の最寄りの取り方（`nearest_stations`）は経度・緯度の平面の近さで候補を取るので、近い 2 駅の順が入れ替わることがある。
 */

import { distanceLabel } from './constants'

/** カードと AI に挙げる駅の数。 */
export const NEARBY_STATION_COUNT = 3

/** 近くの駅の候補（`GET /api/stations?near=` の 1 件と同じ形の一部）。 */
export type NearbyCandidate = {
  readonly grp: string
  readonly stationName: string
  readonly prefecture: string
  /** 地点からの直線距離（m）。無ければ並びの最後。 */
  readonly distM?: number
}

/** 挙げる 1 駅（距離の言い方つき）。 */
export type NearbyStation = {
  readonly grp: string
  readonly stationName: string
  readonly prefecture: string
  readonly distM: number
  /** 「450m」「1.8km」（`distanceLabel`・避難先・近傍の順位と同じ言い方）。 */
  readonly distanceJa: string
}

/** 近い順（距離の無いものは最後・同じ距離は元の順）。元の配列は変えない。 */
export function nearestFirst<T extends { readonly distM?: number }>(stations: readonly T[]): T[] {
  const distance = (station: T): number => station.distM ?? Number.POSITIVE_INFINITY
  return [...stations].sort((a, b) => distance(a) - distance(b))
}

/** 近い順に `count` 駅（距離の分からない駅は挙げない）。 */
export function nearbyStationsOf(
  candidates: readonly NearbyCandidate[],
  count: number = NEARBY_STATION_COUNT,
): NearbyStation[] {
  return nearestFirst(candidates)
    .flatMap(({ grp, stationName, prefecture, distM }) =>
      distM === undefined
        ? []
        : [{ grp, stationName, prefecture, distM, distanceJa: distanceLabel(distM) }],
    )
    .slice(0, count)
}

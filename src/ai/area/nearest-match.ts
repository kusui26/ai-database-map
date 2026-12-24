/**
 * 起点からの距離で絞って 0 件になったときの説明（2026-12-25・`docs/261001_fix_user_feedback_ui.md` §6.9.1）。
 *
 * 「20km 以内に 0 件」だけでは、どこまで広げればよいかが分からない。ほかの条件はそのまま、距離だけを上限（100km）まで広げて
 * 引き直し、起点にいちばん近い駅と、そこまでの直線距離を言う。
 *
 * - **0 件になったのと同じ条件で引く**。順位と散布は、値の有無・⚠ の除外（順位は値の範囲も）を効かせる——一覧で引くと、
 *   「4,000 万円以下」に 4,446 万円の駅や、値の無い駅を挙げてしまう
 * - 距離は一覧の distance と同じ SQL の値で、**切り上げて**言う——四捨五入だと「20km 以内に駅は無く、いちばん近い駅は約 20km」に
 *   なり、その距離で呼び直しても届かない。頼まれた距離は切り捨てる（1,360m と頼まれて「約 1.4km です（1.4km 以内にはありません）」と
 *   言わない）
 * - 補助の照会なので、失敗しても 0 件の返答は止めない
 */

import {
  LIST_RESPONSE_MAX_ROWS,
  type ListStationsFilter,
  listStations,
  type NearPoint,
  type StationFilter,
} from '@/db/queries'
import { type NearArea } from '@/domain/area'
import { loadRanking, type RankingPage } from '@/domain/ranking/load'
import { type StationListItem } from '@/shared/api'
import { distanceLabel, NEAR_MAX_RADIUS_M, nearLabel } from '@/shared/constants'

/** 条件に合う駅のうち、起点にいちばん近い駅。 */
type NearestMatch = { readonly placeJa: string; readonly distM: number }

/** 距離を丸める刻み（`distanceLabel` の桁に合わせる）：1km 未満は 10m、それより遠ければ 0.1km。 */
const SHORT_STEP_M = 10
const LONG_STEP_M = 100
const LONG_FROM_M = 1000

function stepOf(meters: number): number {
  return meters < LONG_FROM_M ? SHORT_STEP_M : LONG_STEP_M
}

function roundedUp(meters: number): number {
  return Math.ceil(meters / stepOf(meters)) * stepOf(meters)
}

function roundedDown(meters: number): number {
  return Math.floor(meters / stepOf(meters)) * stepOf(meters)
}

/**
 * 説明の文（`whatJa`＝どういう駅を探したか）。答えにそのまま写しても通じるよう、1 文で言い切る——「20km 以内にありません。いちばん
 * 近いのは…」と 2 文に分けると、「20km 以内の範囲では、約 20.6km で最も近い」と混ぜて答えた（2026-12-25・本物の Gemini）。
 */
function explanationJa(near: NearArea, whatJa: string, nearest: NearestMatch | null): string {
  if (nearest === null) {
    return `${nearLabel(near.label, NEAR_MAX_RADIUS_M)}（上限）まで広げても、${whatJa}はありません。`
  }
  return (
    `${whatJa}でいちばん近いのは ${nearest.placeJa}で、${near.label}から直線距離で約 ${distanceLabel(roundedUp(nearest.distM))} です` +
    `（${distanceLabel(roundedDown(near.radiusM))} 以内にはありません）。`
  )
}

/** 同じ起点から `radiusM` まで（絞り込みの距離だけを替える）。 */
function reachOf({ lon, lat }: NearArea, radiusM: number): NearPoint {
  return { lon, lat, radiusM }
}

function nearestOf(stations: readonly StationListItem[]): NearestMatch | null {
  const [nearest] = [...stations].sort((a, b) => (a.distM ?? Infinity) - (b.distM ?? Infinity))
  if (nearest === undefined) return null
  const { stationName, prefecture, municipality, distM = 0 } = nearest
  return { placeJa: `${stationName}（${prefecture}${municipality ?? ''}）`, distM }
}

/**
 * 一覧でいちばん近い駅（上限まで広げても無ければ null）。応答は乗降の多い順に 1,000 行で切られるので、切られていたら、
 * その中でいちばん近い駅までの距離で引き直す（もっと近い駅があれば、必ずその中にある）。
 */
async function nearestListed(
  filter: ListStationsFilter,
  near: NearArea,
): Promise<NearestMatch | null> {
  const listWithin = (radiusM: number) =>
    listStations({ ...filter, near: reachOf(near, radiusM), limit: LIST_RESPONSE_MAX_ROWS })
  const stations = await listWithin(NEAR_MAX_RADIUS_M)
  const nearest = nearestOf(stations)
  if (nearest === null || stations.length < LIST_RESPONSE_MAX_ROWS) return nearest
  return nearestOf(await listWithin(nearest.distM)) ?? nearest
}

/** 一覧・データセットの 0 件の説明。 */
export async function nearestListedJa(filter: StationFilter, near: NearArea): Promise<string> {
  try {
    const nearest = await nearestListed(filter, near)
    return explanationJa(near, '距離のほかの条件に合う駅', nearest)
  } catch {
    return ''
  }
}

/**
 * 散布の 0 件の説明。`plottedWithin`＝その絞り込みの散布で点になる駅（両方の指標に値があり、⚠ の除外も済んだ駅）。上限まで広げた
 * 散布の駅だけを一覧で引いて、距離を測る。
 */
export async function nearestPlottedJa(
  filter: StationFilter,
  near: NearArea,
  plottedWithin: (filter: StationFilter) => Promise<readonly string[]>,
): Promise<string> {
  try {
    const grps = await plottedWithin({ ...filter, near: reachOf(near, NEAR_MAX_RADIUS_M) })
    const nearest = grps.length === 0 ? null : await nearestListed({ grps }, near)
    return explanationJa(near, '距離のほかの条件に合い、両方の指標の値がある駅', nearest)
  } catch {
    return ''
  }
}

/** 順位の 0 件の説明：順位を近い順に 1 駅だけ引き直す（値の範囲・⚠ の除外も効き、値のある駅だけが並ぶ）。 */
export async function nearestRankedJa(
  metricKey: string,
  filter: StationFilter,
  page: RankingPage,
  near: NearArea,
): Promise<string> {
  try {
    const widened = { ...filter, near: reachOf(near, NEAR_MAX_RADIUS_M) }
    const nearestFirst = { ...page, limit: 1, sort: 'distance' as const }
    const { rows } = await loadRanking(metricKey, [], widened, nearestFirst)
    const [row] = rows
    const nearest =
      row === undefined
        ? null
        : { placeJa: `${row.name}（${row.prefecture}）`, distM: row.distM ?? 0 }
    return explanationJa(near, '距離のほかの条件に合い、この指標の値がある駅', nearest)
  } catch {
    return ''
  }
}

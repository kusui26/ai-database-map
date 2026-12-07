'use client'

/**
 * 地点の近くの駅を取る（2026-12・`docs/261128_fix_PLAN_app_description.md` §7.2 ②-2）。
 *
 * 共通 API `GET /api/stations?near=経度,緯度`（近い順・直線距離つき）を読み、挙げる駅を `nearbyStationsOf` で決める——
 * AI に地点を渡す文脈（`/api/chat`）も同じ関数で同じ駅を挙げる（`.claude/CLAUDE.md` §2：画面と AI で別の決め方をしない）。
 * 地点が替わったら、前の地点の駅を出し続けない（別の場所の駅を、新しい地点の近くとして見せない）。
 */

import useSWR from 'swr'
import { z } from 'zod'
import { stationSummarySchema } from '@/shared/api'
import { type MapPoint } from '@/shared/map-point'
import { nearbyStationsOf, type NearbyStation } from '@/shared/nearby-stations'
import { fetchJson } from '@/lib/fetch-json'

const FETCH_TIMEOUT_MS = 10_000
const nearbyResponseSchema = z.array(stationSummarySchema)

async function fetchNearby([, lon, lat]: readonly [string, number, number]): Promise<
  NearbyStation[]
> {
  const query = new URLSearchParams({ near: `${lon},${lat}` })
  const stations = await fetchJson(`/api/stations?${query.toString()}`, nearbyResponseSchema, {
    timeoutMs: FETCH_TIMEOUT_MS,
    fallbackJa: '近くの駅を取得できませんでした',
  })
  return nearbyStationsOf(stations)
}

export type NearbyStationsState = {
  readonly stations: readonly NearbyStation[] | undefined
  readonly isLoading: boolean
  readonly error: Error | undefined
}

/** 地点（null＝まだ選んでいない）の近くの駅（近い順・`NEARBY_STATION_COUNT` 駅）。 */
export function useNearbyStations(point: MapPoint | null): NearbyStationsState {
  const key = point === null ? null : (['stations/near', point.lon, point.lat] as const)
  const { data, error, isLoading } = useSWR(key, fetchNearby, { revalidateOnFocus: false })
  return { stations: data, isLoading, error: error instanceof Error ? error : undefined }
}

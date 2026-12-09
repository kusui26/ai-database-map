/**
 * 検索欄の問い合わせ（2026-12-09・`docs/261208_PLAN_point_area.md` §9.2・PR-5）。
 *
 * 駅名・住所（町丁目）を `POST /api/places/search` で探す。**打った言葉は本文で送る**——GET の `?q=` だと、ブラウザの
 * 履歴・サーバの記録（リクエストの行）・途中の経路に残る（住所は購入予定の場所＝個人の情報）。地図の中心を添えて、近い町丁目から
 * 並べてもらう。時間切れは 10 秒（打ち直したら呼び手が取り消す）。
 */

import { placeSearchResponseSchema, type PlaceSearchResponse } from '@/shared/town'

export const PLACE_SEARCH_PATH = '/api/places/search'
const SEARCH_TIMEOUT_MS = 10_000

/** 送る本文（言葉と、あれば地図の中心）。 */
export function placeSearchBody(
  query: string,
  center: { readonly lon: number; readonly lat: number } | null,
): string {
  return JSON.stringify(
    center === null ? { q: query } : { q: query, center: [center.lon, center.lat] },
  )
}

/**
 * 駅名・住所を探す（失敗・時間切れは投げる。打ち直しの取り消しは `signal`）。取り消しと時間切れは 1 つの AbortController に
 * つなぐ（`AbortSignal.any` は Safari 17.4 からで、古い iPhone で検索が止まる）。
 */
export async function fetchPlaces(
  query: string,
  center: { readonly lon: number; readonly lat: number } | null,
  signal: AbortSignal,
): Promise<PlaceSearchResponse> {
  const controller = new AbortController()
  const abort = (): void => controller.abort()
  if (signal.aborted) abort()
  signal.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(abort, SEARCH_TIMEOUT_MS)
  try {
    const response = await fetch(PLACE_SEARCH_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: placeSearchBody(query, center),
      signal: controller.signal,
    })
    if (!response.ok) throw new Error(`検索できませんでした（HTTP ${response.status}）`)
    return placeSearchResponseSchema.parse(await response.json())
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
  }
}

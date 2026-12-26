/**
 * POST /api/places/search — 駅名・住所（町丁目）で探す（2026-12-09・`docs/261208_PLAN_point_area.md` §9.2・②-4・PR-5）。
 *
 * 本文 `{ q, center? }` → `{ stations, towns }`。地図の検索欄（駅名・住所で検索）が、打つたびに呼ぶ。
 * 駅は駅名検索（`ai/routes/station-search.ts`・GET /api/stations?q= と同じ）、町丁目は位置参照情報を自前の DB で引く（`domain/towns`）。
 *
 * **住所は個人の情報**（購入予定の場所）なので：
 * - 言葉は **POST の本文**で受ける——GET の `?q=` はサーバの記録（リクエストの行）に残る
 * - サーバの記録にも残さない（ここでも `handle` でも console に出さない）。外のサービスにも送らない（自前の DB だけ）
 * - キャッシュさせない（no-store）——CDN にも、ブラウザにも、人の住所の答えを残さない
 *
 * `center`（地図の中心 [経度, 緯度]）があれば、近い町丁目から並べる（横浜で「日吉」→ 港北区の日吉が先）。
 *
 * **町丁目を引けなくても、駅は返す**：駅名の検索は前からの機能（main の検索欄は駅だけ）。町丁目の表・関数の失敗で駅まで
 * 探せなくしない（町丁目は空・記録はしない）。駅名の検索の失敗は誤り（502）。ただし、会社名の読み分け（「JR東京」）だけが失敗した
 * ときは、町丁目が見つかっていれば、町丁目だけを返す——会社の一覧が読めないだけで、住所まで探せなくしない。
 */

import { limitPerMinute } from '@/ai/rate-limit'
import { CompanySearchError, findStations } from '@/ai/routes/station-search'
import { type StationSummary } from '@/shared/api'
import { searchTownCandidates } from '@/domain/towns/search'
import { CACHE, BadRequestError, clientIp, handle, json, rateLimited } from '@/lib/http'
import { placeSearchRequestSchema, type PlaceSearchResponse, type Town } from '@/shared/town'
import { isValidLonLat } from '@/shared/viewport'

export const runtime = 'nodejs'

/**
 * 1 分あたりの上限（IP・固定窓）。検索欄は打つたびに呼ぶ（250ms 待ってから）ので、ふつうに打って届かない数にする。
 * 1 回で DB を 2〜10 回ほど引く（駅名 1・会社名つきなら読み方の数だけ・町丁目の読み方を順に）。
 */
const PER_MINUTE = 120
/** 検索欄に出す駅の数の上限（GET /api/stations?q= と同じ）。 */
const STATION_RESULTS_LIMIT = 50

/** 本文（JSON として読めなければ 400・中身は記録に出さない）。 */
async function bodyOf(request: Request): Promise<unknown> {
  try {
    return await request.json()
  } catch {
    throw new BadRequestError('本文は JSON で送ってください（{"q": "日吉本町"}）。')
  }
}

/** 町丁目の候補（引けなければ空——駅の検索を止めない・誤りの中身は記録しない）。 */
async function townsOrEmpty(
  q: string,
  center: { lon: number; lat: number } | null,
): Promise<Town[]> {
  try {
    return await searchTownCandidates(q, center)
  } catch {
    return []
  }
}

/** 駅の候補。会社名の読み分けだけができなかったときは、町丁目が見つかっていれば空にする（住所の検索を止めない）。 */
async function stationsFor(
  q: string,
  towns: Promise<readonly Town[]>,
): Promise<readonly StationSummary[]> {
  try {
    return (await findStations(q)).stations
  } catch (error) {
    if (error instanceof CompanySearchError && (await towns).length > 0) return []
    throw error
  }
}

/** 地図の中心（経度・緯度として使えなければ null＝近さで並べない）。 */
function centerOf(center: readonly [number, number] | undefined) {
  if (center === undefined) return null
  const [lon, lat] = center
  return isValidLonLat(lon, lat) ? { lon, lat } : null
}

export function POST(request: Request): Promise<Response> {
  return handle(async () => {
    const limited = limitPerMinute(`place-search:${clientIp(request)}`, PER_MINUTE)
    if (!limited.ok) return rateLimited(limited.retryAfterMs)
    const { q, center } = placeSearchRequestSchema.parse(await bodyOf(request))
    const towns = townsOrEmpty(q, centerOf(center))
    const stations = await stationsFor(q, towns)
    const response: PlaceSearchResponse = {
      stations: stations.slice(0, STATION_RESULTS_LIMIT),
      towns: await towns,
    }
    return json(response, CACHE.none)
  })
}

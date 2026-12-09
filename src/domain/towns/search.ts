/**
 * 町丁目を探す（非純粋・DB を読む・2026-12-09・`docs/261208_PLAN_point_area.md` §9.2・PR-5）。
 *
 * 検索欄の言葉を読み方に分け（`query.ts`）、順に試して、見つかった最初の読み方の町丁目を返す。市区町村の一覧（住所の頭を
 * 読む索引）はサーバの中で 1 時間持つ（データの更新でしか変わらない・読めなかったときは持たない）。
 *
 * **言葉は記録に残さない**：ここでも呼び手でも console に出さない。DB には関数の引数として渡すだけ（自前の DB・外へは送らない）。
 */

import { searchTowns, townMunicipalities, townsByCodes, type TownRow } from '@/db/queries'
import { ttlCache } from '@/lib/ttl-cache'
import { type Town } from '@/shared/town'
import {
  buildMunicipalityIndex,
  townAttempts,
  type MunicipalityIndex,
  type TownAttempt,
} from './query'

const INDEX_TTL_MS = 60 * 60 * 1000
/** 検索欄に出す町丁目の数の上限。 */
export const TOWN_RESULTS_LIMIT = 10

const indexCache = ttlCache(
  async () => buildMunicipalityIndex(await townMunicipalities()),
  INDEX_TTL_MS,
)

/** 市区町村の索引（キャッシュから）。 */
export function municipalityIndex(): Promise<MunicipalityIndex> {
  return indexCache.get()
}

/** キャッシュを捨てる（テストと、データを入れ替えたあとの読み直し）。 */
export function clearTownCache(): void {
  indexCache.clear()
}

/** DB の行 → 共通の形。 */
export function townOf(row: TownRow): Town {
  return {
    code: row.code,
    nameJa: row.name,
    municipalityJa: row.muniName,
    prefectureJa: row.prefName,
    lon: row.lon,
    lat: row.lat,
  }
}

type Center = { readonly lon: number; readonly lat: number } | null

/** 読み方を順に試し、見つかった最初の読み方の行（どれも無ければ空）。 */
async function firstFound(
  attempts: readonly TownAttempt[],
  center: Center,
  limit: number,
): Promise<TownRow[]> {
  const [attempt, ...rest] = attempts
  if (attempt === undefined) return []
  const rows = await searchTowns({ ...attempt, center, limit })
  return rows.length > 0 ? rows : firstFound(rest, center, limit)
}

/**
 * 検索欄の言葉 → 町丁目（近い順・最大 `limit`）。`center` は地図の中心（無ければ鍵の短い順）。
 * 読み方を順に試し、見つかった最初の読み方で返す（市区町村を外す読み方 → 外さない読み方・丁目とみる鍵 → 数を外した鍵）。
 */
export async function searchTownCandidates(
  query: string,
  center: Center,
  limit: number = TOWN_RESULTS_LIMIT,
): Promise<Town[]> {
  const attempts = townAttempts(query, await municipalityIndex())
  return (await firstFound(attempts, center, limit)).map(townOf)
}

/** コード → 町丁目（無ければ null）。 */
export async function townByCode(code: string): Promise<Town | null> {
  const [row] = await townsByCodes([code])
  return row === undefined ? null : townOf(row)
}

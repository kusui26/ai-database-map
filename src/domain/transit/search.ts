/**
 * バスが 1 路線だけの場所：まちを名前で探す（2026-12-31・「自分のまちで見る」の入力欄）。
 *
 * 名前の比べ方と並べ方は `municipality-match.ts`（画面の検索欄と同じもの）。
 *
 * まちの一覧はサーバの中で 1 時間持つ（データの入れ替えでしか変わらない・読めなかったときは持たない）。
 */

import { transitMunicipalityList, type TransitMunicipalityListRow } from '@/db/transit'
import { ttlCache } from '@/lib/ttl-cache'
import { type TransitMunicipalityHit, type TransitMunicipalitySearch } from '@/shared/transit'
import { municipalitiesMatching } from './municipality-match'
import { peopleOf } from './numbers'

const LIST_TTL_MS = 60 * 60 * 1000
/** 返すまちの数の上限（いちばん区の多い大阪市の 24 区と、県 1 つの見渡しが入る）。 */
export const MUNICIPALITY_HITS_LIMIT = 30

const listCache = ttlCache(transitMunicipalityList, LIST_TTL_MS)

/** キャッシュを捨てる（テストと、データを入れ替えたあとの読み直し）。 */
export function clearMunicipalityCache(): void {
  listCache.clear()
}

function hitOf(row: TransitMunicipalityListRow): TransitMunicipalityHit {
  return {
    code: row.code,
    nameJa: row.name,
    labelJa: row.label,
    population: Math.round(row.people),
    oneLine: peopleOf(row.one, row.people),
  }
}

/** まちの一覧（サーバの中で持つ）。まだデータが入っていなければ空（空の一覧は持たずに、次に読み直す）。 */
export async function municipalityRows(): Promise<readonly TransitMunicipalityListRow[]> {
  const rows = await listCache.get()
  if (rows.length === 0) listCache.clear()
  return rows
}

/** まちを名前で探す（DB の一覧を読む）。まだデータが入っていなければ null。 */
export async function searchTransitMunicipalities(
  query: string,
): Promise<TransitMunicipalitySearch | null> {
  const rows = await municipalityRows()
  if (rows.length === 0) return null
  const found = municipalitiesMatching(query, rows)
  return {
    query,
    total: found.length,
    municipalities: found.slice(0, MUNICIPALITY_HITS_LIMIT).map(hitOf),
  }
}

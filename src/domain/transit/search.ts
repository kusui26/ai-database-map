/**
 * バスが 1 路線だけの場所：まちを名前で探す（2026-12-31・「自分のまちで見る」の入力欄）。
 *
 * 打った言葉を、市区町村の呼び方（都道府県つき・区だけ・「市」などを省いた形）と比べる。当たり方の近い順、同じなら行政区域の
 * コードの順（**人の数の順には並べない**——路線の分け方が会社で違うので、まちの順位にすると誤りになる）。
 *
 * まちの一覧はサーバの中で 1 時間持つ（データの入れ替えでしか変わらない・読めなかったときは持たない）。
 */

import { transitMunicipalityList, type TransitMunicipalityListRow } from '@/db/transit'
import { foldedText } from '@/domain/towns/key'
import { ttlCache } from '@/lib/ttl-cache'
import { wardOf } from '@/shared/municipality'
import { type TransitMunicipalityHit, type TransitMunicipalitySearch } from '@/shared/transit'
import { peopleOf } from './numbers'

const LIST_TTL_MS = 60 * 60 * 1000
/** 返すまちの数の上限（いちばん区の多い大阪市の 24 区と、県 1 つの見渡しが入る）。 */
export const MUNICIPALITY_HITS_LIMIT = 30

const listCache = ttlCache(transitMunicipalityList, LIST_TTL_MS)

/** キャッシュを捨てる（テストと、データを入れ替えたあとの読み直し）。 */
export function clearMunicipalityCache(): void {
  listCache.clear()
}

/** 名前の終わりの「市」「区」「町」「村」と、頭の「〜郡」（「高岡郡檮原町」と打たれることがある）。 */
const KIND_ENDING = /[市区町村]$/
const COUNTY = /^.+?郡(?=.+[町村]$)/

/** 当たり方（小さいほど近い）：名前ぴったり・「市」などを省いてぴったり・頭から・途中。当たらなければ null。 */
function closenessOf(query: string, row: TransitMunicipalityListRow): number | null {
  const names = [row.label, row.name, wardOf(row.name) ?? row.name].map(foldedText)
  const short = names.map((name) => name.replace(KIND_ENDING, ''))
  if (names.includes(query)) return 0
  if (short.includes(query)) return 1
  if (names.some((name) => name.startsWith(query))) return 2
  return names.some((name) => name.includes(query)) ? 3 : null
}

/** 打った言葉 → 比べる形（全角と空白・ゆれる字をそろえ、「〜郡」を外す）。 */
function queryKey(query: string, prefectures: readonly string[]): string {
  const folded = foldedText(query)
  const prefecture = prefectures.find((name) => folded.startsWith(name)) ?? ''
  return `${prefecture}${folded.slice(prefecture.length).replace(COUNTY, '')}`
}

/** 名前で探す（純関数）。近い順・同じならコードの順。 */
export function municipalitiesMatching(
  query: string,
  rows: readonly TransitMunicipalityListRow[],
): TransitMunicipalityListRow[] {
  const prefectures = [...new Set(rows.map((row) => foldedText(row.prefecture)))]
  const key = queryKey(query, prefectures)
  if (key === '') return []
  return rows
    .map((row) => ({ row, closeness: closenessOf(key, row) }))
    .filter((hit): hit is { row: TransitMunicipalityListRow; closeness: number } => {
      return hit.closeness !== null
    })
    .sort((a, b) => a.closeness - b.closeness || a.row.code.localeCompare(b.row.code))
    .map(({ row }) => row)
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

/** まちを名前で探す（DB の一覧を読む）。まだデータが入っていなければ null（空の一覧は持たずに、次に読み直す）。 */
export async function searchTransitMunicipalities(
  query: string,
): Promise<TransitMunicipalitySearch | null> {
  const rows = await listCache.get()
  if (rows.length === 0) {
    listCache.clear()
    return null
  }
  const found = municipalitiesMatching(query, rows)
  return {
    query,
    total: found.length,
    municipalities: found.slice(0, MUNICIPALITY_HITS_LIMIT).map(hitOf),
  }
}

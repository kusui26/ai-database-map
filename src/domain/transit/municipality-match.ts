/**
 * まちを名前で探すときの、比べ方と並べ方（純関数・2026-12-31）。共通 API（`GET /api/transit/municipalities?q=`）と、バスの画面の
 * ヘッダの検索欄（打った言葉を外へ送らずに、手元の一覧と比べる）が使う。
 *
 * 打った言葉を、市区町村の呼び方（都道府県つき・区だけ・「市」などを省いた形）と比べる。当たり方の近い順、同じなら行政区域の
 * コードの順（**人の数の順には並べない**——路線の分け方が会社で違うので、まちの順位にすると誤りになる）。
 */

import { foldedText } from '@/domain/towns/key'
import { wardOf } from '@/shared/municipality'

/** 比べるのに要る、まちの呼び方。 */
export type NamedMunicipality = {
  readonly code: string
  /** 「横浜市港北区」。 */
  readonly name: string
  /** 「神奈川県横浜市港北区」。 */
  readonly label: string
  readonly prefecture: string
}

/** 名前の終わりの「市」「区」「町」「村」と、頭の「〜郡」（「高岡郡檮原町」と打たれることがある）。 */
const KIND_ENDING = /[市区町村]$/
const COUNTY = /^.+?郡(?=.+[町村]$)/

/** 当たり方（小さいほど近い）：名前ぴったり・「市」などを省いてぴったり・頭から・途中。当たらなければ null。 */
function closenessOf(query: string, row: NamedMunicipality): number | null {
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
export function municipalitiesMatching<T extends NamedMunicipality>(
  query: string,
  rows: readonly T[],
): T[] {
  const prefectures = [...new Set(rows.map((row) => foldedText(row.prefecture)))]
  const key = queryKey(query, prefectures)
  if (key === '') return []
  return rows
    .map((row) => ({ row, closeness: closenessOf(key, row) }))
    .filter((hit): hit is { row: T; closeness: number } => {
      return hit.closeness !== null
    })
    .sort((a, b) => a.closeness - b.closeness || a.row.code.localeCompare(b.row.code))
    .map(({ row }) => row)
}

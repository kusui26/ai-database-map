/**
 * 問いの文の住所 → 町丁目（非純粋・DB を読む・2026-12-09・`docs/261208_PLAN_point_area.md` §9.3・D-7・PR-5）。
 *
 * AI の住所の問い（「横浜市港北区日吉本町3丁目の周り1kmの人口は？」）で、町丁目を**自前の DB で**1 つに決める（外のジオコーダは
 * 使わない）。決まれば AI はその代表点を「選んだ地点」として答え、決まらなければ（同じ名前が何か所もある・市区町村が無い・
 * 見つからない）、いまの住所の断り方（駅の値で答え、住所の地点の値ではないと断る・②-1）のまま。
 *
 * 1. 候補の鍵を作る（`address.ts`）→ 完全一致でまとめて引く
 * 2. いちばん長く一致した名前を選ぶ（「本町三丁目」より「日吉本町三丁目」）
 * 3. その名前の前に書かれた市区町村（無ければ都道府県）で絞る。書かれた市区町村と合わなければ「見つからない」
 *    （書き間違いのほかの区の町を、黙ってその町として答えない）
 */

import { townsByKeys, type TownRow } from '@/db/queries'
import { type Town } from '@/shared/town'
import { addressKeysOf } from './address'
import { type MunicipalityIndex } from './query'
import { municipalityIndex, townOf } from './search'

/** DB の 1 回の候補の鍵の上限（`towns_by_keys` の上限と同じ）。 */
const MAX_KEYS = 100
/** 決まらなかったときに返す候補の数。 */
const MAX_CANDIDATES = 5

export type AddressTown =
  | { readonly kind: 'town'; readonly town: Town }
  | { readonly kind: 'ambiguous'; readonly candidates: readonly Town[] }
  | { readonly kind: 'none' }

const NONE: AddressTown = { kind: 'none' }

/** 名前の索引の中で、文字列の**終わり**にある最も長い名前（無ければ null）。 */
function longestSuffixName<T>(text: string, names: ReadonlyMap<string, T>): string | null {
  const found = [...names.keys()].filter((name) => name !== '' && text.endsWith(name))
  return found.reduce<string | null>(
    (best, name) => (best === null || name.length > best.length ? name : best),
    null,
  )
}

/** 名前の前に書かれた市区町村（無ければ都道府県）で絞る。どちらも書かれていなければそのまま。 */
function withinWrittenPlace(
  rows: readonly TownRow[],
  prefix: string,
  index: MunicipalityIndex,
): readonly TownRow[] {
  const municipality = longestSuffixName(prefix, index.municipalities)
  if (municipality !== null) {
    const codes = new Set((index.municipalities.get(municipality) ?? []).map((m) => m.muniCode))
    return rows.filter((row) => codes.has(row.muniCode))
  }
  const prefecture = longestSuffixName(prefix, index.prefectures)
  if (prefecture === null) return rows
  const prefCode = index.prefectures.get(prefecture)
  const prefNames = new Set(
    [...index.municipalities.values()]
      .flat()
      .filter((m) => m.prefCode === prefCode)
      .map((m) => m.prefName),
  )
  return rows.filter((row) => prefNames.has(row.prefName))
}

/** いちばん長く一致した鍵の行。 */
function longestMatched(rows: readonly (TownRow & { readonly key: string })[]) {
  const longest = Math.max(...rows.map((row) => [...row.key].length))
  return rows.filter((row) => [...row.key].length === longest)
}

/** 問いの文の住所 → 町丁目（1 つに決まれば town・複数なら ambiguous・無ければ none）。 */
export async function resolveAddressTown(question: string): Promise<AddressTown> {
  const parsed = addressKeysOf(question)
  if (parsed === null) return NONE
  const rows = await townsByKeys(parsed.keys.slice(0, MAX_KEYS))
  if (rows.length === 0) return NONE
  const best = longestMatched(rows)
  const prefix = parsed.prefixOf.get(best[0]?.key ?? '') ?? ''
  const placed = withinWrittenPlace(best, prefix, await municipalityIndex())
  const [only, ...others] = placed
  if (only === undefined) return NONE
  if (others.length === 0) return { kind: 'town', town: townOf(only) }
  return { kind: 'ambiguous', candidates: placed.slice(0, MAX_CANDIDATES).map(townOf) }
}

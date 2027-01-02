/**
 * まちの中の町（町丁目）を、名前の始まりで探す（2027-01-02・PR-4）。住所の検索と同じ `search_towns` を、1 つのまちの中だけで使う。
 */

import { searchTowns, type TownRow } from '@/db/queries'

/** 1 度に見つかる町の数の上限（`search_towns` が返す上限。名前の短い順）。 */
export const TOWNS_MAX = 50

/** まちの中の、その鍵（`townKey` の形）で始まる名前の町。 */
export function townsStarting(code: string, key: string): Promise<TownRow[]> {
  return searchTowns({ key, muniCodes: [code], prefCode: null, center: null, limit: TOWNS_MAX })
}

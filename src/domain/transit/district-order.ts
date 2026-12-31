/**
 * バスが 1 路線だけの場所：地区の一覧の並べ方（純関数・画面と CSV・2026-12-31・PR-3）。
 *
 * 人の多い順がはじめ。75 歳以上の割合の高い順・平日の本数の少ない順にも替えられる。まちの中の並べ替えだけで、まちどうしは比べない。
 */

import { type TransitDistrict } from '@/shared/transit'

export const DISTRICT_ORDERS = ['people', 'over75', 'trips'] as const
export type DistrictOrder = (typeof DISTRICT_ORDERS)[number]

/** 並べ方の言い方（表の見出しと、並べ替えのボタン）。 */
export const DISTRICT_ORDER_LABELS_JA: Readonly<Record<DistrictOrder, string>> = {
  people: '人の多い順',
  over75: '75 歳以上の割合の高い順',
  trips: '平日の本数の少ない順',
}

/** 地区に来る路線の、平日の本数のいちばん少ないもの。時刻表の無い路線しか来なければ null。 */
export function fewestTripsOf({ lines }: Pick<TransitDistrict, 'lines'>): number | null {
  const known = lines.flatMap(({ trips }) => (trips.weekday === null ? [] : [trips.weekday]))
  return known.length === 0 ? null : Math.min(...known)
}

/** 本数の少ない順（分からない地区は最後）。 */
function byTrips(a: TransitDistrict, b: TransitDistrict): number {
  const [left, right] = [fewestTripsOf(a), fewestTripsOf(b)]
  if (left === null || right === null) return Number(left === null) - Number(right === null)
  return left - right
}

const COMPARE: Readonly<Record<DistrictOrder, (a: TransitDistrict, b: TransitDistrict) => number>> =
  {
    people: (a, b) => b.people - a.people,
    over75: (a, b) => b.over75.share - a.over75.share,
    trips: byTrips,
  }

/** 並べ替えた一覧（同じ値なら人の多い順・元の一覧は変えない）。 */
export function districtsInOrder(
  districts: readonly TransitDistrict[],
  order: DistrictOrder,
): TransitDistrict[] {
  return [...districts].sort((a, b) => COMPARE[order](a, b) || COMPARE.people(a, b))
}

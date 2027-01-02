/**
 * バスが 1 路線だけの場所：地区の一覧の並べ方（純関数・画面と CSV と AI・2026-12-31・PR-3、2027-01-01・PR-4）。
 *
 * 人の多い順がはじめ。まちの中の並べ替えだけで、まちどうしは比べない。
 */

import { type DistrictOrder, type TransitDistrict } from '@/shared/transit'

/** 並べ方の言い方（表の見出しと、並べ替えのボタン・AI の答え）。 */
export const DISTRICT_ORDER_LABELS_JA: Readonly<Record<DistrictOrder, string>> = {
  people: '人の多い順',
  fewPeople: '人の少ない順',
  over75: '75 歳以上の割合の高い順',
  over75People: '75 歳以上の人の多い順',
  trips: '平日の本数の少ない順',
  mostTrips: '平日の本数の多い順',
  future: '2050 年の推計の多い順',
  decline: '2050 年までに減る人の多い順',
  flood: '洪水の浸水想定区域に住む人の多い順',
}

/** 地区に来る路線の、平日の本数（分かるものだけ）。 */
function knownTripsOf({ lines }: Pick<TransitDistrict, 'lines'>): number[] {
  return lines.flatMap(({ trips }) => (trips.weekday === null ? [] : [trips.weekday]))
}

/** 地区に来る路線の、平日の本数のいちばん少ないもの。時刻表の無い路線しか来なければ null。 */
export function fewestTripsOf(district: Pick<TransitDistrict, 'lines'>): number | null {
  const known = knownTripsOf(district)
  return known.length === 0 ? null : Math.min(...known)
}

/** 本数の少ない順（`sign` が −1 なら多い順）。分からない地区は、どちらでも最後。 */
function byTrips(sign: 1 | -1): (a: TransitDistrict, b: TransitDistrict) => number {
  const tripsOf = (district: TransitDistrict): number | null => {
    const known = knownTripsOf(district).map((trips) => sign * trips)
    return known.length === 0 ? null : Math.min(...known)
  }
  return (a, b) => {
    const [left, right] = [tripsOf(a), tripsOf(b)]
    if (left === null || right === null) return Number(left === null) - Number(right === null)
    return left - right
  }
}

/** 本数で並べるか。 */
function needsTrips(order: DistrictOrder | undefined): boolean {
  return order === 'trips' || order === 'mostTrips'
}

/** 使える並べ方：本数で並べたくても、本数の分かる地区が 1 つも無ければ、人の多い順。 */
export function usableOrder(
  asked: DistrictOrder | undefined,
  districts: readonly TransitDistrict[],
): DistrictOrder {
  const isUnknown = districts.every((each) => fewestTripsOf(each) === null)
  return asked === undefined || (needsTrips(asked) && isUnknown) ? 'people' : asked
}

/** その並べ方で、順番の言える地区の数（本数で並べたとき、分からない地区は最後に並ぶだけで、順番ではない）。 */
export function rankedCount(order: DistrictOrder, districts: readonly TransitDistrict[]): number {
  return needsTrips(order)
    ? districts.filter((each) => fewestTripsOf(each) !== null).length
    : districts.length
}

/** 2050 年までに減る人（増えるなら負）。 */
export function declineOf({ people, people2050 }: TransitDistrict): number {
  return people - people2050
}

const COMPARE: Readonly<Record<DistrictOrder, (a: TransitDistrict, b: TransitDistrict) => number>> =
  {
    people: (a, b) => b.people - a.people,
    fewPeople: (a, b) => a.people - b.people,
    over75: (a, b) => b.over75.share - a.over75.share,
    over75People: (a, b) => b.over75.people - a.over75.people,
    trips: byTrips(1),
    mostTrips: byTrips(-1),
    future: (a, b) => b.people2050 - a.people2050,
    decline: (a, b) => declineOf(b) - declineOf(a),
    flood: (a, b) => b.flood - a.flood,
  }

/** 並べ替えた一覧（同じ値なら人の多い順・元の一覧は変えない）。 */
export function districtsInOrder<T extends TransitDistrict>(
  districts: readonly T[],
  order: DistrictOrder,
): T[] {
  return [...districts].sort((a, b) => COMPARE[order](a, b) || COMPARE.people(a, b))
}

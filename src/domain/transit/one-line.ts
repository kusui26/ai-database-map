/**
 * バスが 1 路線だけの場所：住む人の束（まちと全国で同じ形・純関数・2026-12-31）。
 */

import { type TransitCellKeys, type TransitYearRow } from '@/db/transit'
import {
  TRANSIT_BASE_YEAR,
  TRANSIT_CLASSES,
  type TransitBasisId,
  type TransitBasisPeople,
  type TransitClass,
  type TransitClassId,
  type TransitClassPeople,
  type TransitOneLine,
  type TransitYear,
} from '@/shared/transit'
import { BASIS_LABELS_JA } from './lines'
import {
  afterShare,
  peopleJa,
  peopleOf,
  shareJa,
  tripCount,
  WEEKDAYS,
  type WritePeople,
} from './numbers'

/** 文の中での、分け方ごとの所の言い方（「駅の近くが 15%・2 路線以上のバスが来る所が 23%」）。 */
export const CLASS_PLACES_JA: Readonly<Record<TransitClassId, string>> = {
  rail: '駅の近く',
  many: '2 路線以上のバスが来る所',
  booked: '予約制の乗り物か定期船のある所',
  one: 'バスが 1 路線だけの所',
  none: 'バス停の見つからない所',
}

/** 分け方の名前・決まり・色（`TRANSIT_CLASSES`）。 */
export function classOf(id: TransitClassId): TransitClass {
  const found = TRANSIT_CLASSES.find((each) => each.id === id)
  if (found === undefined) throw new Error(`知らない分け方: ${id}`)
  return found
}

/** 5 つの分け方ごとの人（割合の分母は人口）。 */
export function classPeopleOf(
  byClass: Readonly<Record<TransitClassId, number>>,
  population: number,
  write: WritePeople = peopleJa,
): TransitClassPeople[] {
  return TRANSIT_CLASSES.map((each) => ({
    ...each,
    ...peopleOf(byClass[each.id], population, write),
  }))
}

export function yearsOf(rows: readonly TransitYearRow[]): TransitYear[] {
  return rows.map(({ year, people, people75 }) => ({
    year,
    people: Math.round(people),
    over75: Math.round(people75),
  }))
}

/** ある年の行（無ければ落とす。DB の関数は 6 つの年を全部返す）。 */
export function yearRowOf(rows: readonly TransitYearRow[], year: number): TransitYearRow {
  const found = rows.find((row) => row.year === year)
  if (found === undefined) throw new Error(`${year} 年の人が無い`)
  return found
}

/** 路線の根拠ごとの人（人のいるものだけ・時刻表 → 確かめた → 国のデータのまま）。 */
export function basisPeopleOf(
  byBasis: Readonly<Record<TransitBasisId, number>>,
  oneLinePeople: number,
  write: WritePeople,
): TransitBasisPeople[] {
  const order: readonly TransitBasisId[] = ['timetable', 'checked', 'national']
  return order
    .map((id) => ({
      id,
      labelJa: BASIS_LABELS_JA[id],
      ...peopleOf(byBasis[id], oneLinePeople, write),
    }))
    .filter(({ people }) => people > 0)
}

/** 本数の束のもと（時刻表のある所の人・まん中の人の平日の本数・土曜と日曜に 1 本も来ない人）。 */
export type TripFacts = {
  readonly timed: number
  readonly weekdayMedian: number | null
  readonly noSaturday: number | null
  readonly noSunday: number | null
}

/** 日曜の言い方（来ない所の人の割合・どこにも来ない・どこにも来る）。 */
function sundayJa(noSunday: number, timed: number): string {
  if (Math.round(noSunday) === 0) return '日曜も来ます'
  if (Math.round(timed - noSunday) === 0) return '日曜は来ません'
  return `日曜に 1 本も来ない所に住む人が ${shareJa(noSunday, timed)}`
}

/** 平日のまん中の人の本数の言い方。毎日は来ない所（1 日の平均が 1 本より少ない）は、月〜金の合計で言う。 */
function medianTripsJa(weekdayMedian: number): string {
  if (Number.isInteger(weekdayMedian)) return `片道 ${tripCount(weekdayMedian)} 本ほど`
  return weekdayMedian < 1
    ? `月〜金の合計で片道 ${tripCount(Math.round(weekdayMedian * WEEKDAYS))} 本ほど`
    : `1 日平均で片道 ${tripCount(weekdayMedian)} 本ほど`
}

export function tripSummaryOf(
  facts: TripFacts,
  oneLinePeople: number,
  write: WritePeople,
): TransitOneLine['trips'] {
  const { timed, weekdayMedian, noSaturday, noSunday } = facts
  if (weekdayMedian === null || noSaturday === null || noSunday === null) return null
  const partly = Math.round(timed) < Math.round(oneLinePeople)
  const known = partly
    ? `時刻表のある所（1 路線だけの場所に住む人の ${shareJa(timed, oneLinePeople)}）では、`
    : ''
  return {
    timed: peopleOf(timed, oneLinePeople, write),
    weekdayMedian,
    noSaturday: peopleOf(noSaturday, timed, write),
    noSunday: peopleOf(noSunday, timed, write),
    textJa: `${known}平日に来るバスは${medianTripsJa(weekdayMedian)}です（本数の順に並べた、まん中の人の所）。日曜に 1 本も来ない所に住む人は ${afterShare(shareJa(noSunday, timed), 'です。')}`,
    shortJa: `その 1 路線は、平日に${medianTripsJa(weekdayMedian)}。${sundayJa(noSunday, timed)}${partly ? '（時刻表のある所）' : ''}。`,
  }
}

/** 1 路線だけの場所に住む人の束のもと。 */
export type OneLineFacts = {
  readonly byYear: readonly TransitYearRow[]
  readonly flood: number
  readonly byBasis: Readonly<Record<TransitBasisId, number>>
  readonly trips: TripFacts
}

/** 1 路線だけの場所に住む人の束。全国の値は `write` におおよその書き方を渡す。 */
export function oneLineOf(
  facts: OneLineFacts,
  population: number,
  write: WritePeople = peopleJa,
): TransitOneLine {
  const now = yearRowOf(facts.byYear, TRANSIT_BASE_YEAR)
  return {
    ...peopleOf(now.people, population, write),
    over75: peopleOf(now.people75, now.people, write),
    flood: peopleOf(facts.flood, now.people, write),
    byYear: yearsOf(facts.byYear),
    basis: basisPeopleOf(facts.byBasis, now.people, write),
    trips: tripSummaryOf(facts.trips, now.people, write),
  }
}

/** 分け方ごとのセルの番号の並び（範囲を出すため）。 */
export function allKeysOf(cells: TransitCellKeys): readonly (readonly number[])[] {
  return TRANSIT_CLASSES.map(({ id }) => cells[id])
}

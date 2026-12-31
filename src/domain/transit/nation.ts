/**
 * バスが 1 路線だけの場所：全国の値（2026-12-31・`docs/transit_data.md` §6）。
 *
 * 全国の人数は、何を 1 路線と数えるかの決まりで動くので、書いた形（`peopleJa`）は「約 1,100 万人」のように有効数字 2 桁にする。
 * 昔との比べは、同じまち・同じ場所どうしで比べた割合だけを言う（2010 年の人数は、路線の数え方が違うので比べない）。
 */

import { transitOverview, type TransitOverviewRow } from '@/db/transit'
import {
  TRANSIT_YEARS,
  type TransitBasisId,
  type TransitChange,
  type TransitNation,
  type TransitOneLine,
} from '@/shared/transit'
import {
  BOOKED_NOTE_JA,
  NATIONAL_LINES_NOTE_JA,
  PEOPLE_NOTE_JA,
  PROJECTION_NOTE_JA,
  rangeNoteJa,
  WALK_NOTE_JA,
} from './notes'
import { aboutPeopleJa, afterShare, peopleOf, percentJa } from './numbers'
import { classPeopleOf, oneLineOf } from './one-line'
import {
  COUNTING_SOURCES,
  FLOOD_SOURCE,
  odptNoticesJa,
  PAST_SOURCE,
  PEOPLE_SOURCE,
} from './sources'

type National = TransitOverviewRow['meta']['national']

function peopleIn(byYear: Readonly<Record<string, number>>, year: number): number {
  const people = byYear[String(year)]
  if (people === undefined) throw new Error(`全国の値に ${year} 年が無い`)
  return people
}

/** 1 路線だけの場所の人を、路線の根拠で分ける（残りが、国のデータのまま）。 */
function basisOfNation(national: National): Record<TransitBasisId, number> {
  const { oneTimed: timetable, oneChecked: checked } = national
  return { timetable, checked, national: national.byKind.one - timetable - checked }
}

function oneLineOfNation(national: National): TransitOneLine {
  const byYear = TRANSIT_YEARS.map((year) => ({
    year,
    people: peopleIn(national.oneByYear, year),
    people75: peopleIn(national.one75ByYear, year),
  }))
  const trips = {
    timed: national.oneTimed,
    weekdayMedian: national.oneWeekdayMedian,
    noSaturday: national.oneNoSaturday * national.oneTimed,
    noSunday: national.oneNoSunday * national.oneTimed,
  }
  return oneLineOf(
    { byYear, flood: national.oneFlood, byBasis: basisOfNation(national), trips },
    national.people,
    aboutPeopleJa,
  )
}

type BeforeAfter = { readonly before: number; readonly after: number }

/** 割合の動きの言い方（書いた数字が同じなら「変わっていません」）。 */
function movedJa({ before, after }: BeforeAfter): string {
  const [then, now] = [percentJa(before), percentJa(after)]
  if (then === now) return `2010 年の ${then} から変わっていません`
  return `2010 年の ${then} から ${now} に${after > before ? '増えました' : '減りました'}`
}

/** 2010 年との比べ 1 つ。`dayJa` は「日曜」「土日とも」。 */
function changeOf(value: BeforeAfter, dayJa: string, municipalities: number): TransitChange {
  return {
    beforePercent: value.before,
    afterPercent: value.after,
    textJa: `同じ ${municipalities} のまちで比べると、1 路線だけの場所のうち、${dayJa}に 1 本も来ない所に住む人の割合は、${movedJa(value)}。`,
  }
}

function since2010Of(
  history: TransitOverviewRow['history'],
): TransitNation['changes']['since2010'] {
  const { towns, noSunday, noSaturday, noWeekend } = history.since2010
  return {
    municipalities: towns,
    noSunday: changeOf(noSunday, '日曜', towns),
    noSaturday: changeOf(noSaturday, '土曜', towns),
    noWeekend: changeOf(noWeekend, '土日とも', towns),
  }
}

/** 4 年前との比べ：減るときは、もともと本数の少ない所から無くなっていた（予約制に替わった所もふくむ）。 */
function since2023Of(
  history: TransitOverviewRow['history'],
): TransitNation['changes']['since2023'] {
  const { towns, byTrips } = history.since2023
  const lost = {
    upTo5: byTrips.upTo5.lostOfDecreased,
    upTo20: byTrips.upTo20.lostOfDecreased,
    over20: byTrips.over20.lostOfDecreased,
  }
  return {
    municipalities: towns,
    lostOfDecreasedPercent: lost,
    textJa: `4 年前（2023 年 1〜2 月）とくらべて本数が減った所に住む人のうち、定時のバスが 1 本も来なくなった人は、もともと平日に片道 5 本以下だった所では ${percentJa(lost.upTo5)}、5 本より多く 20 本以下の所では ${percentJa(lost.upTo20)}、20 本より多い所では ${afterShare(percentJa(lost.over20), 'でした。')}予約制に替わった所もふくみます。`,
  }
}

function countsOf({ meta, timetabledOperators }: TransitOverviewRow): TransitNation['counts'] {
  const { national, feeds } = meta
  const lines = Object.values(national.lines)
  return {
    municipalities: national.towns,
    municipalitiesWithOneLine: national.townsWithOne,
    lines: lines.reduce((sum, count) => sum + count, 0),
    timetabledLines: national.lines.timetable,
    timetabledOperators,
    timetables: feeds.used,
  }
}

function summaryOf(oneLine: TransitOneLine): string[] {
  return [
    `駅まで 1km より遠く、歩いて行けるバスが 1 路線だけの場所に、${oneLine.peopleJa}が住んでいます（人口の ${oneLine.shareJa}）。`,
    ...(oneLine.trips === null ? [] : [oneLine.trips.textJa]),
  ]
}

function notesOf(oneLine: TransitOneLine): string[] {
  return [
    PEOPLE_NOTE_JA,
    rangeNoteJa(oneLine.peopleJa),
    WALK_NOTE_JA,
    NATIONAL_LINES_NOTE_JA,
    BOOKED_NOTE_JA,
    PROJECTION_NOTE_JA,
  ]
}

/** DB の版 → 全国の値（純関数）。 */
export function nationOf(row: TransitOverviewRow): TransitNation {
  const { national } = row.meta
  const oneLine = oneLineOfNation(national)
  return {
    timetablesTakenOn: row.takenOn,
    summaryJa: summaryOf(oneLine),
    notesJa: notesOf(oneLine),
    noticesJa: odptNoticesJa(row.takenOn),
    sources: [...COUNTING_SOURCES, PEOPLE_SOURCE, FLOOD_SOURCE, PAST_SOURCE],
    population: Math.round(national.people),
    populationJa: aboutPeopleJa(national.people),
    classes: classPeopleOf(national.byKind, national.people, aboutPeopleJa),
    coverage: peopleOf(row.served, national.people, aboutPeopleJa),
    oneLine: { ...oneLine, upTo5TripsShare: national.oneUpTo5 },
    counts: countsOf(row),
    changes: { since2010: since2010Of(row.history), since2023: since2023Of(row.history) },
  }
}

/** 全国の値（DB を読む）。まだデータが入っていなければ null。 */
export async function loadTransitNation(): Promise<TransitNation | null> {
  const row = await transitOverview()
  return row === null ? null : nationOf(row)
}

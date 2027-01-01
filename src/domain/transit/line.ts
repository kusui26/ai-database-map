/**
 * バスが 1 路線だけの場所：路線 1 つ（2026-12-31・`docs/transit_data.md` §10）。
 *
 * 沿線（停留所から 500m）に住む人と、駅が遠く、この路線だけが来る場所に住む人・本数・この路線だけの地区・地図の沿線のマス。
 */

import { transitLine, type TransitLineRow } from '@/db/transit'
import {
  TRANSIT_BASE_YEAR,
  TRANSIT_FUTURE_YEAR,
  type TransitLine,
  type TransitSourceRef,
} from '@/shared/transit'
import { boundsOf, cellsOf, meshCodesOf } from './cells'
import { districtFactsOf } from './districts'
import { lineRefOf, shortLineNameJa } from './lines'
import { NATIONAL_LINES_NOTE_JA, PEOPLE_NOTE_JA, PROJECTION_NOTE_JA, WALK_NOTE_JA } from './notes'
import { hoursJa, peopleJa, peopleOf } from './numbers'
import { allKeysOf, yearRowOf, yearsOf } from './one-line'
import {
  COUNTING_SOURCES,
  DISTRICTS_SOURCE,
  FLOOD_SOURCE,
  odptNoticesJa,
  PEOPLE_SOURCE,
} from './sources'

function onlyThisOf(row: TransitLineRow): TransitLine['onlyThis'] {
  const now = yearRowOf(row.onlyByYear, TRANSIT_BASE_YEAR)
  const flood = row.districts.reduce((sum, each) => sum + each.flood, 0)
  return {
    ...peopleOf(now.people, row.along),
    over75: peopleOf(now.people75, now.people),
    flood: peopleOf(flood, now.people),
    byYear: yearsOf(row.onlyByYear),
  }
}

/** 路線の要点の文。 */
export function lineSentences(row: TransitLineRow, onlyThis: TransitLine['onlyThis']): string[] {
  const name = `${row.operator}の「${shortLineNameJa(row.name)}」`
  if (row.weekday === 0) return [`${name}は、平日に来ない路線です。沿線の人は数えていません。`]
  if (Math.round(row.along) === 0) {
    return [`${name}の停留所から歩ける範囲に、人の住む所は見つかりません。`]
  }
  const along = `${name}の停留所から歩ける範囲に、${peopleJa(row.along)}が住んでいます。`
  if (onlyThis.people === 0) {
    return [
      along,
      'この路線だけが来る場所に住む人は 0 人です（沿線のどの場所にも、歩いて行ける駅か、ほかのバスか、予約制の交通があります）。',
    ]
  }
  const future = yearRowOf(row.onlyByYear, TRANSIT_FUTURE_YEAR).people
  return [
    along,
    `そのうち ${onlyThis.peopleJa}の所は、駅が遠く、来るバスがこの路線だけです（${onlyThis.shareJa}）。`,
    `うち 75 歳以上は ${onlyThis.over75.peopleJa}（${onlyThis.over75.shareJa}）です。${TRANSIT_FUTURE_YEAR} 年の推計は ${peopleJa(future)}です。`,
  ]
}

/** まち × 地区ごとに 1 行（路線が 1 つなので、DB の 1 行がそのまま 1 行）。 */
function districtsOfLine(row: TransitLineRow): TransitLine['districts'] {
  return row.districts.map((each) => ({
    ...districtFactsOf([{ ...each, days: row.days }]),
    municipalityCode: each.muniCode,
  }))
}

function notesOf(row: TransitLineRow): string[] {
  return [
    PEOPLE_NOTE_JA,
    WALK_NOTE_JA,
    ...(row.source === 'timetable' ? [] : [NATIONAL_LINES_NOTE_JA]),
    PROJECTION_NOTE_JA,
  ]
}

const LINE_SOURCES: readonly TransitSourceRef[] = [
  ...COUNTING_SOURCES,
  PEOPLE_SOURCE,
  DISTRICTS_SOURCE,
  FLOOD_SOURCE,
]

/** 沿線のまちと、地図に出すもの。 */
function placesOf(
  row: TransitLineRow,
): Pick<TransitLine, 'municipalities' | 'districts' | 'cells' | 'emptyCells' | 'bounds'> {
  return {
    municipalities: row.municipalities.map(({ code, name, label, onePeople }) => ({
      code,
      nameJa: name,
      labelJa: label,
      onlyThisPeople: Math.round(onePeople),
    })),
    districts: districtsOfLine(row),
    cells: cellsOf(row.cells),
    emptyCells: meshCodesOf(row.emptyCells),
    bounds: boundsOf([...allKeysOf(row.cells), row.emptyCells]),
  }
}

/** DB の行 → 路線 1 つ（純関数）。 */
export function lineOf(row: TransitLineRow): TransitLine {
  const onlyThis = onlyThisOf(row)
  return {
    ...lineRefOf(row, row.takenOn),
    ...placesOf(row),
    timetablesTakenOn: row.takenOn,
    summaryJa: lineSentences(row, onlyThis),
    notesJa: notesOf(row),
    noticesJa: odptNoticesJa(row.takenOn),
    sources: [...LINE_SOURCES],
    stops: row.stops,
    weekdaysRunning: row.days,
    hoursJa: hoursJa(row.first, row.last),
    along: { people: Math.round(row.along), peopleJa: peopleJa(row.along) },
    onlyThis,
  }
}

/** 路線 1 つ（DB を読む）。知らない番号は null。 */
export async function loadTransitLine(id: string): Promise<TransitLine | null> {
  const row = await transitLine(id)
  return row === null ? null : lineOf(row)
}

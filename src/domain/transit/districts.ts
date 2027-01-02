/**
 * バスが 1 路線だけの場所：地区の一覧（純関数・2026-12-31）。
 *
 * DB は「地区 × 路線」で持つ。同じ地区でも、場所によって違う路線が来ることがある（3,602 地区）。**1 つの地区は 1 行**にして、路線を並べる
 * （2 行に分けると「25 地区」と「27 件」が混ざって迷う）。
 */

import { type TransitDistrictRow, type TransitLineRefRow } from '@/db/transit'
import { type TransitDistrict, type TransitDistrictLine } from '@/shared/transit'
import { centerOf } from './cells'
import { namedLineJa } from './lines'
import { peopleJa, peopleOf, tripsOf, weekdayShortJa } from './numbers'

type LineOfDistrict = TransitLineRefRow & { readonly days: number | null }
/** 地区 × 路線の行と、その路線。 */
type DistrictRow = TransitDistrictRow & {
  readonly days: number | null
  readonly line: LineOfDistrict
}

const AREA_DECIMALS = 2

/** 人の多い順（同じなら名前の順）。 */
function byPeople(a: TransitDistrictRow, b: TransitDistrictRow): number {
  return b.people - a.people || a.district.localeCompare(b.district, 'ja')
}

type Summed = 'people' | 'people75' | 'people2050' | 'flood' | 'km2'

/** 同じ地区の行を足す（路線の違う場所どうしなので、人も面積も重ならない）。 */
function totalsOf(rows: readonly TransitDistrictRow[]): Record<Summed, number> {
  const sum = (name: Summed): number => rows.reduce((total, row) => total + row[name], 0)
  return {
    people: sum('people'),
    people75: sum('people75'),
    people2050: sum('people2050'),
    flood: sum('flood'),
    km2: sum('km2'),
  }
}

/**
 * 路線ごとの平日の本数（「9 本／5 本」・`lines` と同じ順）。どの路線も同じなら 1 つだけ書く。同じものだけをまとめると（7・7・3 を「7 本／
 * 3 本」）、となりの「来る路線」のどれの本数か、分からなくなる。
 */
function tripsByLineJa(
  rows: readonly (TransitDistrictRow & { readonly days: number | null })[],
): string {
  const trips = rows.map((row) => weekdayShortJa(row.weekday, row.days))
  return new Set(trips).size === 1 ? (trips[0] ?? '') : trips.join('／')
}

/** 地区 1 つの、路線ごとでない値（行が 2 つ以上なら足す）。 */
export function districtFactsOf(
  rows: readonly (TransitDistrictRow & { readonly days: number | null })[],
): Omit<TransitDistrict, 'lines'> {
  const [fullest] = [...rows].sort(byPeople)
  if (fullest === undefined) throw new Error('地区の行が 1 つも無い')
  const { people, people75, people2050, flood, km2 } = totalsOf(rows)
  const { lon, lat } = centerOf(fullest)
  return {
    nameJa: fullest.district,
    people: Math.round(people),
    over75: peopleOf(people75, people),
    people2050: Math.round(people2050),
    flood: Math.round(flood),
    areaKm2: Number(km2.toFixed(AREA_DECIMALS)),
    weekdayTripsJa: tripsByLineJa(rows),
    lon,
    lat,
  }
}

function districtLineOf(row: DistrictRow): TransitDistrictLine {
  return {
    id: row.line.id,
    operatorJa: row.line.operator,
    nameJa: row.line.name,
    people: Math.round(row.people),
    trips: tripsOf(row, row.days),
  }
}

/** 行に、その路線を添える。 */
function withLine(
  row: TransitDistrictRow & { readonly lineId: string },
  lines: ReadonlyMap<string, LineOfDistrict>,
): DistrictRow {
  const line = lines.get(row.lineId)
  if (line === undefined) throw new Error(`地区の路線が、まちに来る路線に無い: ${row.lineId}`)
  return { ...row, days: line.days, line }
}

/** 地区 × 路線の行 → 地区の一覧（人の多い順・地区の中の路線も人の多い順）。 */
export function districtsOf(
  rows: readonly (TransitDistrictRow & { readonly lineId: string })[],
  lines: readonly LineOfDistrict[],
): TransitDistrict[] {
  const byId = new Map(lines.map((line) => [line.id, line]))
  const grouped = rows
    .map((row) => withLine(row, byId))
    .sort(byPeople)
    .reduce<Map<string, DistrictRow[]>>(
      (groups, row) => groups.set(row.district, [...(groups.get(row.district) ?? []), row]),
      new Map(),
    )
  return [...grouped.values()]
    .map((each) => ({ ...districtFactsOf(each), lines: each.map(districtLineOf) }))
    .sort((a, b) => b.people - a.people)
}

// --- 言い方 ------------------------------------------------------------------------------

/** 文の中に名前を並べる路線の数の上限。 */
const NAMED_LINES = 2

/** 地区に来る 1 路線の言い方。会社も書く（「43」だけでは分からない）。場所によって違う路線が来る地区では、並べるか、数を言う。 */
export function onlyLinesJa(lines: TransitDistrict['lines']): string {
  const names = lines.map(namedLineJa)
  if (names.length === 1) return `${names[0]}だけ`
  return names.length <= NAMED_LINES
    ? `場所によって、${names.join('か')}だけ`
    : `場所によって違う ${names.length} 路線の、どれか 1 つだけ`
}

/** いちばん人の多い地区の文。`livingJa` は、そこに住む人の言い方（地区の一部だけを数えた一覧では、そう言う）。 */
export function topDistrictJa(top: TransitDistrict, livingJa = peopleJa(top.people)): string {
  return `いちばん多い地区は、${top.nameJa}の ${livingJa}（${onlyLinesJa(top.lines)}）です。`
}

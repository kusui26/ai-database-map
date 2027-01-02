/**
 * バスが 1 路線だけの地区の一覧の CSV（`GET /api/transit/municipalities/[code]/districts.csv`・2026-12-31・PR-3）。
 *
 * 市区町村の下調べで、表計算ソフトにそのまま開けるように：1 行目が見出し・1 地区 1 行（人の多い順）・UTF-8（BOM つき）・CRLF。
 * 読むときの注意と出典も、行ごとに添える（一部だけ写しても、出どころが離れない）。停留所の名前と位置は入れない。
 * 下書き（2027-01-01・PR-4）と同じ条件（`?maxTrips=5&order=trips&limit=5`）で絞れる。絞ったときは、条件と、全部のうちのいくつかを、行ごとの
 * 注意と、ファイルの名前に書く——一部だけの一覧が、まちの全部のように歩き出さないように。
 */

import { transitMunicipality } from '@/db/transit'
import { csvLine } from '@/shared/csv'
import {
  type DistrictQuery,
  type ListedDistrict,
  TRANSIT_BASE_YEAR,
  TRANSIT_FUTURE_YEAR,
  type TransitDistrict,
  type TransitDistrictList,
  type TransitMunicipality,
} from '@/shared/transit'
import { districtListOf } from './district-list'
import { municipalityOf } from './municipality'

const BOM = '\uFEFF'
const NEWLINE = '\r\n'
/** 1 つの欄に並べるときの区切り。 */
const JOIN = '／'
/** 表計算ソフトが式として読む書き出し（名前がこれで始まったら、前に ' を付けて文字のままにする）。 */
const FORMULA_START = /^[=+\-@\t]/

/** CSV にするもの（まちと、条件で絞った一覧）。 */
export type DistrictsFile = {
  readonly municipality: TransitMunicipality
  readonly list: TransitDistrictList
}

type Column = {
  readonly headerJa: string
  readonly cell: (district: ListedDistrict, file: DistrictsFile) => string
}

function text(value: string): string {
  return FORMULA_START.test(value) ? `'${value}` : value
}

/** 重なりを除いて並べる。 */
function joined(values: readonly string[]): string {
  return text([...new Set(values)].join(JOIN))
}

/** 地区に来る路線の根拠（「時刻表（2026 年 12 月 27 日に取得）」など）。 */
function basisJa({ lines }: TransitDistrict, municipality: TransitMunicipality): string {
  const ids = new Set(lines.map(({ id }) => id))
  return joined(municipality.lines.filter(({ id }) => ids.has(id)).map((line) => line.basisJa))
}

const NOTE_JA = `人は国の将来推計人口（R6）で、住んでいる人の数。バスに乗っている人の数でも、廃止の予定でもない。出典：バスの時刻表のオープンデータ（公共交通オープンデータセンターほか）と国土数値情報をもとに AI Database Map が集計。`

/** 行ごとに添える注意と出典（絞った一覧は、その条件と、全部のうちのいくつかと、数えた範囲の断りも）。 */
function noteJa(list: TransitDistrictList): string {
  const { conditionsJa, shown, total, orderJa, districts, caveatsJa } = list
  return [
    ...(conditionsJa === null ? [] : [`条件：${conditionsJa}。`]),
    ...(shown === null ? [] : [`${total} 地区のうち、${orderJa}に ${districts.length} 地区。`]),
    ...caveatsJa,
    NOTE_JA,
  ].join('')
}

/** 場所によって違う路線が来る地区で、条件に合う所の人だけを数えた行があるときに足す列（どの行も、地区の全部の人）。 */
const WHOLE_COLUMN: Column = {
  headerJa: `地区の全部の人（条件に合わない路線の来る所もふくむ・${TRANSIT_BASE_YEAR}年）`,
  cell: ({ wholePeople, people }) => String(wholePeople ?? people),
}

const PEOPLE_COLUMN: Column = {
  headerJa: `住んでいる人（${TRANSIT_BASE_YEAR}年）`,
  cell: ({ people }) => String(people),
}

const COLUMNS: readonly Column[] = [
  { headerJa: '都道府県', cell: (_, { municipality }) => municipality.prefectureJa },
  { headerJa: '市区町村', cell: (_, { list }) => list.nameJa },
  { headerJa: '市区町村コード', cell: (_, { list }) => list.code },
  { headerJa: '地区', cell: ({ nameJa }) => text(nameJa) },
  { headerJa: '来る路線', cell: ({ lines }) => joined(lines.map(({ nameJa }) => nameJa)) },
  {
    headerJa: '運行する会社・市町村',
    cell: ({ lines }) => joined(lines.map(({ operatorJa }) => operatorJa)),
  },
  PEOPLE_COLUMN,
  {
    headerJa: `うち75歳以上（${TRANSIT_BASE_YEAR}年）`,
    cell: ({ over75 }) => String(over75.people),
  },
  {
    headerJa: `住んでいる人（${TRANSIT_FUTURE_YEAR}年）`,
    cell: ({ people2050 }) => String(people2050),
  },
  { headerJa: 'うち洪水の浸水想定区域に住む人', cell: ({ flood }) => String(flood) },
  { headerJa: '人の住むマスの面積（km2）', cell: ({ areaKm2 }) => String(areaKm2) },
  { headerJa: '平日の本数（片道）', cell: ({ weekdayTripsJa }) => weekdayTripsJa },
  { headerJa: 'わけ', cell: ({ reasonJa }) => text(reasonJa) },
  { headerJa: '路線の根拠', cell: (district, { municipality }) => basisJa(district, municipality) },
  { headerJa: '注意と出典', cell: (_, { list }) => noteJa(list) },
]

/** その一覧の列。 */
function columnsOf({ districts }: TransitDistrictList): readonly Column[] {
  if (districts.every(({ wholePeople }) => wholePeople === null)) return COLUMNS
  return COLUMNS.flatMap((column) => (column === PEOPLE_COLUMN ? [column, WHOLE_COLUMN] : [column]))
}

/** 一覧の CSV。 */
export function districtsCsv(file: DistrictsFile): string {
  const columns = columnsOf(file.list)
  const rows = file.list.districts.map((district) =>
    csvLine(columns.map(({ cell }) => cell(district, file))),
  )
  const lines = [csvLine(columns.map(({ headerJa }) => headerJa)), ...rows, '']
  return `${BOM}${lines.join(NEWLINE)}`
}

/** 保存するときの名前（「バスが1路線だけの地区_土佐清水市_2026-12-27.csv」・日付は時刻表を取った日。絞ったものは、そう書く）。 */
export function districtsCsvName({ list }: DistrictsFile): string {
  const { nameJa, conditionsJa, shown, orderJa, districts, timetablesTakenOn } = list
  return `${[
    'バスが1路線だけの地区',
    nameJa,
    ...(conditionsJa === null ? [] : ['条件つき']),
    ...(shown === null ? [] : [`${orderJa}に${districts.length}地区`.replaceAll(' ', '')]),
    timetablesTakenOn,
  ].join('_')}.csv`
}

/** まちの一覧の CSV にするもの（DB を 1 回だけ読む）。知らないコードは null。 */
export async function loadDistrictsFile(
  code: string,
  query: DistrictQuery = {},
): Promise<DistrictsFile | null> {
  const row = await transitMunicipality(code)
  if (row === null) return null
  return { municipality: municipalityOf(row), list: districtListOf(row, query) }
}

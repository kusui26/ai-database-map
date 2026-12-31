/**
 * バスが 1 路線だけの地区の一覧の CSV（`GET /api/transit/municipalities/[code]/districts.csv`・純関数・2026-12-31・PR-3）。
 *
 * 市区町村の下調べで、表計算ソフトにそのまま開けるように：1 行目が見出し・1 地区 1 行（人の多い順）・UTF-8（BOM つき）・CRLF。
 * 読むときの注意と出典も、行ごとに添える（一部だけ写しても、出どころが離れない）。停留所の名前と位置は入れない。
 */

import { csvLine } from '@/shared/csv'
import {
  TRANSIT_BASE_YEAR,
  TRANSIT_FUTURE_YEAR,
  type TransitDistrict,
  type TransitMunicipality,
} from '@/shared/transit'

const BOM = '\uFEFF'
const NEWLINE = '\r\n'
/** 1 つの欄に並べるときの区切り。 */
const JOIN = '／'
/** 表計算ソフトが式として読む書き出し（名前がこれで始まったら、前に ' を付けて文字のままにする）。 */
const FORMULA_START = /^[=+\-@\t]/

type Column = {
  readonly headerJa: string
  readonly cell: (district: TransitDistrict, municipality: TransitMunicipality) => string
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

const COLUMNS: readonly Column[] = [
  { headerJa: '都道府県', cell: (_, { prefectureJa }) => prefectureJa },
  { headerJa: '市区町村', cell: (_, { nameJa }) => nameJa },
  { headerJa: '市区町村コード', cell: (_, { code }) => code },
  { headerJa: '地区', cell: ({ nameJa }) => text(nameJa) },
  { headerJa: '来る路線', cell: ({ lines }) => joined(lines.map(({ nameJa }) => nameJa)) },
  {
    headerJa: '運行する会社・市町村',
    cell: ({ lines }) => joined(lines.map(({ operatorJa }) => operatorJa)),
  },
  { headerJa: `住んでいる人（${TRANSIT_BASE_YEAR}年）`, cell: ({ people }) => String(people) },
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
  { headerJa: '路線の根拠', cell: basisJa },
  { headerJa: '注意と出典', cell: () => NOTE_JA },
]

/** 一覧の CSV。 */
export function districtsCsv(municipality: TransitMunicipality): string {
  const rows = municipality.districts.map((district) =>
    csvLine(COLUMNS.map(({ cell }) => cell(district, municipality))),
  )
  const lines = [csvLine(COLUMNS.map(({ headerJa }) => headerJa)), ...rows, '']
  return `${BOM}${lines.join(NEWLINE)}`
}

/** 保存するときの名前（「バスが1路線だけの地区_土佐清水市_2026-12-27.csv」・日付は時刻表を取った日）。 */
export function districtsCsvName({ nameJa, timetablesTakenOn }: TransitMunicipality): string {
  return `バスが1路線だけの地区_${nameJa}_${timetablesTakenOn}.csv`
}

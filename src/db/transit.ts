/**
 * バスが 1 路線だけの場所の RPC の型付きラッパ（2026-12-31・migration `20261231200000_transit.sql`）。
 *
 * DB の snake_case を camelCase に整え、結果は Zod で検証してから返す（`queries.ts` と同じ作法。長くなるので分けた）。
 * 人の数は**四捨五入していない実数**のまま渡す。丸めと言い方はドメイン（`src/domain/transit/`）が決める。
 */

import { z } from 'zod'
import { TRANSIT_YEARS, transitClassIdSchema, type TransitClassId } from '@/shared/transit'
import { rpc } from './queries'

// --- 部品 --------------------------------------------------------------------------------

const people = z.number().min(0)
const trips = z.number().min(0).nullable()
/** セルの番号：行 × 100000 ＋ 列（行・列は 250m の格子の全国通しの番号）。 */
const cellKeys = z.array(z.number().int().min(0))
const cellsSchema = z.partialRecord(transitClassIdSchema, cellKeys)

/** 路線の出どころ（DB の `transit_lines.source`）。 */
export const transitLineSourceSchema = z.enum(['timetable', 'national', 'rail_bus'])

const lineRefSchema = z.object({
  id: z.string(),
  operator: z.string(),
  name: z.string(),
  source: transitLineSourceSchema,
  bundled: z.boolean(),
  checked_on: z.iso.date().nullable(),
  weekday: trips,
  saturday: trips,
  sunday: trips,
})

/** 路線 1 つ（本数は、まちの一覧と路線では停留所でいちばん多い値・場所ではその場所の値）。 */
export type TransitLineRefRow = {
  readonly id: string
  readonly operator: string
  readonly name: string
  readonly source: z.infer<typeof transitLineSourceSchema>
  readonly bundled: boolean
  readonly checkedOn: string | null
  readonly weekday: number | null
  readonly saturday: number | null
  readonly sunday: number | null
}

function toLineRef(row: z.infer<typeof lineRefSchema>): TransitLineRefRow {
  return {
    id: row.id,
    operator: row.operator,
    name: row.name,
    source: row.source,
    bundled: row.bundled,
    checkedOn: row.checked_on,
    weekday: row.weekday,
    saturday: row.saturday,
    sunday: row.sunday,
  }
}

/** 分け方 → セルの番号（人のいない分け方は空）。 */
export type TransitCellKeys = Readonly<Record<TransitClassId, readonly number[]>>

function toCellKeys(cells: z.infer<typeof cellsSchema>): TransitCellKeys {
  return {
    rail: cells.rail ?? [],
    many: cells.many ?? [],
    booked: cells.booked ?? [],
    one: cells.one ?? [],
    none: cells.none ?? [],
  }
}

/** 年ごとの人（1 路線だけの場所）。 */
export type TransitYearRow = {
  readonly year: number
  readonly people: number
  readonly people75: number
}

/** `one_2025`・`one75_2025` のように年を付けた列を、年の並びにまとめる（無い列は落とす）。 */
function byYear(row: Readonly<Record<string, unknown>>, all: string, over75: string) {
  return TRANSIT_YEARS.map((year): TransitYearRow => ({
    year,
    people: people.parse(row[`${all}_${year}`]),
    people75: people.parse(row[`${over75}_${year}`]),
  }))
}

const districtSchema = z.object({
  district: z.string(),
  people_2025: people,
  people75_2025: people,
  people_2050: people,
  flood: people,
  km2: z.number().min(0),
  weekday: trips,
  saturday: trips,
  sunday: trips,
  row: z.number().int(),
  col: z.number().int(),
})

/** 地区 × 路線 1 つ（1 路線だけの場所）。 */
export type TransitDistrictRow = {
  readonly district: string
  readonly people: number
  readonly people75: number
  readonly people2050: number
  readonly flood: number
  readonly km2: number
  readonly weekday: number | null
  readonly saturday: number | null
  readonly sunday: number | null
  /** 人がいちばん多いセル。 */
  readonly row: number
  readonly col: number
}

function toDistrict(row: z.infer<typeof districtSchema>): TransitDistrictRow {
  return {
    district: row.district,
    people: row.people_2025,
    people75: row.people75_2025,
    people2050: row.people_2050,
    flood: row.flood,
    km2: row.km2,
    weekday: row.weekday,
    saturday: row.saturday,
    sunday: row.sunday,
    row: row.row,
    col: row.col,
  }
}

// --- 全国 --------------------------------------------------------------------------------

const yearRecord = z.record(z.string(), people)
const percent = z.number().min(0).max(100)
const beforeAfter = z.object({ before: percent, after: percent })

/** `build_transit.py` の meta.json のうち、使う所。 */
const metaSchema = z.object({
  window: z.tuple([z.iso.date(), z.iso.date()]),
  feeds: z.object({ used: z.number().int() }),
  national: z.object({
    people,
    byKind: z.record(transitClassIdSchema, people),
    one75: people,
    oneByYear: yearRecord,
    one75ByYear: yearRecord,
    oneFlood: people,
    oneTimed: people,
    oneChecked: people,
    oneWeekdayMedian: z.number(),
    oneUpTo5: z.number(),
    oneNoSaturday: z.number(),
    oneNoSunday: z.number(),
    towns: z.number().int(),
    townsWithOne: z.number().int(),
    lines: z.record(transitLineSourceSchema, z.number().int()),
  }),
})

/** `backtest_transit.py` の backtest.json のうち、使う所。 */
const historySchema = z.object({
  since2010: z.object({
    towns: z.number().int(),
    noSunday: beforeAfter,
    noSaturday: beforeAfter,
    noWeekend: beforeAfter,
  }),
  since2023: z.object({
    towns: z.number().int(),
    byTrips: z.object({
      upTo5: z.object({ lostOfDecreased: percent }),
      upTo20: z.object({ lostOfDecreased: percent }),
      over20: z.object({ lostOfDecreased: percent }),
    }),
  }),
})

const overviewSchema = z.object({
  taken_on: z.iso.date(),
  served: people,
  timetabled_operators: z.number().int(),
  meta: metaSchema,
  history: historySchema,
})

export type TransitOverviewRow = {
  readonly takenOn: string
  /** 駅か、定時のバス停まで歩ける人。 */
  readonly served: number
  /** 定時のバスの時刻表が見つかった事業者の数。 */
  readonly timetabledOperators: number
  readonly meta: z.infer<typeof metaSchema>
  readonly history: z.infer<typeof historySchema>
}

/** 全国の値と昔との比べ（`transit_overview` RPC）。まだデータが入っていなければ null。 */
export async function transitOverview(): Promise<TransitOverviewRow | null> {
  const row = overviewSchema.nullable().parse(await rpc('transit_overview', {}))
  if (row === null) return null
  return {
    takenOn: row.taken_on,
    served: row.served,
    timetabledOperators: row.timetabled_operators,
    meta: row.meta,
    history: row.history,
  }
}

// --- まち --------------------------------------------------------------------------------

const municipalityListSchema = z.array(
  z.object({
    muni_code: z.string(),
    name: z.string(),
    label: z.string(),
    prefecture: z.string(),
    people,
    one: people,
  }),
)

/** まちの一覧の 1 行（名前で探すときに使う）。 */
export type TransitMunicipalityListRow = {
  readonly code: string
  readonly name: string
  readonly label: string
  readonly prefecture: string
  readonly people: number
  readonly one: number
}

/** まちの一覧（`transit_municipality_list` RPC・1,891 行・コードの順）。 */
export async function transitMunicipalityList(): Promise<TransitMunicipalityListRow[]> {
  const rows = municipalityListSchema.parse(await rpc('transit_municipality_list', {}))
  return rows.map(({ muni_code, ...row }) => ({ code: muni_code, ...row }))
}

const officialSchema = z.object({
  name: z.string(),
  listed_on: z.iso.date(),
  gap_areas: z.number().int().nullable(),
  gap_people_k: z.number().int().nullable(),
  watch_areas: z.number().int().nullable(),
  watch_people_k: z.number().int().nullable(),
})

/** 国の一覧表の行（数字の書いてある市区町村だけ）。 */
export type TransitOfficialRow = {
  readonly name: string
  readonly listedOn: string
  readonly gapAreas: number
  readonly gapPeopleThousand: number
  readonly watchAreas: number
  readonly watchPeopleThousand: number
}

function toOfficial(row: z.infer<typeof officialSchema> | null): TransitOfficialRow | null {
  if (row === null) return null
  const { gap_areas, gap_people_k, watch_areas, watch_people_k } = row
  if (
    gap_areas === null ||
    gap_people_k === null ||
    watch_areas === null ||
    watch_people_k === null
  ) {
    return null
  }
  return {
    name: row.name,
    listedOn: row.listed_on,
    gapAreas: gap_areas,
    gapPeopleThousand: gap_people_k,
    watchAreas: watch_areas,
    watchPeopleThousand: watch_people_k,
  }
}

const municipalitySchema = z.looseObject({
  taken_on: z.iso.date(),
  muni_code: z.string(),
  name: z.string(),
  label: z.string(),
  prefecture: z.string(),
  people,
  rail: people,
  many: people,
  booked: people,
  one: people,
  none: people,
  served: people,
  one_flood: people,
  one_timed: people,
  timed_lines: z.number().int(),
  one_weekday: trips,
  one_no_saturday: people.nullable(),
  one_no_sunday: people.nullable(),
  zero: z.enum(['served', 'other']).nullable(),
  few_stops: z.boolean(),
  lines: z.array(
    lineRefSchema.extend({
      days: z.number().int().nullable(),
      one_people: people,
    }),
  ),
  districts: z.array(districtSchema.extend({ line_id: z.string() })),
  cells: cellsSchema,
  official: officialSchema.nullable(),
})

export type TransitMunicipalityRow = {
  readonly takenOn: string
  readonly code: string
  readonly name: string
  readonly label: string
  readonly prefecture: string
  readonly people: number
  readonly byClass: Readonly<Record<TransitClassId, number>>
  readonly served: number
  readonly oneByYear: readonly TransitYearRow[]
  readonly oneFlood: number
  readonly oneTimed: number
  readonly timedLines: number
  readonly oneWeekday: number | null
  readonly oneNoSaturday: number | null
  readonly oneNoSunday: number | null
  readonly zero: 'served' | 'other' | null
  readonly fewStops: boolean
  readonly lines: readonly (TransitLineRefRow & {
    readonly days: number | null
    readonly onePeople: number
  })[]
  readonly districts: readonly (TransitDistrictRow & { readonly lineId: string })[]
  readonly cells: TransitCellKeys
  readonly official: TransitOfficialRow | null
}

type OneLineColumns =
  'oneByYear' | 'oneFlood' | 'oneTimed' | 'oneWeekday' | 'oneNoSaturday' | 'oneNoSunday'

/** 1 路線だけの場所の値。 */
function toOneLine(
  row: z.infer<typeof municipalitySchema>,
): Pick<TransitMunicipalityRow, OneLineColumns> {
  return {
    oneByYear: byYear(row, 'one', 'one75'),
    oneFlood: row.one_flood,
    oneTimed: row.one_timed,
    oneWeekday: row.one_weekday,
    oneNoSaturday: row.one_no_saturday,
    oneNoSunday: row.one_no_sunday,
  }
}

function toMunicipality(row: z.infer<typeof municipalitySchema>): TransitMunicipalityRow {
  const { name, label, prefecture, served, zero } = row
  const { rail, many, booked, one, none } = row
  return {
    ...toOneLine(row),
    ...{ name, label, prefecture, people: row.people, served, zero },
    takenOn: row.taken_on,
    code: row.muni_code,
    byClass: { rail, many, booked, one, none },
    timedLines: row.timed_lines,
    fewStops: row.few_stops,
    lines: row.lines.map((line) => ({
      ...toLineRef(line),
      days: line.days,
      onePeople: line.one_people,
    })),
    districts: row.districts.map((each) => ({ ...toDistrict(each), lineId: each.line_id })),
    cells: toCellKeys(row.cells),
    official: toOfficial(row.official),
  }
}

/** まち 1 つ（`transit_municipality` RPC）。知らないコードは null。 */
export async function transitMunicipality(code: string): Promise<TransitMunicipalityRow | null> {
  const row = await rpc('transit_municipality', { in_muni_code: code })
  return row === null ? null : toMunicipality(municipalitySchema.parse(row))
}

// --- 路線 --------------------------------------------------------------------------------

const lineSchema = z.looseObject({
  ...lineRefSchema.shape,
  taken_on: z.iso.date(),
  stops: z.number().int(),
  days: z.number().int().nullable(),
  first: z.string().nullable(),
  last: z.string().nullable(),
  along: people,
  municipalities: z.array(
    z.object({
      muni_code: z.string(),
      name: z.string(),
      label: z.string(),
      one_people: people,
    }),
  ),
  districts: z.array(districtSchema.extend({ muni_code: z.string() })),
  cells: cellsSchema,
  empty_cells: cellKeys,
})

export type TransitLineRow = TransitLineRefRow & {
  readonly takenOn: string
  readonly stops: number
  readonly days: number | null
  /** どこかの停留所をいちばん早く・遅く出る時刻（HH:MM:SS・24 時を越えると 25:10:00）。 */
  readonly first: string | null
  readonly last: string | null
  readonly along: number
  readonly onlyByYear: readonly TransitYearRow[]
  readonly municipalities: readonly {
    readonly code: string
    readonly name: string
    readonly label: string
    readonly onePeople: number
  }[]
  readonly districts: readonly (TransitDistrictRow & { readonly muniCode: string })[]
  readonly cells: TransitCellKeys
  readonly emptyCells: readonly number[]
}

function toLine(row: z.infer<typeof lineSchema>): TransitLineRow {
  return {
    ...toLineRef(row),
    takenOn: row.taken_on,
    stops: row.stops,
    days: row.days,
    first: row.first,
    last: row.last,
    along: row.along,
    onlyByYear: byYear(row, 'only', 'only75'),
    municipalities: row.municipalities.map(({ muni_code, name, label, one_people }) => ({
      code: muni_code,
      name,
      label,
      onePeople: one_people,
    })),
    districts: row.districts.map((each) => ({ ...toDistrict(each), muniCode: each.muni_code })),
    cells: toCellKeys(row.cells),
    emptyCells: row.empty_cells,
  }
}

/** 路線 1 つ（`transit_line` RPC）。知らない番号は null。 */
export async function transitLine(id: string): Promise<TransitLineRow | null> {
  const row = await rpc('transit_line', { in_id: id })
  return row === null ? null : toLine(lineSchema.parse(row))
}

// --- 場所 --------------------------------------------------------------------------------

const pointSchema = z.object({
  /** 表がまだ空（データを入れる前）なら null。 */
  taken_on: z.iso.date().nullable(),
  row: z.number().int(),
  col: z.number().int(),
  cell: z
    .object({
      kind: transitClassIdSchema,
      lines: z.number().int(),
      booked: z.boolean(),
      inhabited: z.boolean(),
    })
    .nullable(),
  lines: z.array(lineRefSchema.extend({ days: z.number().int().nullable() })),
  stations: z.array(
    z.object({
      grp: z.string(),
      station_name: z.string(),
      prefecture: z.string(),
      dist_m: z.number(),
    }),
  ),
  nearest_home: z
    .object({
      muni_code: z.string(),
      name: z.string(),
      label: z.string(),
      district: z.string(),
      row: z.number().int(),
      col: z.number().int(),
    })
    .nullable(),
})

export type TransitPointRow = {
  readonly takenOn: string
  readonly row: number
  readonly col: number
  /** マスの分け方。null なら、歩いて行ける駅もバス停も見つからない所。 */
  readonly cell: {
    readonly kind: TransitClassId
    readonly lines: number
    readonly booked: boolean
    readonly inhabited: boolean
  } | null
  readonly lines: readonly (TransitLineRefRow & { readonly days: number | null })[]
  readonly stations: readonly {
    readonly grp: string
    readonly stationName: string
    readonly prefecture: string
    readonly distM: number
  }[]
  /** 人の住む、いちばん近いマス（押した所に人が住んでいれば、そのマス）。 */
  readonly nearestHome: {
    readonly code: string
    readonly name: string
    readonly label: string
    readonly district: string
    readonly row: number
    readonly col: number
  } | null
}

function toHome(home: z.infer<typeof pointSchema>['nearest_home']): TransitPointRow['nearestHome'] {
  if (home === null) return null
  const { muni_code: code, name, label, district, row, col } = home
  return { code, name, label, district, row, col }
}

function toPoint(row: z.infer<typeof pointSchema>, takenOn: string): TransitPointRow {
  return {
    takenOn,
    row: row.row,
    col: row.col,
    cell: row.cell,
    lines: row.lines.map((line) => ({ ...toLineRef(line), days: line.days })),
    stations: row.stations.map(({ grp, station_name, prefecture, dist_m }) => ({
      grp,
      stationName: station_name,
      prefecture,
      distM: dist_m,
    })),
    nearestHome: toHome(row.nearest_home),
  }
}

/**
 * 場所 1 つ（`transit_point` RPC・経度緯度）。日本の範囲の外は DB が断る（DbError）。まだデータが入っていなければ null
 * （空の表を引いて「見つからない」と答えない）。
 */
export async function transitPoint(lon: number, lat: number): Promise<TransitPointRow | null> {
  const row = pointSchema.parse(await rpc('transit_point', { in_lon: lon, in_lat: lat }))
  return row.taken_on === null ? null : toPoint(row, row.taken_on)
}

// --- 使った時刻表 --------------------------------------------------------------------------

const timetableSchema = z.object({
  source: z.enum(['odpt', 'repo', 'site', 'flex']),
  operator: z.string(),
  name: z.string(),
  license: z.string(),
  license_url: z.string(),
  credit_url: z.string().nullable(),
  page: z.string(),
  valid_to: z.iso.date().nullable(),
  fetched_at: z.iso.datetime({ offset: true }),
  booked_only: z.boolean(),
})

/** 使った時刻表 1 つ。 */
export type TransitTimetableRow = {
  readonly source: z.infer<typeof timetableSchema>['source']
  readonly operator: string
  readonly name: string
  readonly license: string
  readonly licenseUrl: string
  readonly creditUrl: string | null
  readonly page: string
  readonly validTo: string | null
  /** 取った日時（ISO 8601）。 */
  readonly fetchedAt: string
  readonly bookedOnly: boolean
}

/** 使った時刻表の一覧（`transit_source_list` RPC・事業者の名前の順）。 */
export async function transitTimetables(): Promise<TransitTimetableRow[]> {
  const rows = z.array(timetableSchema).parse(await rpc('transit_source_list', {}))
  return rows.map((row) => ({
    source: row.source,
    operator: row.operator,
    name: row.name,
    license: row.license,
    licenseUrl: row.license_url,
    creditUrl: row.credit_url,
    page: row.page,
    validTo: row.valid_to,
    fetchedAt: row.fetched_at,
    bookedOnly: row.booked_only,
  }))
}

/**
 * `src/db/transit.ts`（2026-12-31）：RPC の名前と引数、DB の行の写し方。
 *
 * SQL の関数（`supabase/migrations/20261231200000_transit.sql`）は引数を名前で受ける（PostgREST）。1 文字でも違えると関数が
 * 見つからないので、ここで名前ごと固定する。値そのものは `pipeline/golden_transit_test.py` が本物の DB で確かめる。
 *
 * - 年を付けた列（`one_2025`・`one75_2025`…）を年の並びにまとめる・1 つでも欠けたら落とす
 * - 人のいない分け方は空の配列・知らない分け方は落とす
 * - 国の一覧表に数字の無い市区町村は null
 * - 知らないコードと番号は null（DB が null を返す）
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { DbError } from '@/db/client'

const client = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn() }))

vi.mock('@/db/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/db/client')>()
  return { ...actual, db: () => client }
})

const {
  transitLine,
  transitMunicipality,
  transitMunicipalityList,
  transitOverview,
  transitPoint,
  transitTimetables,
} = await import('@/db/transit')

const YEARS = [2025, 2030, 2035, 2040, 2045, 2050]
const yearColumns = (all: string, over75: string) =>
  Object.fromEntries(
    YEARS.flatMap((year, index) => [
      [`${all}_${year}`, 100 - index],
      [`${over75}_${year}`, 10 - index],
    ]),
  )

const RAW_LINE = {
  id: 'c3f2b3be20',
  operator: '高知西南交通',
  name: '足摺線',
  source: 'timetable',
  bundled: false,
  checked_on: null,
  weekday: 9,
  saturday: 9,
  sunday: 8,
}

const RAW_DISTRICT = {
  district: '中浜',
  people_2025: 368.723,
  people75_2025: 168.395,
  people_2050: 144.773,
  people75_2050: 70.861,
  flood: 0,
  km2: 0.811,
  cells: 12,
  weekday: 9,
  saturday: 9,
  sunday: 8,
  row: 15724,
  col: 10548,
}

const RAW_OFFICIAL = {
  muni_code: '39209',
  name: '土佐清水市',
  listed_on: '2026-05-15',
  gap_areas: 0,
  gap_running: 0,
  gap_preparing: 0,
  gap_considering: 0,
  gap_people_k: 0,
  gap_km2: 0,
  watch_areas: 1,
  watch_people_k: 11,
  watch_km2: 267,
  planned: true,
}

const RAW_TOWN = {
  taken_on: '2026-12-27',
  muni_code: '39209',
  name: '土佐清水市',
  label: '高知県土佐清水市',
  prefecture: '高知県',
  people: 10962,
  people75: 3752.675,
  rail: 0,
  many: 3888.478,
  booked: 3724.056,
  one: 3072.727,
  none: 276.739,
  booked_only: 1066.928,
  served: 9618.333,
  ...yearColumns('one', 'one75'),
  one_flood: 0,
  one_timed: 3072.727,
  timed_lines: 3,
  one_weekday: 5,
  one_no_saturday: 0,
  one_no_sunday: 0,
  zero: null,
  few_stops: false,
  lines: [{ ...RAW_LINE, days: 5, first: '06:15:00', last: '20:54:00', one_people: 1051.537 }],
  districts: [{ ...RAW_DISTRICT, line_id: 'c3f2b3be20' }],
  cells: { one: [1571210554, 1572410548], many: [1573410543] },
  official: RAW_OFFICIAL,
}

const answers = (data: unknown) => client.rpc.mockResolvedValue({ data, error: null })

afterEach(() => vi.clearAllMocks())

describe('まち（transit_municipality）', () => {
  it('コードを名前つきの引数で渡し、camelCase に写す', async () => {
    answers(RAW_TOWN)
    const town = await transitMunicipality('39209')
    expect(client.rpc).toHaveBeenCalledWith('transit_municipality', { in_muni_code: '39209' })
    expect(town).toMatchObject({
      takenOn: '2026-12-27',
      code: '39209',
      byClass: { rail: 0, many: 3888.478, booked: 3724.056, one: 3072.727, none: 276.739 },
      timedLines: 3,
      lines: [{ id: 'c3f2b3be20', checkedOn: null, days: 5, onePeople: 1051.537 }],
      districts: [{ district: '中浜', lineId: 'c3f2b3be20', people: 368.723, people75: 168.395 }],
      official: { name: '土佐清水市', gapAreas: 0, watchAreas: 1, watchPeopleThousand: 11 },
    })
  })

  it('年を付けた列を、年の並びにまとめる', async () => {
    answers(RAW_TOWN)
    const town = await transitMunicipality('39209')
    expect(town?.oneByYear).toEqual(
      YEARS.map((year, index) => ({ year, people: 100 - index, people75: 10 - index })),
    )
  })

  it('年の列が 1 つでも欠けたら落とす（黙って 0 人にしない）', async () => {
    const { one75_2050: _missing, ...rest } = { one75_2050: 0, ...RAW_TOWN }
    answers(rest)
    await expect(transitMunicipality('39209')).rejects.toThrow()
  })

  it('人のいない分け方は空・知らない分け方は落とす', async () => {
    answers(RAW_TOWN)
    const town = await transitMunicipality('39209')
    expect(town?.cells).toEqual({
      rail: [],
      many: [1573410543],
      booked: [],
      one: [1571210554, 1572410548],
      none: [],
    })
    answers({ ...RAW_TOWN, cells: { ferry: [1] } })
    await expect(transitMunicipality('39209')).rejects.toThrow()
  })

  it('国の一覧表に数字の無い市区町村（すべて null）は null', async () => {
    const blank = Object.fromEntries(
      Object.entries(RAW_OFFICIAL).map(([name, value]) => [
        name,
        ['muni_code', 'name', 'listed_on'].includes(name) ? value : null,
      ]),
    )
    answers({ ...RAW_TOWN, official: blank })
    expect((await transitMunicipality('39209'))?.official).toBeNull()
  })

  it('知らないコードは null', async () => {
    answers(null)
    expect(await transitMunicipality('99999')).toBeNull()
  })
})

describe('路線（transit_line）', () => {
  const raw = {
    ...RAW_LINE,
    taken_on: '2026-12-27',
    stops: 170,
    days: 5,
    first: '06:15:00',
    last: '20:54:00',
    along: 10043.58,
    far: 7302.316,
    towns: 2,
    ...yearColumns('only', 'only75'),
    municipalities: [
      {
        muni_code: '39209',
        name: '土佐清水市',
        label: '高知県土佐清水市',
        cells: 177,
        one_people: 1051.537,
      },
    ],
    districts: [{ ...RAW_DISTRICT, muni_code: '39209' }],
    cells: { one: [1572410548] },
    empty_cells: [1572510549],
  }

  it('番号を名前つきの引数で渡し、camelCase に写す', async () => {
    answers(raw)
    const line = await transitLine('c3f2b3be20')
    expect(client.rpc).toHaveBeenCalledWith('transit_line', { in_id: 'c3f2b3be20' })
    expect(line).toMatchObject({
      along: 10043.58,
      onlyByYear: YEARS.map((year, index) => ({ year, people: 100 - index, people75: 10 - index })),
      municipalities: [{ code: '39209', onePeople: 1051.537 }],
      districts: [{ muniCode: '39209', district: '中浜' }],
      emptyCells: [1572510549],
    })
  })

  it('知らない番号は null', async () => {
    answers(null)
    expect(await transitLine('0000000000')).toBeNull()
  })
})

describe('場所（transit_point）', () => {
  const raw = {
    taken_on: '2026-12-27',
    row: 15712,
    col: 10554,
    cell: { kind: 'one', lines: 1, booked: false, inhabited: true },
    lines: [{ ...RAW_LINE, days: 5 }],
    stations: [
      {
        grp: '具同#0',
        station_name: '具同',
        prefecture: '高知県',
        lon: 132.9,
        lat: 32.9,
        dist_m: 27742.5,
      },
    ],
    nearest_home: {
      muni_code: '39209',
      name: '土佐清水市',
      label: '高知県土佐清水市',
      district: '松尾',
      row: 15712,
      col: 10554,
    },
  }

  it('経度・緯度を名前つきの引数で渡し、camelCase に写す', async () => {
    answers(raw)
    const point = await transitPoint(132.98, 32.73)
    expect(client.rpc).toHaveBeenCalledWith('transit_point', { in_lon: 132.98, in_lat: 32.73 })
    expect(point).toMatchObject({
      cell: { kind: 'one', inhabited: true },
      stations: [{ grp: '具同#0', stationName: '具同', distM: 27742.5 }],
      nearestHome: { code: '39209', district: '松尾' },
    })
  })

  it('表がまだ空（データを入れる前）なら null（「見つからない」と答えない）', async () => {
    answers({ ...raw, taken_on: null, cell: null, lines: [], nearest_home: null })
    expect(await transitPoint(132.98, 32.73)).toBeNull()
  })

  it('何も無い所（cell と近くのまちが null）も読める', async () => {
    answers({ ...raw, cell: null, lines: [], nearest_home: null })
    expect(await transitPoint(142.9, 43.5)).toMatchObject({ cell: null, nearestHome: null })
  })
})

describe('一覧と全国', () => {
  it('まちの一覧', async () => {
    answers([
      {
        muni_code: '01101',
        name: '札幌市中央区',
        label: '北海道札幌市中央区',
        prefecture: '北海道',
        people: 257249,
        one: 545.699,
      },
    ])
    expect(await transitMunicipalityList()).toEqual([
      {
        code: '01101',
        name: '札幌市中央区',
        label: '北海道札幌市中央区',
        prefecture: '北海道',
        people: 257249,
        one: 545.699,
      },
    ])
    expect(client.rpc).toHaveBeenCalledWith('transit_municipality_list', {})
  })

  it('全国：まだデータが入っていなければ null', async () => {
    answers(null)
    expect(await transitOverview()).toBeNull()
    expect(client.rpc).toHaveBeenCalledWith('transit_overview', {})
  })

  it('使った時刻表：事業者のページと有効期間は、無いことがある', async () => {
    answers([
      {
        source: 'site',
        operator: '大洲市',
        name: '大洲市',
        license: 'CC BY 4.0',
        license_url: 'https://example.invalid/license',
        credit_url: null,
        page: 'https://example.invalid/page',
        valid_from: null,
        valid_to: null,
        fetched_at: '2026-12-28T04:36:10+09:00',
        booked_only: false,
        basis: 'window',
        stops: 37,
        lines: 1,
      },
    ])
    expect(await transitTimetables()).toMatchObject([
      { source: 'site', creditUrl: null, validTo: null, fetchedAt: '2026-12-28T04:36:10+09:00' },
    ])
  })

  it('DB の失敗は DbError（ルートが 502 にする）', async () => {
    client.rpc.mockResolvedValue({ data: null, error: { message: 'timeout', code: '57014' } })
    await expect(transitOverview()).rejects.toBeInstanceOf(DbError)
  })
})

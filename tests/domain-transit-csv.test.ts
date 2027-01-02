/**
 * 地区の一覧の並べ方と CSV（`src/domain/transit/{district-order,csv}.ts`・2026-12-31・PR-3）。
 */

import { describe, expect, it } from 'vitest'
import { type DistrictsFile, districtsCsv, districtsCsvName } from '@/domain/transit/csv'
import { districtListOf } from '@/domain/transit/district-list'
import { districtsInOrder, fewestTripsOf } from '@/domain/transit/district-order'
import { municipalityOf } from '@/domain/transit/municipality'
import { type DistrictOrder, type DistrictQuery, type TransitDistrict } from '@/shared/transit'
import { type TransitMunicipalityRow } from '@/db/transit'
import { KUBOTSU, townDistrict, townLine, townRow } from './fixtures/transit'

/** 表計算ソフトが読むのと同じ読み方（RFC 4180）。 */
function cellsOf(text: string): string[][] {
  const rows: string[][] = [[]]
  const pattern = /("(?:[^"]|"")*"|[^,\r\n]*)(,|\r\n|$)/gy
  for (const [, raw = '', end] of text.matchAll(pattern)) {
    rows.at(-1)?.push(raw.startsWith('"') ? raw.slice(1, -1).replaceAll('""', '"') : raw)
    if (end === '\r\n') rows.push([])
    if (end === '') break
  }
  return rows
}

function district(over: Partial<TransitDistrict>): TransitDistrict {
  const [base] = municipalityOf(townRow()).districts
  if (base === undefined) throw new Error('見本に地区が無い')
  return { ...base, ...over }
}

function lineOf(weekday: number | null): TransitDistrict['lines'][number] {
  const [base] = district({}).lines
  if (base === undefined) throw new Error('見本に路線が無い')
  return { ...base, trips: { ...base.trips, weekday } }
}

const share = (value: number): TransitDistrict['over75'] => ({
  people: 1,
  peopleJa: '1 人',
  share: value,
  shareJa: `${value * 100}%`,
})

describe('並べ方', () => {
  const list = [
    district({ nameJa: 'い', people: 200, over75: share(0.2), lines: [lineOf(9), lineOf(3)] }),
    district({ nameJa: 'は', people: 100, over75: share(0.4), lines: [lineOf(5)] }),
    district({ nameJa: 'に', people: 50, over75: share(0.1), lines: [lineOf(5)] }),
    district({ nameJa: 'ろ', people: 300, over75: share(0.4), lines: [lineOf(null)] }),
  ]
  const names = (order: DistrictOrder) => districtsInOrder(list, order).map(({ nameJa }) => nameJa)

  it('人の多い順・75 歳以上の割合の高い順（同じなら人の多い順）', () => {
    expect(names('people')).toEqual(['ろ', 'い', 'は', 'に'])
    expect(names('over75')).toEqual(['ろ', 'は', 'い', 'に'])
  })

  it('平日の本数の少ない順：いちばん少ない路線で見て、分からない地区は最後', () => {
    expect(names('trips')).toEqual(['い', 'は', 'に', 'ろ'])
    expect(list.map(fewestTripsOf)).toEqual([3, 5, 5, null])
  })

  it('平日の本数の多い順：いちばん多い路線で見て、分からない地区は、ここでも最後', () => {
    expect(names('mostTrips')).toEqual(['い', 'は', 'に', 'ろ'])
    const busy = district({ nameJa: 'へ', people: 1, lines: [lineOf(10)] })
    expect(districtsInOrder([...list, busy], 'mostTrips')[0]?.nameJa).toBe('へ')
  })

  it('2050 年の推計の多い順・洪水の想定区域に住む人の多い順', () => {
    const some = [
      district({ nameJa: 'い', people: 10, people2050: 5, flood: 0 }),
      district({ nameJa: 'ろ', people: 5, people2050: 4, flood: 3 }),
      district({ nameJa: 'は', people: 4, people2050: 9, flood: 3 }),
    ]
    const ordered = (order: DistrictOrder) => districtsInOrder(some, order).map((d) => d.nameJa)
    expect(ordered('future')).toEqual(['は', 'い', 'ろ'])
    expect(ordered('flood')).toEqual(['ろ', 'は', 'い'])
  })

  it('0 本（平日は来ない）は「分からない」ではなく、いちばん少ない', () => {
    const zero = district({ nameJa: 'ほ', people: 1, lines: [lineOf(0)] })
    expect(districtsInOrder([...list, zero], 'trips')[0]?.nameJa).toBe('ほ')
  })

  it('もとの一覧は変えない', () => {
    const given = [...list].reverse()
    const before = given.map(({ nameJa }) => nameJa)
    for (const order of ['people', 'over75', 'trips', 'mostTrips'] as const) {
      expect(districtsInOrder(given, order).map(({ nameJa }) => nameJa)).not.toEqual(before)
      expect(given.map(({ nameJa }) => nameJa)).toEqual(before)
    }
  })
})

describe('CSV', () => {
  const fileOf = (row: TransitMunicipalityRow, query: DistrictQuery = {}): DistrictsFile => ({
    municipality: municipalityOf(row),
    list: districtListOf(row, query),
  })
  const csvOf = (row: TransitMunicipalityRow, query: DistrictQuery = {}) =>
    cellsOf(districtsCsv(fileOf(row, query)).slice(1))

  it('BOM つき・CRLF・最後も改行で終わる（表計算ソフトが文字化けせずに開く）', () => {
    const text = districtsCsv(fileOf(townRow()))
    expect(text.startsWith('﻿都道府県,市区町村,')).toBe(true)
    expect(text.endsWith('\r\n')).toBe(true)
    expect(text.replaceAll('\r\n', '')).not.toMatch(/[\r\n]/)
  })

  it('1 地区 1 行（人の多い順）で、数は単位の無い数', () => {
    const town = municipalityOf(townRow())
    const [header = [], ...rows] = csvOf(townRow())
    const body = rows.slice(0, -1) // 最後の改行のあとの空の行
    expect(body).toHaveLength(town.districts.length)
    expect(body.every((row) => row.length === header.length)).toBe(true)
    const cell = (name: string, row = 0) => body[row]?.[header.indexOf(name)]
    const [first] = town.districts
    expect(cell('市区町村コード')).toBe('39209')
    expect(cell('地区')).toBe(first?.nameJa)
    expect(cell('住んでいる人（2025年）')).toBe(String(first?.people))
    expect(cell('うち75歳以上（2025年）')).toBe(String(first?.over75.people))
    expect(cell('住んでいる人（2050年）')).toBe(String(first?.people2050))
    expect(cell('うち洪水の浸水想定区域に住む人')).toBe(String(first?.flood))
    expect(cell('人の住むマスの面積（km2）')).toBe(String(first?.areaKm2))
    expect(cell('平日の本数（片道）')).toBe(first?.weekdayTripsJa)
    expect(cell('路線の根拠')).toContain('時刻表（2026 年 12 月 27 日に取得）')
  })

  it('注意と出典を、どの行にも添える（一部だけ写しても離れない）', () => {
    const [header = [], ...rows] = csvOf(townRow())
    const notes = rows.slice(0, -1).map((row) => row[header.length - 1])
    expect(header.at(-1)).toBe('注意と出典')
    for (const note of notes) {
      expect(note).toContain('住んでいる人の数')
      expect(note).toContain('廃止の予定でもない')
      expect(note).toContain('公共交通オープンデータセンター')
    }
  })

  it('カンマと引用符の入った名前は引用し、式に見える名前は文字のままにする', () => {
    const line = townLine({ name: 'A線,"急行"', operator: '=HYPERLINK("x")' })
    const [header = [], row = []] = csvOf(
      townRow({
        lines: [line],
        districts: [townDistrict({ lineId: line.id, district: '+1丁目' })],
      }),
    )
    expect(row[header.indexOf('来る路線')]).toBe('A線,"急行"')
    expect(row[header.indexOf('運行する会社・市町村')]).toBe('\'=HYPERLINK("x")')
    expect(row[header.indexOf('地区')]).toBe("'+1丁目")
  })

  it('カンマだけの名前も引用する（列がずれない）', () => {
    const line = townLine({ name: '北線,南線' })
    const [header = [], row = []] = csvOf(
      townRow({ lines: [line], districts: [townDistrict({ lineId: line.id })] }),
    )
    expect(row).toHaveLength(header.length)
    expect(row[header.indexOf('来る路線')]).toBe('北線,南線')
  })

  it('路線の根拠は、その地区に来る路線のものだけ', () => {
    const near = townLine()
    const far = townLine({ id: 'ffffffffff', source: 'national', checkedOn: null })
    const [header = [], row = []] = csvOf(
      townRow({ lines: [near, far], districts: [townDistrict({ lineId: near.id })] }),
    )
    expect(row[header.indexOf('路線の根拠')]).toBe('時刻表（2026 年 12 月 27 日に取得）')
  })

  it('場所によって違う路線が来る地区は、1 つの欄に並べる（同じ会社は 1 回だけ）', () => {
    const [a, b] = [
      townLine({ id: 'aaaaaaaaaa', name: '足摺線' }),
      townLine({ id: 'bbbbbbbbbb', name: '窪津線' }),
    ]
    const districts = [a, b].map((line, index) =>
      townDistrict({ lineId: line.id, district: '足摺岬', people: 100 - index }),
    )
    const [header = [], ...rows] = csvOf(townRow({ lines: [a, b], districts }))
    expect(rows).toHaveLength(2) // 1 地区と、最後の空の行
    expect(rows[0]?.[header.indexOf('来る路線')]).toBe('足摺線／窪津線')
    expect(rows[0]?.[header.indexOf('運行する会社・市町村')]).toBe('高知西南交通')
  })

  it('1 路線だけの地区が無いまちは、見出しだけ', () => {
    const [header, ...rest] = csvOf(townRow({ districts: [] }))
    expect(header?.length).toBeGreaterThan(10)
    expect(rest).toEqual([['']])
  })

  it('保存する名前に、まちと、時刻表を取った日を入れる', () => {
    expect(districtsCsvName(fileOf(townRow()))).toBe(
      'バスが1路線だけの地区_土佐清水市_2026-12-27.csv',
    )
  })

  it('下書きと同じ条件で絞れて、条件を名前と行の注意に書く', () => {
    const query: DistrictQuery = { maxTrips: 5, order: 'trips' }
    const [header = [], ...rows] = csvOf(townRow(), query)
    expect(rows).toHaveLength(2) // 1 地区と、最後の空の行
    expect(rows[0]?.[header.indexOf('地区')]).toBe('グリーンハイツ')
    expect(rows[0]?.[header.indexOf('来る路線')]).toBe(KUBOTSU.name)
    expect(rows[0]?.at(-1)).toMatch(/^条件：平日の本数が片道 5 本以下。人は国の将来推計人口/)
    expect(districtsCsvName(fileOf(townRow(), query))).toBe(
      'バスが1路線だけの地区_土佐清水市_条件つき_2026-12-27.csv',
    )
  })

  it('本数の分からない地区を外した一覧には、外した数を、行の注意に書く', () => {
    const untimed = { weekday: null, saturday: null, sunday: null }
    const districts = [townDistrict({ weekday: 3 }), townDistrict({ district: '松尾', ...untimed })]
    const [, first] = csvOf(townRow({ districts }), { maxTrips: 5 })
    expect(first?.at(-1)).toMatch(
      /^条件：平日の本数が片道 5 本以下。本数の分からない地区が 1 か所あり、この中には入っていません（.+）。人は国の/,
    )
  })

  it('「2 地区だけ」と頼まれた一覧は、全部のうちのいくつかだと、名前と行の注意に書く', () => {
    const query: DistrictQuery = { limit: 2 }
    const [, ...rows] = csvOf(townRow(), query)
    expect(rows).toHaveLength(3) // 2 地区と、最後の空の行
    expect(rows[0]?.at(-1)).toMatch(/^3 地区のうち、人の多い順に 2 地区。人は国の将来推計人口/)
    expect(districtsCsvName(fileOf(townRow(), query))).toBe(
      'バスが1路線だけの地区_土佐清水市_人の多い順に2地区_2026-12-27.csv',
    )
    const both = fileOf(townRow(), { limit: 1, sunday: 'some' })
    expect(districtsCsvName(both)).toContain('_条件つき_人の多い順に1地区_')
  })

  it('地区の一部の人だけを数えた一覧には、地区の全部の人の列を足す（全部を数えた行は、同じ数）', () => {
    const lines = [KUBOTSU, townLine()]
    const districts = [
      townDistrict({ district: '足摺岬', lineId: KUBOTSU.id, people: 300, weekday: 5 }),
      townDistrict({ district: '足摺岬', people: 200, weekday: 9 }),
      townDistrict({ district: '中浜', lineId: KUBOTSU.id, people: 100, weekday: 5 }),
    ]
    const whole = '地区の全部の人（条件に合わない路線の来る所もふくむ・2025年）'
    const [header = [], ...rows] = csvOf(townRow({ lines, districts }), { maxTrips: 5 })
    const columns = ['地区', '住んでいる人（2025年）', whole].map((name) => header.indexOf(name))
    expect(rows.slice(0, 2).map((row) => columns.map((at) => row[at]))).toEqual([
      ['足摺岬', '300', '500'],
      ['中浜', '100', '100'],
    ])
    expect(rows[0]).toHaveLength(header.length)
    // 全部を数えた一覧には、足さない
    expect(csvOf(townRow({ lines, districts }))[0]).not.toContain(whole)
  })

  it('わけの欄は、下書きの 1 行と同じ', () => {
    const [header = [], row = []] = csvOf(townRow())
    expect(row[header.indexOf('わけ')]).toBe('バスは「窪津線」だけ・平日は片道 5 本・75 歳以上 22%')
  })
})

/**
 * `GET /api/transit/*`（バスが 1 路線だけの場所・2026-12-31・`docs/transit_data.md` §10）を、DB のラッパを差し替えて確かめる。
 *
 * - 正しい入力 → 契約（`src/shared/transit.ts`）どおりの応答・1 時間キャッシュ（時刻表を取り直したら、その日のうちに替わる）
 * - 形の違う入力は 400（DB は引かない）・知らないコードと番号は 404・データが入っていなければ 404・DB の失敗は 502
 * - まちを名前で探す：近い順、同じなら大きな市から（1 路線だけの場所の人の数の順には並べない）
 * - どの応答にも、公共交通オープンデータセンターのデータを使うときの断り（提供元・取った日・正確さ・問い合わせ先）が付く
 * - 地区の一覧の CSV（2026-12-31・PR-3）
 * - 条件で絞った地区の一覧（JSON と CSV が同じ条件・同じ中身・2027-01-01・PR-4）
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { DbError } from '@/db/client'
import { CACHE } from '@/lib/http'
import { CONTACT_EMAIL } from '@/shared/contact'
import {
  transitDistrictListSchema,
  transitLineSchema,
  transitMunicipalitySchema,
  transitMunicipalitySearchSchema,
  transitNationSchema,
  transitPointSchema,
  transitTimetablesSchema,
} from '@/shared/transit'
import { lineRow, overviewRow, pointRow, timetableRow, townRow } from './fixtures/transit'

const noticesSchema = z.object({ noticesJa: z.array(z.string()) })

const db = vi.hoisted(() => ({
  transitOverview: vi.fn(),
  transitMunicipalityList: vi.fn(),
  transitMunicipality: vi.fn(),
  transitLine: vi.fn(),
  transitPoint: vi.fn(),
  transitTimetables: vi.fn(),
}))

vi.mock('@/db/transit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/db/transit')>()
  return { ...actual, ...db }
})

const nation = await import('@/app/api/transit/route')
const search = await import('@/app/api/transit/municipalities/route')
const municipality = await import('@/app/api/transit/municipalities/[code]/route')
const districts = await import('@/app/api/transit/municipalities/[code]/districts.csv/route')
const districtList = await import('@/app/api/transit/municipalities/[code]/districts/route')
const line = await import('@/app/api/transit/lines/[id]/route')
const point = await import('@/app/api/transit/point/route')
const sources = await import('@/app/api/transit/sources/route')
const { clearMunicipalityCache, MUNICIPALITY_HITS_LIMIT } = await import('@/domain/transit/search')

const listed = (
  code: string,
  prefecture: string,
  name: string,
  one = 100,
  people: number = 1_000,
) => ({
  code,
  name,
  label: `${prefecture}${name}`,
  prefecture,
  people,
  one,
})

const LIST = [
  listed('13206', '東京都', '府中市'),
  listed('14101', '神奈川県', '横浜市鶴見区', 900),
  listed('14105', '神奈川県', '横浜市南区'),
  listed('14109', '神奈川県', '横浜市港北区', 11.7),
  listed('14153', '神奈川県', '相模原市南区', 999),
  listed('12224', '千葉県', '鎌ケ谷市'),
  listed('34208', '広島県', '府中市', 999),
  listed('34302', '広島県', '府中町'),
  listed('01101', '北海道', '札幌市中央区'),
  listed('22212', '静岡県', '焼津市'),
  listed('23208', '愛知県', '津島市'),
  listed('24201', '三重県', '津市'),
  listed('27127', '大阪府', '大阪市北区'),
  listed('39201', '高知県', '高知市'),
  listed('39405', '高知県', '檮原町'),
]

const url = (path: string) => new Request(`http://localhost${path}`)
const getTown = (code: string) =>
  municipality.GET(url(`/api/transit/municipalities/${encodeURIComponent(code)}`), {
    params: Promise.resolve({ code }),
  })
const getCsv = (code: string, query = '') =>
  districts.GET(
    url(`/api/transit/municipalities/${encodeURIComponent(code)}/districts.csv${query}`),
    { params: Promise.resolve({ code }) },
  )
const getDistricts = (code: string, query = '') =>
  districtList.GET(
    url(`/api/transit/municipalities/${encodeURIComponent(code)}/districts${query}`),
    { params: Promise.resolve({ code }) },
  )
const getLine = (id: string) =>
  line.GET(url(`/api/transit/lines/${encodeURIComponent(id)}`), {
    params: Promise.resolve({ id }),
  })

beforeEach(() => {
  clearMunicipalityCache()
  Object.values(db).forEach((mock) => mock.mockReset())
  db.transitOverview.mockResolvedValue(overviewRow())
  db.transitMunicipalityList.mockResolvedValue(LIST)
  db.transitMunicipality.mockImplementation(async (code: string) =>
    code === '39209' ? townRow() : null,
  )
  db.transitLine.mockImplementation(async (id: string) => (id === 'c3f2b3be20' ? lineRow() : null))
  db.transitPoint.mockResolvedValue(pointRow())
  db.transitTimetables.mockResolvedValue([timetableRow()])
})

describe('正しい入力', () => {
  it.each([
    ['全国', () => nation.GET(), transitNationSchema],
    ['まち', () => getTown('39209'), transitMunicipalitySchema],
    ['路線', () => getLine('c3f2b3be20'), transitLineSchema],
    ['まちの地区の一覧', () => getDistricts('39209'), transitDistrictListSchema],
    ['場所', () => point.GET(url('/api/transit/point?lon=132.983&lat=32.735')), transitPointSchema],
    ['使った時刻表', () => sources.GET(), transitTimetablesSchema],
    [
      'まちを探す',
      () => search.GET(url('/api/transit/municipalities?q=高知')),
      transitMunicipalitySearchSchema,
    ],
  ])('%s：契約どおりの応答を 1 時間キャッシュする', async (_name, get, schema) => {
    const response = await get()
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe(CACHE.hour)
    expect(schema.safeParse(await response.json()).error).toBeUndefined()
  })

  it.each([
    ['全国', () => nation.GET()],
    ['まち', () => getTown('39209')],
    ['まちの地区の一覧', () => getDistricts('39209', '?maxTrips=5')],
    ['路線', () => getLine('c3f2b3be20')],
    ['場所', () => point.GET(url('/api/transit/point?lon=132.983&lat=32.735'))],
    ['使った時刻表', () => sources.GET()],
  ])('%s：公共交通オープンデータの決まりの断りが、4 つともそろう', async (_name, get) => {
    const { noticesJa } = noticesSchema.parse(await (await get()).json())
    const all = noticesJa.join('')
    expect(all).toContain('公共交通オープンデータセンターにおいて提供される')
    expect(all).toContain('2026 年 12 月 27 日に取得')
    expect(all).toContain('必ずしも正確・完全なものとは限りません')
    expect(all).toContain('公共交通事業者への直接の問合せは行わないでください')
    expect(all).toContain(CONTACT_EMAIL)
  })

  it('地区の一覧の CSV：保存する名前と、1 時間のキャッシュ', async () => {
    const response = await getCsv('39209')
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toBe('text/csv; charset=utf-8')
    expect(response.headers.get('Cache-Control')).toBe(CACHE.hour)
    const disposition = response.headers.get('Content-Disposition') ?? ''
    expect(disposition).toContain('attachment; filename="districts-39209.csv"')
    const name = /filename\*=UTF-8''(\S+)$/.exec(disposition)?.[1] ?? ''
    expect(decodeURIComponent(name)).toBe('バスが1路線だけの地区_土佐清水市_2026-12-27.csv')
    // Response.text() は BOM を落とすので、はじめの 3 バイトを見る
    const bytes = new Uint8Array(await response.arrayBuffer())
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
    expect(new TextDecoder().decode(bytes)).toContain('グリーンハイツ')
  })

  it('条件で絞った地区の一覧：条件の言い方・合計・そのまま出せる文・わけ', async () => {
    const response = await getDistricts('39209', '?maxTrips=5&order=trips')
    const list = transitDistrictListSchema.parse(await response.json())
    expect(list).toMatchObject({
      ...{ code: '39209', total: 1, conditionsJa: '平日の本数が片道 5 本以下', order: 'trips' },
    })
    expect(list.districts.map(({ nameJa }) => nameJa)).toEqual(['グリーンハイツ'])
    expect(list.districts[0]?.reasonJa).toContain('「窪津線」だけ')
    expect(list.summaryJa.length).toBeGreaterThan(0)
    expect(list.draftJa.length).toBeGreaterThan(0)
  })

  it('同じ条件なら、CSV の地区も同じ', async () => {
    const query = `?${new URLSearchParams([
      ['district', '中浜'],
      ['district', '松尾'],
      ['minPeople', '300'],
      ['maxPeople', '400'],
      ['minTrips', '9'],
    ]).toString()}`
    const list = transitDistrictListSchema.parse(await (await getDistricts('39209', query)).json())
    const csv = await (await getCsv('39209', query)).text()
    expect(list.districts.map(({ nameJa }) => nameJa)).toEqual(['中浜'])
    expect(csv).toContain('中浜')
    for (const other of ['松尾', 'グリーンハイツ']) {
      expect(csv.split('\r\n').some((row) => row.startsWith(other))).toBe(false)
    }
  })

  it('場所は、受け取った経度・緯度をそのまま DB に渡す', async () => {
    await point.GET(url('/api/transit/point?lon=132.983&lat=32.735'))
    expect(db.transitPoint).toHaveBeenCalledWith(132.983, 32.735)
  })
})

describe('形の違う入力は 400（DB は引かない）', () => {
  it.each(['3920', '392099', '3920a', '', '３９２０９'])('まちのコード「%s」', async (code) => {
    expect((await getTown(code)).status).toBe(400)
    expect((await getCsv(code)).status).toBe(400)
    expect((await getDistricts(code)).status).toBe(400)
    expect(db.transitMunicipality).not.toHaveBeenCalled()
  })

  it.each(['maxTrips=abc', 'maxTrips=-1', 'minOver75=101', 'sunday=0', 'order=best', 'limit=0'])(
    '地区の一覧の条件「%s」',
    async (condition) => {
      expect((await getDistricts('39209', `?${condition}`)).status).toBe(400)
      expect((await getCsv('39209', `?${condition}`)).status).toBe(400)
      expect(db.transitMunicipality).not.toHaveBeenCalled()
    },
  )

  it.each(['c3f2b3be2', 'c3f2b3be200', 'C3F2B3BE20', 'g3f2b3be20', ''])(
    '路線の番号「%s」',
    async (id) => {
      expect((await getLine(id)).status).toBe(400)
      expect(db.transitLine).not.toHaveBeenCalled()
    },
  )

  it.each([
    'lon=121.99&lat=35',
    'lon=154.01&lat=35',
    'lon=139&lat=19.99',
    'lon=139&lat=46.01',
    'lon=139',
    'lat=35',
    'lon=&lat=35',
    'lon=abc&lat=35',
    '',
  ])('場所「%s」', async (query) => {
    expect((await point.GET(url(`/api/transit/point?${query}`))).status).toBe(400)
    expect(db.transitPoint).not.toHaveBeenCalled()
  })

  it.each(['', '?q=', '?q=%20%E3%80%80', `?q=${'%E3%81%82'.repeat(31)}`])(
    'まちを探す言葉「%s」',
    async (query) => {
      expect((await search.GET(url(`/api/transit/municipalities${query}`))).status).toBe(400)
      expect(db.transitMunicipalityList).not.toHaveBeenCalled()
    },
  )
})

describe('見つからない・読めない', () => {
  it('知らないコードは 404（政令指定都市は区ごとだと添える）', async () => {
    const response = await getTown('14100')
    expect(response.status).toBe(404)
    expect(JSON.stringify(await response.json())).toContain('政令指定都市は区ごと')
    expect((await getCsv('14100')).status).toBe(404)
    expect((await getDistricts('14100')).status).toBe(404)
  })

  it('知らない番号は 404', async () => {
    expect((await getLine('0000000000')).status).toBe(404)
  })

  it('データがまだ入っていなければ 404', async () => {
    db.transitOverview.mockResolvedValue(null)
    db.transitPoint.mockResolvedValue(null)
    const place = await point.GET(url('/api/transit/point?lon=132.983&lat=32.735'))
    expect(place.status).toBe(404)
    expect((await nation.GET()).status).toBe(404)
    expect((await sources.GET()).status).toBe(404)
  })

  it('DB の失敗は 502', async () => {
    db.transitMunicipality.mockRejectedValue(new DbError('timeout', '57014'))
    expect((await getTown('39209')).status).toBe(502)
  })
})

describe('まちを名前で探す', () => {
  const find = async (q: string) => {
    const response = await search.GET(url(`/api/transit/municipalities?q=${encodeURIComponent(q)}`))
    return transitMunicipalitySearchSchema.parse(await response.json())
  }
  const codes = async (q: string) => (await find(q)).municipalities.map(({ code }) => code)

  it.each([
    ['港北区', ['14109']],
    ['港北', ['14109']],
    ['横浜市港北区', ['14109']],
    ['神奈川県横浜市港北区', ['14109']],
    ['　神奈川県　横浜市　港北区 ', ['14109']],
    ['横浜市', ['14101', '14105', '14109']],
    ['南区', ['14105', '14153']],
    ['鎌ヶ谷', ['12224']],
    ['鎌が谷市', ['12224']],
    ['高岡郡檮原町', ['39405']],
    ['高知県高岡郡檮原町', ['39405']],
    ['さんま', []],
  ])('「%s」→ %j', async (q, expected) => {
    expect(await codes(q)).toEqual(expected)
  })

  it('近い順（「市」などを省いてぴったり → 頭から → 途中）。同じ大きさならコードの順で、1 路線だけの人の数の順ではない', async () => {
    expect(await codes('府中')).toEqual(['13206', '34208', '34302'])
    expect(await codes('府中市')).toEqual(['13206', '34208'])
    expect(await codes('津市')).toEqual(['24201', '22212'])
    expect(await codes('津')).toEqual(['24201', '23208', '22212'])
    expect(await codes('北')).toEqual(['27127', '01101', '14109'])
    expect(await codes('高知')).toEqual(['39201', '39405'])
  })

  it('同じ近さなら、大きな市から。区は市の大きさで見て、区どうしはコードの順', async () => {
    db.transitMunicipalityList.mockResolvedValue([
      listed('02406', '青森県', '横浜町', 4_000, 4_300),
      listed('14101', '神奈川県', '横浜市鶴見区', 0, 3_000),
      listed('14102', '神奈川県', '横浜市神奈川区', 0, 2_000),
      listed('13206', '東京都', '府中市', 0, 260_000),
      listed('34208', '広島県', '府中市', 9_000, 36_000),
      listed('34302', '広島県', '府中町', 9_000, 52_000),
      listed('13102', '東京都', '中央区', 0, 180_000),
      listed('01101', '北海道', '札幌市中央区', 0, 257_000),
      listed('13117', '東京都', '北区', 0, 355_000),
      listed('27127', '大阪府', '大阪市北区', 0, 140_000),
      listed('14109', '神奈川県', '相模原市港北区', 0, 900_000),
    ])
    expect(await codes('横浜')).toEqual(['14101', '14102', '02406'])
    expect(await codes('横浜町')).toEqual(['02406'])
    expect(await codes('府中')).toEqual(['13206', '34302', '34208'])
    // 名前ぴったりの中央区が、区の名前だけのものより先（人口は札幌市のほうが多い）
    expect(await codes('中央区')).toEqual(['13102', '01101'])
    // 区の名前ぴったりが、名前の途中に入っているだけのものより先（市の人口が少なくても）
    expect(await codes('北区')).toEqual(['13117', '27127', '14109'])
  })

  it('人口と、1 路線だけの場所に住む人を添える', async () => {
    expect((await find('港北区')).municipalities[0]).toEqual({
      code: '14109',
      nameJa: '横浜市港北区',
      labelJa: '神奈川県横浜市港北区',
      population: 1_000,
      oneLine: { people: 12, peopleJa: '12 人', share: 0.0117, shareJa: '1%' },
    })
  })

  it('多いときは途中まで返し、全部の数を添える', async () => {
    db.transitMunicipalityList.mockResolvedValue(
      Array.from({ length: 40 }, (_unused, index) =>
        listed(String(20_000 + index), '長野県', `村${index}村`),
      ),
    )
    const found = await find('長野県')
    expect(found.total).toBe(40)
    expect(found.municipalities).toHaveLength(MUNICIPALITY_HITS_LIMIT)
  })

  it('まちの一覧が空（データを入れる前）なら 404。空のまま持たず、次に読み直す', async () => {
    db.transitMunicipalityList.mockResolvedValueOnce([])
    const empty = await search.GET(url('/api/transit/municipalities?q=%E5%8D%97%E5%8C%BA'))
    expect(empty.status).toBe(404)
    expect(await codes('南区')).toEqual(['14105', '14153'])
  })

  it('まちの一覧は 1 度だけ読む（読めなかったときは、次に読み直す）', async () => {
    db.transitMunicipalityList.mockRejectedValueOnce(new DbError('timeout'))
    const first = await search.GET(url('/api/transit/municipalities?q=%E5%8D%97%E5%8C%BA'))
    expect(first.status).toBe(502)
    await find('南区')
    await find('港北区')
    expect(db.transitMunicipalityList).toHaveBeenCalledTimes(2)
  })
})

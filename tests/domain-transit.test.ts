/**
 * バスが 1 路線だけの場所：まち・路線・場所・全国の組み立て（2026-12-31・`src/domain/transit/`）。DB は使わない。
 *
 * 見ること：
 * - 応答が契約（`src/shared/transit.ts`）どおり・人は足し終えてから 1 回だけ四捨五入する・割合の分母を取り違えない
 * - 0 人のまちの 2 とおり・データのほとんど無いまち・国の一覧表（両方の地区を言う・0 と届けたまちは画面に出さない印）
 * - 1 つの地区は 1 行（場所によって違う路線が来ても分けない）・路線の根拠を名乗る
 * - 場所は、どの分け方でも、路線の数か「見つからない」を答える
 * - 言葉の決まり：乗っている人・廃止・「足が無い」と読める言葉を使わない
 */

import { describe, expect, it } from 'vitest'
import { lineOf } from '@/domain/transit/line'
import { FEW_STOPS_JA, municipalityOf } from '@/domain/transit/municipality'
import { nationOf } from '@/domain/transit/nation'
import { pointOf } from '@/domain/transit/point'
import { timetablesOf } from '@/domain/transit/timetables'
import { meshCenterOf, meshCodeFromLonLat } from '@/shared/mesh'
import {
  transitLineSchema,
  transitMunicipalitySchema,
  transitNationSchema,
  transitPointSchema,
  transitTimetablesSchema,
} from '@/shared/transit'
import {
  KUBOTSU,
  lineRow,
  overviewRow,
  pointLine,
  pointRow,
  timetableRow,
  townDistrict,
  townLine,
  townRow,
  years,
} from './fixtures/transit'

describe('まち', () => {
  it('契約どおりの形で、値・割合・文を返す', () => {
    const town = transitMunicipalitySchema.parse(municipalityOf(townRow()))
    expect(town).toMatchObject({
      timetablesTakenOn: '2026-12-27',
      code: '39209',
      nameJa: '土佐清水市',
      labelJa: '高知県土佐清水市',
      population: 10_962,
      populationJa: '10,962 人',
      zeroReason: null,
      fewStopsJa: null,
      timetabledLineCount: 2,
    })
    expect(town.oneLine).toMatchObject({ people: 1_303, shareJa: '12%' })
    expect(town.oneLine.over75).toMatchObject({ people: 400, shareJa: '31%' })
    expect(town.oneLine.flood).toMatchObject({ people: 101, shareJa: '8%' })
    expect(town.coverage).toMatchObject({ people: 6_619, shareJa: '60%' })
    expect(town.summaryJa).toEqual([
      '土佐清水市では、駅まで 1km より遠く、歩いて行けるバスが 1 路線だけの場所に 1,303 人が住んでいます（人口の 12%）。',
      'うち 75 歳以上は 400 人（31%）です。2050 年の推計は 652 人です。',
      'いちばん多い地区は、グリーンハイツの 703 人（高知西南交通「窪津線」だけ）です。',
    ])
  })

  it('5 つの分け方は判定の順で、人の和が人口になる', () => {
    const { classes, population } = municipalityOf(townRow())
    expect(classes.map(({ id }) => id)).toEqual(['rail', 'many', 'booked', 'one', 'none'])
    expect(classes.map(({ people }) => people)).toEqual([0, 3_888, 3_724, 1_303, 2_046])
    const total = classes.reduce((sum, { people }) => sum + people, 0)
    expect(Math.abs(total - population)).toBeLessThanOrEqual(classes.length)
  })

  it('年ごとの人は 2025〜2050 年の 6 つ', () => {
    const { byYear } = municipalityOf(townRow()).oneLine
    expect(byYear.map(({ year }) => year)).toEqual([2025, 2030, 2035, 2040, 2045, 2050])
    expect(byYear[0]).toEqual({ year: 2025, people: 1_303, over75: 400 })
  })

  it('色分けのマスは、分け方ごとの 10 桁のメッシュコード。範囲はマスの全部が入る', () => {
    const { cells, bounds } = municipalityOf(townRow())
    expect(cells.rail).toEqual([])
    expect(cells.one).toHaveLength(3)
    const fullest = municipalityOf(townRow()).districts[0]
    expect(cells.one).toContain(meshCodeFromLonLat(fullest?.lon ?? 0, fullest?.lat ?? 0))
    expect(bounds).toEqual([132.90625, 32.73333, 133.00313, 32.81458])
  })

  it('どの分け方のマスも、その分け方の所に出す', () => {
    const [rail, many, booked, one, none] = [15740, 15741, 15742, 15743, 15744].map((row) => [
      row * 100_000 + 10550,
    ])
    const keys = {
      rail: rail ?? [],
      many: many ?? [],
      booked: booked ?? [],
      one: one ?? [],
      none: none ?? [],
    }
    const { cells } = municipalityOf(townRow({ cells: keys }))
    const lats = [cells.rail, cells.many, cells.booked, cells.one, cells.none].map(
      ([mesh = '']) => meshCenterOf(mesh).lat,
    )
    expect(lats.map((lat) => Math.round(lat * 480 - 0.5))).toEqual([
      15740, 15741, 15742, 15743, 15744,
    ])
  })

  it('とても離れた島のマスは、範囲に入れない（マスには残す）', () => {
    const cells = { ...townRow().cells, none: [1575010560, 1166817271] }
    const town = municipalityOf(townRow({ cells }))
    expect(town.bounds).toEqual(municipalityOf(townRow()).bounds)
    expect(town.cells.none).toHaveLength(2)
  })

  describe('地区', () => {
    it('人の多い順に、本数と、地図に名前を置く所を添える', () => {
      const { districts } = municipalityOf(townRow())
      expect(districts.map(({ nameJa, people }) => [nameJa, people])).toEqual([
        ['グリーンハイツ', 703],
        ['中浜', 369],
        ['松尾', 232],
      ])
      expect(districts[1]).toMatchObject({
        people2050: 145,
        flood: 0,
        areaKm2: 0.81,
        weekdayTripsJa: '9 本',
        lines: [{ id: 'c3f2b3be20', operatorJa: '高知西南交通', nameJa: '足摺線', people: 369 }],
      })
    })

    it('同じ地区に、場所によって違う路線が来ても 1 行にまとめ、足してから四捨五入する', () => {
      const districts = [
        townDistrict({ people: 100.4, people75: 50.2, km2: 0.333, row: 15724, col: 10548 }),
        townDistrict({
          lineId: KUBOTSU.id,
          people: 200.4,
          people75: 50.2,
          km2: 0.333,
          weekday: 5,
          row: 15730,
          col: 10550,
        }),
      ]
      const [district, ...rest] = municipalityOf(townRow({ districts })).districts
      expect(rest).toEqual([])
      expect(district).toMatchObject({
        nameJa: '中浜',
        people: 301,
        over75: { people: 100, shareJa: '33%' },
        areaKm2: 0.67,
        weekdayTripsJa: '5 本／9 本',
        lines: [
          { nameJa: '窪津線', people: 200 },
          { nameJa: '足摺線', people: 100 },
        ],
      })
      // 地図に名前を置く所は、人の多いほうのマス。
      expect(district?.lat).toBeCloseTo(15730.5 / 480, 6)
    })

    it('路線ごとの本数は、路線と同じ順に 1 つずつ（同じ本数があっても、まとめない）。どれも同じなら 1 つだけ', () => {
      const lines = ['a', 'b', 'c'].map((id) => townLine({ id: `${id}000000000`, name: id }))
      const tripsOf = (weekdays: readonly number[]) => {
        const districts = lines.map(({ id }, index) =>
          townDistrict({ lineId: id, people: 300 - index, weekday: weekdays[index] ?? 0 }),
        )
        const [district] = municipalityOf(townRow({ lines, districts })).districts
        return [district?.lines.map(({ nameJa }) => nameJa).join('／'), district?.weekdayTripsJa]
      }
      expect(tripsOf([7, 7, 3])).toEqual(['a／b／c', '7 本／7 本／3 本'])
      expect(tripsOf([7, 7, 7])).toEqual(['a／b／c', '7 本'])
    })

    it('場所によって違う路線が来る地区がいちばん多いときは、文でも路線を並べる', () => {
      const districts = [
        townDistrict({ people: 900 }),
        townDistrict({ lineId: KUBOTSU.id, people: 300 }),
      ]
      expect(municipalityOf(townRow({ districts })).summaryJa[2]).toBe(
        'いちばん多い地区は、中浜の 1,200 人（場所によって、高知西南交通「足摺線」か高知西南交通「窪津線」だけ）です。',
      )
    })

    it('3 つ以上の路線が来る地区では、名前を並べず、路線の数を言う', () => {
      const lines = ['a', 'b', 'c'].map((id) => townLine({ id: `${id}000000000`, name: id }))
      const districts = lines.map(({ id }) => townDistrict({ lineId: id, people: 100 }))
      expect(municipalityOf(townRow({ lines, districts })).summaryJa[2]).toBe(
        'いちばん多い地区は、中浜の 300 人（場所によって違う 3 路線の、どれか 1 つだけ）です。',
      )
    })

    it('週に何日かだけ走る路線・時刻表の無い路線の本数は、そのとおりに書く', () => {
      const lines = [townLine({ days: 2 }), { ...KUBOTSU, weekday: null, saturday: null }]
      const districts = [
        townDistrict({ weekday: 1.6, saturday: 0, sunday: 0 }),
        townDistrict({
          district: '津呂',
          lineId: KUBOTSU.id,
          weekday: null,
          saturday: null,
          sunday: null,
        }),
      ]
      const town = municipalityOf(townRow({ lines, districts }))
      expect(town.districts.map(({ weekdayTripsJa }) => weekdayTripsJa)).toEqual([
        '週 2 日・4 本',
        '分からない',
      ])
    })

    it('まちに来る路線に無い路線の地区は、黙って落とさない', () => {
      const districts = [townDistrict({ lineId: 'ffffffffff' })]
      expect(() => municipalityOf(townRow({ districts }))).toThrow('ffffffffff')
    })
  })

  describe('路線の根拠', () => {
    const checked = townLine({
      id: 'a4a40dc4b8',
      operator: '東急バス',
      name: '綱74',
      source: 'national',
      checkedOn: '2026-12-28',
      weekday: null,
      saturday: null,
      sunday: null,
      days: null,
      onePeople: 500,
    })
    const unchecked = townLine({ ...checked, id: '2e5c4b3499', checkedOn: null, onePeople: 100 })

    it('時刻表・確かめたもの・国のデータのままを、日つきで名乗る', () => {
      const town = municipalityOf(townRow({ lines: [townLine(), KUBOTSU, checked, unchecked] }))
      expect(town.lines.map(({ basis, basisJa }) => [basis, basisJa])).toEqual([
        ['timetable', '時刻表（2026 年 12 月 27 日に取得）'],
        ['timetable', '時刻表（2026 年 12 月 27 日に取得）'],
        [
          'checked',
          '国のデータ（2022 年度）の路線（2026 年 12 月 28 日に、いまも走っていると確かめた）',
        ],
        ['national', '国のデータ（2022 年度）の路線'],
      ])
    })

    it('1 路線だけの人を根拠ごとに分け、人のいない根拠は出さない', () => {
      const all = townRow({ lines: [townLine(), KUBOTSU, checked, unchecked] })
      expect(municipalityOf(all).oneLine.basis.map(({ id, people }) => [id, people])).toEqual([
        ['timetable', 1_303],
        ['checked', 500],
        ['national', 100],
      ])
      expect(municipalityOf(townRow()).oneLine.basis.map(({ id }) => id)).toEqual(['timetable'])
    })

    it('時刻表の無い路線があるときだけ、国のデータの断りを添える', () => {
      const note = '国のデータ（2022 年度）の路線で数えています'
      expect(municipalityOf(townRow()).notesJa.join()).not.toContain(note)
      const mixed = municipalityOf(townRow({ lines: [townLine(), KUBOTSU, checked] }))
      expect(mixed.notesJa.join()).toContain(note)
    })

    it('まとめた名前と、列車の代わりのバスには断りを付ける', () => {
      const lines = [
        townLine({ bundled: true }),
        { ...KUBOTSU, source: 'rail_bus' as const, checkedOn: '2026-12-27' },
      ]
      const town = municipalityOf(townRow({ lines }))
      expect(town.lines.map(({ noteJa }) => noteJa)).toEqual([
        'いくつもの系統を 1 つの名前にまとめたもの（2 路線以上とみなす）',
        'とまっている列車の代わりのバス',
      ])
      expect(town.lines[1]?.basisJa).toBe(
        '列車の代わりのバス（2026 年 12 月 27 日に、いまも走っていると確かめた）',
      )
    })
  })

  describe('本数のまとめ', () => {
    it('時刻表のある所が一部だけなら、その割合を先に言う', () => {
      const town = municipalityOf(townRow({ oneTimed: 130.3, oneNoSunday: 65.2 }))
      expect(town.oneLine.trips?.textJa).toBe(
        '時刻表のある所（1 路線だけの場所に住む人の 10%）では、平日に来るバスは片道 5 本ほどです（本数の順に並べた、まん中の人の所）。日曜に 1 本も来ない所に住む人は 50% です。',
      )
    })

    it('土曜と日曜を取り違えない（分母は、時刻表のある所の人）', () => {
      const row = townRow({ oneTimed: 1_000, oneNoSaturday: 100, oneNoSunday: 250 })
      const { trips } = municipalityOf(row).oneLine
      expect(trips?.noSaturday).toMatchObject({ people: 100, shareJa: '10%' })
      expect(trips?.noSunday).toMatchObject({ people: 250, shareJa: '25%' })
      expect(trips?.textJa).toContain('日曜に 1 本も来ない所に住む人は 25% です')
    })

    it('札の 1 行：日曜は「来る」「来ない」「来ない所の人の割合」の 3 とおり。時刻表が一部だけなら、そう添える', () => {
      const shortOf = (over: Parameters<typeof townRow>[0]) =>
        municipalityOf(townRow(over)).oneLine.trips?.shortJa
      const people = 1_303
      const known = { oneTimed: people, oneWeekday: 5 }
      expect(shortOf({ ...known, oneNoSunday: 0 })).toBe(
        'その 1 路線は、平日に片道 5 本ほど。日曜も来ます。',
      )
      expect(shortOf({ ...known, oneNoSunday: people })).toBe(
        'その 1 路線は、平日に片道 5 本ほど。日曜は来ません。',
      )
      expect(shortOf({ ...known, oneNoSunday: people / 4 })).toBe(
        'その 1 路線は、平日に片道 5 本ほど。日曜に 1 本も来ない所に住む人が 25%。',
      )
      expect(shortOf({ oneTimed: 1_000, oneWeekday: 7, oneNoSunday: 310 })).toBe(
        'その 1 路線は、平日に片道 7 本ほど。日曜に 1 本も来ない所に住む人が 31%（時刻表のある所）。',
      )
    })

    it('毎日は来ない所がまん中のまちは「0.4 本」と書かず、月〜金の合計で言う。割り切れない本数は平均と断る', () => {
      const tripsOf = (oneWeekday: number) => municipalityOf(townRow({ oneWeekday })).oneLine.trips
      expect(tripsOf(0.4)?.shortJa).toContain('その 1 路線は、平日に月〜金の合計で片道 2 本ほど。')
      expect(tripsOf(0.4)?.textJa).toContain('平日に来るバスは月〜金の合計で片道 2 本ほどです')
      expect(tripsOf(0.8)?.shortJa).toContain('月〜金の合計で片道 4 本ほど')
      expect(tripsOf(1)?.shortJa).toContain('その 1 路線は、平日に片道 1 本ほど')
      expect(tripsOf(2.4)?.shortJa).toContain('1 日平均で片道 2.4 本ほど')
    })

    it('時刻表のある所が無ければ null（0 本とは言わない）', () => {
      const row = townRow({
        oneTimed: 0,
        oneWeekday: null,
        oneNoSaturday: null,
        oneNoSunday: null,
      })
      expect(municipalityOf(row).oneLine.trips).toBeNull()
    })
  })

  describe('1 路線だけの場所が見つからないまち', () => {
    const zero = {
      oneByYear: years(0, 0),
      oneFlood: 0,
      oneTimed: 0,
      oneWeekday: null,
      oneNoSaturday: null,
      oneNoSunday: null,
      lines: [townLine({ onePeople: 0 })],
      districts: [],
    }

    it('駅か 2 路線以上のバスまで歩けるまち', () => {
      const row = townRow({
        ...zero,
        zero: 'served',
        people: 1_000,
        byClass: { rail: 700, many: 270, booked: 0, one: 0, none: 30 },
      })
      expect(municipalityOf(row).summaryJa).toEqual([
        '土佐清水市では、バスが 1 路線だけの場所は見つかりませんでした。',
        '住む人の 97% は、駅か、2 路線以上のバスまで歩けます。',
      ])
      expect(municipalityOf(row)).toMatchObject({ zeroReason: 'served', districts: [] })
      expect(municipalityOf(row).oneLine).toMatchObject({ people: 0, shareJa: '0%', basis: [] })
    })

    it('バス停の見つからない場所が多いまちでは、それを言う（「良い知らせ」にしない）', () => {
      const row = townRow({
        ...zero,
        zero: 'other',
        people: 2_107,
        byClass: { rail: 0, many: 0, booked: 429, one: 0, none: 1_678 },
      })
      expect(municipalityOf(row).summaryJa).toEqual([
        '土佐清水市では、バスが 1 路線だけの場所は見つかりませんでした。',
        '歩いて行けるバス停が見つからない場所に、1,678 人が住んでいます（人口の 80%）。',
        '公開データに載っていないバスがあるかもしれません。',
      ])
    })

    it('予約制の場所のほうが多いまちでは、それを言う', () => {
      const row = townRow({
        ...zero,
        zero: 'other',
        people: 44_056,
        byClass: { rail: 21_211, many: 0, booked: 22_843, one: 0, none: 2 },
      })
      expect(municipalityOf(row).summaryJa[1]).toBe(
        '予約制の乗り物か定期船がある場所に、22,843 人が住んでいます（人口の 52%）。',
      )
    })
  })

  it('バス停のデータがほとんど無いまちでは断りを出し、もとのデータの出典を足す', () => {
    const town = municipalityOf(townRow({ fewStops: true }))
    expect(town.fewStopsJa).toBe(FEW_STOPS_JA)
    expect(town.sources.map(({ source }) => source).join()).toContain('2010年度')
    const usual = municipalityOf(townRow())
    expect(usual.sources.map(({ source }) => source).join()).not.toContain('2010年度')
  })

  describe('国の一覧表', () => {
    it('「交通空白」と「要モニタリング地区」の両方を、必ず言う', () => {
      expect(municipalityOf(townRow()).official).toMatchObject({
        listed: true,
        textJa:
          '国の「交通空白」等リストアップ一覧表（2026 年 5 月 15 日集計）では、「交通空白」は 0 地区、要モニタリング地区は 1 地区・約 1 万 1 千人です。',
      })
    })

    it('政令指定都市の区では、市の行だと言う', () => {
      const row = townRow({
        name: '横浜市港北区',
        official: {
          name: '横浜市',
          listedOn: '2026-05-15',
          gapAreas: 34,
          gapPeopleThousand: 328,
          watchAreas: 0,
          watchPeopleThousand: 0,
        },
      })
      expect(municipalityOf(row).official).toMatchObject({
        nameJa: '横浜市',
        textJa:
          '国の「交通空白」等リストアップ一覧表（2026 年 5 月 15 日集計）では、横浜市の全体で、「交通空白」は 34 地区・約 32 万 8 千人、要モニタリング地区は 0 地区です。',
      })
    })

    it('どちらも 0 と届けたまちは listed が false（画面に出さない）', () => {
      const official = {
        name: '土佐清水市',
        listedOn: '2026-05-15',
        gapAreas: 0,
        gapPeopleThousand: 0,
        watchAreas: 0,
        watchPeopleThousand: 0,
      }
      expect(municipalityOf(townRow({ official })).official?.listed).toBe(false)
    })

    it('一覧に数字の無いまちは null。出典と断りも付けない', () => {
      const town = municipalityOf(townRow({ official: null }))
      expect(town.official).toBeNull()
      expect(town.sources.map(({ source }) => source).join()).not.toContain('一覧表')
      expect(town.notesJa.join()).not.toContain('一覧表')
    })
  })

  it('長い路線の名前は、文の中では短くする（表には全部を出す）', () => {
    const long = `${'あ'.repeat(28)}線（本線）`
    const pair = `くるくるバス あおコース／くるくるバス みどりコース（${'い'.repeat(10)}）`
    const summary = (name: string) =>
      municipalityOf(townRow({ lines: [townLine({ name }), { ...KUBOTSU, name }] })).summaryJa[2]
    expect(summary(long)).toContain(`「${'あ'.repeat(28)}線…」`)
    expect(summary(pair)).toContain('「くるくるバス あおコースほか」')
    const town = municipalityOf(townRow({ lines: [townLine({ name: long }), KUBOTSU] }))
    expect(town.lines[0]?.nameJa).toBe(long)
  })
})

describe('路線', () => {
  it('契約どおりの形で、沿線の人と、この路線だけの場所の人を返す', () => {
    const line = transitLineSchema.parse(lineOf(lineRow()))
    expect(line).toMatchObject({
      id: 'c3f2b3be20',
      operatorJa: '高知西南交通',
      nameJa: '足摺線',
      weekdaysRunning: 5,
      hoursJa: '6:15〜20:54',
      along: { people: 10_044, peopleJa: '10,044 人' },
      onlyThis: { people: 1_950, shareJa: '19%', flood: { people: 410, shareJa: '21%' } },
      municipalities: [
        { code: '39209', onlyThisPeople: 1_052 },
        { code: '39210', onlyThisPeople: 898 },
      ],
    })
    expect(
      line.districts.map(({ municipalityCode, nameJa }) => [municipalityCode, nameJa]),
    ).toEqual([
      ['39209', '中浜'],
      ['39210', '山路'],
    ])
    expect(line.summaryJa).toEqual([
      '高知西南交通の「足摺線」の停留所から歩ける範囲に、10,044 人が住んでいます。',
      'そのうち 1,950 人の所は、駅が遠く、来るバスがこの路線だけです（19%）。',
      'うち 75 歳以上は 752 人（39%）です。2050 年の推計は 975 人です。',
    ])
  })

  it('範囲には、人の住んでいない沿線のマスも入る', () => {
    const line = lineOf(lineRow())
    expect(line.emptyCells).toHaveLength(1)
    const [west, south, east, north] = line.bounds ?? [0, 0, 0, 0]
    expect(east - west).toBeCloseTo(7 / 320, 4)
    expect(north - south).toBeCloseTo(11 / 480, 4)
  })

  it('長い路線の名前は、文の中では短くする（`nameJa` には全部を出す）', () => {
    const name = 'あ'.repeat(181)
    const line = lineOf(lineRow({ name }))
    expect(line.summaryJa[0]).toContain(`「${'あ'.repeat(29)}…」`)
    expect(line.nameJa).toBe(name)
  })

  it('この路線だけの場所が無い路線は、そう言う', () => {
    const line = lineOf(lineRow({ onlyByYear: years(0, 0), districts: [] }))
    expect(line.summaryJa[1]).toBe(
      'この路線だけが来る場所に住む人は 0 人です（沿線のどの場所にも、歩いて行ける駅か、ほかのバスか、予約制の交通があります）。',
    )
    expect(line.onlyThis).toMatchObject({ people: 0, over75: { shareJa: '—' } })
  })

  it('平日に来ない路線は、沿線の人を数えていないと言う（0 人が住むとは言わない）', () => {
    const line = lineOf(lineRow({ weekday: 0, days: 0, along: 0, onlyByYear: years(0, 0) }))
    expect(line.summaryJa).toEqual([
      '高知西南交通の「足摺線」は、平日に来ない路線です。沿線の人は数えていません。',
    ])
  })

  it('沿線に人の住む所が無い路線も落ちない', () => {
    const line = lineOf(
      lineRow({
        along: 0,
        onlyByYear: years(0, 0),
        municipalities: [],
        districts: [],
        cells: { rail: [], many: [], booked: [], one: [], none: [] },
        emptyCells: [],
      }),
    )
    expect(transitLineSchema.parse(line).bounds).toBeNull()
    expect(line.summaryJa).toEqual([
      '高知西南交通の「足摺線」の停留所から歩ける範囲に、人の住む所は見つかりません。',
    ])
  })
})

describe('場所', () => {
  const at = (row: Parameters<typeof pointOf>[2]) =>
    transitPointSchema.parse(pointOf(132.983, 32.735, row))

  it('1 路線だけの場所：路線と本数・近い駅・まちと地区', () => {
    const point = at(pointRow())
    expect(point).toMatchObject({
      class: { id: 'one', labelJa: 'バスが 1 路線だけ' },
      lineCount: 1,
      lineCountJa: '1 路線',
      place: { code: '39209', districtJa: '松尾', here: true },
    })
    expect(point.mesh).toBe(meshCodeFromLonLat(100 + 10554.5 / 320, 15712.5 / 480))
    expect(point.summaryJa).toEqual([
      '駅は遠く、歩いて行けるバスは 1 路線だけです（高知西南交通「足摺線」・平日は片道 9 本・土曜は 9 本・日曜は 8 本）。',
      'いちばん近い駅は具同駅で、直線で 27.7km です。',
    ])
  })

  it('時刻表の無い 1 路線：本数の断りは文を分ける', () => {
    const line = pointLine({
      source: 'national',
      weekday: null,
      saturday: null,
      sunday: null,
      days: null,
    })
    expect(at(pointRow({ lines: [line] })).summaryJa[0]).toBe(
      '駅は遠く、歩いて行けるバスは 1 路線だけです（高知西南交通「足摺線」）。本数は、時刻表のオープンデータが見つからないので分かりません。',
    )
  })

  it('2 路線以上の場所・まとめた名前があれば「以上」', () => {
    const lines = [pointLine(), pointLine({ id: KUBOTSU.id, name: '窪津線' })]
    const cell = { kind: 'many', lines: 2, booked: false, inhabited: true } as const
    expect(at(pointRow({ cell, lines })).summaryJa[0]).toBe(
      '駅は遠く、歩いて行けるバスは 2 路線です。',
    )
    const bundled = at(pointRow({ cell, lines: [pointLine({ bundled: true })] }))
    expect(bundled.lineCountJa).toBe('2 路線以上')
  })

  it('駅の近く：来る路線の数も言う。無ければ「見つかりません」', () => {
    const cell = { kind: 'rail', lines: 1, booked: false, inhabited: true } as const
    expect(at(pointRow({ cell })).summaryJa[0]).toBe(
      '駅の近くです。歩いて行けるバス停には、平日に 1 路線が来ます。',
    )
    expect(at(pointRow({ cell: { ...cell, lines: 0 }, lines: [] })).summaryJa[0]).toBe(
      '駅の近くです。歩いて行けるバス停は見つかりません。',
    )
  })

  it('予約制か船がある場所：定時のバスがあれば、それも言う', () => {
    const cell = { kind: 'booked', lines: 1, booked: true, inhabited: true } as const
    expect(at(pointRow({ cell })).summaryJa[0]).toContain('定時のバスは 1 路線です（高知西南交通')
    expect(at(pointRow({ cell })).summaryJa[0]).toContain('予約制の交通の乗り場か船の港があります')
    expect(at(pointRow({ cell: { ...cell, lines: 0 }, lines: [] })).summaryJa[0]).toBe(
      '駅は遠く、歩いて行けるバス停は見つかりません。1km 以内に、予約制の交通の乗り場か船の港があります。',
    )
  })

  it('2 路線以上の場所に予約制の交通か船もあれば、それも言う', () => {
    const cell = { kind: 'many', lines: 3, booked: true, inhabited: true } as const
    const point = at(pointRow({ cell }))
    expect(point.bookedNearby).toBe(true)
    expect(point.summaryJa.slice(0, 2)).toEqual([
      '駅は遠く、歩いて行けるバスは 3 路線です。',
      '1km 以内に、予約制の交通の乗り場か船の港もあります。',
    ])
    const without = at(pointRow({ cell: { ...cell, booked: false } }))
    expect(without.bookedNearby).toBe(false)
    expect(without.summaryJa.join()).not.toContain('予約制')
  })

  it('予約制の場所では、同じことを 2 度言わない', () => {
    const cell = { kind: 'booked', lines: 0, booked: true, inhabited: true } as const
    const { summaryJa } = at(pointRow({ cell, lines: [] }))
    expect(summaryJa.join().split('予約制').length - 1).toBe(1)
  })

  it('表に無いマス（何も無い所）は「見つからない」。まちの名前は、近くの人の住む所のもの', () => {
    const point = at(pointRow({ cell: null, lines: [] }))
    expect(point).toMatchObject({
      class: { id: 'none' },
      lineCount: 0,
      lineCountJa: '見つからない',
      place: { here: false },
    })
    expect(point.summaryJa[0]).toBe(
      '歩いて行ける駅もバス停も見つかりません。公開データに載っていない交通があるかもしれません。',
    )
  })

  it('土日だけの路線が来る所は、「見つからない」で終わらせない', () => {
    const cell = { kind: 'none', lines: 0, booked: false, inhabited: false } as const
    const point = at(pointRow({ cell, lines: [pointLine({ weekday: 0, days: 0 })] }))
    expect(point.summaryJa[0]).toBe(
      '駅は遠く、平日に来るバスは見つかりません（土日などに走る路線はあります）。',
    )
    expect(point.lines).toHaveLength(1)
  })

  it('とても遠い駅は文に書かない。近くに人の住む所が無ければ place は null', () => {
    const stations = [{ grp: '石嶺#0', stationName: '石嶺', prefecture: '沖縄県', distM: 353_700 }]
    const point = at(pointRow({ cell: null, lines: [], stations, nearestHome: null }))
    expect(point.summaryJa).toHaveLength(1)
    expect(point.stations[0]?.distanceJa).toBe('353.7km')
    expect(point.place).toBeNull()
  })
})

describe('全国', () => {
  it('契約どおりの形で、人の数は「約 1,100 万人」までの細かさで書く', () => {
    const nation = transitNationSchema.parse(nationOf(overviewRow()))
    expect(nation.summaryJa).toEqual([
      '駅まで 1km より遠く、歩いて行けるバスが 1 路線だけの場所に、約 1,100 万人が住んでいます（人口の 9%）。',
      '時刻表のある所（1 路線だけの場所に住む人の 52%）では、平日に来るバスは片道 7 本ほどです（本数の順に並べた、まん中の人の所）。日曜に 1 本も来ない所に住む人は 31% です。',
    ])
    expect(nation.oneLine.people).toBe(11_141_157)
    expect(nation.notesJa.join()).toContain('「約 1,100 万人」までの細かさで')
    expect(nation.classes.map(({ peopleJa }) => peopleJa)).toEqual([
      '約 6,300 万人',
      '約 4,000 万人',
      '約 45 万人',
      '約 1,100 万人',
      '約 890 万人',
    ])
    expect(nation.coverage.shareJa).toBe('93%')
    expect(nation.counts).toEqual({
      municipalities: 1_891,
      municipalitiesWithOneLine: 1_696,
      lines: 20_277,
      timetabledLines: 7_855,
      timetabledOperators: 676,
      timetables: 863,
    })
  })

  it('根拠の残り（確かめていない国のデータ）は、引き算で出す', () => {
    const { basis } = nationOf(overviewRow()).oneLine
    expect(basis.map(({ id, shareJa }) => [id, shareJa])).toEqual([
      ['timetable', '52%'],
      ['checked', '45%'],
      ['national', '4%'],
    ])
    expect(basis.reduce((sum, { people }) => sum + people, 0)).toBe(11_141_157)
  })

  it('昔との比べ：2010 年と 4 年前', () => {
    const { since2010, since2023 } = nationOf(overviewRow()).changes
    expect(since2010.noSunday.textJa).toBe(
      '同じ 945 のまちで比べると、1 路線だけの場所のうち、日曜に 1 本も来ない所に住む人の割合は、2010 年の 21% から 32% に増えました。',
    )
    expect(since2010.noWeekend.textJa).toContain('土日ともに 1 本も来ない所')
    expect(since2023.textJa).toContain('片道 5 本以下だった所では 48%')
    expect(since2023.textJa).toContain('20 本より多い所では 1% 未満でした。')
    expect(since2023.textJa).toContain('予約制に替わった所もふくみます')
  })

  it('割合の動きは、向きを決めつけない', () => {
    const { history } = overviewRow()
    const moved = (before: number, after: number) =>
      nationOf(
        overviewRow({
          history: { ...history, since2010: { ...history.since2010, noSunday: { before, after } } },
        }),
      ).changes.since2010.noSunday.textJa
    expect(moved(30, 20)).toContain('2010 年の 30% から 20% に減りました')
    expect(moved(20.1, 20.4)).toContain('2010 年の 20% から変わっていません')
  })
})

describe('使った時刻表', () => {
  it('許諾ごとに数え、取った日時を日本時間で書く。事業者のページがあれば、そちらを出す', () => {
    const rows = [
      timetableRow(),
      timetableRow({ creditUrl: 'https://example.invalid/bus', fetchedAt: '2026-12-31T15:30:00Z' }),
      timetableRow({ license: 'CC0 1.0', licenseUrl: 'https://example.invalid/cc0' }),
    ]
    const list = transitTimetablesSchema.parse(timetablesOf(rows, '2026-12-27'))
    expect(list.total).toBe(3)
    expect(list.licenses.map(({ license, count }) => [license, count])).toEqual([
      ['CC BY 4.0', 2],
      ['CC0 1.0', 1],
    ])
    expect(list.timetables[0]).toMatchObject({
      catalogJa: 'GTFS データリポジトリ',
      pageUrl: 'https://gtfs-data.jp/search?target_feed=example',
      takenAtJa: '2026年12月27日 14:06',
    })
    expect(list.timetables[1]).toMatchObject({
      pageUrl: 'https://example.invalid/bus',
      takenAtJa: '2027年1月1日 00:30',
    })
  })
})

/** 使わない言葉：乗っている人の話・廃止の話・困りごとと読める言い方。 */
const WORDS_NOT_USED = [
  '利用者',
  '頼っ',
  '支え',
  '日常の足',
  '足が無い',
  '困る',
  '無くなったら',
  '廃止のおそれ',
  '廃止されやす',
  '要らない',
  '見落とし',
  '漏れ',
] as const

describe('言葉の決まり', () => {
  const texts = JSON.stringify([
    nationOf(overviewRow()),
    municipalityOf(townRow({ fewStops: true })),
    lineOf(lineRow()),
    pointOf(132.983, 32.735, pointRow()),
    pointOf(132.983, 32.735, pointRow({ cell: null, lines: [] })),
    timetablesOf([timetableRow()], '2026-12-27'),
  ])

  it.each(WORDS_NOT_USED)('「%s」と言わない', (word) => {
    expect(texts).not.toContain(word)
  })

  it('「廃止」と言うのは、「廃止の予定を表すものではない」と断るときだけ', () => {
    const around = texts.split('廃止').slice(1)
    expect(around.length).toBeGreaterThan(0)
    expect(around.every((after) => after.startsWith('の予定を表すものでもありません'))).toBe(true)
  })

  it('「交通空白」は、国の一覧表の名前としてだけ言う（括弧つき）', () => {
    const count = (text: string) => texts.split(text).length - 1
    expect(count('交通空白')).toBe(count('「交通空白」'))
  })
})

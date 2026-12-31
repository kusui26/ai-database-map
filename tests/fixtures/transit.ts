/**
 * バスが 1 路線だけの場所の作り例（2026-12-31・`src/domain/transit/`）。DB の行（`src/db/transit.ts` の型）を、変える所だけ書いて作る。
 *
 * もとは土佐清水市（39209）の本当の値を小さくしたもの：3 つの路線・3 つの地区・6 つのマス。
 */

import {
  type TransitLineRow,
  type TransitMunicipalityRow,
  type TransitOverviewRow,
  type TransitPointRow,
  type TransitTimetableRow,
} from '@/db/transit'

export const TAKEN_ON = '2026-12-27'

type LineOfTown = TransitMunicipalityRow['lines'][number]

export function townLine(over: Partial<LineOfTown> = {}): LineOfTown {
  return {
    id: 'c3f2b3be20',
    operator: '高知西南交通',
    name: '足摺線',
    source: 'timetable',
    bundled: false,
    checkedOn: null,
    weekday: 9,
    saturday: 9,
    sunday: 8,
    days: 5,
    onePeople: 600.4,
    ...over,
  }
}

type DistrictOfTown = TransitMunicipalityRow['districts'][number]

export function townDistrict(over: Partial<DistrictOfTown> = {}): DistrictOfTown {
  return {
    district: '中浜',
    lineId: 'c3f2b3be20',
    people: 368.723,
    people75: 168.395,
    people2050: 144.773,
    flood: 0,
    km2: 0.811,
    weekday: 9,
    saturday: 9,
    sunday: 8,
    row: 15724,
    col: 10548,
    ...over,
  }
}

/** 年ごとの人（2025 年から 5 年ごと・減っていく）。 */
export function years(people: number, people75: number): TransitMunicipalityRow['oneByYear'] {
  return [2025, 2030, 2035, 2040, 2045, 2050].map((year, index) => ({
    year,
    people: people * (1 - index * 0.1),
    people75: people75 * (1 - index * 0.05),
  }))
}

export const KUBOTSU = townLine({
  id: '4f7996634a',
  name: '窪津線',
  weekday: 5,
  saturday: 5,
  sunday: 5,
  onePeople: 703.039,
})

export function townRow(over: Partial<TransitMunicipalityRow> = {}): TransitMunicipalityRow {
  return {
    takenOn: TAKEN_ON,
    code: '39209',
    name: '土佐清水市',
    label: '高知県土佐清水市',
    prefecture: '高知県',
    people: 10_962.4,
    byClass: { rail: 0, many: 3_888.478, booked: 3_724.056, one: 1_303.439, none: 2_046.427 },
    served: 6_619.001,
    oneByYear: years(1_303.439, 400),
    oneFlood: 100.6,
    oneTimed: 1_303.439,
    timedLines: 2,
    oneWeekday: 5,
    oneNoSaturday: 0,
    oneNoSunday: 0,
    zero: null,
    fewStops: false,
    lines: [KUBOTSU, townLine()],
    districts: [
      townDistrict({
        district: 'グリーンハイツ',
        lineId: KUBOTSU.id,
        people: 703.039,
        people75: 156.482,
        people2050: 415.264,
        km2: 0.338,
        weekday: 5,
        saturday: 5,
        sunday: 5,
        row: 15738,
        col: 10551,
      }),
      townDistrict(),
      townDistrict({ district: '松尾', people: 231.677, people75: 113.2, row: 15712, col: 10554 }),
    ],
    cells: {
      rail: [],
      many: [1573410543],
      booked: [1574010530],
      one: [1571210554, 1572410548, 1573810551],
      none: [1575010560],
    },
    official: {
      name: '土佐清水市',
      listedOn: '2026-05-15',
      gapAreas: 0,
      gapPeopleThousand: 0,
      watchAreas: 1,
      watchPeopleThousand: 11,
    },
    ...over,
  }
}

export function lineRow(over: Partial<TransitLineRow> = {}): TransitLineRow {
  return {
    id: 'c3f2b3be20',
    operator: '高知西南交通',
    name: '足摺線',
    source: 'timetable',
    bundled: false,
    checkedOn: null,
    weekday: 9,
    saturday: 9,
    sunday: 8,
    takenOn: TAKEN_ON,
    stops: 170,
    days: 5,
    first: '06:15:00',
    last: '20:54:00',
    along: 10_043.58,
    onlyByYear: years(1_949.727, 751.924),
    municipalities: [
      { code: '39209', name: '土佐清水市', label: '高知県土佐清水市', onePeople: 1_051.537 },
      { code: '39210', name: '四万十市', label: '高知県四万十市', onePeople: 898.191 },
    ],
    districts: [
      { ...townDistrict({ flood: 10.4 }), muniCode: '39209' },
      { ...townDistrict({ district: '山路', people: 260.2, flood: 399.8 }), muniCode: '39210' },
    ],
    cells: { rail: [], many: [1573410543], booked: [], one: [1572410548], none: [] },
    emptyCells: [1572510549],
    ...over,
  }
}

type LineOfPoint = TransitPointRow['lines'][number]

export function pointLine(over: Partial<LineOfPoint> = {}): LineOfPoint {
  const { onePeople: _unused, ...line } = townLine()
  return { ...line, ...over }
}

export function pointRow(over: Partial<TransitPointRow> = {}): TransitPointRow {
  return {
    takenOn: TAKEN_ON,
    row: 15712,
    col: 10554,
    cell: { kind: 'one', lines: 1, booked: false, inhabited: true },
    lines: [pointLine()],
    stations: [
      { grp: '具同#0', stationName: '具同', prefecture: '高知県', distM: 27_742.5 },
      { grp: '中村#0', stationName: '中村', prefecture: '高知県', distM: 27_798.1 },
    ],
    nearestHome: {
      code: '39209',
      name: '土佐清水市',
      label: '高知県土佐清水市',
      district: '松尾',
      row: 15712,
      col: 10554,
    },
    ...over,
  }
}

const NATIONAL: TransitOverviewRow['meta']['national'] = {
  people: 123_262_450,
  byKind: {
    rail: 63_132_658,
    many: 39_599_595,
    booked: 451_840,
    one: 11_141_157,
    none: 8_937_200,
  },
  one75: 2_249_877,
  oneByYear: {
    '2025': 11_141_157,
    '2030': 10_622_749,
    '2035': 10_092_128,
    '2040': 9_549_737,
    '2045': 9_002_314,
    '2050': 8_467_967,
  },
  one75ByYear: {
    '2025': 2_249_877,
    '2030': 2_390_560,
    '2035': 2_363_804,
    '2040': 2_272_433,
    '2045': 2_195_163,
    '2050': 2_233_581,
  },
  oneFlood: 3_886_211,
  oneTimed: 5_757_958,
  oneChecked: 4_979_704,
  oneWeekdayMedian: 7,
  oneUpTo5: 0.4159,
  oneNoSaturday: 0.2178,
  oneNoSunday: 0.3148,
  towns: 1_891,
  townsWithOne: 1_696,
  lines: { national: 12_412, timetable: 7_855, rail_bus: 10 },
}

/** 2026-12-27 に取った時刻表の、本当の全国の値。 */
export function overviewRow(over: Partial<TransitOverviewRow> = {}): TransitOverviewRow {
  return {
    takenOn: TAKEN_ON,
    served: 114_090_414.7,
    timetabledOperators: 676,
    meta: {
      window: ['2027-01-13', '2027-02-24'],
      feeds: { used: 863 },
      national: NATIONAL,
    },
    history: {
      since2010: {
        towns: 945,
        noSunday: { before: 20.5, after: 32.1 },
        noSaturday: { before: 13.1, after: 22.2 },
        noWeekend: { before: 12.8, after: 21.8 },
      },
      since2023: {
        towns: 223,
        byTrips: {
          upTo5: { lostOfDecreased: 47.9 },
          upTo20: { lostOfDecreased: 3.7 },
          over20: { lostOfDecreased: 0.2 },
        },
      },
    },
    ...over,
  }
}

export function timetableRow(over: Partial<TransitTimetableRow> = {}): TransitTimetableRow {
  return {
    source: 'repo',
    operator: '高知西南交通',
    name: '高知西南交通 路線バス',
    license: 'CC BY 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/deed.ja',
    creditUrl: null,
    page: 'https://gtfs-data.jp/search?target_feed=example',
    validTo: '2027-03-31',
    fetchedAt: '2026-12-27T14:06:52+09:00',
    bookedOnly: false,
    ...over,
  }
}

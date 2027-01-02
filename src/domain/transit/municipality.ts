/**
 * バスが 1 路線だけの場所：まち 1 つ（2026-12-31・`docs/transit_data.md` §10）。
 *
 * 市区町村（政令指定都市は区ごと）の、分け方ごとの人・1 路線だけの場所に住む人・地区の一覧・来る路線・地図の色分け・国の一覧表の行。
 * 画面のまちのカードと、AI の「まちの一覧」が同じものを読む。
 */

import {
  transitMunicipality,
  type TransitMunicipalityRow,
  type TransitOfficialRow,
} from '@/db/transit'
import {
  TRANSIT_FUTURE_YEAR,
  type TransitBasisId,
  type TransitDistrict,
  type TransitMunicipality,
  type TransitOfficial,
  type TransitOneLine,
  type TransitSourceRef,
} from '@/shared/transit'
import { allKeysOf, classPeopleOf, oneLineOf, yearRowOf } from './one-line'
import { boundsOf, cellsOf } from './cells'
import { districtsOf, topDistrictJa } from './districts'
import { basisOf, lineRefOf } from './lines'
import {
  BOOKED_NOTE_JA,
  NATIONAL_LINES_NOTE_JA,
  OFFICIAL_NOTE_JA,
  PEOPLE_NOTE_JA,
  PROJECTION_NOTE_JA,
  WALK_NOTE_JA,
} from './notes'
import {
  afterShare,
  dateJa,
  monthJa,
  peopleJa,
  peopleOf,
  shareJa,
  thousandPeopleJa,
} from './numbers'
import {
  COUNTING_SOURCES,
  DISTRICTS_SOURCE,
  FLOOD_SOURCE,
  odptNoticesJa,
  OFFICIAL_LIST_SOURCE,
  PEOPLE_SOURCE,
  STOPS_2010_SOURCE,
} from './sources'

export const FEW_STOPS_JA =
  '国のデータに、このまちのバス停がほとんどありません。市町村の案内を確かめてください。'

/** 1 路線だけの場所の人を、路線の根拠ごとに足す。 */
function peopleByBasis(row: TransitMunicipalityRow): Record<TransitBasisId, number> {
  const sum = (id: TransitBasisId): number =>
    row.lines
      .filter((line) => basisOf(line) === id)
      .reduce((total, line) => total + line.onePeople, 0)
  return { timetable: sum('timetable'), checked: sum('checked'), national: sum('national') }
}

function oneLineOfMunicipality(row: TransitMunicipalityRow): TransitOneLine {
  return oneLineOf(
    {
      byYear: row.oneByYear,
      flood: row.oneFlood,
      byBasis: peopleByBasis(row),
      trips: {
        timed: row.oneTimed,
        weekdayMedian: row.oneWeekday,
        noSaturday: row.oneNoSaturday,
        noSunday: row.oneNoSunday,
      },
    },
    row.people,
  )
}

/** 1 路線だけの場所が見つからないまちの文（人の多いほうを言う）。`placeJa` は、まちの呼び方。 */
export function zeroSentences(row: TransitMunicipalityRow, placeJa: string = row.name): string[] {
  const none = `${placeJa}では、バスが 1 路線だけの場所は見つかりませんでした。`
  const { rail, many, booked, none: unfound } = row.byClass
  if (row.zero === 'served') {
    const served = shareJa(rail + many, row.people)
    return [none, `住む人の ${afterShare(served, 'は、駅か、2 路線以上のバスまで歩けます。')}`]
  }
  return unfound >= booked
    ? [
        none,
        `歩いて行けるバス停が見つからない場所に、${peopleJa(unfound)}が住んでいます（人口の ${shareJa(unfound, row.people)}）。`,
        '公開データに載っていないバスがあるかもしれません。',
      ]
    : [
        none,
        `予約制の乗り物か定期船がある場所に、${peopleJa(booked)}が住んでいます（人口の ${shareJa(booked, row.people)}）。`,
      ]
}

/** まちの要点の文（そのまま画面と AI の答えに出す）。 */
export function municipalitySentences(
  row: TransitMunicipalityRow,
  oneLine: TransitOneLine,
  districts: readonly TransitDistrict[],
): string[] {
  const [top] = districts
  if (row.zero !== null || top === undefined) return zeroSentences(row)
  const future = yearRowOf(row.oneByYear, TRANSIT_FUTURE_YEAR).people
  return [
    `${row.name}では、駅まで 1km より遠く、歩いて行けるバスが 1 路線だけの場所に ${oneLine.peopleJa}が住んでいます（人口の ${oneLine.shareJa}）。`,
    `うち 75 歳以上は ${oneLine.over75.peopleJa}（${oneLine.over75.shareJa}）です。${TRANSIT_FUTURE_YEAR} 年の推計は ${peopleJa(future)}です。`,
    topDistrictJa(top),
  ]
}

function areasJa(name: string, areas: number, thousand: number): string {
  return areas === 0 ? `${name}は 0 地区` : `${name}は ${areas} 地区・${thousandPeopleJa(thousand)}`
}

/** 国の一覧表の行の中身。「交通空白」と「要モニタリング地区」の両方を必ず言う（片方だけだと、届けを言い落とす）。 */
function officialCountsJa(row: TransitOfficialRow, municipalityName: string): string {
  const whole = row.name === municipalityName ? '' : `${row.name}の全体で、`
  return `${whole}${areasJa('「交通空白」', row.gapAreas, row.gapPeopleThousand)}、${areasJa('要モニタリング地区', row.watchAreas, row.watchPeopleThousand)}です。`
}

/** 国の一覧表の行（画面のまちのカードと、AI が国の届けを聞かれたとき）。 */
export function officialOf(
  row: TransitOfficialRow | null,
  municipalityName: string,
): TransitOfficial | null {
  if (row === null) return null
  return {
    nameJa: row.name,
    listedOn: row.listedOn,
    gapAreas: row.gapAreas,
    gapPeopleThousand: row.gapPeopleThousand,
    watchAreas: row.watchAreas,
    watchPeopleThousand: row.watchPeopleThousand,
    listed: row.gapAreas + row.watchAreas > 0,
    textJa: `国の「交通空白」等リストアップ一覧表（${dateJa(row.listedOn)}集計）では、${officialCountsJa(row, municipalityName)}`,
  }
}

/** 国の一覧表の行の短い言い方（前の文で「国の『交通空白』リストアップ調査」と言ったあと）。どちらも 0 と届けたまちは、言わない。 */
export function officialShortSentences(row: TransitMunicipalityRow): string[] {
  const { official } = row
  if (official === null || official.gapAreas + official.watchAreas === 0) return []
  return [
    `国の一覧表（${monthJa(official.listedOn)}集計）では、${officialCountsJa(official, row.name)}`,
  ]
}

/** 読むときの注意（まちと、まちの地区の一覧で同じ）。 */
export function municipalityNotes(row: TransitMunicipalityRow): string[] {
  const untimed = row.lines.some((line) => line.source !== 'timetable')
  return [
    PEOPLE_NOTE_JA,
    WALK_NOTE_JA,
    ...(untimed ? [NATIONAL_LINES_NOTE_JA] : []),
    BOOKED_NOTE_JA,
    PROJECTION_NOTE_JA,
    ...(row.official === null ? [] : [OFFICIAL_NOTE_JA]),
  ]
}

export function municipalitySources(row: TransitMunicipalityRow): TransitSourceRef[] {
  return [
    ...COUNTING_SOURCES,
    PEOPLE_SOURCE,
    DISTRICTS_SOURCE,
    FLOOD_SOURCE,
    ...(row.fewStops ? [STOPS_2010_SOURCE] : []),
    ...(row.official === null ? [] : [OFFICIAL_LIST_SOURCE]),
  ]
}

/** まちの名前・人口・分け方ごとの人。 */
function profileOf(
  row: TransitMunicipalityRow,
): Pick<
  TransitMunicipality,
  | 'code'
  | 'nameJa'
  | 'labelJa'
  | 'prefectureJa'
  | 'population'
  | 'populationJa'
  | 'classes'
  | 'coverage'
> {
  return {
    code: row.code,
    nameJa: row.name,
    labelJa: row.label,
    prefectureJa: row.prefecture,
    population: Math.round(row.people),
    populationJa: peopleJa(row.people),
    classes: classPeopleOf(row.byClass, row.people),
    coverage: peopleOf(row.served, row.people),
  }
}

/** 地図の色分けのマスと範囲。 */
function mapOf(row: TransitMunicipalityRow): Pick<TransitMunicipality, 'cells' | 'bounds'> {
  const bounds = boundsOf(allKeysOf(row.cells))
  if (bounds === null) throw new Error(`まちのセルが 1 つも無い: ${row.code}`)
  return { cells: cellsOf(row.cells), bounds }
}

/** DB の行 → まち 1 つ（純関数）。 */
export function municipalityOf(row: TransitMunicipalityRow): TransitMunicipality {
  const oneLine = oneLineOfMunicipality(row)
  const districts = districtsOf(row.districts, row.lines)
  return {
    ...profileOf(row),
    ...mapOf(row),
    timetablesTakenOn: row.takenOn,
    summaryJa: municipalitySentences(row, oneLine, districts),
    notesJa: municipalityNotes(row),
    noticesJa: odptNoticesJa(row.takenOn),
    sources: municipalitySources(row),
    oneLine,
    zeroReason: row.zero,
    fewStopsJa: row.fewStops ? FEW_STOPS_JA : null,
    lines: row.lines.map((line) => ({
      ...lineRefOf(line, row.takenOn),
      oneLinePeople: Math.round(line.onePeople),
    })),
    timetabledLineCount: row.timedLines,
    districts,
    official: officialOf(row.official, row.name),
  }
}

/** まち 1 つ（DB を読む）。知らないコードは null。 */
export async function loadTransitMunicipality(code: string): Promise<TransitMunicipality | null> {
  const row = await transitMunicipality(code)
  return row === null ? null : municipalityOf(row)
}

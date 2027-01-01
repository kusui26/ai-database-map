/**
 * バスの質問で、AI に渡す値（2027-01-01・PR-4・`docs/transit_data.md` §12.4）。
 *
 * **AI が見る数字は、すべてここの行（`FactLine`）に入っている。** 答えを出す前の照合（`check.ts`）も、同じ行を読む——渡した値と照らす値が
 * 別々だと、渡していない数字を見逃すか、渡した数字を誤りにしてしまう。行には、だれの値か（地区・路線の名前）を付ける。
 */

import { districtsInOrder, fewestTripsOf } from '@/domain/transit/district-order'
import { leaderJa, type ToldDistrict } from '@/domain/transit/district-sentences'
import { onlyLinesJa } from '@/domain/transit/districts'
import { namedLineJa, shortLineNameJa } from '@/domain/transit/lines'
import { OFFICIAL_NOTE_JA } from '@/domain/transit/notes'
import { aboutPeopleJa, peopleJa, shareJa } from '@/domain/transit/numbers'
import {
  type TransitClassId,
  type TransitDistrict,
  type TransitLine,
  type TransitMunicipality,
  type TransitNation,
  type TransitPoint,
  type TransitYear,
} from '@/shared/transit'

/** まちの、地区・路線・会社の名前（路線は、文に書く短い形も）。 */
export type TownNames = {
  readonly districts: readonly string[]
  readonly lines: readonly string[]
  readonly operators: readonly string[]
}

/** 日曜に来るか（`mixed` は路線によって違う・`unknown` は時刻表が無い）。 */
export type Sunday = 'comes' | 'none' | 'mixed' | 'unknown'

/** だれの、来る路線（名前の書き方と、日曜に来るか）と、全体で日曜に来るか。 */
export type Service = {
  readonly of: 'district' | 'line' | 'town'
  readonly lines: readonly { readonly namesJa: readonly string[]; readonly sunday: Sunday }[]
  readonly sunday: Sunday
}

/** 値の行 1 つ。 */
export type FactLine = {
  /** だれの値か（地区か路線の名前）。まち・全国の値なら null。 */
  readonly subjectJa: string | null
  /** どのまちの値か。全国の値と、決まりの説明なら null。 */
  readonly townJa: string | null
  /** 全国の値か。まちの話の中で言うときは、「全国」と言わせる。 */
  readonly nationwide: boolean
  /** どの分け方の値か（駅の近く・2 路線以上…・歩ける人の合計）。別の分け方の数と取り違えていないかを見る。 */
  readonly group: PeopleGroup | null
  /** 文に出てくるかもしれない、まちの名前の全部（照合が、名前の中の数字や言葉を、値や使わない言葉と取り違えないため）。 */
  readonly names: TownNames | null
  /**
   * 地区の行なら、来る路線と、日曜に来るか（「その地区に来ない路線」を言っていないかを見る）。路線の行なら、その路線が日曜に来るか。まちの
   * 本数の行なら、まちの全体で。
   */
  readonly service: Service | null
  /** 地区の一部の人だけを数えた行なら、地区の全部の人（「5,562 人」）。その数は、「5,562 人のうち」と言わせる。 */
  readonly wholeJa: string | null
  readonly textJa: string
}

/** 人を分けた組。`far` は駅まで 1km より遠い所の全部、`covered` は駅か定時のバス停まで歩ける人。 */
export type PeopleGroup = TransitClassId | 'far' | 'covered'

const general = (textJa: string): FactLine => ({
  ...{ subjectJa: null, townJa: null, nationwide: false, group: null, names: null, service: null },
  ...{ wholeJa: null, textJa },
})

const ofGroup = (group: PeopleGroup, textJa: string): FactLine => ({ ...general(textJa), group })

/** 行に、どのまちの値かを付ける（まちどうしを比べる答えで、別のまちの値と取り違えていないかを見るため）。 */
export function ofTown(townJa: string, facts: readonly FactLine[]): FactLine[] {
  return facts.map((each) => ({ ...each, townJa }))
}

/** 行に、その中に出てくるかもしれない名前を付ける。 */
export function withNames(names: TownNames, facts: readonly FactLine[]): FactLine[] {
  return facts.map((each) => ({ ...each, names }))
}

type NamedLine = { readonly operatorJa: string; readonly nameJa: string }

/** 路線の名前（全部の形と、文に書く短い形）。 */
function lineNames(lines: readonly NamedLine[]): string[] {
  return [...new Set(lines.flatMap(({ nameJa }) => [nameJa, shortLineNameJa(nameJa)]))]
}

/** 地区と路線から、名前だけを取り出す。 */
export function namesOfTown({
  districts,
  lines,
}: {
  readonly districts: readonly { readonly nameJa: string }[]
  readonly lines: readonly NamedLine[]
}): TownNames {
  return {
    districts: districts.map(({ nameJa }) => nameJa),
    lines: lineNames(lines),
    operators: [...new Set(lines.map(({ operatorJa }) => operatorJa))],
  }
}

/** 1 路線だけの所とは別の分け方の人を言う文（そのまちに 1 路線だけの所が無いときの文など）。 */
const GROUP_SENTENCES: readonly (readonly [PeopleGroup, string])[] = [
  ['none', 'バス停が見つからない場所に'],
  ['booked', '予約制の乗り物か定期船がある場所に'],
]

/** 文 → 値の行（まち・全国の値）。別の分け方の人を言う文には、その分け方を付ける（「1 路線だけの場所の人」と取り違えさせない）。 */
export function generalFacts(sentences: readonly string[]): FactLine[] {
  return sentences.map((textJa) => {
    const group = GROUP_SENTENCES.find(([, words]) => textJa.includes(words))?.[0] ?? null
    return { ...general(textJa), group }
  })
}

/** AI に渡す地区の数の上限（表には全部出る）。 */
export const FACT_DISTRICTS_MAX = 12

/** 地区に来る路線と本数（場所によって違う路線が来る地区では、路線ごとに）。 */
function arrivalsJa({ lines }: TransitDistrict): string {
  if (lines.length === 1) return `来るのは${onlyLinesJa(lines)}（${lines[0]?.trips.textJa ?? ''}）`
  const each = lines.map((line) => `${namedLineJa(line)}（${line.trips.textJa}）`)
  return `場所によって、次のどれか 1 つだけが来る：${each.join('・')}`
}

/** 日曜に来るか（路線ごとの日曜の本数から）。 */
function sundayOf(trips: readonly (number | null)[]): Sunday {
  const known = trips.flatMap((each) => (each === null ? [] : [each > 0]))
  if (known.length < trips.length) return known.includes(true) ? 'mixed' : 'unknown'
  if (known.every((comes) => comes)) return 'comes'
  return known.includes(true) ? 'mixed' : 'none'
}

/** 地区か路線 1 つの、来る路線と、日曜に来るか。 */
function serviceOf(
  of: Service['of'],
  lines: readonly (NamedLine & { readonly trips: { readonly sunday: number | null } })[],
): Service {
  return {
    of,
    lines: lines.map((line) => ({
      namesJa: lineNames([line]),
      sunday: sundayOf([line.trips.sunday]),
    })),
    sunday: sundayOf(lines.map(({ trips }) => trips.sunday)),
  }
}

function districtFact(district: TransitDistrict): FactLine {
  const { nameJa, people, over75, people2050, flood, areaKm2, lines } = district
  const parts = [
    `住んでいる人 ${peopleJa(people)}（うち 75 歳以上 ${over75.peopleJa}・${over75.shareJa}）`,
    `2050 年の推計 ${peopleJa(people2050)}`,
    `洪水の浸水想定区域に住む人 ${peopleJa(flood)}`,
    `面積 ${areaKm2} km²`,
    arrivalsJa(district),
  ]
  return { ...general(parts.join('。')), subjectJa: nameJa, service: serviceOf('district', lines) }
}

/**
 * 条件に合う路線の来る所の人だけを数えた地区（`whole` は、同じ地区の全部）。**地区の全部の行も一緒に渡す**——一部だけを渡すと、AI が
 * 「中津川に住む人は 448 人」「中津川には日曜に来ない」と、地区の全部のことのように言う。
 */
function partlyFacts(district: ToldDistrict, whole: TransitDistrict): FactLine[] {
  const { nameJa, people, over75, people2050 } = district
  const wholeJa = peopleJa(whole.people)
  const parts = [
    `条件に合う路線の来る所の人は、${wholeJa}のうち ${peopleJa(people)}（75 歳以上 ${over75.peopleJa}・${over75.shareJa}）`,
    `2050 年の推計 ${peopleJa(people2050)}`,
    arrivalsJa(district),
  ]
  const partly = { ...general(parts.join('。')), subjectJa: nameJa, wholeJa }
  return [partly, districtFact(whole)]
}

function factsOfDistrict(district: ToldDistrict, all: readonly TransitDistrict[]): FactLine[] {
  const whole = all.find(({ nameJa }) => nameJa === district.nameJa)
  return (district.wholePeople ?? null) === null || whole === undefined
    ? [districtFact(district)]
    : partlyFacts(district, whole)
}

/**
 * 地区の一覧の、はじめのほうの地区（`all` は、まちの地区の全部）。多ければ途中までだと書く（AI が、一部を全部のように並べないように）。
 */
export function districtFacts(
  districts: readonly ToldDistrict[],
  all: readonly TransitDistrict[] = districts,
): FactLine[] {
  const rest = districts.length - FACT_DISTRICTS_MAX
  return [
    ...districts.slice(0, FACT_DISTRICTS_MAX).flatMap((each) => factsOfDistrict(each, all)),
    ...(rest <= 0
      ? []
      : [
          general(
            `ここに書いた地区は、${districts.length} 地区のうち、はじめの ${FACT_DISTRICTS_MAX} 地区だけ（残りの ${rest} 地区は、画面の表と CSV にある。地区を並べるときは、一部だと言う）`,
          ),
        ]),
  ]
}

function yearFact({ year, people, over75 }: TransitYear): FactLine {
  return general(
    `${year} 年：${peopleJa(people)}（うち 75 歳以上 ${peopleJa(over75)}・${shareJa(over75, people)}）`,
  )
}

/** 1 路線だけの場所に住む人の、年ごとの推計。 */
export function yearFacts(byYear: readonly TransitYear[]): FactLine[] {
  return byYear.map(yearFact)
}

/** 運行する会社・市町村ごとの、1 路線だけの場所に住む人（多い順）。 */
function operatorsJa({ lines }: TransitMunicipality): string[] {
  const totals = lines.reduce((sums, { operatorJa, oneLinePeople }) => {
    return sums.set(operatorJa, (sums.get(operatorJa) ?? 0) + oneLinePeople)
  }, new Map<string, number>())
  const words = [...totals]
    .filter(([, people]) => people > 0)
    .sort(([, a], [, b]) => b - a)
    .map(([operatorJa, people]) => `${operatorJa} ${peopleJa(people)}`)
  return words.length === 0
    ? []
    : [`1 路線だけの場所に住む人を、その路線を運行する会社・市町村で分けると、${words.join('・')}`]
}

/** 分け方ごとの人と、駅から遠い人・歩ける人の合計。`write` は人の数の書き方（全国は、おおよその数）。 */
function groupFacts(
  { classes, coverage, population }: Pick<TransitNation, 'classes' | 'coverage' | 'population'>,
  write: (people: number) => string,
): FactLine[] {
  const rail = classes.find(({ id }) => id === 'rail')?.people ?? 0
  const far = population - rail
  return [
    ...classes.map(({ id, labelJa, peopleJa: people, shareJa: share }) =>
      ofGroup(id, `「${labelJa}」場所に住む人は ${people}（人口の ${share}）`),
    ),
    ofGroup(
      'far',
      `駅まで 1km より遠い場所に住む人は、全部で ${write(far)}（人口の ${shareJa(far, population)}）`,
    ),
    ofGroup(
      'covered',
      `駅か、定時のバス停まで歩ける人（交通カバー率）は ${coverage.peopleJa}（人口の ${coverage.shareJa}）`,
    ),
  ]
}

/** まちの、平日の本数と、日曜に来るか。時刻表が無ければ、分からないと書く（書かないと、全国の割合をまちの値のように答えた）。 */
function tripFacts({ oneLine, zeroReason }: TransitMunicipality): FactLine[] {
  const { trips } = oneLine
  if (zeroReason !== null) return []
  if (trips === null) {
    return [
      general(
        'バスが 1 路線だけの場所に来るバスの、平日の本数と、日曜に来るかどうかは、分からない（時刻表のオープンデータが見つからないため）',
      ),
    ]
  }
  const { timed, noSunday } = trips
  const sunday =
    noSunday.people === 0 ? 'comes' : noSunday.people >= timed.people ? 'none' : 'mixed'
  const service: Service = { of: 'town', lines: [], sunday }
  return [general(trips.textJa), { ...general(trips.shortJa), service }]
}

/** まちの内訳・交通カバー率・洪水・本数・来る路線の数。 */
export function overviewFacts(municipality: TransitMunicipality): FactLine[] {
  const { oneLine, populationJa, lines, districts } = municipality
  return [
    general(`まちの人口（2025 年の推計）は ${populationJa}`),
    ...groupFacts(municipality, peopleJa),
    ...tripFacts(municipality),
    ...[
      `バスが 1 路線だけの場所のうち、洪水の浸水想定区域に住む人は ${oneLine.flood.peopleJa}（1 路線だけの場所の人の ${oneLine.flood.shareJa}）`,
      `平日にこのまちに来るバスは、全部で ${lines.length} 路線`,
      `バスが 1 路線だけの地区は ${districts.length} 地区`,
      ...operatorsJa(municipality),
    ].map(general),
  ]
}

/** まちの中で、75 歳以上の割合と、平日の本数で見た、いちばんの地区（「いちばん厳しい地区は？」に、いくつかの見方で答えるため）。 */
export function leaderFacts(districts: readonly TransitDistrict[]): FactLine[] {
  return (['over75', 'trips'] as const).flatMap((order) => {
    const [top] = districtsInOrder(districts, order)
    if (top === undefined || (order === 'trips' && fewestTripsOf(top) === null)) return []
    return [general(leaderJa(order, districtsInOrder(districts, order)))]
  })
}

/** AI に渡す、まちに来る路線の数の上限。 */
const FACT_LINES_MAX = 60

/** まちに来る路線の一覧（この路線だけの場所に住む人と、本数）。 */
export function townLineFacts(lines: readonly TransitMunicipality['lines'][number][]): FactLine[] {
  return lines.slice(0, FACT_LINES_MAX).map((line) => ({
    ...general(
      `${namedLineJa(line)}：この路線だけが来る場所に住む人 ${peopleJa(line.oneLinePeople)}。${line.trips.textJa}`,
    ),
    subjectJa: line.nameJa,
    service: serviceOf('line', [line]),
  }))
}

/** 国の一覧表の行（聞かれたときだけ渡す）。 */
export function officialFacts({ official }: TransitMunicipality): FactLine[] {
  return official === null
    ? [general('国の「交通空白」等リストアップ一覧表に、このまちの数字は見つからない')]
    : [general(official.textJa), general(OFFICIAL_NOTE_JA)]
}

/** 全国の値（どのバスの質問でも、プロンプトに載せる）。人の数は、おおよその数（有効数字 2 桁）。 */
export function nationFacts(nation: TransitNation): FactLine[] {
  const { oneLine, changes, counts } = nation
  const facts = [
    ...[
      ...nation.summaryJa,
      `うち 75 歳以上は ${oneLine.over75.peopleJa}（1 路線だけの場所の人の ${oneLine.over75.shareJa}）`,
      ...oneLine.byYear.map(
        ({ year, people }) =>
          `${year} 年の推計：1 路線だけの場所に住む人は ${aboutPeopleJa(people)}`,
      ),
      changes.since2010.noSunday.textJa,
      changes.since2010.noWeekend.textJa,
      changes.since2023.textJa,
      `数えたのは ${counts.municipalities} の市区町村（政令指定都市は区ごと）。使った時刻表は ${counts.timetables}`,
    ].map(general),
    ...groupFacts(nation, aboutPeopleJa),
  ]
  return facts.map((each) => ({ ...each, nationwide: true }))
}

/** 路線 1 つ（沿線の人・この路線だけの場所の人・本数・時間帯・根拠・この路線だけの地区）。 */
export function lineFacts(line: TransitLine): FactLine[] {
  const { trips, hoursJa, basisJa, noteJa, municipalities, districts, onlyThis } = line
  const name = namedLineJa(line)
  return [
    ...generalFacts(line.summaryJa),
    { ...general(`${name}の本数：${trips.textJa}`), service: serviceOf('line', [line]) },
    ...(hoursJa === null ? [] : [general(`${name}の、始発から終発まで：${hoursJa}`)]),
    general(`${name}の根拠：${basisJa}${noteJa === null ? '' : `（${noteJa}）`}`),
    general(`${name}が通るまち：${municipalities.map(({ labelJa }) => labelJa).join('・')}`),
    ...yearFacts(onlyThis.byYear),
    ...districts.slice(0, FACT_DISTRICTS_MAX).map(({ nameJa, people, over75 }) => ({
      ...general(
        `この路線だけが来る場所に住む人 ${peopleJa(people)}（うち 75 歳以上 ${over75.shareJa}）`,
      ),
      subjectJa: nameJa,
      // この地区に来る路線の 1 つ（ほかの路線が来る所もあるかもしれない）。日曜に来るかも、路線の全体のことなので、地区のこととしては言えない
      service: { ...serviceOf('district', [line]), sunday: 'unknown' as const },
    })),
  ]
}

/** これより近い駅は、その場所そのもの（駅を選んでいるとき。「赤羽駅まで 0m」とは言わせない）。 */
const SAME_PLACE_M = 50

/** 場所 1 つ（分け方・来る路線・近い駅・地区）。 */
export function pointFacts(point: TransitPoint): FactLine[] {
  const { lines, stations, place, class: kind, lineCountJa } = point
  return withNames(namesOfTown({ districts: [], lines }), [
    ...generalFacts(point.summaryJa.filter((each) => !each.startsWith('いちばん近い駅は'))),
    general(`この場所の分け方は「${kind.labelJa}」。平日に来る路線の数：${lineCountJa}`),
    ...lines.map((line) => ({
      ...general(`${namedLineJa(line)}：${line.trips.textJa}`),
      subjectJa: line.nameJa,
    })),
    ...stations
      .filter(({ distM }) => distM > SAME_PLACE_M)
      .map(({ stationName, distanceJa }) => general(`${stationName}駅まで直線で ${distanceJa}`)),
    ...(place === null
      ? []
      : [
          general(
            `${place.here ? 'この場所' : 'いちばん近い、人の住む所'}は、${place.labelJa}の${place.districtJa}`,
          ),
        ]),
  ])
}

/** 値の行 → モデルに渡す文（「グリーンハイツ：住んでいる人 703 人…」）。 */
export function factTextJa({ subjectJa, textJa }: FactLine): string {
  return subjectJa === null ? textJa : `${subjectJa}：${textJa}`
}

/**
 * バスの路線 1 つの答え（2027-01-01・PR-4）。路線は、まちに来る路線の中から名前で探す——全国から名前だけでは探さない（「1 番」「循環線」は
 * 各地にある）。政令指定都市は区ごとに数えているので、市の名前で聞かれたら、全部の区から探す。
 */

import { loadTransitLine } from '@/domain/transit/line'
import { linesAsked } from '@/domain/transit/line-name'
import { namedLineJa } from '@/domain/transit/lines'
import { peopleJa } from '@/domain/transit/numbers'
import { type TransitArea } from '@/domain/transit/place'
import { type TransitLine, type TransitMunicipality } from '@/shared/transit'
import { type BusAnswer, type BusAsker, townFacts, townFollowUps } from './answer'
import { askedPlaceOf, type Town, townAt } from './asked-place'
import { townEn } from './english'
import { lineFacts, namesOfTown, townLineFacts, withNames } from './facts'
import {
  LIST_SHAPE,
  manyAnswer,
  nearAnswer,
  notFoundAnswer,
  plainAnswer,
  severalAnswer,
  whichPlaceAnswer,
} from './place-answer'

/** 聞き返すときに並べる路線の数の上限（携帯で読める長さ。照合が許す、文の中に並べてよい名前の数と同じ）。 */
const LINES_MAX = 6

/** 本数と時間帯の文。 */
function serviceSentences({ trips, hoursJa }: TransitLine): string[] {
  if (trips.weekday === null) return [`${trips.textJa}。`]
  return [
    `${trips.textJa}です。`,
    ...(hoursJa === null ? [] : [`走っている時間帯は ${hoursJa} です。`]),
  ]
}

/** 路線 1 つの文：沿線の人 → この路線だけの場所の人 → 本数と時間帯。 */
function lineSentences(line: TransitLine): string[] {
  return [...line.summaryJa.slice(0, 2), ...serviceSentences(line)]
}

function lineAnswer(
  line: TransitLine,
  municipality: TransitMunicipality,
  suggestionsJa: readonly string[],
): BusAnswer {
  const { code } = municipality
  return {
    sentencesJa: lineSentences(line),
    ...{ notesJa: [], guideJa: null },
    english: townEn(municipality),
    facts: withNames(namesOfTown(municipality), [...lineFacts(line), ...townFacts(municipality)]),
    effect: {
      ...{ kind: 'bus', code, districtJa: null, panel: null },
      suggestionsJa,
    },
    final: 'never',
  }
}

type LineOfTown = TransitMunicipality['lines'][number]

/** 路線を探す所（まちか、政令指定都市の全体）と、そこに来る路線。 */
type Searched = {
  readonly placeJa: string
  readonly towns: readonly Town[]
  readonly lines: readonly LineOfTown[]
  /** 路線ごとの、この路線だけの場所に住む人（四捨五入する前）。 */
  readonly people: ReadonlyMap<string, number>
}

/** まちごとの路線を 1 つにまとめる。いくつかの区を通る路線の人は、四捨五入する前の数を足す。 */
function searchedIn(placeJa: string, towns: readonly Town[]): Searched {
  const people = towns
    .flatMap(({ row }) => row.lines)
    .reduce<Map<string, number>>(
      (sums, { id, onePeople }) => sums.set(id, (sums.get(id) ?? 0) + onePeople),
      new Map(),
    )
  const byId = new Map(
    towns.flatMap(({ municipality }) => municipality.lines).map((line) => [line.id, line]),
  )
  const lines = [...byId.values()].map((line) => ({
    ...line,
    oneLinePeople: Math.round(people.get(line.id) ?? 0),
  }))
  return { placeJa, towns, lines, people }
}

/** 路線の名前を並べる（多ければ途中まで）。 */
function lineNamesJa(lines: readonly LineOfTown[]): string {
  const names = lines.slice(0, LINES_MAX).map(namedLineJa).join('・')
  return lines.length > LINES_MAX ? `${names}ほか` : names
}

/** 平日の本数も一緒に言う、路線の数の上限（「205系統は 1 日何本？」に、3 つの路線が当たることがある）。 */
const LINES_WITH_TRIPS_MAX = 4

/** 路線の名前と、平日の本数。 */
function lineWithTripsJa(line: LineOfTown): string {
  const { weekday, weekdayJa } = line.trips
  if (weekday === null) return `${namedLineJa(line)}（本数は分からない）`
  return `${namedLineJa(line)}（平日は${/^\d/.test(weekdayJa) ? '片道 ' : ''}${weekdayJa}）`
}

/** 当たった路線を並べる。少なければ、平日の本数も。 */
function foundLinesJa(found: readonly LineOfTown[]): string {
  return found.length > LINES_WITH_TRIPS_MAX
    ? lineNamesJa(found)
    : found.map(lineWithTripsJa).join('・')
}

/** 名前に当たる路線が無いときの文（似た名前を探せるように、来る路線を並べる）。 */
function missingSentences(askedJa: string, { placeJa, lines }: Searched): string[] {
  return [
    `${placeJa}に来るバスの中に、「${askedJa}」という名前の路線は見つかりません。`,
    ...(lines.length === 0 ? [] : [`${placeJa}に来るのは、${lineNamesJa(lines)}です。`]),
  ]
}

/** 名前に当たる路線がいくつもあるときの文（系統の番号の枝分かれなど）。言えるのは、探した所の中のことだけ。 */
function severalSentences(
  askedJa: string,
  { placeJa, people: byLine }: Searched,
  found: readonly LineOfTown[],
): string[] {
  const people = found.reduce((sum, { id }) => sum + (byLine.get(id) ?? 0), 0)
  return [
    `${placeJa}で「${askedJa}」に当たるのは ${found.length} 路線あります：${foundLinesJa(found)}。`,
    Math.round(people) === 0
      ? `${placeJa}の中には、そのどれか 1 つだけが来る場所は見つかりません（沿線のどこにも、歩いて行ける駅か、ほかのバスか、予約制の交通があります）。`
      : `${placeJa}の中で、そのどれか 1 つだけが来る場所に住んでいる人は、合わせて ${peopleJa(people)}です。`,
  ]
}

/** 名前だけでは 1 つに決まらない路線の答え。来る路線の全部を AI に渡し、近い名前を選ばせる。 */
function unclearLine(askedJa: string, searched: Searched, found: readonly LineOfTown[]): BusAnswer {
  const sentences =
    found.length === 0
      ? missingSentences(askedJa, searched)
      : severalSentences(askedJa, searched, found)
  const listed = found.length === 0 ? searched.lines : found
  const answer = plainAnswer(sentences, [])
  const facts = [...answer.facts, ...townLineFacts(listed)]
  const names = namesOfTown({
    districts: searched.towns.flatMap(({ municipality }) => municipality.districts),
    lines: searched.lines,
  })
  return { ...answer, facts: withNames(names, facts), final: 'never' }
}

/** 路線の答えと一緒に開くまち：その路線だけが来る場所の人が、いちばん多いまち（まちが 1 つなら、そのまち）。 */
function townOfLine({ towns }: Searched, id: string): Town | null {
  const peopleIn = ({ municipality }: Town): number =>
    municipality.lines.find((line) => line.id === id)?.oneLinePeople ?? -1
  const [first = null, ...others] = towns
  return others.reduce<Town | null>(
    (most, town) => (most === null || peopleIn(town) > peopleIn(most) ? town : most),
    first,
  )
}

/** 名前か番号に当たる路線を探して答える。 */
async function lineAmong(askedJa: string, searched: Searched, asker: BusAsker): Promise<BusAnswer> {
  const rows = searched.towns.flatMap(({ row }) => row.lines)
  const ids = new Set(linesAsked(rows, askedJa).map(({ id }) => id))
  const found = searched.lines.filter(({ id }) => ids.has(id))
  const [only, ...others] = found
  if (only === undefined || others.length > 0) return unclearLine(askedJa, searched, found)
  const [line, town] = [await loadTransitLine(only.id), townOfLine(searched, only.id)]
  return line === null || town === null
    ? unclearLine(askedJa, searched, [])
    : lineAnswer(line, town.municipality, await townFollowUps([], town, asker))
}

/** まち 1 つの中から探す。 */
function lineInTown(askedJa: string, town: Town, asker: BusAsker): Promise<BusAnswer> {
  return lineAmong(askedJa, searchedIn(town.municipality.labelJa, [town]), asker)
}

/** 政令指定都市（と東京 23 区）の、全部の区から探す。都道府県は広いので、市区町村を聞く。 */
async function lineInArea(
  askedJa: string,
  { kind, nameJa, municipalities }: TransitArea,
  asker: BusAsker,
): Promise<BusAnswer> {
  if (kind === 'prefecture') {
    return plainAnswer(
      [
        `路線は、市区町村の名前と一緒に聞いてください（${nameJa}の中にも、同じような名前の路線がいくつもあるため）。`,
      ],
      [],
    )
  }
  const loaded = await Promise.all(municipalities.map(({ code }) => townAt(code)))
  const towns = loaded.flatMap((town) => town ?? [])
  return lineAmong(askedJa, searchedIn(nameJa, towns), asker)
}

/** 路線の質問に答える。`placeJa` は、どのまちの路線か（言われていなければ、開いているまち）。 */
export async function answerBusLine(
  { lineJa, placeJa }: { readonly lineJa: string; readonly placeJa: string | null },
  asker: BusAsker,
): Promise<BusAnswer> {
  const place = await askedPlaceOf(placeJa, asker.openCode)
  switch (place.kind) {
    case 'town':
      return lineInTown(lineJa, place.town, asker)
    case 'area':
      return lineInArea(lineJa, place.area, asker)
    case 'many':
      return manyAnswer(placeJa ?? '', place.rows, LIST_SHAPE)
    case 'several':
      return severalAnswer(place.rows, LIST_SHAPE)
    case 'near':
      return nearAnswer(placeJa ?? '', place.rows, LIST_SHAPE)
    case 'none':
      return notFoundAnswer(placeJa ?? '')
    case 'nation':
    case 'unsaid':
      return whichPlaceAnswer()
  }
}

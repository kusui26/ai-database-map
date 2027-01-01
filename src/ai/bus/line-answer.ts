/**
 * バスの路線 1 つの答え（2027-01-01・PR-4）。路線は、まちに来る路線の中から名前で探す——全国から名前だけでは探さない（「1 番」「循環線」は
 * 各地にある）。
 */

import { transitMunicipality, type TransitMunicipalityRow } from '@/db/transit'
import { lineNamed } from '@/domain/transit/district-conditions'
import { loadTransitLine } from '@/domain/transit/line'
import { namedLineJa } from '@/domain/transit/lines'
import { peopleJa } from '@/domain/transit/numbers'
import { municipalityOf } from '@/domain/transit/municipality'
import { resolveTransitPlace } from '@/domain/transit/place'
import { municipalityRows } from '@/domain/transit/search'
import { type TransitLine, type TransitMunicipality } from '@/shared/transit'
import { type BusAnswer, type BusAsker, townFacts, townFollowUps } from './answer'
import { townEn } from './english'
import { lineFacts, namesOfTown, townLineFacts, withNames } from './facts'
import { manyAnswer, notFoundAnswer, plainAnswer, whichPlaceAnswer } from './place-answer'

/** 聞き返すときに並べる路線の数の上限。 */
const LINES_MAX = 8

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

/** 路線の名前を並べる（多ければ途中まで）。 */
function lineNamesJa(lines: readonly LineOfTown[]): string {
  const names = lines.slice(0, LINES_MAX).map(namedLineJa).join('・')
  return lines.length > LINES_MAX ? `${names}ほか` : names
}

/** 名前に当たる路線が無いときの文（似た名前を探せるように、来る路線を並べる）。 */
function missingSentences(askedJa: string, { labelJa, lines }: TransitMunicipality): string[] {
  return [
    `${labelJa}に来るバスの中に、「${askedJa}」という名前の路線は見つかりません。`,
    ...(lines.length === 0 ? [] : [`このまちに来るのは、${lineNamesJa(lines)}です。`]),
  ]
}

/** 名前に当たる路線がいくつもあるときの文（系統の番号の枝分かれなど）。 */
function severalSentences(
  askedJa: string,
  { labelJa }: TransitMunicipality,
  found: readonly LineOfTown[],
): string[] {
  const people = found.reduce((sum, { oneLinePeople }) => sum + oneLinePeople, 0)
  return [
    `${labelJa}で「${askedJa}」に当たるのは ${found.length} 路線あります（${lineNamesJa(found)}）。`,
    people === 0
      ? 'そのどれか 1 つだけが来る場所に住んでいる人は 0 人です（沿線のどの場所にも、歩いて行ける駅か、ほかのバスか、予約制の交通があります）。'
      : `そのどれか 1 つだけが来る場所に住んでいる人は、合わせて ${peopleJa(people)}です。`,
  ]
}

/** 名前だけでは 1 つに決まらない路線の答え。来る路線の全部を AI に渡し、近い名前を選ばせる。 */
function unclearLine(
  askedJa: string,
  municipality: TransitMunicipality,
  found: readonly LineOfTown[],
): BusAnswer {
  const sentences =
    found.length === 0
      ? missingSentences(askedJa, municipality)
      : severalSentences(askedJa, municipality, found)
  const listed = found.length === 0 ? municipality.lines : found
  const answer = plainAnswer(sentences, [])
  const facts = [...answer.facts, ...townLineFacts(listed)]
  return { ...answer, facts: withNames(namesOfTown(municipality), facts), final: 'never' }
}

async function lineInTown(
  askedJa: string,
  row: TransitMunicipalityRow,
  asker: BusAsker,
): Promise<BusAnswer> {
  const municipality = municipalityOf(row)
  const ids = row.lines.filter((line) => lineNamed(line, askedJa)).map(({ id }) => id)
  const found = municipality.lines.filter(({ id }) => ids.includes(id))
  const exact = found.filter(({ nameJa }) => nameJa === askedJa)
  const [only, ...others] = exact.length === 1 ? exact : found
  if (only === undefined || others.length > 0) return unclearLine(askedJa, municipality, found)
  const line = await loadTransitLine(only.id)
  return line === null
    ? unclearLine(askedJa, municipality, [])
    : lineAnswer(line, municipality, await townFollowUps([], { row, municipality }, asker))
}

/** 路線の質問に答える。`placeJa` は、どのまちの路線か（言われていなければ、開いているまち）。 */
export async function answerBusLine(
  { lineJa, placeJa }: { readonly lineJa: string; readonly placeJa: string | null },
  asker: BusAsker,
): Promise<BusAnswer> {
  const place = placeJa === null ? null : resolveTransitPlace(placeJa, await municipalityRows())
  if (place?.kind === 'many') return manyAnswer(placeJa ?? '', place.rows, 'districts')
  if (place !== null && place.kind !== 'one') return notFoundAnswer(placeJa ?? '')
  const code = place?.row.code ?? asker.openCode
  if (code === null) return whichPlaceAnswer()
  const row = await transitMunicipality(code)
  return row === null ? whichPlaceAnswer() : lineInTown(lineJa, row, asker)
}

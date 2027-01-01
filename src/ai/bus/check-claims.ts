/**
 * バスの答えの中の、数でない主張が、渡した値と逆でないか（純関数・2027-01-01・PR-4・`docs/transit_data.md` §12.4）。
 *
 * 数字がすべて合っていても、言っていることが誤りのことがある：
 *
 * - **増える・減るの向き**：「3,073 人から 1,416 人に増える」・「2050 年には 1,416 人に増える」
 * - **その地区に来ない路線**：「中浜に来るのは窪津線」（来るのは足摺線）
 * - **いちばんの地区**：いちばん人の多いグリーンハイツを差し置いて、「いちばん多いのは中浜」
 * - **日曜に来る・来ない**：日曜に 8 本来る中浜を「日曜に来ません」
 *
 * 日本語の文だけを見る（英語の答えは、向きだけ）。言い方が決まらず、はっきり逆だと言えないものは止めない。
 */

import { type DistrictService, type FactLine } from './facts'
import { type KnownNumber, knownNumbers } from './known-numbers'
import { type Named, namedIn, numberedNames, townsIn, withoutNames, withoutOwnTown } from './names'
import { yearBefore } from './number-words'
import { numbersIn, type NumberToken, plainText } from './text-numbers'
import { type CheckInput, type Violation } from './violation'
import { sentencesOf } from './words'

// --- 増える・減るの向き ------------------------------------------------------------------------

const UP = /増え|増加|増し|上が|\b(?:increas|grow|ris|up\b)\w*/i
const DOWN = /減る|減り|減っ|減少|下が|\b(?:decreas|declin|drop|fall|shrink|down\b)\w*/i
/** 「A から B に」の B のあと、向きの言葉を探す長さ。 */
const DIRECTION_REACH = 24

/** 「A から B」と言っている、同じ単位の 2 つの数。 */
type Change = { readonly from: NumberToken; readonly to: NumberToken }

function changesIn(sentence: string, numbered: readonly string[]): Change[] {
  const tokens = numbersIn(withoutNames(sentence, numbered))
  return tokens.flatMap((from, index) => {
    const to = tokens.slice(index + 1).find(({ unit }) => unit === from.unit)
    if (to === undefined || !['people', 'percent', 'trips'].includes(from.unit)) return []
    const between = sentence.slice(from.end, to.start)
    return /から|\bto\b/.test(between) ? [{ from, to }] : []
  })
}

/** 向きが逆か（どちらの言葉も無い・両方あるときは、決められない）。 */
function isReversed(
  { from, to }: Change,
  sentence: string,
  language: CheckInput['language'],
): boolean {
  const said = language === 'en' ? sentence : sentence.slice(to.end, to.end + DIRECTION_REACH)
  const [up, down] = [UP.test(said), DOWN.test(said)]
  if (up === down || from.value === to.value) return false
  return up !== to.value > from.value
}

function trendViolations(
  sentence: string,
  numbered: readonly string[],
  language: CheckInput['language'],
): Violation[] {
  return changesIn(sentence, numbered)
    .filter((change) => isReversed(change, sentence, language))
    .map(({ from, to }) => ({
      kind: 'trend',
      detail: sentence.slice(from.start, to.end + DIRECTION_REACH),
    }))
}

/** 推計の、はじめの先の年（これより先の数を「増える・減る」と言うときは、いまの数と比べている）。 */
const FIRST_FUTURE_YEAR = 2030

/** その数が、何年の数だと言っているか（英語は、文の中の先の年）。先の年でなければ null。 */
function futureYearOf(
  { start }: NumberToken,
  sentence: string,
  language: CheckInput['language'],
): number | null {
  const years = numbersIn(sentence).filter(({ unit }) => unit === 'year')
  const year =
    language === 'ja'
      ? yearBefore(sentence.slice(0, start))
      : (years.find(({ value }) => value >= FIRST_FUTURE_YEAR)?.value ?? null)
  return year !== null && year >= FIRST_FUTURE_YEAR ? year : null
}

/** 先の年の、人の数（「2050 年：40 人（うち 75 歳以上 16 人・40%）」の 40% は、人の数ではない）。 */
function futurePeople(known: readonly KnownNumber[]): KnownNumber[] {
  return known.filter(({ token, year }) => token.unit === 'people' && year !== null)
}

/** 同じものの、いまの数（同じ組＝同じ地区かまちの、同じ種類の数）。 */
function currentOf(future: KnownNumber, known: readonly KnownNumber[]): number | null {
  const current = known.find(
    ({ series, year, measure, token }) =>
      series === future.series &&
      year === null &&
      token.unit === 'people' &&
      measure === future.measure,
  )
  return current?.token.value ?? null
}

/** 先の数 1 つだけで「1,416 人に増える」と言う文の、向き（言っていなければ null）。 */
function saidDirection(
  { end }: NumberToken,
  sentence: string,
  language: CheckInput['language'],
): 'up' | 'down' | null {
  const [clause = ''] = sentence.slice(end, end + DIRECTION_REACH).split(/[、。]/)
  const said = language === 'en' ? sentence : clause
  const [up, down] = [UP.test(said), DOWN.test(said)]
  if (up === down) return null
  return up ? 'up' : 'down'
}

/** 先の数 1 つだけで言った向きが、いまの数と比べて逆のもの。同じ数がいくつもあれば、どれと比べても逆のときだけ。 */
function singleTrendViolations(
  sentence: string,
  numbered: readonly string[],
  known: readonly KnownNumber[],
  language: CheckInput['language'],
): Violation[] {
  const paired = changesIn(sentence, numbered).flatMap(({ from, to }) => [from.start, to.start])
  const tokens = numbersIn(withoutNames(sentence, numbered)).filter(
    ({ unit, start }) => unit === 'people' && !paired.includes(start),
  )
  return tokens.flatMap((token) => {
    const year = futureYearOf(token, sentence, language)
    const direction = saidDirection(token, sentence, language)
    if (year === null || direction === null) return []
    const before = futurePeople(known)
      .filter((each) => each.year === year && each.token.value === token.value)
      .flatMap((each) => currentOf(each, known) ?? [])
    const isWrong = (now: number): boolean => (direction === 'up') !== token.value > now
    return before.length > 0 && before.every(isWrong)
      ? [{ kind: 'trend', detail: sentence.slice(token.start, token.end + DIRECTION_REACH) }]
      : []
  })
}

// --- 地区と路線の組 ----------------------------------------------------------------------------

/** 地区 → 来る路線と、日曜に来るか（値の行から）。同じ地区の行が 2 つ以上あれば、路線は合わせる。 */
type Services = ReadonlyMap<string, DistrictService>

function servicesIn(facts: readonly FactLine[]): Services {
  return facts.reduce<Map<string, DistrictService>>((found, { subjectJa, service }) => {
    if (subjectJa === null || service === null) return found
    const name = plainText(subjectJa)
    const before = found.get(name)
    const linesJa = [...(before?.linesJa ?? []), ...service.linesJa.map(plainText)]
    return found.set(name, { linesJa, sunday: before?.sunday ?? service.sunday })
  }, new Map())
}

/** 路線の名前のあとで、その路線のことを打ち消している（「足摺線は来ません」「窪津線以外」）。 */
const DENIED =
  /^[」』]?(?:は|が|も)?[^。、]{0,6}(?:来ない|来ません|通らない|通りません|ではな|以外)/

type Pair = { readonly district: string; readonly line: string }

/**
 * 文の中で、地区と一緒に言っている路線：地区のあと、次の地区までに出てくる路線。どの地区のあとにも無ければ、文のはじめの 1 路線を、全部の
 * 地区に付ける（「足摺線だけが来るのは、中浜と松尾です」）。
 */
function pairsIn(named: readonly Named[]): Pair[] {
  const following = named.flatMap(({ kind, nameJa }, index) => {
    const district = named.slice(0, index).findLast((each) => each.kind === 'district')
    return kind === 'line' && district !== undefined
      ? [{ district: district.nameJa, line: nameJa }]
      : []
  })
  if (following.length > 0) return following
  const [line, ...others] = new Set(
    named.filter((each) => each.kind === 'line').map((each) => each.nameJa),
  )
  if (line === undefined || others.length > 0) return []
  return named
    .filter(({ kind }) => kind === 'district')
    .map(({ nameJa }) => ({ district: nameJa, line }))
}

function lineViolations(
  sentence: string,
  facts: readonly FactLine[],
  services: Services,
): Violation[] {
  const named = namedIn(sentence, facts).filter(
    ({ kind, end }) => kind === 'district' || !DENIED.test(sentence.slice(end)),
  )
  return pairsIn(named)
    .filter(({ district, line }) => services.get(district)?.linesJa.includes(line) === false)
    .map(({ district, line }) => ({ kind: 'line', detail: `${district}に来る「${line}」` }))
}

// --- 日曜に来る・来ない --------------------------------------------------------------------------

const NO_SUNDAY =
  /日曜日?(?:に|は|には|にも)?[^。、]{0,10}(?:来ない|来ません|走らない|走りません|運休)/
/** 日曜も来る、という言い方（「毎日 5 本来ます」も）。 */
const SUNDAY_COMES =
  /(?:日曜日?(?:に|は|には|も|にも)|毎日)[^。、]{0,12}(?:来ます|走ります|来ている|走っている)/

/** 節の中の地区。無ければ、その前の節の地区（「中浜は、日曜も来ます」）。 */
function districtsBefore(
  clauses: readonly (readonly string[])[],
  index: number,
): readonly string[] {
  return clauses.slice(0, index + 1).findLast((each) => each.length > 0) ?? []
}

function serviceViolations(
  sentence: string,
  facts: readonly FactLine[],
  services: Services,
): Violation[] {
  const clauses = sentence.split('、')
  const districts = clauses.map((clause) =>
    namedIn(clause, facts).flatMap(({ kind, nameJa }) => (kind === 'district' ? [nameJa] : [])),
  )
  return clauses.flatMap((clause, index) => {
    const wrong = NO_SUNDAY.test(clause) ? 'comes' : SUNDAY_COMES.test(clause) ? 'none' : null
    return districtsBefore(districts, index)
      .filter((name) => wrong !== null && services.get(name)?.sunday === wrong)
      .map((name): Violation => ({ kind: 'service', detail: `${name}：${clause}` }))
  })
}

/** まち全体のこととして、日曜に来ない・来ると言い切っている文（「来ない所があります」は言い切りではない）。 */
const TOWN_NO_SUNDAY = /日曜日?(?:に|は|には|にも)?\s*(?:バスが|バスは|1 ?本も)?\s*来ません/
const TOWN_SUNDAY = /(?:日曜日?(?:に|は|には|も|にも)|毎日)[^。、]{0,8}来ます/
/** 一部の所のことだと分かる言葉。 */
const PARTLY = /所(?:が|も|に|は)|場所によ|割合|人(?:が|は|も)|%/

/** まちの値の行の、日曜に来るか（まちが 2 つ以上なら、どのまちの話か決められないので見ない）。 */
function townSunday(facts: readonly FactLine[]): DistrictService['sunday'] | null {
  const own = facts.find(({ subjectJa, service }) => subjectJa === null && service !== null)
  return townsIn(facts).length > 0 ? null : (own?.service?.sunday ?? null)
}

/** まち全体のことを、日曜に来る・来ないと言い切って、値と違うもの（所によって違うまちでは、どちらも言い切れない）。 */
function townServiceViolations(sentence: string, facts: readonly FactLine[]): Violation[] {
  const sunday = townSunday(facts)
  if (PARTLY.test(sentence) || namedIn(sentence, facts).length > 0) return []
  const denied = TOWN_NO_SUNDAY.test(sentence) && ['comes', 'mixed'].includes(sunday ?? '')
  const claimed = TOWN_SUNDAY.test(sentence) && ['none', 'mixed'].includes(sunday ?? '')
  return denied || claimed ? [{ kind: 'service', detail: sentence }] : []
}

// --- いちばんの地区 ----------------------------------------------------------------------------

/** 「いちばん多い」「最も高く」。何がいちばんか（多・高・少・低）まで読む。 */
const TOP = /(?:いちばん|一番|最も|もっとも)(?<how>[多高少低])?/

/** 「いちばん」の地区と、何がいちばんか（言っていなければ null）。 */
type Leader = { readonly nameJa: string; readonly how: string | null }

/**
 * 文が「いちばん」と言っている地区：同じ節の、言葉の前の地区（「中浜がいちばん多く、次が…」）。無ければ、あとにはじめて出てくる地区
 * （「いちばん多い地区は、中浜の…」）。
 */
function leaderSaid(sentence: string, facts: readonly FactLine[]): Leader | null {
  const top = TOP.exec(sentence)
  if (top === null) return null
  const districts = namedIn(sentence, facts).filter(({ kind }) => kind === 'district')
  const clauseStart = sentence.lastIndexOf('、', top.index) + 1
  const before = districts.findLast(({ start }) => start >= clauseStart && start < top.index)
  const said = before ?? districts.find(({ start }) => start > top.index)
  return said === undefined ? null : { nameJa: said.nameJa, how: top.groups?.how ?? null }
}

/** 値の行が「いちばん」と言っている地区。 */
function leadersIn(facts: readonly FactLine[]): Leader[] {
  return facts
    .flatMap(({ textJa }) => sentencesOf(withoutOwnTown(plainText(textJa), facts)))
    .flatMap((sentence) => leaderSaid(sentence, facts) ?? [])
}

function leaderViolations(
  sentence: string,
  facts: readonly FactLine[],
  leaders: readonly Leader[],
): Violation[] {
  const said = leaderSaid(sentence, facts)
  const known = leaders.some(
    ({ nameJa, how }) => nameJa === said?.nameJa && (said.how === null || how === said.how),
  )
  return said === null || known
    ? []
    : [{ kind: 'leader', detail: `いちばん${said.how ?? ''}…を「${said.nameJa}」` }]
}

/** 渡した値と逆の主張。 */
export function claimViolations({ answer, facts, language }: CheckInput): Violation[] {
  const services = servicesIn(facts)
  const leaders = leadersIn(facts)
  const numbered = numberedNames(facts)
  const known = knownNumbers(facts)
  return sentencesOf(withoutOwnTown(plainText(answer), facts)).flatMap((sentence) => [
    ...trendViolations(sentence, numbered, language),
    ...singleTrendViolations(sentence, numbered, known, language),
    ...(language === 'ja'
      ? [
          ...leaderViolations(sentence, facts, leaders),
          ...lineViolations(sentence, facts, services),
          ...serviceViolations(sentence, facts, services),
          ...townServiceViolations(sentence, facts),
        ]
      : []),
  ])
}

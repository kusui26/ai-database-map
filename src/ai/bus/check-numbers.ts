/**
 * バスの答えの中の**すべての数字**が、AI に渡した値（`facts.ts` の行）にあるかを、単位ごと確かめる（純関数・2027-01-01・PR-4・
 * `docs/transit_data.md` §12.4）。数があっても、次のことまで見る：
 *
 * - 地区や路線の名前のすぐあとの数は、その地区・路線の値か（「中浜に 703 人」は、グリーンハイツの値なので誤り）
 * - 年のすぐあとの数は、その年の値か（「2050 年は 3,073 人」は、いまの値なので誤り）
 * - 「75 歳以上は」「洪水の…は」のすぐあとの数は、その値か（全部の人の数を 75 歳以上と言わない）
 * - 「日曜は」のあとの本数と割合は、日曜の値か（平日の 9 本を、日曜の本数と言わない）
 * - 条件をつけた数（「平日 5 本以下の地区は 8 か所」）は、同じ条件の値か（まちの全部の 25 か所を、そう言わない）
 * - 分け方の数・全国の数は、そう言っているか
 */

import { type FactLine, type PeopleGroup } from './facts'
import {
  allTowns,
  type Mention,
  mentionsIn,
  numberedNames,
  townsIn,
  withoutNames,
  withoutOwnTown,
} from './names'
import { numbersIn, type NumberToken, plainText, shareOf } from './text-numbers'
import { type CheckInput, type Violation } from './violation'

// --- 値の行の中の数字 ------------------------------------------------------------------------

/** 数の種類（75 歳以上・洪水）。ふつうの人の数は null。 */
type Measure = 'over75' | 'flood' | null
type Day = 'weekday' | 'saturday' | 'sunday'

/** 渡した値の中の数字 1 つ。 */
type KnownNumber = {
  readonly token: NumberToken
  readonly subjectJa: string | null
  /** どのまちの値か（値の行にまちが 1 つしか無ければ、区別しないので null）。 */
  readonly townJa: string | null
  /** まちの話の中の、全国の値（「全国」と言わないと、まちの値に読める）。 */
  readonly nationwide: boolean
  readonly group: PeopleGroup | null
  /** その行の全文（まちの文の中に地区の名前があれば、その地区の値でもある）。まちが 1 つなら、まちの名前は伏せてある。 */
  readonly line: string
  /** 「2050 年の推計 145 人」の 2050。いまの値は null。 */
  readonly year: number | null
  readonly measure: Measure
  /** どの曜日の値か（曜日の話でなければ空）。 */
  readonly days: readonly Day[]
  /** 同じ文の中の条件（「5 本以下」）。 */
  readonly bounds: readonly string[]
}

/** 昔の値（2010 年との比べ）と、先の値（推計）の始まり。ほかの年（時刻表を取った日・国の一覧表の日）は、いまの値の作り方。 */
const PAST_YEAR = 2010
const FIRST_FUTURE_YEAR = 2030

/** 数の前の、いちばん近い年（同じ文の中）。いまの値の作り方の年なら null。 */
function yearBefore(before: string): number | null {
  const nearest = Number([...before.matchAll(/(20\d\d) ?年/g)].at(-1)?.[1] ?? NaN)
  return nearest === PAST_YEAR || nearest >= FIRST_FUTURE_YEAR ? nearest : null
}
const MEASURES: Readonly<Record<string, Measure>> = { 洪水: 'flood' }

/** その文のはじまり。 */
function sentenceStart(text: string, at: number): number {
  return text.lastIndexOf('。', at - 1) + 1
}

/** 文の、数より前の部分。 */
function clauseBefore(text: string, at: number): string {
  return text.slice(sentenceStart(text, at), at)
}

/** その文の終わり。 */
function sentenceEnd(text: string, at: number): number {
  const end = text.indexOf('。', at)
  return end < 0 ? text.length : end
}

/** 種類の言葉のうち、数にいちばん近いもの。 */
function measureBefore(before: string): Measure {
  const words = [...before.matchAll(/75 ?歳以上|洪水|住んでいる人|推計(?=[ は：])|人口/g)]
  const nearest = words.at(-1)?.[0] ?? ''
  return nearest.startsWith('75') ? 'over75' : (MEASURES[nearest] ?? null)
}

/** 曜日の言葉。 */
const DAY_WORDS: readonly (readonly [RegExp, readonly Day[]])[] = [
  [/平日|月〜金|weekday/i, ['weekday']],
  [/土日|週末|weekend/i, ['saturday', 'sunday']],
  [/土曜|saturday/i, ['saturday']],
  [/日曜|sunday/i, ['sunday']],
]

function daysIn(text: string): Day[] {
  return DAY_WORDS.flatMap(([word, days]) => (word.test(text) ? [...days] : []))
}

/** 数の前の、1 つ前の値からあとの言葉（「平日は 9 本・日曜は 8 本」の 8 なら「・日曜は」）。「1 本も来ない」の 1 は値ではない。 */
function phraseBefore(
  text: string,
  { start }: NumberToken,
  tokens: readonly NumberToken[],
): string {
  const ends = tokens
    .filter((each) => each.end <= start && !isNotValue(each, text, []))
    .map(({ end }) => end)
  return text.slice(Math.max(sentenceStart(text, start), ...ends), start)
}

/** 条件になる数の単位（「2 路線以上」「75 歳以上」は、分け方と年齢の名前で、条件ではない）。 */
const CONDITION_UNITS: ReadonlySet<NumberToken['unit']> = new Set(['trips', 'percent', 'people'])

/** 同じ文の中で、`until` より前に言っている条件（「平日 5 本以下」「50% 以上」）。 */
function boundsIn(
  text: string,
  at: number,
  until: number,
  tokens: readonly NumberToken[],
): string[] {
  const from = sentenceStart(text, at)
  return tokens
    .filter(({ bound, unit, start, end }) => {
      return bound && CONDITION_UNITS.has(unit) && start >= from && end <= until
    })
    .map(({ value, unit }) => `${value} ${unit}`)
}

/** 値の行の数の曜日：すぐ前の言葉に無ければ、その文のはじめから見る（「条件（日曜に来ない）に合う地区に 5,022 人」）。 */
function knownDays(line: string, token: NumberToken, tokens: readonly NumberToken[]): Day[] {
  const near = daysIn(phraseBefore(line, token, tokens))
  return near.length > 0 ? near : daysIn(clauseBefore(line, token.start))
}

/** 値の行 1 つの中の数字。 */
function numbersOfFact(
  { subjectJa, townJa, nationwide, group, textJa }: FactLine,
  numbered: readonly string[],
  ownTown: readonly string[],
): KnownNumber[] {
  const line = plainText(textJa)
  const tokens = numbersIn(withoutNames(line, numbered))
  return tokens.map((token) => {
    const before = clauseBefore(line, token.start)
    return {
      ...{ token, townJa, nationwide, group },
      subjectJa: subjectJa === null ? null : plainText(subjectJa),
      line: withoutNames(line, ownTown),
      year: yearBefore(before),
      measure: measureBefore(before),
      days: knownDays(line, token, tokens),
      bounds: boundsIn(line, token.start, sentenceEnd(line, token.start), tokens),
    }
  })
}

/** 渡した値の中の、すべての数字。まちが 1 つなら、どのまちの値かは区別しない。 */
function knownNumbers(facts: readonly FactLine[]): KnownNumber[] {
  const manyTowns = townsIn(facts).length > 0
  const aboutTown = facts.some(({ townJa }) => townJa !== null)
  const numbered = numberedNames(facts)
  const ownTown = manyTowns ? [] : allTowns(facts)
  return facts
    .flatMap((fact) => numbersOfFact(fact, numbered, ownTown))
    .map((each) => ({
      ...each,
      townJa: manyTowns ? each.townJa : null,
      nationwide: aboutTown && each.nationwide,
    }))
}

// --- 同じ数か ------------------------------------------------------------------------------

/** 割合を分数や割で言うときの、ずれの許し（「3 人に 1 人」と 31%・「半分」と 48%）。 */
const SHARE_SLACK = 0.045

/** 値を、末尾の 0 の桁で丸めたものか（「約 3,000 人」と 3,073 人）。 */
function roundsTo(exact: number, rounded: number): boolean {
  const digits = /0*$/.exec(String(rounded))?.[0].length ?? 0
  const step = 10 ** digits
  return digits > 0 && Math.round(exact / step) * step === rounded
}

function sameNumber(asked: NumberToken, known: NumberToken): boolean {
  if (asked.unit === 'share') {
    const share = shareOf(known)
    return share !== null && Math.abs(share - asked.value) <= SHARE_SLACK
  }
  const sameUnit = [asked.unit, known.unit].includes('bare') || asked.unit === known.unit
  if (!sameUnit) return false
  return known.value === asked.value || (asked.about && roundsTo(known.value, asked.value))
}

/** 質問に出てきた境の数（「5 本以下」「100 人以上」）を、答えでも境の数として言っている。 */
function isAskedBound(token: NumberToken, asked: readonly NumberToken[]): boolean {
  return token.bound && asked.some(({ value }) => value === token.value)
}

/** 数え上げ（「2 つ」）の上限と、推計の年どうしの間（「25 年で」）の上限・刻み。 */
const COUNT_MAX = 10
const SPAN_MAX_YEARS = 25
const SPAN_STEP_YEARS = 5

/** 値ではない数：数え上げ・「1 本も来ない」・「1 日に」・年どうしの間・質問に出てきた年。 */
function isNotValue(token: NumberToken, text: string, asked: readonly NumberToken[]): boolean {
  const { unit, value } = token
  if (unit === 'count') return value <= COUNT_MAX
  if (value === 1 && (unit === 'day' || text.slice(token.end).startsWith('も'))) return true
  if (unit !== 'year') return false
  const isSpan = value <= SPAN_MAX_YEARS && value % SPAN_STEP_YEARS === 0
  return isSpan || asked.some((each) => each.value === value)
}

// --- だれの・いつの・何の数か -------------------------------------------------------------------

/** 名前と数のあいだの言葉が、その名前だけの話でなくなる言い方（「中浜など 8 地区」「まち全体で」）。 */
const WIDER = /など|ほか|合わせ|合計|全体|全部|全国|地区|市|町|村|区|県|まち|それぞれ|うち、/
/** 年・種類のすぐあとの数（「2050 年には 1,416 人」「75 歳以上は 1,077 人」）。 */
const RIGHT_AFTER = String.raw`(?:時点)?(?:の(?:推計|人口|人|数|割合|場所))*(?:は|には|では|で|に|が|：|:|、|（|\()*\s*(?:約|およそ)?\s*$`
const YEAR_RIGHT_BEFORE = new RegExp(String.raw`(20\d\d) ?年${RIGHT_AFTER}`)
/** 「3 割が 75 歳以上です」のように、数のあとに種類を言う形。 */
const MEASURE_RIGHT_AFTER = /^\s*(?:が|は)\s*75 ?歳以上/
const MEASURE_RIGHT_BEFORE = new RegExp(
  String.raw`(75 ?歳以上|洪水[^、。]{0,14}住む人)${RIGHT_AFTER}`,
)
/** いまの値の年（推計のはじめの年）。 */
const NOW = 2025

/** 分け方の数を言うときに、近くに要る言葉（「駅まで 1km より遠い場所に、駅の近くの人の数」を止める）。 */
const GROUP_WORDS: Readonly<Record<PeopleGroup, RegExp>> = {
  rail: /駅の近く|駅が近|駅から近|1 ?km以内|駅まで(?:歩|1 ?km以内)|near (?:a|the) (?:train )?station|within 1 ?km/i,
  many: /2 ?路線以上|複数の?(?:路線|バス)|two or more|2 or more|2\+|multiple/i,
  booked: /予約|デマンド|定期船|船|reserv|demand|ferry|boat/i,
  one: /1 ?路線|一路線|only one|single|one bus/i,
  none: /見つから|見つかりません|no bus stop|not found|cannot find|could not/i,
  far: /遠|離れ|far from|more than 1 ?km/i,
  covered: /歩け|歩いて行け|カバー|walk|cover/i,
}
const NATIONWIDE = /全国|日本|国全体|japan|nation|country/i

/** 答えの中の数字 1 つと、そのまわり。 */
type AskedNumber = {
  readonly token: NumberToken
  readonly before: string
  readonly after: string
  /** 曜日を見る言葉（`dayPhrase`）。 */
  readonly phrase: string
  /** 数のある文と、1 つ前の文と、質問（何の話かを見る）。 */
  readonly nearby: string
  /** 同じ文と、1 つ前の文と、質問に出てくる年。 */
  readonly years: readonly number[]
  /** 同じ文と、1 つ前の文に出てくる名前。 */
  readonly around: readonly string[]
  /** 数のすぐ前に名前があり、その名前だけの話をしているとき、その名前。 */
  readonly owner: string | null
  /** 同じ文の中で、数より前に言っている条件。 */
  readonly bounds: readonly string[]
}

function ownerOf(token: NumberToken, text: string, mentions: readonly Mention[]): string | null {
  const from = sentenceStart(text, token.start)
  const last = mentions.filter(({ start, end }) => start >= from && end <= token.start).at(-1)
  if (last === undefined) return null
  return WIDER.test(text.slice(last.end, token.start)) ? null : last.nameJa
}

/** 数のある文と、1 つ前の文の範囲。 */
function nearbyRange(at: number, text: string): { readonly from: number; readonly to: number } {
  return { from: sentenceStart(text, sentenceStart(text, at) - 1), to: sentenceEnd(text, at) }
}

function yearsIn(numbers: readonly NumberToken[]): number[] {
  return numbers.filter(({ unit }) => unit === 'year').map(({ value }) => value)
}

/** その名前の値か（その地区・路線・まちの行か、名前の出てくるまちの文）。 */
function belongsTo({ subjectJa, townJa, line }: KnownNumber, nameJa: string): boolean {
  if (subjectJa === nameJa || (townJa === nameJa && subjectJa === null)) return true
  return subjectJa === null && line.includes(nameJa)
}

function subjectFits({ owner, around }: AskedNumber, known: KnownNumber): boolean {
  if (owner !== null) return belongsTo(known, owner)
  const { subjectJa, townJa } = known
  return [subjectJa, townJa].every((name) => name === null || around.includes(name))
}

/** いつの値か。年のすぐあとの数はその年の値・年を言わない数は、いまの値（先の年の値なら、近くにその年がある）。 */
function yearFits({ before, years }: AskedNumber, { year }: KnownNumber): boolean {
  const said = YEAR_RIGHT_BEFORE.exec(before)?.[1]
  if (said === undefined) return year === null || years.includes(year)
  return year === Number(said) || (Number(said) === NOW && year === null)
}

function measureFits({ before, after }: AskedNumber, { measure }: KnownNumber): boolean {
  if (MEASURE_RIGHT_AFTER.test(after)) return measure === 'over75'
  const word = MEASURE_RIGHT_BEFORE.exec(before)?.[1]
  if (word === undefined) return true
  return measure === (word.startsWith('75') ? 'over75' : 'flood')
}

/**
 * 曜日を言うべき数か：本数と割合。人と地区の数は、「日曜に来ない所に住む人」と言ったときだけ（「日曜も来る中浜に 369 人」は、ふつうの人の数）。
 */
function isOfDay({ token, phrase }: AskedNumber): boolean {
  if (token.unit === 'trips' || token.unit === 'percent') return true
  return (token.unit === 'people' || token.unit === 'areas') && /来ない|来ません/.test(phrase)
}

/** 条件をつけた数なら、同じ条件の値か。地区を名指しした数は、その地区の値なので見ない。 */
function conditionFits({ owner, bounds }: AskedNumber, known: KnownNumber): boolean {
  return (
    owner !== null ||
    known.subjectJa !== null ||
    bounds.every((each) => known.bounds.includes(each))
  )
}

/** 言った曜日の値だけ。「平日も日曜も 9 本」なら、どちらの曜日にも 9 本が要る（日曜が 8 本なら、合う値は無い）。 */
function keptByDay(asked: AskedNumber, known: readonly KnownNumber[]): readonly KnownNumber[] {
  const said = daysIn(asked.phrase)
  if (said.length === 0 || !isOfDay(asked)) return known
  const kept = known.filter(({ days }) => said.some((day) => days.includes(day)))
  return said.every((day) => kept.some(({ days }) => days.includes(day))) ? kept : []
}

/** どの分け方の値か。 */
function groupFits({ nearby }: AskedNumber, { group }: KnownNumber): boolean {
  return group === null || GROUP_WORDS[group].test(nearby)
}

/** 全国の値なら、全国の話だと言っているか（まちの話の中で黙って言うと、まちの値に読める）。 */
function scopeFits({ nearby }: AskedNumber, { nationwide }: KnownNumber): boolean {
  return !nationwide || NATIONWIDE.test(nearby)
}

/** 単位が「だれの数か」を持つもの（年や距離には、持ち主が無い）。 */
const OWNED_UNITS: ReadonlySet<NumberToken['unit']> = new Set([
  'people',
  'areas',
  'percent',
  'share',
  'trips',
  'km2',
])

/** 合う値だけにしぼる見方。 */
type Narrow = (asked: AskedNumber, known: readonly KnownNumber[]) => readonly KnownNumber[]

const onlyIf =
  (fits: (asked: AskedNumber, known: KnownNumber) => boolean): Narrow =>
  (asked, known) =>
    known.filter((each) => fits(asked, each))

/** 合わないことの種類と、その見方（上から順に、合う値をしぼる）。 */
const NARROWS: readonly (readonly [Violation['kind'], Narrow])[] = [
  ['subject', onlyIf(subjectFits)],
  ['year', onlyIf(yearFits)],
  ['measure', onlyIf(measureFits)],
  ['day', keptByDay],
  ['condition', onlyIf(conditionFits)],
  ['group', onlyIf(groupFits)],
  ['nationwide', onlyIf(scopeFits)],
]

/** しぼっていって、合う値が無くなったときの見方。最後まで残れば null。 */
function failedAt(asked: AskedNumber, same: readonly KnownNumber[]): Violation['kind'] | null {
  return NARROWS.reduce<{ left: readonly KnownNumber[]; failed: Violation['kind'] | null }>(
    ({ left, failed }, [kind, narrow]) => {
      const kept = narrow(asked, left)
      return { left: kept, failed: failed ?? (kept.length === 0 ? kind : null) }
    },
    { left: same, failed: null },
  ).failed
}

/** 数字 1 つが合わなければ、そのわけ。 */
function numberViolation(asked: AskedNumber, known: readonly KnownNumber[]): Violation | null {
  const detail = `${asked.before.slice(-12)}${asked.token.raw}`
  const same = known.filter(({ token }) => sameNumber(asked.token, token))
  if (same.length === 0) return { kind: 'number', detail }
  const failed = OWNED_UNITS.has(asked.token.unit) ? failedAt(asked, same) : null
  return failed === null ? null : { kind: failed, detail }
}

/** 数のうしろで、曜日を言う所：日本語は、すぐあとのかっこ（「9 本（平日）」）、英語は、次の数まで（「8 trips on Sundays」）。 */
function phraseAfter({ text, tokens, language }: Reading, { end }: NumberToken): string {
  if (language === 'ja') return /^\([^)]*\)/.exec(text.slice(end))?.[0] ?? ''
  const next = tokens.find((each) => each.start >= end)?.start ?? text.length
  return text.slice(end, next).split(/[.;]/)[0] ?? ''
}

/** 曜日を見る言葉：うしろに曜日があればそれ、無ければ前（前の数に付いたかっこは外す）。 */
function dayPhrase(reading: Reading, token: NumberToken): string {
  const after = phraseAfter(reading, token)
  if (daysIn(after).length > 0) return after
  return phraseBefore(reading.text, token, reading.tokens).replace(/^\([^)]*\)/, '')
}

/** 答えの文と、その中の名前と数字。 */
type Reading = {
  readonly language: CheckInput['language']
  readonly text: string
  readonly tokens: readonly NumberToken[]
  readonly mentions: readonly Mention[]
  readonly question: string
}

/** 答えの中の数字 1 つに、まわりの言葉を添える。 */
function askedNumber(token: NumberToken, reading: Reading): AskedNumber {
  const { text, tokens, mentions, question } = reading
  const { from, to } = nearbyRange(token.start, text)
  const askedYears = yearsIn(numbersIn(question))
  return {
    token,
    before: clauseBefore(text, token.start),
    after: text.slice(token.end),
    phrase: dayPhrase(reading, token),
    nearby: `${text.slice(from, to)}\n${question}`,
    years: [...yearsIn(numbersIn(text.slice(from, to))), ...askedYears],
    around: mentions.filter(({ start }) => start >= from && start < to).map((each) => each.nameJa),
    owner: ownerOf(token, text, mentions),
    bounds: boundsIn(text, token.start, token.start, tokens),
  }
}

function readingOf({ answer, question, facts, language }: CheckInput): Reading {
  const text = plainText(answer)
  const subjects = facts.flatMap(({ subjectJa }) =>
    subjectJa === null ? [] : [plainText(subjectJa)],
  )
  return {
    language,
    text,
    tokens: numbersIn(withoutNames(text, numberedNames(facts))),
    mentions: mentionsIn(withoutOwnTown(text, facts), [...subjects, ...townsIn(facts)]),
    question: plainText(question),
  }
}

/** 渡した値と合わない数字。 */
export function numberViolations(input: CheckInput): Violation[] {
  const reading = readingOf(input)
  const known = knownNumbers(input.facts)
  const asked = numbersIn(reading.question)
  return reading.tokens
    .filter((token) => !isNotValue(token, reading.text, asked) && !isAskedBound(token, asked))
    .flatMap((token) => numberViolation(askedNumber(token, reading), known) ?? [])
}

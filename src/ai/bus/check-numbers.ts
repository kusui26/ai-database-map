/**
 * バスの答えの中の**すべての数字**が、AI に渡した値（`known-numbers.ts`）にあるかを、単位ごと確かめる（純関数・2027-01-01・PR-4・
 * `docs/transit_data.md` §12.4）。数があっても、次のことまで見る：
 *
 * - 地区や路線の名前のすぐあとの数は、その地区・路線の値か（「中浜に 703 人」は、グリーンハイツの値なので誤り）。名前を言わない数は、まちの
 *   値か（「1 路線だけの場所に 703 人」は、地区 1 つの値なので誤り）
 * - 年のすぐあとの数は、その年の値か（「2050 年は 3,073 人」は、いまの値なので誤り）
 * - 何の数か：「75 歳以上は」「洪水の…は」「人口は」「人口の ◯%」のすぐあとの数は、その値か。言わないのに、75 歳以上や洪水の数ではないか
 * - まち全体の人の数のように言っていないか（「島田市の 75 歳以上は 3,218 人」は、1 路線だけの場所に住む人のうちの数）
 * - 「日曜は」のあとの本数と割合は、日曜の値か（平日の 9 本を、日曜の本数と言わない）
 * - 条件をつけた数（「平日 5 本以下の地区は 8 か所」）は、同じ条件の値か（まちの全部の 25 か所を、そう言わない）
 * - 分け方の数・全国の数は、そう言っているか
 */

import { type PeopleGroup } from './facts'
import { type KnownNumber, knownNumbers, type Measure, ownerOf } from './known-numbers'
import {
  allTowns,
  listedNames,
  type Mention,
  mentionsIn,
  numberedNames,
  townsIn,
  withoutNames,
  withoutOwnTown,
} from './names'
import {
  boundsIn,
  clauseBefore,
  daysIn,
  isNotValue,
  phraseBefore,
  sentenceEnd,
  sentenceStart,
} from './number-words'
import { numbersIn, type NumberToken, plainText, shareOf } from './text-numbers'
import { type CheckInput, type Violation } from './violation'

// --- 同じ数か ------------------------------------------------------------------------------

/** 割合を分数や割で言うときの、ずれの許し（「3 人に 1 人」と 31%・「半分」と 48%）。 */
const SHARE_SLACK = 0.045

/** 値を、末尾の 0 の桁で丸めたものか（「約 3,000 人」と 3,073 人）。 */
function roundsTo(exact: number, rounded: number): boolean {
  const digits = /0*$/.exec(String(rounded))?.[0].length ?? 0
  const step = 10 ** digits
  return digits > 0 && Math.round(exact / step) * step === rounded
}

/** 単位が「だれの数か」を持つもの（年や距離には、持ち主が無い）。 */
const OWNED_UNITS: ReadonlySet<NumberToken['unit']> = new Set([
  'people',
  'areas',
  'percent',
  'share',
  'trips',
  'lines',
  'km2',
])

/** 「1 路線だけ」「2 路線以上」は、分け方の名前で、だれかの路線の数ではない。 */
const CLASS_WORDS = /^ ?(?:だけ|しか|以上)/
function isOwned({ token, after }: AskedNumber): boolean {
  return OWNED_UNITS.has(token.unit) && !(token.unit === 'lines' && CLASS_WORDS.test(after))
}

/** 値の行の境の数（「10 人以上が住む地区」「5 本以下」）を、ふつうの数のように言っている。 */
const BOUND_UNITS: ReadonlySet<NumberToken['unit']> = new Set(['people', 'trips', 'percent'])
function isBoundOnly(asked: NumberToken, known: NumberToken): boolean {
  return known.bound && !asked.bound && BOUND_UNITS.has(known.unit)
}

/** 単位が同じか。単位の無い数は、どの単位でもよい——ただし、値の行の単位の無い数を、人や本数とは読ませない（「1 路線か 0 で」と「0 人」）。 */
function hasSameUnit(asked: NumberToken, known: NumberToken): boolean {
  if (known.unit === 'bare') return !OWNED_UNITS.has(asked.unit)
  return asked.unit === 'bare' || asked.unit === known.unit
}

function sameNumber(asked: NumberToken, known: NumberToken): boolean {
  if (isBoundOnly(asked, known)) return false
  if (asked.unit === 'share') {
    const share = shareOf(known)
    return share !== null && Math.abs(share - asked.value) <= SHARE_SLACK
  }
  if (!hasSameUnit(asked, known)) return false
  return known.value === asked.value || (asked.about && roundsTo(known.value, asked.value))
}

/** 質問に出てきた境の数（「5 本以下」「100 人以上」）を、答えでも境の数として言っている。 */
function isAskedBound(token: NumberToken, asked: readonly NumberToken[]): boolean {
  return token.bound && asked.some(({ value }) => value === token.value)
}

// --- だれの・いつの・何の数か -------------------------------------------------------------------

/** 年・種類のすぐあとの数（「2050 年には 1,416 人」「75 歳以上は 1,077 人」）。 */
const RIGHT_AFTER = String.raw`(?:時点)?(?:の(?:推計|人口|人|数|割合|場所))*(?:は|には|では|で|に|が|：|:|、|（|\()*\s*(?:約|およそ)?\s*$`
const YEAR_RIGHT_BEFORE = new RegExp(String.raw`(20\d\d) ?年${RIGHT_AFTER}`)
/** 「3 割が 75 歳以上です」のように、数のあとに種類を言う形。 */
const MEASURE_RIGHT_AFTER = /^\s*(?:が|は)\s*75 ?歳以上/
const MEASURE_RIGHT_BEFORE = new RegExp(
  String.raw`(75 ?歳以上|洪水[^、。]{0,14}住む人)${RIGHT_AFTER}`,
)
/** 「人口は ◯ 人」と、「人口の ◯%」「島田市の人の ◯%」。 */
const POPULATION_RIGHT_BEFORE = new RegExp(String.raw`人口${RIGHT_AFTER}`)
const SHARE_OF_POPULATION =
  /(?:人口|(?:市|町|村|区|まち)(?:の|に住む)(?:人|住民))の\s*(?:約|およそ)?\s*$/
/** 1 路線だけの場所（か、その中の地区）の話だと分かる言葉。 */
const PLACE_WORDS =
  /1 ?路線|一路線|場所|所|地区|そこ|うち|遠|離れ|only one|single|there|\b(?:places?|areas?|districts?)\b/i
/** まち全体の人のことのように言っている（「土佐清水市の 75 歳以上は」）。 */
const WHOLE_TOWN = new RegExp(
  String.raw`(?:市|町|村|区|まち)(?:全体)?(?:の|に住む|では、?|には、?)\s*(?:75 ?歳以上|高齢者|お年寄り|住民|人)${RIGHT_AFTER}`,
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
  /** 数のある文と、1 つ前の文と、質問（何の話かを見る）。まちの名前は伏せてある（所沢市の「所」を、場所の話にしない）。 */
  readonly nearby: string
  /** 同じ文と、1 つ前の文と、質問に出てくる年。 */
  readonly years: readonly number[]
  /** 同じ文と、1 つ前の文に出てくる名前。 */
  readonly around: readonly string[]
  /** 数のすぐ前に名前があり、その名前だけの話をしているとき、その名前。 */
  readonly owner: string | null
  /** 同じ文の中で、数より前に言っている条件。 */
  readonly bounds: readonly string[]
  /** `owner` が、比べているまちの名前か（1 つのまちの話では、まちの名前は `owner` にならない）。 */
  readonly isOwnedByTown: boolean
  /** 同じ文で、まちの名前を言っている。 */
  readonly namesTown: boolean
  /** 答えの全文。 */
  readonly answer: string
}

/** 数のある文と、1 つ前の文の範囲。 */
function nearbyRange(at: number, text: string): { readonly from: number; readonly to: number } {
  return { from: sentenceStart(text, sentenceStart(text, at) - 1), to: sentenceEnd(text, at) }
}

function yearsIn(numbers: readonly NumberToken[]): number[] {
  return numbers.filter(({ unit }) => unit === 'year').map(({ value }) => value)
}

/** その名前の値か（その地区・路線・まちの行か、まちの文の中で、その名前の数として出てくるもの）。 */
function belongsTo({ subjectJa, ownerJa, townJa, line }: KnownNumber, nameJa: string): boolean {
  if (subjectJa !== null) return subjectJa === nameJa
  if (ownerJa !== null) return ownerJa === nameJa
  return townJa === nameJa || line.includes(nameJa)
}

/** だれの値か。名前を言わない数は、まちの値だけ（地区の値なら、近くにその名前がある）。 */
function subjectFits({ owner, around }: AskedNumber, known: KnownNumber): boolean {
  if (owner !== null) return belongsTo(known, owner)
  const { subjectJa, ownerJa, townJa } = known
  return [subjectJa, ownerJa, townJa].every((name) => name === null || around.includes(name))
}

/** いつの値か。年のすぐあとの数はその年の値・年を言わない数は、いまの値（先の年の値なら、近くにその年がある）。 */
function yearFits({ before, years }: AskedNumber, { year }: KnownNumber): boolean {
  const said = YEAR_RIGHT_BEFORE.exec(before)?.[1]
  if (said === undefined) return year === null || years.includes(year)
  return year === Number(said) || (Number(said) === NOW && year === null)
}

function isShare({ unit }: NumberToken): boolean {
  return unit === 'percent' || unit === 'share'
}

/** まちの人口（か、人口に占める割合）のことだと言っているか。「1 路線だけの場所の人口」は違う。 */
function saysPopulation({ before, token }: AskedNumber): boolean {
  if (PLACE_WORDS.test(before)) return false
  return (
    POPULATION_RIGHT_BEFORE.test(before) || (isShare(token) && SHARE_OF_POPULATION.test(before))
  )
}

/** 数のすぐ前後で言っている、何の数か。言っていなければ undefined。 */
function saidMeasure(asked: AskedNumber): Measure | undefined {
  // 「人口の 31% は 75 歳以上です」は、75 歳以上の割合でも、人口に占める割合ではないので誤り
  if (isShare(asked.token) && saysPopulation(asked)) return 'population'
  if (MEASURE_RIGHT_AFTER.test(asked.after)) return 'over75'
  const word = MEASURE_RIGHT_BEFORE.exec(asked.before)?.[1]
  if (word !== undefined) return word.startsWith('75') ? 'over75' : 'flood'
  return saysPopulation(asked) ? 'population' : undefined
}

/** 何の数かを言わないとき、近くに要る言葉。 */
const MEASURE_WORDS: Readonly<Record<NonNullable<Measure>, RegExp>> = {
  over75:
    /75 ?歳|高齢|お年寄り|年配|\b75 (?:or|and|years)|(?:aged|over) 75|75\+|elder|senior|older/i,
  flood: /洪水|浸水|水害|flood/i,
  population:
    /人口|全体|全員|全部|住民|(?:市|町|村|区|まち)(?:に住む|に住んでいる|の人)|市民|町民|村民|区民|total|population|altogether/i,
}

/** 何の数か。言っていなければ、ふつうの人の数（人口に占める割合は、「17,047 人（18%）」のように、言わなくても分かる）。 */
function measureFits(asked: AskedNumber, { measure, token }: KnownNumber): boolean {
  const said = saidMeasure(asked)
  if (said !== undefined) return measure === said
  if (measure === null || (measure === 'population' && isShare(token))) return true
  return MEASURE_WORDS[measure].test(asked.nearby)
}

/** 単位が、住む人の数か割合か。 */
function isOfPeople({ token }: AskedNumber): boolean {
  return token.unit === 'people' || isShare(token)
}

/**
 * まち全体の人のことのように言っているか：「土佐清水市の 75 歳以上は ◯ 人」・まちの名前だけを言って、どこに住む人かを、質問にも前の文にも
 * 言っていない（「土佐清水市には ◯ 人が住んでいます」「土佐清水市は、2050 年には ◯ 人」）。地区の名前で言った数（「東町の 75 歳以上は」）は違う。
 */
function saysWholeTown(asked: AskedNumber): boolean {
  const { before, nearby, owner, isOwnedByTown, namesTown } = asked
  if (!isOfPeople(asked) || (owner !== null && !isOwnedByTown)) return false
  return (
    (WHOLE_TOWN.test(before) && !PLACE_WORDS.test(before)) ||
    (namesTown && !PLACE_WORDS.test(nearby))
  )
}

/** 地区の一部の人だけの数を言うときに、答えのどこかに要る言葉。 */
const PARTLY_WORDS = /人のうち|所の人だけ|一部/

/** 人の数に添えた割合（「703 人（54%）」）。 */
const BESIDE_PEOPLE = /人 ?\($/

/**
 * 地区の一部だけの数は、そう言っているか。割合は、何に占める割合かを言っているか（日曜の割合は、時刻表のある所の中のもの。「青梅市では、
 * 日曜に来ない場所に住む人は 1%」は、まち全体の 1% に読める）。人の数に添えた割合は、人の数で分かるので見ない。
 */
function basisFits(asked: AskedNumber, { isPartly, baseWords }: KnownNumber): boolean {
  if (isPartly && !PARTLY_WORDS.test(asked.answer)) return false
  return baseWords === null || BESIDE_PEOPLE.test(asked.before) || baseWords.test(asked.nearby)
}

/** まち全体の数のように言っていいのは、人口と、1 路線だけのほかの分け方の数（駅の近くなど・その言葉は `groupFits` が見る）だけ。 */
function setFits(asked: AskedNumber, { measure, group }: KnownNumber): boolean {
  if (measure === 'population' || (group !== null && group !== 'one')) return true
  return !saysWholeTown(asked)
}

/**
 * 曜日を言うべき数か：本数と割合。人と地区の数は、「日曜に来ない所に住む人」と言ったときだけ（「日曜も来る中浜に 369 人」は、ふつうの人の数）。
 */
function isOfDay({ token, phrase }: AskedNumber): boolean {
  if (token.unit === 'trips' || token.unit === 'percent') return true
  return (token.unit === 'people' || token.unit === 'areas') && /来ない|来ません/.test(phrase)
}

/** 条件をつけた数なら、同じ条件の値か。地区の値は、条件で数えたものではないので見ない。 */
function conditionFits({ bounds }: AskedNumber, known: KnownNumber): boolean {
  return (
    known.subjectJa !== null ||
    known.ownerJa !== null ||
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
  ['set', onlyIf(setFits)],
  ['set', onlyIf(basisFits)],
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
  const failed = isOwned(asked) ? failedAt(asked, same) : null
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
  /** 数の持ち主になる名前（地区・値の行の路線・比べているまち）。 */
  readonly mentions: readonly Mention[]
  /** ほかの名前（路線・会社。近くにあるかだけを見る）。 */
  readonly others: readonly Mention[]
  /** 比べているまち。 */
  readonly towns: readonly string[]
  /** 1 つのまちの話なら、そのまちの名前。 */
  readonly ownTown: string | null
  readonly question: string
  /** 質問に出てくる、地区・路線の名前。 */
  readonly askedNames: readonly string[]
}

/** まち全体の話だと言っている文。 */
const WHOLE_WORDS = /(?:まち|市|町|村|区)の?全体|全部で|合わせて/

/** 数の近くの名前。質問の中の名前も、答えが「まち全体で」と言っていなければ、近くにあるとみる（「東町は何人？」→「3,852 人です」）。 */
function namesAround(reading: Reading, from: number, to: number): string[] {
  const { text, mentions, others, ownTown, askedNames } = reading
  const near = text.slice(from, to)
  const aboutTown = WHOLE_WORDS.test(near) || (ownTown !== null && near.includes(ownTown))
  return [
    ...[...mentions, ...others]
      .filter(({ start }) => start >= from && start < to)
      .map(({ nameJa }) => nameJa),
    ...(aboutTown ? [] : askedNames),
  ]
}

/** まちの名前を伏せた形。終わりの「市」などは残す（「◯◯市の 75 歳以上は」を、まち全体の話と読むため）。 */
const TOWN_MARK = (name: string): string => `${'□'.repeat(name.length - 1)}${name.slice(-1)}`

/** まちの名前を伏せる。 */
function withoutTownNames(words: string, names: readonly string[]): string {
  return names.reduce((rest, name) => rest.replaceAll(name, TOWN_MARK(name)), words)
}

/** 答えの中の数字 1 つに、まわりの言葉を添える。 */
function askedNumber(token: NumberToken, reading: Reading): AskedNumber {
  const { text, tokens, mentions, question, towns, ownTown } = reading
  const { from, to } = nearbyRange(token.start, text)
  const sentence = text.slice(sentenceStart(text, token.start), to)
  const townNames = [...towns, ...(ownTown === null ? [] : [ownTown])]
  const askedYears = yearsIn(numbersIn(question))
  const owner = ownerOf(token, text, mentions)
  return {
    token,
    before: withoutTownNames(clauseBefore(text, token.start), townNames),
    after: text.slice(token.end),
    phrase: dayPhrase(reading, token),
    nearby: withoutTownNames(`${text.slice(from, to)}\n${question}`, townNames),
    years: [...yearsIn(numbersIn(text.slice(from, to))), ...askedYears],
    around: namesAround(reading, from, to),
    owner,
    isOwnedByTown: owner !== null && towns.includes(owner),
    namesTown: townNames.some((name) => sentence.includes(name)),
    answer: text,
    bounds: boundsIn(text, token.start, token.start, tokens),
  }
}

/** 質問に出てくる名前。場所を選んでいるときは、名前を言わない数を、その場所の値とみるので、その名前も。 */
function namesAsked({ question, facts, hereJa }: CheckInput, names: readonly string[]): string[] {
  return [
    ...mentionsIn(withoutOwnTown(plainText(question), facts), names).map(({ nameJa }) => nameJa),
    ...(hereJa === undefined ? [] : [hereJa]),
  ]
}

function readingOf(input: CheckInput): Reading {
  const { facts, language } = input
  const text = plainText(input.answer)
  const subjects = facts.flatMap(({ subjectJa }) =>
    subjectJa === null ? [] : [plainText(subjectJa)],
  )
  const towns = townsIn(facts)
  const owners = new Set([...subjects, ...listedNames(facts, 'districts'), ...towns])
  // どの種類の名前も一緒に当てる（「気比三原線」の中の「三原」を、地区の名前にしない）
  const names = [...owners, ...listedNames(facts, 'lines'), ...listedNames(facts, 'operators')]
  const named = mentionsIn(withoutOwnTown(text, facts), names)
  return {
    ...{ language, text, towns, question: plainText(input.question) },
    tokens: numbersIn(withoutNames(text, numberedNames(facts))),
    mentions: named.filter(({ nameJa }) => owners.has(nameJa)),
    others: named.filter(({ nameJa }) => !owners.has(nameJa)),
    ownTown: towns.length > 0 ? null : (allTowns(facts)[0] ?? null),
    askedNames: namesAsked(input, names),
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

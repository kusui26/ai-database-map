/**
 * AI に渡した値の行（`facts.ts`）の中の数字を、**だれの・いつの・何の数か**と一緒に取り出す（純関数・2027-01-01・PR-4・
 * `docs/transit_data.md` §12.4）。答えの照合（`check-numbers.ts`・`check-claims.ts`）が、ここと比べる。
 */

import { type FactLine, type PeopleGroup } from './facts'
import {
  type Mention,
  mentionsIn,
  listedNames,
  numberedNames,
  townsIn,
  withoutNames,
  withoutOwnTown,
} from './names'
import {
  boundsIn,
  clauseBefore,
  type Day,
  daysIn,
  isNotValue,
  phraseBefore,
  sentenceEnd,
  sentenceStart,
  yearBefore,
} from './number-words'
import { numbersIn, type NumberToken, plainText } from './text-numbers'

/**
 * 何の数か。`population` は、まちの人口（割合なら、人口に占める割合）。ふつうの人の数（1 路線だけの場所に住む人など）と、人口のほかの数に
 * 占める割合は null。
 */
export type Measure = 'population' | 'over75' | 'flood' | null

/** 渡した値の中の数字 1 つ。 */
export type KnownNumber = {
  readonly token: NumberToken
  readonly subjectJa: string | null
  /** まちの文の中で、その数の持ち主として名前の出ている地区か会社（「いちばん多い地区は、東町の 3,852 人」の東町）。 */
  readonly ownerJa: string | null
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
  /** 同じものの、年ごとの値の組（同じ行か、続いた「2030 年：…」の行）。 */
  readonly series: number
  /** 地区の一部の人だけの数（「地区の 5,562 人のうち 448 人」の 448）。 */
  readonly isPartly: boolean
  /** 曜日の割合なら、何に占める割合かを言うのに要る言葉（「日曜に来ない所に住む人は 34%」は、時刻表のある所の中の割合）。 */
  readonly baseWords: RegExp | null
}

const MEASURES: Readonly<Record<string, Measure>> = { 洪水: 'flood', 人口: 'population' }

/** 種類の言葉のうち、数にいちばん近いもの。 */
function measureBefore(before: string): Measure {
  const words = [...before.matchAll(/75 ?歳以上|洪水|住んでいる人|推計(?=[ は：])|人口/g)]
  const nearest = words.at(-1)?.[0] ?? ''
  return nearest.startsWith('75') ? 'over75' : (MEASURES[nearest] ?? null)
}

/** 名前と数のあいだの言葉が、その名前だけの話でなくなる言い方（「中浜など 8 地区」「まち全体で」）。 */
const WIDER = /など|ほか|合わせ|合計|全体|全部|全国|地区|市|町|村|区|県|まち|それぞれ|うち、/

/** 数のすぐ前に出てくる名前で、その名前だけの話をしているもの。 */
export function ownerOf(
  { start: at }: NumberToken,
  text: string,
  mentions: readonly Mention[],
): string | null {
  const from = sentenceStart(text, at)
  const last = mentions.filter(({ start, end }) => start >= from && end <= at).at(-1)
  if (last === undefined) return null
  return WIDER.test(text.slice(last.end, at)) ? null : last.nameJa
}

/** まちの文に出てくる、地区と会社の名前。 */
type NamedInLine = {
  readonly districts: readonly Mention[]
  readonly operators: readonly Mention[]
}
const NO_NAMES: NamedInLine = { districts: [], operators: [] }

/**
 * どの種類の名前も一緒に当てる（「気比三原線」の中の「三原」を、地区の名前にしない）。地区は、まちの名前を伏せた文（`line`）から、会社は
 * もとの文（`text`）から読む——コミュニティバスの会社の名前は、まちの名前（「矢巾町」）のことが多い。会社と同じ名前の地区（日南市の
 * 「日南市」）は、会社のこと。
 */
function namedInLine(text: string, line: string, fact: FactLine): NamedInLine {
  const districts = new Set(listedNames([fact], 'districts'))
  const operators = listedNames([fact], 'operators')
  const named = mentionsIn(line, [...districts, ...listedNames([fact], 'lines'), ...operators])
  return {
    districts: named.filter(({ nameJa }) => districts.has(nameJa) && !operators.includes(nameJa)),
    operators: mentionsIn(text, operators),
  }
}

/**
 * まちの文の中の数の持ち主：会社の名前のすぐあとの数（「…会社で分けると、島田市 1,234 人・しずてつ 5,678 人」）なら会社、そうでなければ、前に
 * 出てくる地区。路線の名前は持ち主にしない（路線を聞かれた答えでは、どの数もその路線のこと）。
 */
function ownerInLine(
  token: NumberToken,
  line: string,
  { districts, operators }: NamedInLine,
): string | null {
  const operator = operators.findLast(({ end }) => end <= token.start)
  return operator !== undefined && line.slice(operator.end, token.start).trim() === ''
    ? operator.nameJa
    : ownerOf(token, line, districts)
}

/** 地区の一部の人だけの数か：一部だけの行の数（地区の全部の人の数を除く）か、「5,562 人のうち 448 人」の 448。 */
function isPartlyIn({ wholeJa }: FactLine, { raw }: NumberToken, before: string): boolean {
  if (/人のうち\s*$/.test(before)) return true
  return wholeJa !== null && plainText(wholeJa) !== raw.trim()
}

/** 「…（バスが 1 路線だけの場所に住む人の 1%）」の、分母の言葉。 */
const OF_ONE_LINE = /1 ?路線だけの場所(?:に住む人|の人)の\s*$/
const SAYS_ONE_LINE = /1 ?路線|一路線|only one|one bus|single/i

/** 割合の、分母の言葉：「日曜に 1 本も来ない所に住む人は 34%」「1 路線だけの場所に住む人の 1%」（ほかの数なら null）。 */
function baseWordsOf(
  line: string,
  token: NumberToken,
  tokens: readonly NumberToken[],
): RegExp | null {
  if (token.unit !== 'percent') return null
  if (OF_ONE_LINE.test(line.slice(0, token.start))) return SAYS_ONE_LINE
  const isOfWeekend = daysIn(phraseBefore(line, token, tokens)).some((day) => day !== 'weekday')
  if (!isOfWeekend) return null
  return line.includes('時刻表のある') ? /時刻表/ : /1 ?路線|一路線|時刻表/
}

/** 値の行の数の曜日：すぐ前の言葉に無ければ、その文のはじめから見る（「条件（日曜に来ない）に合う地区に 5,022 人」）。 */
function knownDays(line: string, token: NumberToken, tokens: readonly NumberToken[]): Day[] {
  const near = daysIn(phraseBefore(line, token, tokens))
  return near.length > 0 ? near : daysIn(clauseBefore(line, token.start))
}

/** 値の行の中の、数字の全部（名前の中の数と、値ではない数は除く）。 */
function tokensOf(text: string, numbered: readonly string[]): readonly NumberToken[] {
  return numbersIn(withoutNames(text, numbered)).filter((token) => !isNotValue(token, text, []))
}

/** 値の行 1 つの中の数字（どのまちか・全国か・組は、まとめるときに決める）。 */
function numbersOfFact(
  fact: FactLine,
  numbered: readonly string[],
  hideTown: (text: string) => string,
): Omit<KnownNumber, 'townJa' | 'nationwide' | 'series'>[] {
  const { subjectJa, group } = fact
  const text = plainText(fact.textJa)
  const line = hideTown(text)
  const tokens = tokensOf(text, numbered)
  const named = subjectJa === null ? namedInLine(text, line, fact) : NO_NAMES
  return tokens.map((token) => {
    const before = clauseBefore(text, token.start)
    return {
      ...{ token, group, line },
      subjectJa: subjectJa === null ? null : plainText(subjectJa),
      ownerJa: ownerInLine(token, line, named),
      year: yearBefore(before),
      measure: measureBefore(before),
      days: knownDays(text, token, tokens),
      bounds: boundsIn(text, token.start, sentenceEnd(text, token.start), tokens),
      isPartly: isPartlyIn(fact, token, before),
      baseWords: baseWordsOf(text, token, tokens),
    }
  })
}

/** 年ごとの値の行（「2030 年：…」）か。 */
const YEAR_LINE = /^20\d\d 年：/

/** 行ごとの、組の番号。続いた年ごとの行は、1 つの組。 */
function seriesOf(facts: readonly FactLine[]): number[] {
  return facts.reduce<number[]>((found, { textJa }, index) => {
    const before = facts[index - 1]
    const follows = before !== undefined && YEAR_LINE.test(textJa) && YEAR_LINE.test(before.textJa)
    return [...found, follows ? (found.at(-1) ?? index) : index]
  }, [])
}

/** 渡した値の中の、すべての数字。まちが 1 つなら、どのまちの値かは区別しない。 */
export function knownNumbers(facts: readonly FactLine[]): KnownNumber[] {
  const manyTowns = townsIn(facts).length > 0
  const aboutTown = facts.some(({ townJa }) => townJa !== null)
  const numbered = numberedNames(facts)
  const hideTown = (text: string): string => withoutOwnTown(text, facts)
  const series = seriesOf(facts)
  return facts.flatMap((fact, index) =>
    numbersOfFact(fact, numbered, hideTown).map((each) => ({
      ...each,
      townJa: manyTowns ? fact.townJa : null,
      nationwide: aboutTown && fact.nationwide,
      series: series[index] ?? index,
    })),
  )
}

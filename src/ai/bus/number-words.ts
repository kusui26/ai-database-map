/**
 * 文の中の数字の、まわりの言葉の読み方（純関数・2027-01-01・PR-4・`docs/transit_data.md` §12.4）。AI の答え（`check-numbers.ts`）と、AI に
 * 渡した値の行（`known-numbers.ts`）の**両方を、同じ読み方で**読む。
 */

import { type NumberToken } from './text-numbers'

// --- 文の中の位置 ----------------------------------------------------------------------------

/** その文のはじまり。 */
export function sentenceStart(text: string, at: number): number {
  return text.lastIndexOf('。', at - 1) + 1
}

/** 文の、数より前の部分。 */
export function clauseBefore(text: string, at: number): string {
  return text.slice(sentenceStart(text, at), at)
}

/** その文の終わり。 */
export function sentenceEnd(text: string, at: number): number {
  const end = text.indexOf('。', at)
  return end < 0 ? text.length : end
}

// --- 年と曜日 ------------------------------------------------------------------------------

/** 昔の値（2010 年との比べ）と、先の値（推計）の始まり。ほかの年（時刻表を取った日・国の一覧表の日）は、いまの値の作り方。 */
const PAST_YEAR = 2010
const FIRST_FUTURE_YEAR = 2030

/** 数の前の、いちばん近い年（同じ文の中）。いまの値の作り方の年なら null。 */
export function yearBefore(before: string): number | null {
  const nearest = Number([...before.matchAll(/(20\d\d) ?年/g)].at(-1)?.[1] ?? NaN)
  return nearest === PAST_YEAR || nearest >= FIRST_FUTURE_YEAR ? nearest : null
}

export type Day = 'weekday' | 'saturday' | 'sunday'

/** 曜日の言葉。 */
const DAY_WORDS: readonly (readonly [RegExp, readonly Day[]])[] = [
  [/平日|月〜金|weekday/i, ['weekday']],
  [/土日|週末|weekend/i, ['saturday', 'sunday']],
  [/土曜|saturday/i, ['saturday']],
  [/日曜|sunday/i, ['sunday']],
]

export function daysIn(text: string): Day[] {
  return DAY_WORDS.flatMap(([word, days]) => (word.test(text) ? [...days] : []))
}

/** 数の前の、1 つ前の値からあとの言葉（「平日は 9 本・日曜は 8 本」の 8 なら「・日曜は」）。「1 本も来ない」の 1 は値ではない。 */
export function phraseBefore(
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

/** 「1% 未満」「99% 以上」は、条件ではなく、割合の書き方（0% や 100% と書かないためのもの・`domain/transit/numbers.ts`）。 */
function isWrittenShare({ unit, value }: NumberToken): boolean {
  return unit === 'percent' && (value === 1 || value === 99)
}

/** 条件になる数か。 */
function isCondition(token: NumberToken): boolean {
  return token.bound && CONDITION_UNITS.has(token.unit) && !isWrittenShare(token)
}

/** 同じ文の中で、`until` より前に言っている条件（「平日 5 本以下」「50% 以上」）。 */
export function boundsIn(
  text: string,
  at: number,
  until: number,
  tokens: readonly NumberToken[],
): string[] {
  const from = sentenceStart(text, at)
  return tokens
    .filter((each) => isCondition(each) && each.start >= from && each.end <= until)
    .map(({ value, unit }) => `${value} ${unit}`)
}

// --- 値ではない数 ---------------------------------------------------------------------------

/** 数え上げ（「2 つ」）の上限と、推計の年どうしの間（「25 年で」）の上限・刻み。 */
const COUNT_MAX = 10
const SPAN_MAX_YEARS = 25
const SPAN_STEP_YEARS = 5

/** 値ではない数：数え上げ・「1 本も来ない」・「1 人ずつ」・「1 日に」・年どうしの間・質問に出てきた年。 */
export function isNotValue(
  token: NumberToken,
  text: string,
  asked: readonly NumberToken[],
): boolean {
  const { unit, value } = token
  if (unit === 'count') return value <= COUNT_MAX
  if (value === 1 && (unit === 'day' || /^(?:も|ずつ)/.test(text.slice(token.end)))) return true
  if (unit !== 'year') return false
  const isSpan = value <= SPAN_MAX_YEARS && value % SPAN_STEP_YEARS === 0
  return isSpan || asked.some((each) => each.value === value)
}

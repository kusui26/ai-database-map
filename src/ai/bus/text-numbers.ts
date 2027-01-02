/**
 * 文の中の数字を、値と単位にして取り出す（純関数・2027-01-01・PR-4・`docs/transit_data.md` §12.4）。
 *
 * AI の答えと、AI に渡した値（`facts.ts`）の**両方を、この同じ読み方で**読んで照らす。単位も見る——「28% の人」と書くべき所に「28 人」と
 * 書けば、数だけが同じでも誤り。
 */

/** 数字の単位。`bare` は、単位の無い数。 */
export type NumberUnit =
  | 'people'
  | 'percent'
  /** 割合を分数か割で言ったもの（「3 割」「3 人に 1 人」「半分」）。値は 0〜1。 */
  | 'share'
  | 'trips'
  | 'areas'
  | 'lines'
  | 'municipalities'
  | 'km2'
  | 'km'
  | 'm'
  | 'year'
  | 'month'
  | 'day'
  | 'clock'
  | 'age'
  | 'times'
  | 'count'
  | 'bare'

export type NumberToken = {
  readonly value: number
  readonly unit: NumberUnit
  /** 文の中の書き方（「約 1,100 万人」）。 */
  readonly raw: string
  readonly start: number
  readonly end: number
  /** 「約」「およそ」が付いている。 */
  readonly about: boolean
  /** 「5 本以下」「50% 以上」のように、境の数として言っている。 */
  readonly bound: boolean
}

const NUM = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?`
/** 「1 億 2,000 万」「3 万 4 千」「1,100 万」「3,073」「11 million」。 */
const NUMBER = new RegExp(
  String.raw`(?:(?<oku>${NUM})\s*億\s*)?(?:(?<man>${NUM})\s*万\s*)?(?:(?<sen>${NUM})\s*千\s*)?(?:(?<one>${NUM})(?:\s*(?<word>million|thousand)\b)?)?`,
  'gi',
)
/** 英語の位の言葉。 */
const WORDS: Readonly<Record<string, number>> = { million: 1_000_000, thousand: 1_000 }
const OKU = 100_000_000
const MAN = 10_000
const SEN = 1_000
const PERCENT = 100

const ABOUT = /(?:約|およそ|ほぼ|about|around|approximately|nearly|roughly|some)\s*$/i
const BOUND =
  /^\s*(?:以上|以下|未満|以内|より|を超え|を下回|を上回|超|or (?:more|less|fewer)|and (?:over|above|older|under|below))/i

/** 英語は、境の言葉が数の前にある（「less than 1%」）。 */
const BOUND_BEFORE = /(?:(?:less|more|fewer) than|at (?:least|most)|under|over)\s*$/i

/** 数のあとの言葉 → 単位（上から順に見る）。 */
const UNITS: readonly (readonly [RegExp, NumberUnit])[] = [
  [/^\s*(?:%|パーセント|percent)/i, 'percent'],
  [/^\s*(?:人|名|people|persons|residents|inhabitants)/i, 'people'],
  [/^\s*(?:本|便|buses|trips|services|departures)/i, 'trips'],
  [/^\s*(?:地区|[かカヶケ箇]所|districts?|areas?)/i, 'areas'],
  [/^\s*(?:路線|系統|(?:bus )?(?:routes?|lines?))/i, 'lines'],
  [/^\s*(?:の?(?:市区町村|市町村|自治体|まち)|municipalit)/i, 'municipalities'],
  [/^\s*(?:平方キロ|sq|square)/i, 'km2'],
  [/^\s*(?:km|キロ|kilomet)/i, 'km'],
  [/^\s*(?:m(?![a-z0-9])|メートル|met(?:er|re)s?)/i, 'm'],
  [/^\s*年/, 'year'],
  [/^\s*月/, 'month'],
  [/^\s*日(?!曜)/, 'day'],
  [/^\s*(?:歳|才|years old|and over|and older|\+)/i, 'age'],
  [/^\s*(?:倍|times)/i, 'times'],
  [/^\s*(?:つ|個|位|番目|点目)/, 'count'],
]

/** 西暦らしい 4 桁（英語の文では「年」が付かない）。 */
const YEAR_LIKE = { min: 1990, max: 2100 }

function numberOf(text: string | undefined): number {
  return text === undefined ? 0 : Number(text.replaceAll(',', ''))
}

function unitAfter(rest: string, raw: string): NumberUnit {
  const unit = UNITS.find(([pattern]) => pattern.test(rest))?.[1]
  if (unit !== undefined) return unit
  const value = numberOf(raw)
  const isYear = /^\d{4}$/.test(raw) && value >= YEAR_LIKE.min && value <= YEAR_LIKE.max
  return isYear ? 'year' : 'bare'
}

/** 数のあとの、単位の言葉の長さ（無ければ 0）。 */
function unitLength(after: string): number {
  return UNITS.reduce((length, [each]) => length || (each.exec(after)?.[0].length ?? 0), 0)
}

/** 「1 億 2,000 万」「11 million」の、位を足した値。 */
function valueOf({ oku, man, sen, one, word }: Record<string, string | undefined>): number {
  const scale = WORDS[word?.toLowerCase() ?? ''] ?? 1
  return numberOf(oku) * OKU + numberOf(man) * MAN + numberOf(sen) * SEN + numberOf(one) * scale
}

/** `start` から `end` までにある数（単位の言葉まで入れて）の、まわりの言葉から分かること。 */
function spanOf(text: string, start: number, end: number): Omit<NumberToken, 'value' | 'unit'> {
  return {
    raw: text.slice(start, end),
    ...{ start, end },
    about: ABOUT.test(text.slice(0, start)),
    bound: BOUND.test(text.slice(end)) || BOUND_BEFORE.test(text.slice(0, start)),
  }
}

/** 数字の 1 つ 1 つ。 */
function plainNumbers(text: string): NumberToken[] {
  return [...text.matchAll(NUMBER)].flatMap((match) => {
    const raw = match[0].trimEnd()
    if (raw === '' || match.groups === undefined) return []
    const after = text.slice(match.index + raw.length)
    const end = match.index + raw.length + unitLength(after)
    const span = spanOf(text, match.index, end)
    return [{ ...span, value: valueOf(match.groups), unit: unitAfter(after, raw) }]
  })
}

/** 時刻（「6:15」「6 時 15 分」）。値は、0 時からの分。 */
const CLOCK = /(\d{1,2})\s*(?::|時)\s*(?:(\d{1,2})\s*分?)?/g
/** 割合を分数で言うもの（「3 人に 1 人」「3 分の 1」「4 割」）と、「半分」。 */
const ONE_IN = /(\d{1,2})\s*人に\s*(?:1|一)\s*人/g
const FRACTION = /(\d{1,2})\s*分の\s*(\d{1,2})/g
const TENTHS = /(\d{1,2}(?:\.\d)?)\s*割/g
const HALF = /半分|半数/g

/** ほかの読み方を先に当てたところ（「3 人に 1 人」の「1 人」を、1 人と読まない）。 */
type Special = {
  readonly pattern: RegExp
  readonly unit: NumberUnit
  readonly value: (match: RegExpMatchArray) => number
}
const MINUTES_PER_HOUR = 60
const SPECIALS: readonly Special[] = [
  {
    pattern: CLOCK,
    unit: 'clock',
    value: ([, hour, minute]) => numberOf(hour) * MINUTES_PER_HOUR + numberOf(minute),
  },
  { pattern: ONE_IN, unit: 'share', value: ([, of]) => 1 / numberOf(of) },
  { pattern: FRACTION, unit: 'share', value: ([, of, part]) => numberOf(part) / numberOf(of) },
  { pattern: TENTHS, unit: 'share', value: ([, tenths]) => numberOf(tenths) / 10 },
  { pattern: HALF, unit: 'share', value: () => 0.5 },
]

function specialNumbers(text: string): NumberToken[] {
  return SPECIALS.flatMap(({ pattern, unit, value }) =>
    [...text.matchAll(pattern)].map((match) => ({
      ...spanOf(text, match.index, match.index + match[0].length),
      value: value(match),
      unit,
    })),
  )
}

/**
 * 比べる前の形：全角の数字や記号をそろえ、強調の印を外す（文字の位置は、この形の中のもの）。「km²」は「km2」になってしまうので、
 * 2 を数と読まないように「平方キロ」と書く。
 */
export function plainText(text: string): string {
  return text.normalize('NFKC').replaceAll('**', '').replaceAll('km2', '平方キロ')
}

/** 幅（「3〜6 本」「10〜30%」）のはじめの数には単位が無いので、終わりの数の単位を付ける。 */
const RANGE = /^\s*[〜~–]\s*$/
function withRangeUnit(
  token: NumberToken,
  next: NumberToken | undefined,
  text: string,
): NumberToken {
  const isRange =
    token.unit === 'bare' && next !== undefined && RANGE.test(text.slice(token.end, next.start))
  return isRange ? { ...token, unit: next.unit } : token
}

/** 文（`plainText` を通したもの）の中の数字（出てくる順）。 */
export function numbersIn(text: string): NumberToken[] {
  const specials = specialNumbers(text)
  const inSpecial = ({ start, end }: NumberToken): boolean =>
    specials.some((each) => start < each.end && end > each.start)
  const plain = plainNumbers(text).filter((token) => !inSpecial(token))
  const all = [...specials, ...plain].sort((a, b) => a.start - b.start)
  return all.map((token, index) => withRangeUnit(token, all[index + 1], text))
}

/** 割合の値を 0〜1 にそろえる（% と、割・分数）。割合でなければ null。 */
export function shareOf({ unit, value }: NumberToken): number | null {
  if (unit === 'share') return value
  return unit === 'percent' ? value / PERCENT : null
}

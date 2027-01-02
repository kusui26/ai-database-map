/**
 * AI の答えに、サーバが足す文（純関数・2027-01-02・PR-4・`docs/transit_data.md` §12.3）。
 *
 * 照合（`check.ts`）が見るのは、言ったことが合っているか。**言わなかったことは止められない**：
 *
 * - 「合わせて 327 人です」と答えて、本数の分からない 7 地区が入っていないことを言わない
 * - 「見つかりませんでした」だけで、わけを言わない
 * - 洪水の区域に住む人の数だけで、安全という意味ではないことを言わない
 * - 2050 年の数だけで、いまの路線のままなら、という前提を言わない
 * - 「分かりません」だけで、代わりに何が分かるのかを言わない
 *
 * 書き直させるより確かで、AI の無料枠も使わない。
 */

import { FLOOD_NOTE_JA } from '@/domain/transit/district-sentences'
import { ASSUMPTION_JA } from '@/domain/transit/outlook'
import { type BusAnswer, whyNoneJa } from './answer'
import { type BusContext } from './context'
import { ASSUMPTION_EN, FLOOD_NOTE_EN, nationEn, townEn } from './english'
import { placeSentences } from './fallback'
import { ABOUT_FUTURE } from './hints'
import { creditJa } from './knowledge'
import { numbersIn, type NumberToken, plainText } from './text-numbers'
import { livingHereJa } from './topic-sentences'
import { type AnswerLanguage } from './violation'
import { sentencesOf } from './words'

export type Extras = {
  /** 必ず言う断り（数えた範囲・何という名前で調べたか）。 */
  readonly notesJa: readonly string[]
  /** 1 路線だけの場所が無いまちなら、そのわけ。 */
  readonly whyNoneJa: string | null
  /** 洪水の数を言ったとき、添えること。 */
  readonly floodNote: string
  /** 先の年を聞かれて、先の数を言ったとき、添えること（先の年を聞かれていなければ null）。 */
  readonly futureNote: string | null
  /** 「分かりません」だけのとき、代わりに言うこと。 */
  readonly instead: readonly string[]
}

/** 字の 2 つ続き（言い回しが少し違っても、同じことを言っているかを見る）。 */
function pairsOf(text: string): ReadonlySet<string> {
  const letters = plainText(text).replace(/[\s、。・()「」]/g, '')
  return new Set([...letters].slice(0, -1).map((letter, index) => letter + letters[index + 1]))
}

/** 「1 路線だけ」「2 路線以上」は、分け方の名前（数を言ったのではない）。 */
const CLASS_NAME = /\d ?路線(?:だけ|しか|以上)/g

/** 文の中の数（単位と一緒に・分け方の名前の中の数は除く）。 */
function valuesIn(text: string): readonly string[] {
  return numbersIn(plainText(text).replace(CLASS_NAME, '')).map(
    ({ value, unit }) => `${value} ${unit}`,
  )
}

/** 断りの字の続きの、これだけが答えにあれば、もう言っている。 */
const SAID_SHARE = 0.5

/** その断りを、もう言っているか：言い回しが近く、断りの中の数も、どれも言っている。 */
export function isSaid(note: string, text: string): boolean {
  const [pairs, said] = [pairsOf(note), pairsOf(text)]
  const shared = [...pairs].filter((each) => said.has(each)).length
  const values = valuesIn(text)
  return (
    shared >= pairs.size * SAID_SHARE && valuesIn(note).every((value) => values.includes(value))
  )
}

/** 「見つかりませんでした」と、1 路線だけの場所が無いことを言っている。 */
const SAYS_NONE =
  /1 ?路線だけの(?:場所|所|ところ|地区)(?:は|が)、?[^。]{0,6}(?:見つかりません|見つからな|ありません|無い|ない)/
const SAYS_FLOOD = /洪水|浸水|flood/i
const SAYS_FUTURE = /20[345]\d|推計|projection/i

/** 分からない・入っていない・見つからない、で終わる文（「一覧にはありませんが、…が入っています」「AI が作った数ではありません」は違う）。 */
const UNKNOWN =
  /(?:(?:分か|わか)りません|(?:入って|含まれて|ふくまれて)い?ません|(?:見つかり|(?<!では|じゃ)あり|でき)ません(?:でした)?)[。」\s]*$|\b(?:is|are)(?: not|n't) (?:available|included|known|in (?:the|this) data)|\b(?:cannot|can't|do(?:es)?(?: not|n't)) (?:know|tell|show|say|include|have)/i
/** 次にどうすればよいかを言っている（「確かめてください」「…と聞くと分かります」）。 */
const GUIDES = /ください|見られます|(?:聞く|押す|選ぶ|言う)と|\b(?:please|ask|check|open|click)\b/i
/** だれかの数の単位（年や「2 つ」は、答えの中身の数ではない。`bare` は、英語の「101 live in…」）。 */
const VALUE_UNITS: ReadonlySet<NumberToken['unit']> = new Set([
  'people',
  'percent',
  'share',
  'trips',
  'areas',
  'lines',
  'km2',
  'bare',
])

/** だれかの数を言っているか。 */
function saysValue(plain: string): boolean {
  return numbersIn(plain.replace(CLASS_NAME, '')).some(({ unit }) => VALUE_UNITS.has(unit))
}

/** 「分かりません」だけの答えか（数も、次にすることも、言っていない）。 */
export function isOnlyUnknown(text: string): boolean {
  const plain = plainText(text)
  const sentences = sentencesOf(plain)
  return (
    sentences.length > 0 &&
    sentences.every((each) => UNKNOWN.test(each)) &&
    !GUIDES.test(plain) &&
    !saysValue(plain)
  )
}

/** その答えに、添えるべき断り。 */
function notesFor(text: string, extras: Extras): readonly string[] {
  const { notesJa, whyNoneJa, floodNote, futureNote } = extras
  const plain = plainText(text)
  return [
    ...(whyNoneJa !== null && SAYS_NONE.test(plain) ? [whyNoneJa] : []),
    ...notesJa,
    ...(SAYS_FLOOD.test(plain) && saysValue(plain) ? [floodNote] : []),
    ...(futureNote !== null && SAYS_FUTURE.test(plain) && saysValue(plain) ? [futureNote] : []),
  ]
}

/** 足りない所を足した答え。 */
export function completedAnswer(text: string, extras: Extras): string {
  const added = [...(isOnlyUnknown(text) ? extras.instead : []), ...notesFor(text, extras)]
  return [text, ...[...new Set(added)].filter((each) => !isSaid(each, text))].join('\n')
}

/** 足す文のもと。 */
type Completing = {
  readonly question: string
  readonly answers: readonly BusAnswer[]
  readonly context: BusContext
  readonly language: AnswerLanguage
}

/** 「分かりません」だけのとき、代わりに言うこと：調べた答え・選んでいる場所（か、名前の出てくる駅）・開いているまちか全国、の順に。 */
function insteadOf({ answers, context, language }: Completing): readonly string[] {
  const { here, stations, values } = context
  const { town, nation } = values
  if (language === 'en') return [town === null ? nationEn(nation) : townEn(town)]
  const last = answers.at(-1)
  if (last !== undefined) return last.sentencesJa
  const place = here ?? stations[0]
  return place === undefined ? livingHereJa({ town, nation }) : placeSentences(place)
}

/** 質問に出てきた駅と同じ名前の駅が、ほかにもあって、質問からは決まらなかったときの断り。 */
function sameNameNotes({ stations }: BusContext): readonly string[] {
  return stations
    .filter(({ othersJa }) => othersJa.length > 0)
    .map(
      ({ nameJa, othersJa }) =>
        `答えたのは、${nameJa}のことです。同じ名前の駅は、${[...new Set(othersJa)].join('・')}にもあります。`,
    )
}

/** 数を引用したい・載せたい、と言っている。 */
const ABOUT_CITING = /引用|掲載|転載|載せ(?:たい|ても|る|ます)|記事に|\b(?:cite|quote|publish)\b/i

/** その回の答えに、足すことがあれば足すもの。断りは日本語の文なので、英語の答えには足さない。 */
export function extrasOf(completing: Completing): Extras {
  const { question, answers, context, language } = completing
  const { town, nation } = context.values
  const isJa = language === 'ja'
  const [isFuture, isCiting] = [ABOUT_FUTURE, ABOUT_CITING].map((each) =>
    each.test(question.normalize('NFKC')),
  )
  const notesJa = [
    ...answers.flatMap((each) => each.notesJa),
    ...sameNameNotes(context),
    ...(isCiting === true ? [creditJa(nation)] : []),
  ]
  return {
    notesJa: isJa ? notesJa : [],
    whyNoneJa: isJa && town !== null ? whyNoneJa(town) : null,
    floodNote: isJa ? FLOOD_NOTE_JA : FLOOD_NOTE_EN,
    futureNote: isFuture === true ? (isJa ? ASSUMPTION_JA : ASSUMPTION_EN) : null,
    // 表や図が出ていれば、それが代わりになる
    instead: answers.some(({ effect }) => effect.panel !== null) ? [] : insteadOf(completing),
  }
}

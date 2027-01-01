/**
 * バスの質問の 1 回ぶん（2027-01-01・PR-4・`docs/transit_data.md` §12）。
 *
 * 1. 決まった質問（ボタンと候補）なら、AI を使わずに、サーバの文と表で答える
 * 2. そうでなければ、AI が質問を読んで道具を選び、サーバが値・文・表を作る。下書きと、まちの聞き返しは、サーバの文をそのまま出す
 * 3. ほかの答えは AI が書く。**出す前に、文の中の数字と言葉を照らし**（`check.ts`）、合わなければ 1 回だけ書き直させ、それでも合わなければ
 *    サーバの文に替える
 * 4. AI が止まっているとき（無料枠の上限・時間切れ・障害）も、サーバの文と表で答える
 *
 * 本文は、照合が済むまで画面に流さない（あとから取り消せないため）。表は、できたところで先に出す。
 */

import { type ModelMessage } from 'ai'
import { municipalityRows } from '@/domain/transit/search'
import { namedPlaceIn, placeNamesIn } from '@/domain/transit/place'
import { type AnswerOrigin } from '@/shared/answer-origin'
import { logFailures, logToolFailures } from '../chat-log'
import { type ChatWriter, writeAnswer, writeMap } from '../chat-parts'
import { isChatConfigured } from '../client'
import { type BusAnswer, type BusAsker, isSettledBy } from './answer'
import { checkAnswer } from './check'
import { type BusContext, busContext, type BusSpot } from './context'
import { type FactLine } from './facts'
import { fallbackAnswer } from './fallback'
import { presetAnswer } from './presets'
import { busSystemPrompt } from './prompt'
import { rewriteRequest, speak, type SpeakInput, type Spoken } from './speak'
import { createBusTools } from './tools'
import { type AnswerLanguage, type Violation } from './violation'

export type BusTurn = {
  readonly question: string
  /** 直前のやりとり（最後が、この質問）。 */
  readonly messages: readonly ModelMessage[]
  /** 記録で伏せる発話。 */
  readonly utterances: string[]
  /** 開いているまちのコード（`/bus?m=`）。 */
  readonly openCode: string | null
  /** バスの画面で聞いている。 */
  readonly onBusScreen: boolean
  /** 地図で選んでいる駅か地点。 */
  readonly spot: BusSpot | null
}

/** その回に決まっていること。 */
type Scene = {
  readonly writer: ChatWriter
  readonly turn: BusTurn
  readonly context: BusContext
  readonly asker: BusAsker
  readonly language: AnswerLanguage
  readonly startedAt: number
}

/** 答えの文と、だれが書いたか・どう決まったか（`how` と `violations` は記録用）。 */
type Settled = {
  readonly text: string
  readonly origin: AnswerOrigin
  readonly answers: readonly BusAnswer[]
  readonly how: 'direct' | 'final' | 'ai' | 'rewritten' | 'replaced' | 'fallback'
  readonly violations: readonly Violation[]
}

/** 質問の言語（かなも漢字も無く、英字があれば英語）。 */
export function languageOf(question: string): AnswerLanguage {
  return /[ぁ-んァ-ヶ一-龠]/.test(question) || !/[a-z]/i.test(question) ? 'ja' : 'en'
}

function effectsOf(answers: readonly BusAnswer[]) {
  return answers.map(({ effect }) => effect)
}

/** 1 回の答えにかける時間の上限（聞き直し・書き直しまで入れて）。関数の実行上限（60 秒）より前に、サーバの文を出す。 */
const TURN_MS = 45_000

/** サーバの文だけの答えのもと。`read` は AI が質問を読んだもの、`data` は決まった質問か、質問の言葉から読んだもの。 */
type Served = {
  readonly answers: readonly BusAnswer[]
  readonly origin: Exclude<AnswerOrigin, 'ai'>
}

/** サーバの文だけの答え（1 文ずつ行を分ける——数の入った文が続くと、かたまりでは読みにくい）。 */
function fromServer(
  how: Settled['how'],
  { answers, origin }: Served,
  { language }: Scene,
  violations: readonly Violation[] = [],
): Settled {
  const texts = answers.map(({ sentencesJa, english }) =>
    language === 'en' ? english : sentencesJa.join('\n'),
  )
  return { text: [...new Set(texts)].join('\n'), origin, answers, how, violations }
}

/** 道具が作った答えがあればそれ、無ければ質問の言葉から作った答え。 */
async function serverAnswers(
  { turn, asker }: Scene,
  answers: readonly BusAnswer[],
  busy: boolean,
): Promise<Served> {
  return answers.length > 0
    ? { answers, origin: 'read' }
    : { answers: [await fallbackAnswer(turn.question, asker, busy)], origin: 'data' }
}

/** AI が見た値の全部（答えの照合に使う）。 */
function factsSeen(context: BusContext, answers: readonly BusAnswer[]): FactLine[] {
  const places = [context.town, context.here].flatMap((place) => place?.facts ?? [])
  return [
    ...context.knowledge,
    ...context.nation,
    ...places,
    ...answers.flatMap((answer) => answer.facts),
  ]
}

/** 文章を書いてと頼んでいるか（「3 行でまとめて」「要望書の文章」「読み上げる用に」）。候補の一覧の下書きとは別。 */
const WRITING = /まとめて|要約|文章|原稿|読み上げ|要望書|スピーチ|summar|write/i

/** まちを比べているか（「浜松と豊橋を比べて」のように、「市」の無い名前でも分かるように、言葉で見る）。 */
const COMPARING = /比べ|比較|違い|どちら|どっち|それぞれ|両方|compare|versus|\bvs\b/i

/** 質問が挙げているまちの数（比べる言葉があれば、少なくとも 2 つ）。 */
async function placesAsked(question: string): Promise<number> {
  const named = placeNamesIn(question, await municipalityRows()).length
  return COMPARING.test(question.normalize('NFKC')) ? Math.max(named, 2) : named
}

/** まちの中の、場所や路線を聞いているか（「どのへん？」「足ずり線がなくなったら」）。 */
const ABOUT_DETAIL = /どのへん|どのあたり|どの地区|どこの地区|[^路沿幹直支電]線|系統/

/** 先の年を聞いているか（調べさせると、2025 年との比べと、年ごとの図が付く）。 */
const ABOUT_FUTURE = /20[345]\d|将来|この先|これから|今後|何年後|年後/

/** 地区か路線の名前のはじめ（「川根町笹間上」の「川根」・「大字」は外す）が、質問に出てくるか。 */
const NAME_HEAD_CHARS = 2
function namesDetail(question: string, names: readonly string[]): boolean {
  const heads = names.map((name) => name.replace(/^大?字/, '').slice(0, NAME_HEAD_CHARS))
  return heads.some((head) => head.length === NAME_HEAD_CHARS && question.includes(head))
}

/**
 * 道具の使わせ方。開いているまちのほかのまち・そのまちの地区や路線が出てくる質問は、はじめに必ず調べさせる——調べずに「データにありません」と
 * 答えたり、覚えていることで答えたり、聞き返したりした。文章を頼まれたときは、渡してある値から書かせる（候補の下書きと取り違えた）。
 */
async function modeOf({ turn, context }: Scene): Promise<SpeakInput['mode']> {
  const question = turn.question.normalize('NFKC')
  const { town, townNames } = context
  const named = namedPlaceIn(question, await municipalityRows())
  if (named !== null && town?.nameJa.endsWith(named) !== true) return 'lookUp'
  if (WRITING.test(question) && town !== null) return 'write'
  const detailed =
    [ABOUT_DETAIL, ABOUT_FUTURE].some((words) => words.test(question)) ||
    namesDetail(question, townNames)
  return town !== null && detailed ? 'lookUp' : 'auto'
}

/** 同じまちの、同じ答えか（AI が同じことを 2 度調べても、同じ表を 2 つ出さない）。 */
function isSameAnswer(a: BusAnswer, b: BusAnswer): boolean {
  return a.effect.code === b.effect.code && a.sentencesJa.join('') === b.sentencesJa.join('')
}

/** AI への頼み方。道具が作った答えは `answers` に足し、表は、できたところで画面に出す。 */
async function speakInputOf(scene: Scene, answers: BusAnswer[]): Promise<SpeakInput> {
  const { writer, turn, context, asker, language, startedAt } = scene
  const places = await placesAsked(turn.question)
  return {
    system: busSystemPrompt({ ...context, language }),
    messages: turn.messages,
    tools: createBusTools(asker, language, (answer) => {
      if (answers.some((each) => isSameAnswer(each, answer))) return
      answers.push(answer)
      writeMap(writer, effectsOf(answers), '')
    }),
    mode: await modeOf(scene),
    until: startedAt + TURN_MS,
    // 英語の質問と、文章を頼まれたときは、サーバの文で終わらせず、AI に書いてもらう
    isSettled: () =>
      language === 'ja' && !WRITING.test(turn.question) && isSettledBy(answers, places),
    show: (chunk) => writer.write(chunk),
  }
}

/** AI に聞いて、書いた文を照らす。合わなければ 1 回だけ書き直させる。 */
async function askModel(scene: Scene): Promise<Settled> {
  const answers: BusAnswer[] = []
  const input = await speakInputOf(scene, answers)
  const spoken = await speak(input)
  record(scene, spoken)
  if (input.isSettled()) return fromServer('final', { answers, origin: 'read' }, scene)
  if (spoken.text === '' && (spoken.aborted || spoken.failures.length > 0)) {
    return fromServer('fallback', await serverAnswers(scene, answers, true), scene)
  }
  return checkedAnswer(scene, input, spoken, answers)
}

/** 照らして合えば AI の文、合わなければ書き直した文、それでも合わなければサーバの文。 */
async function checkedAnswer(
  scene: Scene,
  input: SpeakInput,
  spoken: Spoken,
  answers: readonly BusAnswer[],
): Promise<Settled> {
  const { turn, context, language } = scene
  const facts = factsSeen(context, answers)
  const check = (answer: string) =>
    checkAnswer({ answer, question: turn.question, facts, language })
  const violations = check(spoken.text)
  if (violations.length === 0) {
    return { text: spoken.text, origin: 'ai', answers, how: 'ai', violations }
  }
  const messages = [...turn.messages, ...spoken.exchange, rewriteRequest(violations, language)]
  const again = await speak({ ...input, mode: 'write', messages })
  record(scene, again)
  return check(again.text).length === 0
    ? { text: again.text, origin: 'ai', answers, how: 'rewritten', violations }
    : fromServer('replaced', await serverAnswers(scene, answers, false), scene, violations)
}

/** 失敗を記録する（発話は出さない）。 */
function record({ turn, startedAt }: Scene, { failures, toolFailures, aborted }: Spoken): void {
  logFailures(failures, aborted, startedAt, turn.utterances)
  logToolFailures(toolFailures, turn.utterances)
}

/** 決まった質問 → AI の鍵が無いとき → AI、の順に、答えを決める。 */
async function answered(scene: Scene): Promise<Settled> {
  const direct = await presetAnswer(scene.turn.question, scene.asker)
  if (direct !== null) return fromServer('direct', { answers: [direct], origin: 'data' }, scene)
  if (!isChatConfigured())
    return fromServer('fallback', await serverAnswers(scene, [], true), scene)
  return askModel(scene)
}

/** 結果の 1 行（どう決まったか・時間・合わなかったことの種類）。発話も答えの文も出さない。 */
function logTurn({ startedAt }: Scene, { how, answers, violations }: Settled): void {
  const mismatch = violations.map(({ kind }) => kind).join(',')
  const tail = mismatch === '' ? '' : ` mismatch=${mismatch}`
  console.info(`[api/chat] bus ${how} ${Date.now() - startedAt}ms answers=${answers.length}${tail}`)
}

/** バスの質問に答えて、画面へ送る。元のデータを読めなければ投げる（呼び手が、読めなかったと知らせる）。 */
export async function runBusTurn(
  writer: ChatWriter,
  turn: BusTurn,
  startedAt: number,
): Promise<void> {
  const context = await busContext(turn.openCode, turn.spot)
  const asker = { openCode: context.openCode, onBusScreen: turn.onBusScreen }
  const language = languageOf(turn.question)
  const scene: Scene = { writer, turn, context, asker, language, startedAt }
  const settled = await answered(scene)
  writeMap(writer, effectsOf(settled.answers), settled.text)
  writeAnswer(writer, settled.text, settled.origin)
  writer.write({ type: 'finish' })
  logTurn(scene, settled)
}

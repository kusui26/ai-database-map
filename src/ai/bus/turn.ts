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
import { namedPlaceIn, placeNamesIn, prefectureIn } from '@/domain/transit/place'
import { type AnswerOrigin } from '@/shared/answer-origin'
import { type BusEffect } from '../types'
import { logFailures, logToolFailures } from '../chat-log'
import { type ChatWriter, writeAnswer, writeMap } from '../chat-parts'
import { isChatConfigured } from '../client'
import { type BusAnswer, type BusAsker, generalFollowUps, isSettledBy } from './answer'
import { conversationText } from './asked-names'
import { checkAnswer } from './check'
import { completedAnswer, extrasOf } from './complete'
import { type BusContext, busContext, type BusSpot } from './context'
import { type FactLine } from './facts'
import { fallbackAnswer } from './fallback'
import {
  ABOUT_DETAIL,
  ABOUT_DISTRICTS,
  ABOUT_FUTURE,
  hintsFor,
  namesDetail,
  WRITING,
} from './hints'
import { stationsIn } from './named-stations'
import { presetAnswer } from './presets'
import { busSystemPrompt } from './prompt'
import { rewriteRequest, speak, type SpeakInput, type Spoken } from './speak'
import { createBusTools } from './tools'
import { type Hints } from './topics'
import { PICK_NAMES_JA } from './unlisted'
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
  { turn, asker, context }: Scene,
  answers: readonly BusAnswer[],
  busy: boolean,
): Promise<Served> {
  if (answers.length > 0) return { answers, origin: 'read' }
  const places = [...(context.here === null ? [] : [context.here]), ...context.stations]
  return { answers: [await fallbackAnswer(turn.question, asker, busy, places)], origin: 'data' }
}

/** AI が見た値の全部（答えの照合に使う）。 */
function factsSeen(context: BusContext, answers: readonly BusAnswer[]): FactLine[] {
  const places = [context.town, context.here, ...context.stations].flatMap(
    (place) => place?.facts ?? [],
  )
  return [
    ...context.knowledge,
    ...context.nation,
    ...places,
    ...answers.flatMap((answer) => answer.facts),
  ]
}

/** まちを比べているか（「浜松と豊橋を比べて」のように、「市」の無い名前でも分かるように、言葉で見る）。 */
const COMPARING = /比べ|比較|違い|どちら|どっち|それぞれ|両方|compare|versus|\bvs\b/i

/** 質問が挙げているまちの数（比べる言葉があれば、少なくとも 2 つ）。 */
async function placesAsked(question: string): Promise<number> {
  const named = placeNamesIn(question, await municipalityRows()).length
  return COMPARING.test(question.normalize('NFKC')) ? Math.max(named, 2) : named
}

/**
 * 道具の使わせ方。開いているまちのほかのまち・そのまちの地区や路線が出てくる質問は、はじめに必ず調べさせる——調べずに「データにありません」と
 * 答えたり、覚えていることで答えたり、聞き返したりした。文章を頼まれたときと、手本だけで答えになるときは、渡してある値から書かせる（候補の
 * 下書きと取り違えた）。
 */
async function modeOf({ turn, context }: Scene, hints: Hints): Promise<SpeakInput['mode']> {
  const question = turn.question.normalize('NFKC')
  const { town, townNames } = context
  const rows = await municipalityRows()
  const named = namedPlaceIn(question, rows)
  if (named !== null && town?.nameJa.endsWith(named) !== true) return 'lookUp'
  if ((WRITING.test(question) && town !== null) || hints.isWhole) return 'write'
  // 全国の画面で「うちは愛知なんですが」：県の合計と、中のまちを見せる（「大阪から京都まで行ける？」は、上の手本で答える）
  if (town === null && prefectureIn(question, rows) !== null) return 'lookUp'
  // 名前の出てくる駅の値は、もう渡してある（「橋本駅から離れた住宅地」は、まちの地区のこと）
  if (context.stations.length > 0 && !ABOUT_DISTRICTS.test(question)) return 'auto'
  const detailed =
    [ABOUT_DETAIL, ABOUT_DISTRICTS, ABOUT_FUTURE].some((words) => words.test(question)) ||
    namesDetail(question, townNames)
  return town !== null && detailed ? 'lookUp' : 'auto'
}

/** 同じまちの、同じ答えか（AI が同じことを 2 度調べても、同じ表を 2 つ出さない）。 */
function isSameAnswer(a: BusAnswer, b: BusAnswer): boolean {
  return a.effect.code === b.effect.code && a.sentencesJa.join('') === b.sentencesJa.join('')
}

/** 下書きを頼む言葉と、どの地区かを聞く言葉。 */
const ASKS_DRAFT = /下書き|たたき台|候補|リスト|一覧|作って|作成|まとめ|届け|提出|調査/
const ASKS_DISTRICT =
  /(?:どの|どこの|減る|少ない|多い)[^。]{0,4}(?:地区|集落|所|ところ)|地区(?:を|は)/

/**
 * サーバの文が、聞かれたことの答えになっていないか：下書きを頼まれていないのに下書き（「デマンドを入れるなら、どの地区から？」）・地区を
 * 聞かれているのに、まち全体の先の数（「いちばん減る地区は？」）。表と図だけ使い、答えは AI に書かせる。
 */
function isUnasked(question: string, answers: readonly BusAnswer[]): boolean {
  const text = question.normalize('NFKC')
  const type = answers.at(-1)?.effect.panel?.type
  return (
    (type === 'busDistricts' && !ASKS_DRAFT.test(text)) ||
    (type === 'trendChart' && ASKS_DISTRICT.test(text))
  )
}

/** 全国のことか、ほかとくらべる話。 */
const ABOUT_NATION =
  /全国|日本|国(?:の|全体|内)|平均|ほかの|他の|比べ|くらべ|万人|\d ?万|年前|昔|japan|nation|country|average|million/i

/** 見せる値。まちを開いていて、全国の話でなければ、全国の値は見せない（まちのことを聞かれて、全国の数で答えることがあった）。 */
function shownTo(question: string, context: BusContext): BusContext {
  const isOnlyTown = context.town !== null && !ABOUT_NATION.test(question.normalize('NFKC'))
  return isOnlyTown ? { ...context, nation: [] } : context
}

/** この回の道具。作った答えは `answers` に足し、表は、できたところで画面に出す。 */
function toolsFor(
  { writer, turn, asker, language }: Scene,
  answers: BusAnswer[],
): SpeakInput['tools'] {
  const conversation = conversationText(turn.messages)
  return createBusTools({ asker, language, conversation }, (answer) => {
    if (answers.some((each) => isSameAnswer(each, answer))) return
    answers.push(answer)
    writeMap(writer, effectsOf(answers), '')
  })
}

/** AI への頼み方。 */
async function speakInputOf(scene: Scene, answers: BusAnswer[]): Promise<SpeakInput> {
  const { writer, turn, context, language, startedAt } = scene
  const places = await placesAsked(turn.question)
  const hasSpot = turn.spot !== null || context.stations.length > 0
  const hints = await hintsFor(turn.question, { ...context.values, hasSpot })
  return {
    system: busSystemPrompt({ ...shownTo(turn.question, context), language, hints }),
    messages: turn.messages,
    tools: toolsFor(scene, answers),
    mode: await modeOf(scene, hints),
    until: startedAt + TURN_MS,
    // 英語の質問と、文章を頼まれたときは、サーバの文で終わらせず、AI に書いてもらう
    isSettled: () =>
      language === 'ja' &&
      !WRITING.test(turn.question) &&
      !isUnasked(turn.question, answers) &&
      isSettledBy(answers, places),
    needsNames: () => answers.at(-1)?.guideJa === PICK_NAMES_JA,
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
  if (spoken.text === '' && (spoken.aborted || spoken.isCut || spoken.failures.length > 0)) {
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
  const hasPanel = answers.some(({ effect }) => effect.panel !== null)
  const check = (answer: string) =>
    checkAnswer({
      ...{ answer, question: turn.question, facts, language, hasPanel },
      hereJa: turn.spot?.nameJa,
    })
  const byAi = (text: string, how: Settled['how'], found: readonly Violation[]): Settled => ({
    ...{ origin: 'ai', answers, how, violations: found },
    text: completedAnswer(text, extrasOf({ question: turn.question, answers, context, language })),
  })
  const violations = check(spoken.text)
  if (violations.length === 0) return byAi(spoken.text, 'ai', [])
  const messages = [...turn.messages, ...spoken.exchange, rewriteRequest(violations, language)]
  const again = await speak({ ...input, mode: 'write', messages })
  record(scene, again)
  return check(again.text).length === 0
    ? byAi(again.text, 'rewritten', violations)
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

/** 答えと一緒に画面へ送るもの。道具を使わずに答えた回も、続けて聞けることは出す（「分かりません」で行き止まりにしない）。 */
async function effectsFor({ asker }: Scene, { answers }: Settled): Promise<BusEffect[]> {
  if (answers.length > 0) return effectsOf(answers)
  const suggestionsJa = await generalFollowUps(null, asker).catch(() => [])
  return [{ kind: 'bus', code: null, districtJa: null, panel: null, suggestionsJa }]
}

/** バスの質問に答えて、画面へ送る。元のデータを読めなければ投げる（呼び手が、読めなかったと知らせる）。 */
export async function runBusTurn(
  writer: ChatWriter,
  turn: BusTurn,
  startedAt: number,
): Promise<void> {
  const stations = await stationsIn(turn.question, turn.openCode)
  const context = await busContext(turn.openCode, turn.spot, stations)
  const asker = { openCode: context.openCode, onBusScreen: turn.onBusScreen }
  const language = languageOf(turn.question)
  const scene: Scene = { writer, turn, context, asker, language, startedAt }
  const settled = await answered(scene)
  writeMap(writer, await effectsFor(scene, settled), settled.text)
  writeAnswer(writer, settled.text, settled.origin)
  writer.write({ type: 'finish' })
  logTurn(scene, settled)
}

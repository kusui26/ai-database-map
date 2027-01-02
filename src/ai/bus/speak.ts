/**
 * バスの質問の回の、AI とのやりとり（2027-01-01・PR-4）。質問を渡して、道具を使わせ、書いた文を受け取る。
 *
 * 書いた文は、ここでは画面に流さない（`turn.ts` が照らしてから送る）。画面には、道具を使ったことだけを流す。
 */

import {
  type FinishReason,
  type InferUIMessageChunk,
  type ModelMessage,
  stepCountIs,
  streamText,
} from 'ai'
import {
  classifyChatFailure,
  TOOL_FAILURE_JA,
  type ToolFailure,
  toolFailuresOf,
} from '../chat-errors'
import { CHAT_TEMPERATURE, chatModel } from '../client'
import { type ChatUIMessage } from '../tools'
import { type AnswerLanguage, type Violation } from './violation'
import { type BusTools } from './tools'

/** 道具を使う回数の上限（まちを 2 つ比べる → 答える、で 2 回。余裕を見て 4 回）。 */
const MAX_STEPS = 4
/** 1 回の聞き取りで、AI を待つ時間の上限（これを過ぎたら、サーバの文で答える）。 */
const AI_TIMEOUT_MS = 25_000
/** 提供元の一時的な不調なら、この時間のうちに限って、1 回だけ聞き直す。 */
const RETRY_WITHIN_MS = 8_000

type ChatChunk = InferUIMessageChunk<ChatUIMessage>

export type SpeakInput = {
  readonly system: string
  /** 会話（最後が、この質問。書き直しのときは、書いた文と直す所も）。 */
  readonly messages: readonly ModelMessage[]
  readonly tools: BusTools
  /** はじめに必ず調べさせる（`lookUp`）・道具を使わせない（`write`・書き直しのとき）・AI に任せる（`auto`）。 */
  readonly mode: 'lookUp' | 'auto' | 'write'
  /** この回の締め切り（時刻）。聞き直しと書き直しを合わせても、ここまでに終える（関数の実行上限より前に、サーバの文を出せるように）。 */
  readonly until: number
  /** もう書かなくてよいか（サーバの文で答えが決まったら、続きを書かせない）。 */
  readonly isSettled: () => boolean
  /** 聞かれた名前が見つからず、本当の名前の一覧を渡したところか（答える前に、もう一度調べさせる）。 */
  readonly needsNames: () => boolean
  /** 画面へ流す（道具を使ったこと）。 */
  readonly show: (chunk: ChatChunk) => void
}

export type Spoken = {
  readonly text: string
  /** AI の書いた文と、道具とのやりとり（書き直しを頼むとき、続きとして渡す）。 */
  readonly exchange: readonly ModelMessage[]
  readonly failures: readonly unknown[]
  readonly toolFailures: readonly ToolFailure[]
  readonly aborted: boolean
  /** 書き終わりの合図が来ないまま、提供元が通信を閉じた（文が途中で切れている）。 */
  readonly isCut: boolean
}

/** 書き終わった、か、道具を呼んだ、という合図。 */
const FINISHED: ReadonlySet<FinishReason> = new Set(['stop', 'tool-calls'])

/** 画面へ流してよいもの（本文と、失敗の知らせは流さない）。 */
function isShown({ type }: ChatChunk): boolean {
  return type === 'start' || type.endsWith('-step') || type.startsWith('tool-')
}

/** その手順の、道具の使わせ方。名前を調べ直させるのは、2 つ目の手順の 1 度だけ（また見つからなければ、そう答える）。 */
function toolChoiceOf(
  { mode, needsNames }: SpeakInput,
  stepNumber: number,
): 'required' | 'none' | 'auto' {
  if (mode === 'write') return 'none'
  const mustLookUp = (stepNumber === 0 && mode === 'lookUp') || (stepNumber === 1 && needsNames())
  return mustLookUp ? 'required' : 'auto'
}

/** やりとりの途中で起きた失敗（モデルの失敗と、道具の失敗は別に数える）。 */
type Troubles = { readonly failures: unknown[]; readonly toolFailures: ToolFailure[] }

function startStream(input: SpeakInput, troubles: Troubles, abortSignal: AbortSignal) {
  return streamText({
    model: chatModel(),
    system: input.system,
    messages: [...input.messages],
    tools: input.tools,
    prepareStep: ({ stepNumber }) => ({ toolChoice: toolChoiceOf(input, stepNumber) }),
    stopWhen: [stepCountIs(MAX_STEPS), input.isSettled],
    temperature: CHAT_TEMPERATURE,
    // 上限（429）のときに、SDK が「待ってから聞き直す」を始めないように（サーバの文で、すぐ答えられる）。
    maxRetries: 0,
    abortSignal,
    onError: ({ error }) => {
      troubles.failures.push(error)
    },
    onStepFinish: ({ content }) => {
      troubles.toolFailures.push(...toolFailuresOf(content))
    },
  })
}
type AnswerStream = ReturnType<typeof startStream>

/** 道具を使ったことだけを、画面へ流す（本文は、照らしてから `turn.ts` が送る）。 */
async function showSteps(stream: AnswerStream, show: SpeakInput['show']): Promise<void> {
  const parts = stream.toUIMessageStream<ChatUIMessage>({
    sendFinish: false,
    onError: () => TOOL_FAILURE_JA,
  })
  for await (const chunk of parts) {
    if (isShown(chunk)) show(chunk)
  }
}

/** 書いた文と、道具とのやりとり。途中で止まっていれば、どちらも空。切れた文は、答えにしない（「乗り換えや行き」で終わっていた）。 */
async function writtenBy(
  stream: AnswerStream,
  troubles: Troubles,
): Promise<Pick<Spoken, 'text' | 'exchange' | 'isCut'>> {
  try {
    const [text, { messages }, reason] = await Promise.all([
      stream.text,
      stream.response,
      stream.finishReason,
    ])
    const isCut = !FINISHED.has(reason)
    return { text: isCut ? '' : text.trim(), exchange: messages, isCut }
  } catch (error) {
    troubles.failures.push(error)
    return { text: '', exchange: [], isCut: false }
  }
}

async function speakOnce(input: SpeakInput): Promise<Spoken> {
  const troubles: Troubles = { failures: [], toolFailures: [] }
  const left_ms = Math.max(0, input.until - Date.now())
  const abortSignal = AbortSignal.timeout(Math.min(AI_TIMEOUT_MS, left_ms))
  const stream = startStream(input, troubles, abortSignal)
  await showSteps(stream, input.show)
  const written = await writtenBy(stream, troubles)
  return { ...written, ...troubles, aborted: abortSignal.aborted }
}

/** AI に聞く。提供元の一時的な不調で、まだ何も書けていないか、文が途中で切れたら、1 回だけ聞き直す。 */
export async function speak(input: SpeakInput): Promise<Spoken> {
  const startedAt = Date.now()
  const first = await speakOnce(input)
  const [failure] = first.failures
  const isPassing = failure !== undefined && classifyChatFailure(failure).kind === 'unavailable'
  const retryable =
    (first.isCut || isPassing) && !input.isSettled() && Date.now() - startedAt < RETRY_WITHIN_MS
  return retryable ? speakOnce(input) : first
}

/** 直す所の言い方。 */
const FIX_JA: Readonly<Record<Violation['kind'], (detail: string) => string>> = {
  empty: () => '答えが空です',
  number: (detail) => `「${detail}」は、渡した値に無い数です`,
  subject: (detail) => `「${detail}」は、別の地区かまちの数です`,
  year: (detail) => `「${detail}」は、別の年の数です`,
  measure: (detail) =>
    `「${detail}」は、別のもの（まちの人口・75 歳以上・洪水・1 路線だけの場所の人）の数です。何の数かを、渡した値のとおりに言ってください`,
  set: (detail) =>
    `「${detail}」は、まち全体や、地区の全部の人の数ではありません。「バスが 1 路線だけの場所に住む人のうち」「地区の ◯ 人のうち」「時刻表のある所では」のように、どこに住む人の数かを、渡した値のとおりに言ってください`,
  day: (detail) => `「${detail}」は、別の曜日の数です`,
  condition: (detail) =>
    `「${detail}」は、その条件で数えた数ではありません。条件に合う数が渡した値に無ければ、条件なしの数だと言ってください`,
  trend: (detail) => `「${detail}」は、増える・減るの向きが、数と逆です`,
  leader: (detail) =>
    `${detail}と言っていますが、渡した値では違います。渡した値が「いちばん」と言っている地区だけを、そう言ってください`,
  line: (detail) => `「${detail}」は誤りです。その地区に来る路線を、渡した値から言ってください`,
  service: (detail) => `「${detail}」は誤りです。日曜に来るかどうかが、渡した値と逆です`,
  method: (detail) =>
    `「${detail}」は、数え方の説明と違います。「わかっていること（数え方と画面）」の文を、言い換えずに写してください`,
  bare: () =>
    '「分かりません」だけの答えです。何が分からないのかを言い、「わかっていること」か道具の返り値に、聞かれたことに近いことがあれば、それも 1 つ言ってください',
  word: (detail) => `「${detail}」は使わない言葉です（予定や良し悪しは、分からないと言う）`,
  official: () => '「交通空白」地区と要モニタリング地区の、片方しか言っていません',
  name: (detail) => `「${detail}」は、渡した値に無い路線の名前です`,
  group: (detail) =>
    `「${detail}」は、別の分け方（駅の近く・2 路線以上・予約制・見つからない）の数です。何の数かを、同じ文で言ってください`,
  nationwide: (detail) =>
    `「${detail}」は、全国の数です。開いているまちのことを聞かれているので、そのまちの数で答えてください（全国のことなら「全国で」「in Japan」と言う）`,
  glitch: (detail) => `「${detail}」のあたりの日本語がおかしいです`,
  long: () => '並べすぎています。聞かれたことに合う、大事な 3 つまでだけを言ってください',
  panel: (detail) =>
    `「${detail}」と言っていますが、表も図も出ていません。表や図のことは言わないでください`,
  language: (detail) => (detail === 'en' ? 'Answer in English' : '日本語で答えてください'),
}

/** 書き直しの頼み方。 */
export function rewriteRequest(
  violations: readonly Violation[],
  language: AnswerLanguage,
): ModelMessage {
  const fixes = violations.map(({ kind, detail }) => FIX_JA[kind](detail)).join('。')
  const tail =
    language === 'en'
      ? 'Rewrite only the answer, in English, using only the numbers you were given. No apology.'
      : '渡した値にある数だけを、だれの・いつの数かを変えずに使い、聞かれたことへの答えだけを書き直してください。おわびや前置きは書かないでください。'
  return { role: 'user', content: `いまの答えには、直す所があります：${fixes}。${tail}` }
}

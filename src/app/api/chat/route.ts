/**
 * POST /api/chat（Step2・AIネイティブ化の中核）。
 *
 * AI SDK v6 のツールループ（streamText・stepCountIs 上限）で Gemini にツール（＝共通API/domain）を
 * 叩かせ、テキストをストリーミングする。ループ完了後、assemble.ts が **MapResponse(Zod検証済)** を
 * data-map パートで送出する（パネル・地図操作は domain が決定的に生成＝幻覚しない）。
 *
 * ガード：IP レート制限・入力 500 文字上限・履歴合計上限・50s abort・鍵未設定は 503・エラー封筒。
 * ツールが成果を出すたびに data-map を先出しし、本文が空でも必ず一言返す（fail-soft）。
 * `domain`・既存 API・protocol は無改変（純加算）。
 */

import {
  convertToModelMessages,
  createUIMessageStream,
  createUIMessageStreamResponse,
  stepCountIs,
  streamText,
  type UIMessage,
} from 'ai'
import { z } from 'zod'
import { RADII_M, type RadiusM } from '@/shared/constants'
import { formatMapPoint, mapPointFromTuple, roundMapPoint, type MapPoint } from '@/shared/map-point'
import { type SelectionSubject } from '@/shared/selection-subject'
import { TOWN_CODE_PATTERN, townPointLabelJa, type Town } from '@/shared/town'
import { nearbyStationsOf, type NearbyStation } from '@/shared/nearby-stations'
import { viewportFromTuple, type Viewport } from '@/shared/viewport'
import { apiError, clientIp } from '@/lib/http'
import { nearestStations, stationByGrp } from '@/db/queries'
import {
  CHAT_TEMPERATURE,
  CHAT_TIMEOUT_MS,
  chatModel,
  isChatConfigured,
  MAX_INPUT_CHARS,
  MAX_TOOL_STEPS,
} from '@/ai/client'
import {
  classifyChatFailure,
  TOOL_FAILURE_JA,
  type ToolFailure,
  toolFailuresOf,
} from '@/ai/chat-errors'
import { logFailures, logToolFailures } from '@/ai/chat-log'
import { writeMap } from '@/ai/chat-parts'
import { BUS_DATA_FAILURE_JA, CHAT_FAILURE_JA } from '@/shared/chat-errors'
import { createCollector } from '@/ai/types'
import { activeToolNames, type ChatUIMessage, createTools } from '@/ai/tools'
import {
  addressQuestionPrompt,
  buildSystemPrompt,
  mapContextPrompt,
  mapViewPrompt,
  pointContextPrompt,
  townContextPrompt,
  type TownSource,
} from '@/ai/system-prompt'
import { hasDashedAddress } from '@/domain/towns/address'
import { resolveAddressTown, type AddressTown } from '@/domain/towns/resolve'
import { townByCode } from '@/domain/towns/search'
import { caveatStationGrps, showsPointArea, type SelectedPoint } from '@/ai/selected-point'
import { areaDeps } from '@/ai/area/catalog'
import { describeMapView, type MapView } from '@/ai/area/map-view'
import { hidesMapViewOption } from '@/ai/area/ward-question'
import { addressLikeStationNames, asksAboutAddress } from '@/ai/address-question'
import { asksAboutApp } from '@/ai/guide/app-question'
import { asksAboutCondo } from '@/ai/condo-question'
import { askedFutureYears } from '@/ai/asked-year'
import { asksOnlyAboutFuture } from '@/ai/future-question'
import { asksAboutOrigin, asksAboutTravelTime } from '@/ai/origin-question'
import { isTooWideForArea } from '@/domain/map/view-scale'
import { type AreaIndex } from '@/ai/area/place-index'
import { assemble, textOrFallback, type ChatOutcome } from '@/ai/assemble'
import { limitPerMinute, rateLimit, type RateLimitResult } from '@/ai/rate-limit'
import { openTownPrompt } from '@/ai/bus/open-town'
import { hasSelection, isBusQuestion, isPresetQuestion, spotOf } from '@/ai/bus/receive'
import { runBusTurn } from '@/ai/bus/turn'
import { MUNICIPALITY_CODE_PATTERN } from '@/shared/transit-codes'

export const runtime = 'nodejs'
/** Vercel 関数の実行上限（秒）。アプリ側 50s abort（`CHAT_TIMEOUT_MS`）に対する外枠（Hobby 上限 60s）。 */
export const maxDuration = 60

// --- 入力（useChat 互換：UIMessage[]） ----------------------------------
/** 会話が長すぎるときの断り（メッセージの数・文字数のどちらでも）。 */
const TOO_LONG_JA = '会話が長くなりました。新しい会話を始めてください。'
/**
 * 受け取るメッセージの数の上限。バスの質問はボタンで続けて聞けるので、多めに受け取る（モデルに渡すのは直前のやりとりだけ）。
 * ふだんの質問は、先に文字数の上限（`MAX_CONVERSATION_CHARS`）に当たる。
 */
const MAX_MESSAGES = 200

const inboundPartSchema = z.object({ type: z.string(), text: z.string().optional() })
const inboundMessageSchema = z.object({
  role: z.enum(['user', 'assistant', 'system']),
  parts: z.array(inboundPartSchema).optional(),
  content: z.string().optional(),
})
const inboundSchema = z.object({
  messages: z.array(inboundMessageSchema).min(1).max(MAX_MESSAGES, { error: TOO_LONG_JA }),
  // 地図で選択中の駅・半径（P8e）。クライアントが sendMessage の body で同送する。
  selectedGrp: z.string().optional(),
  radiusM: z.number().optional(),
  // 地図の表示範囲 [west, south, east, north]（丸め済み・2026-10-08 L3）。同じ名前の路線を決めるのと、
  // 「このあたり」（ツールの inMapView・2026-10-09 B3）に使う。
  // 形が崩れていても会話は止めない（範囲なしとして続ける・選択駅の文脈と同じ安全側）。
  bbox: z.array(z.number()).optional().catch(undefined),
  // 地図で選んだ地点 [経度, 緯度]（右クリック・長押し・2026-12・261128 §7.2 ②-2）。「ここ」「この場所」をこの地点に解く。
  // 形が崩れていても会話は止めない（地点なしとして続ける）。地点と一緒に地図の半径（radiusM）も届く（エリアの要約の
  // 「選んだ地点」の円の既定の半径・2026-12-09・261208 §7.1）。
  selectedPoint: z.array(z.number()).optional().catch(undefined),
  // 検索欄で選んだ町丁目のコード（地点がその代表点のとき・2026-12-09・261208 §9・PR-5）。形が崩れていれば町丁目なしとして続ける。
  selectedTown: z.string().regex(TOWN_CODE_PATTERN).optional().catch(undefined),
  // バスの画面（`/bus`）を開いているときだけ届く：開いているまちのコード（全国なら null・2027-01-01・PR-4）。形が崩れていれば、
  // ふだんの地図の質問として続ける。
  bus: z
    .object({ municipality: z.string().regex(MUNICIPALITY_CODE_PATTERN).nullable() })
    .optional()
    .catch(undefined),
})

type InboundMessage = z.infer<typeof inboundMessageSchema>

/** メッセージからテキストを取り出す（parts の text を優先・なければ content）。 */
function messageText(message: InboundMessage): string {
  if (message.parts !== undefined) {
    const texts = message.parts
      .filter((part) => part.type === 'text' && part.text !== undefined)
      .map((part) => part.text ?? '')
    if (texts.length > 0) return texts.join('').trim()
  }
  return (message.content ?? '').trim()
}

/** AI を使わずに答えるバスの質問の、1 分あたりの上限（IP ごと。会場の 1 つの回線を大勢で使っても足りる数）。 */
const DIRECT_PER_MINUTE = 120
/** どの質問も合わせた、1 分あたりの上限（IP ごと）。**中身を読む前に**数える（質問の見分けに、時間を使わせない）。 */
const REQUESTS_PER_MINUTE = 150
/** バスの質問で、モデルに渡す直前のやりとりの数（質問をふくむ）と、1 つの長さの上限（答えの文が収まる長さ）。 */
const BUS_HISTORY_MESSAGES = 6
const BUS_HISTORY_CHARS = 1_000

/** 会話履歴の合計文字数の上限（500 字ガードを履歴詰め込みで回避されないため・plan_fable §7）。 */
const MAX_CONVERSATION_CHARS = 4000

/**
 * ターンの終わり方を判定する（本文が空のときの言い換えに使う）。
 * 中断は AbortSignal を直接見る（abort 時に `result.text` は reject せず空で解決しうるため）。
 */
function outcomeOf(aborted: boolean, failureCount: number): ChatOutcome {
  if (aborted) return 'aborted'
  return failureCount > 0 ? 'failed' : 'ok'
}

/**
 * ストリームの失敗を、利用者に見せる 1 文にする。**種類はエラーの中身（HTTP 状態）で決める**——
 * 以前は文言の正規表現で判定しており、提供元の 500 のような一時的な不調を「生成に失敗」に落としていた
 * （2026-09-25 の障害）。文そのものは `shared/chat-errors.ts` が持ち、画面も同じ語彙で読む。
 */
function failureSentence(error: unknown): string {
  return CHAT_FAILURE_JA[classifyChatFailure(error).kind]
}

/** 同送された地図の表示範囲（無い・範囲として使えなければ null＝範囲なしで名前を決める）。 */
function viewportOf(bbox: readonly number[] | undefined): Viewport | null {
  return bbox === undefined ? null : viewportFromTuple(bbox)
}

/** text だけの UIMessage を構築（id は convertToModelMessages で不要）。 */
function textMessage(role: 'user' | 'assistant', text: string): Omit<UIMessage, 'id'> {
  const parts: UIMessage['parts'] = [{ type: 'text', text }]
  return { role, parts }
}

/** 地図の半径の既定（画面のヘッダの既定と同じ 1km・`components/map/useMapUrlState.ts`）。 */
const DEFAULT_MAP_RADIUS_M: RadiusM = 1000

/** 同送された地図の半径（ヘッダの 6 段。無い・段に無ければ 1km＝アプリの既定）。 */
function mapRadiusOf(radiusM: number | undefined): RadiusM {
  return RADII_M.find((valid) => valid === radiusM) ?? DEFAULT_MAP_RADIUS_M
}

/**
 * 地図で選択中の駅（＋半径）を LLM 文脈へ解決する（P8e）。
 * 未選択・不正半径・未存在 grp・DB 失敗のいずれでも空文字を返し、文脈なしで安全に続行する。
 */
async function resolveMapContext(selectedGrp?: string, radiusM?: number): Promise<string> {
  if (selectedGrp === undefined || selectedGrp.length === 0) return ''
  try {
    const station = await stationByGrp(selectedGrp)
    return station === null ? '' : mapContextPrompt(station, mapRadiusOf(radiusM))
  } catch {
    return ''
  }
}

/**
 * 地図で選んだ地点の文脈：地点・地点の近くの駅（近い順）と、エリアの要約の「選んだ地点」を見せてよい問いか
 * （駅を名前で聞く問いでない・`showsPointArea`。住所の問いかは別に見る）。町丁目の代表点なら、その町丁目と、どこから来たか
 * （検索欄で選んだ・問いの住所が決まった・2026-12-09・PR-5）。
 */
type PointContext = {
  readonly point: MapPoint
  readonly stations: readonly NearbyStation[]
  readonly aroundQuestion: boolean
  readonly town: { readonly town: Town; readonly source: TownSource } | null
}

/** 地点の近くの駅（DB が読めなければ空＝駅を挙げずに地点だけ渡す）。 */
function nearbyOf(point: MapPoint): Promise<NearbyStation[]> {
  return nearestStations(point.lon, point.lat)
    .then((found) => nearbyStationsOf(found))
    .catch((): NearbyStation[] => [])
}

/**
 * 検索欄で選んだ町丁目（コードが読めて、地点がその代表点のときだけ）。読めない・食い違えば null（町丁目の名前を付けない＝
 * ほかの場所を「◯◯の代表点」と呼ばない・画面の `labeledTown` と同じ決まり）。
 */
async function searchedTown(code: string | undefined, point: MapPoint): Promise<Town | null> {
  if (code === undefined) return null
  const town = await townByCode(code).catch(() => null)
  if (town === null) return null
  return samePlaceValue(roundMapPoint({ lon: town.lon, lat: town.lat }), point) ? town : null
}

/** 2 つの地点が URL の形（小数 5 桁）で同じか。 */
function samePlaceValue(a: MapPoint, b: MapPoint): boolean {
  return formatMapPoint(a) === formatMapPoint(b)
}

/** 全駅の索引（読めなければ null＝中心の駅を挙げないだけで続ける）。 */
async function areaIndexOrNull(): Promise<AreaIndex | null> {
  try {
    return await areaDeps().index()
  } catch {
    return null
  }
}

/** 全駅の名前（索引を読めなければ空）。 */
async function stationNamesOrEmpty(): Promise<string[]> {
  const index = await areaIndexOrNull()
  return index === null ? [] : [...index.stationsByGrp.values()].map((station) => station.name)
}

/**
 * 地図で選んだ地点（2026-12・261128 §7.2 ②-2）を LLM 文脈へ解決する。駅を選んでいれば駅の文脈だけ（駅と地点は同時に選ばない
 * ——画面は片方しか送らないが、両方来ても「ここ」を決められるように）。地点が無い・経度緯度として使えなければ null（文脈なし）。
 * 近くの駅は地点のカードと同じ API・同じ決め方（`nearbyStationsOf`）。DB が読めなければ駅を挙げずに地点だけ渡す。
 * 駅を名前で聞く問いかは全駅の索引で見る（読めなければ、名前で聞いていないとみなす）。
 */
async function resolvePointContext(
  selectedPoint: readonly number[] | undefined,
  selectedGrp: string | undefined,
  selectedTownCode: string | undefined,
  question: string,
): Promise<PointContext | null> {
  if (selectedGrp !== undefined && selectedGrp.length > 0) return null
  const point = selectedPoint === undefined ? null : mapPointFromTuple(selectedPoint)
  if (point === null) return null
  const [stations, stationNames, town] = await Promise.all([
    nearbyOf(point),
    stationNamesOrEmpty(),
    searchedTown(selectedTownCode, point),
  ])
  return {
    point,
    stations,
    aroundQuestion: showsPointArea(question, stationNames),
    town: town === null ? null : { town, source: 'search' },
  }
}

/** 問いの住所の読み方（町丁目に決まった・何か所かある・住所ではない）。 */
type QuestionAddress = {
  /** 住所の断り方を付ける問いか（丁目・番地の言い方、または「3-1-1」の前が実在する町丁目の名前で、1 つに決まらなかった）。 */
  readonly caveat: boolean
  /** 町丁目に決まった回の文脈（その代表点を、その回の「選んだ地点」にする）。 */
  readonly town: PointContext | null
}

/** 町丁目の代表点を「選んだ地点」にする文脈（問いの住所が決まった回）。 */
async function questionTownOf(town: Town): Promise<PointContext> {
  const point = roundMapPoint({ lon: town.lon, lat: town.lat })
  return {
    point,
    stations: await nearbyOf(point),
    aroundQuestion: true,
    town: { town, source: 'question' },
  }
}

/**
 * 問いの住所（2026-12-09・261208 §9.3・D-7・PR-5）。住所が町丁目に 1 つに決まれば、その代表点を、その回の「選んだ地点」にする
 * （地図の地点より問いの住所。住所の周りを聞く問いなので、エリアの要約の「選んだ地点」はいつも見せる）。
 * - 丁目・番地の言い方のある問い（`addressWords`・②-1 の判定）：決まらなければ、いまの住所の断り方（②-1）
 * - 「3-1-1」の形だけの問い（`hasDashedAddress`）：数の前が実在する町丁目の名前のときだけ住所とみる——1 つに決まれば町丁目、
 *   何か所かあれば住所の断り方、どこにも当たらなければ住所ではない（「第1-2期」）。②-1 の判定は「3-1-1」を見ていなかった
 * DB が読めなければ、決まらなかったのと同じ（丁目の言い方があれば断る・無ければ前のまま）。
 */
async function questionAddressOf(
  question: string,
  addressWords: boolean,
): Promise<QuestionAddress> {
  const dashed = !addressWords && hasDashedAddress(question)
  if (!addressWords && !dashed) return { caveat: false, town: null }
  const resolved = await resolveAddressTown(question).catch((): AddressTown => ({ kind: 'none' }))
  if (resolved.kind === 'town') return { caveat: false, town: await questionTownOf(resolved.town) }
  return { caveat: addressWords || resolved.kind === 'ambiguous', town: null }
}

/**
 * 道具に渡す、地図で選んだ地点と地図の半径（エリアの要約の「選んだ地点」・2026-12-09・261208 §7.1）。地点が無い回・
 * 駅を名前で聞く問いの回（`showsPointArea`）・住所らしい問いの回は渡さない——住所の問いは住所の場所を聞いていて、選んだ地点とは
 * 限らない（住所の断り方だけにする・②-1）。渡さない回は、モデルに見せる型も地点の節も前のまま。
 */
function selectedPointOf(
  pointContext: PointContext | null,
  radiusM: number | undefined,
  addressQuestion: boolean,
): SelectedPoint | null {
  if (pointContext === null || addressQuestion || !pointContext.aroundQuestion) return null
  const townCode = pointContext.town?.town.code ?? null
  return { point: pointContext.point, radiusM: mapRadiusOf(radiusM), townCode }
}

/**
 * 地図で選んでいるもの（アプリの案内の答えのあとの候補が、それについて聞く・2026-12-19・`docs/261219_user_feedback_chat_station_bug.md`
 * §7）。選んでいる駅が読めた回は駅、地図で選んだ地点の回は地点。読めない駅（存在しない grp）は「この駅」を決められないので例のまま。
 * 地点は地図で選んだものだけを見る（問いの住所の町丁目は、選んでいるものではない）。
 */
function selectionSubjectFor(
  stationContext: string,
  mapPoint: PointContext | null,
): SelectionSubject {
  if (stationContext.length > 0) return 'station'
  return mapPoint === null ? 'none' : 'point'
}

/** 地点の節（町丁目の代表点なら町丁目の節）。`aroundShown`＝エリアの要約の「選んだ地点」を見せる回か。 */
function pointPromptOf(context: PointContext, aroundShown: boolean): string {
  const { point, stations, town } = context
  return town === null
    ? pointContextPrompt(point, stations, aroundShown)
    : townContextPrompt(town.town, point, stations, town.source, aroundShown)
}

/**
 * 住所らしい言い方（丁目・番地）のある問いか（2026-12・261128 §7.2 ②-1）。言い方が当たったときだけ全駅の索引を読み、
 * 駅名の「丁目」（本郷三丁目）を外して見直す。索引が読めなければ、外さずに足す側に倒す（住所を黙って読み替えるよりよい）。
 */
async function isAddressQuestion(question: string): Promise<boolean> {
  if (!asksAboutAddress(question)) return false
  return asksAboutAddress(question, addressLikeStationNames(await stationNamesOrEmpty()))
}

/**
 * 地図の表示範囲 → LLM に伝える様子（2026-10-09 B3）：広さと中心に近い駅だけ（範囲の数は見せない——
 * 「このあたり」で絞るのはツールの inMapView で、範囲はサーバが持っている）。
 * 日本全体に近い広さなら索引を読まない（中心の駅は挙げない）。範囲が無ければ null（地図の節を足さない）。
 */
async function resolveMapView(viewport: Viewport | null): Promise<MapView | null> {
  if (viewport === null) return null
  const index = isTooWideForArea(viewport) ? null : await areaIndexOrNull()
  return describeMapView(viewport, index)
}

/** 確かめた入力（会話・この質問・バスの質問か）。 */
type ReceivedChat = {
  readonly data: z.infer<typeof inboundSchema>
  readonly conversation: readonly { readonly role: 'user' | 'assistant'; readonly text: string }[]
  readonly question: string
  readonly isBus: boolean
  /** バスの質問のうち、AI を使わずに答えるもの（ボタンと候補）。 */
  readonly isDirect: boolean
}

/** 会話が長すぎないか。バスの質問は、直前のやりとりだけを、短く切ってモデルに渡すので、全体の長さを見ない（`busResponse`）。 */
function isTooLong(conversation: ReceivedChat['conversation'], isBus: boolean): boolean {
  const totalChars = conversation.reduce((sum, message) => sum + message.text.length, 0)
  return !isBus && totalChars > MAX_CONVERSATION_CHARS
}

/** 入力を確かめる。形が崩れている・発話が無い・長すぎるときは、400 の応答。 */
async function receivedChat(request: Request): Promise<ReceivedChat | Response> {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return apiError('BAD_REQUEST', 'JSON の解析に失敗しました。', 400)
  }
  const parsed = inboundSchema.safeParse(body)
  if (!parsed.success) {
    return apiError('BAD_REQUEST', parsed.error.issues[0]?.message ?? '入力が不正です。', 400)
  }

  const conversation = parsed.data.messages
    .filter((message) => message.role !== 'system')
    .map((message) => ({ role: message.role, text: messageText(message) }))
    .filter(
      (message): message is { role: 'user' | 'assistant'; text: string } => message.text.length > 0,
    )

  const lastUser = [...conversation].reverse().find((message) => message.role === 'user')
  if (lastUser === undefined) {
    return apiError('BAD_REQUEST', 'ユーザーの発話がありません。', 400)
  }
  if (lastUser.text.length > MAX_INPUT_CHARS) {
    return apiError('BAD_REQUEST', `入力は ${MAX_INPUT_CHARS} 文字以内にしてください。`, 400)
  }
  const isBus = await isBusQuestion(conversation, parsed.data)
  if (isTooLong(conversation, isBus)) {
    return apiError('BAD_REQUEST', TOO_LONG_JA, 400)
  }
  const isDirect = isBus && (await isPresetQuestion(lastUser.text, parsed.data))
  return { data: parsed.data, conversation, question: lastUser.text, isBus, isDirect }
}

/**
 * レート制限（IP・固定窓）。鍵に `chat:` を付けるのは、`checkRateLimit` の store が**全ルート共通の 1 つの Map** だから——生の IP の
 * ままだと、次に誰かが同じ鍵で数えた瞬間にバケツを共有してしまう（他の 7 ルートは既に `hazard-point:` のように名前を付けている）。
 * AI を使わずに答えるバスの質問（ボタンと候補）は、別に数える——会場のように 1 つの IP を大勢で使っても、AI の質問と取り合わない。
 */
function limitFor(received: ReceivedChat | Response, ip: string, now: number): RateLimitResult {
  return !(received instanceof Response) && received.isDirect
    ? limitPerMinute(`chat-direct:${ip}`, DIRECT_PER_MINUTE, now)
    : rateLimit(`chat:${ip}`, now)
}

/** バスの質問の回の応答（2027-01-01・PR-4・`ai/bus/turn.ts`）。 */
async function busResponse(
  { data, conversation, question }: ReceivedChat,
  startedAt: number,
): Promise<Response> {
  const recent = conversation
    .slice(-BUS_HISTORY_MESSAGES)
    .map(({ role, text }) => textMessage(role, text.slice(0, BUS_HISTORY_CHARS)))
  const turn = {
    question,
    messages: await convertToModelMessages(recent),
    utterances: conversation.map((message) => message.text),
    openCode: data.bus?.municipality ?? null,
    onBusScreen: data.bus !== undefined,
    spot: await spotOf(data),
  }
  const stream = createUIMessageStream<ChatUIMessage>({
    execute: ({ writer }) => runBusTurn(writer, turn, startedAt),
    onError: (error) => {
      logFailures([error], false, startedAt, turn.utterances)
      return BUS_DATA_FAILURE_JA
    },
  })
  return createUIMessageStreamResponse({ stream })
}

/** 回数の上限を超えたときの応答。 */
function tooManyRequests(retryAfterMs: number): Response {
  const retryAfter = Math.ceil(retryAfterMs / 1000)
  return apiError(
    'RATE_LIMITED',
    `リクエストが多すぎます。${retryAfter}秒後に再試行してください。`,
    429,
  )
}

export async function POST(request: Request): Promise<Response> {
  const startedAt = Date.now()
  const ip = clientIp(request)
  // 1) 回数の上限（中身を読む前に、全部の質問で 1 度）→ 入力の検証 → AI の質問かどうかで分けた上限（検証より、上限のほうを先に言う）
  const all = limitPerMinute(`chat-all:${ip}`, REQUESTS_PER_MINUTE, startedAt)
  if (!all.ok) return tooManyRequests(all.retryAfterMs)
  const received = await receivedChat(request)
  const limit = limitFor(received, ip, startedAt)
  if (!limit.ok) return tooManyRequests(limit.retryAfterMs)
  if (received instanceof Response) return received

  // 2) バスの質問は、専用の道具とプロンプトで答える（AI の鍵が無くても、サーバの文と表で答えられる）。
  //    ほかの質問は、ここから下が今までどおり（モデルへの入力は 1 文字も変わらない）。
  if (received.isBus) return busResponse(received, startedAt)

  // 3) 鍵の確認（未設定は 503）
  if (!isChatConfigured()) {
    return apiError('NOT_CONFIGURED', 'チャットは未設定です（GEMINI_API_KEY）。', 503)
  }
  const { data, conversation, question } = received

  // 地図の表示範囲は、ツールの文脈（同じ名前の路線を決める・「このあたり」の inMapView）と、
  // LLM の文脈（広さと中心に近い駅だけ・B3）へ。
  const viewport = viewportOf(data.bbox)
  // 地図で選択中の駅（P8e）・選んだ地点（②-2）と地図の表示範囲（B3）を LLM の文脈に。解決できなければ文脈なしで続行（安全側）。
  // 住所らしい言い方（丁目・番地）のある問いかも、同時に見る（駅名の「丁目」を外すのに全駅の索引を読むことがある）。
  // バスの画面でまちを開いていれば、「このまち」がどこかを添える（`ai/bus/open-town.ts`。ほかの画面では空のまま）。
  const openTown = hasSelection(data) ? null : (data.bus?.municipality ?? null)
  const [mapContext, mapPointContext, mapView, addressQuestion, townText] = await Promise.all([
    resolveMapContext(data.selectedGrp, data.radiusM),
    resolvePointContext(data.selectedPoint, data.selectedGrp, data.selectedTown, question),
    resolveMapView(viewport),
    isAddressQuestion(question),
    openTownPrompt(openTown),
  ])
  const mapViewText = mapView === null ? '' : mapViewPrompt(mapView)
  // 住所らしい問いの住所が町丁目に決まれば、その代表点を、その回の「選んだ地点」にする（地図の地点より問いの住所・2026-12-09・
  // 261208 §9.3）。決まらなければ、いまの住所の断り方（プロンプトの節と、値を返す道具の結果・②-1）。ほかの問いは変えない。
  const questionAddress = await questionAddressOf(question, addressQuestion)
  const pointContext = questionAddress.town ?? mapPointContext
  const addressCaveat = questionAddress.caveat
  const addressText = addressCaveat ? addressQuestionPrompt() : ''
  // 地点を選んでいる回のうち、駅を名前で聞く問いと住所の断りの回でない回だけ、エリアの要約に「選んだ地点」を見せ、
  // その使い方の 1 行を地点の節に足す（2026-12-09・261208 §7.1）。見せるかは 1 つの判定（selectedPoint）で決める。
  const selectedPoint = selectedPointOf(pointContext, data.radiusM, addressCaveat)
  // 地図で地点を選んでいる回だけ、地点の節を足し、駅の値を返す道具が地点の近くの駅を引いた結果に断り方を添える（②-2）。
  // 住所の断りの回は住所の断り方だけにする（2 つの括弧を並べない）。ほかの問いは変えない。
  const pointText = pointContext === null ? '' : pointPromptOf(pointContext, selectedPoint !== null)
  const pointCaveatGrps =
    pointContext === null || addressCaveat
      ? new Set<string>()
      : caveatStationGrps(pointContext.stations, question, pointContext.town?.source === 'question')
  // 断り方の地点の呼び名（町丁目の代表点なら「◯◯の代表点」・地図の地点は「選んだ地点」のまま）。
  const pointTown = pointContext?.town ?? null
  // 中古マンションのカタログの行は、それを聞く回だけ見せる（毎回見せると「東京駅の人口推移」が駅の詳細を使わなくなった・
  // 2026-12-10・`condo-question.ts`）。よく行く場所・予算の問い（`origin-question.ts`・2026-12-12・不動産 PR-5）も、中古マンションの
  // 値を指すので同じ行を見せ、その 2 つの回だけランキングの値の範囲と近い順（引数と使い方の行）を見せる。所要時間の問いの回だけ、
  // 所要時間のデータが無いことの行を見せる。ほかの問いのシステムプロンプトと道具の型は、どれも足す前と同じ。
  const rankRangeQuestion = asksAboutCondo(question) || asksAboutOrigin(question)
  const promptOptions = {
    condoQuestion: rankRangeQuestion,
    rankRangeQuestion,
    travelTimeQuestion: asksAboutTravelTime(question),
  }
  // 「この区」の問いの回は、地図の範囲で絞る選択肢を道具から外す（2026-11-12・261110 §3.4.1）。
  const toolOptions = {
    hideMapView: hidesMapViewOption(question, mapView),
    addressQuestion: addressCaveat,
    pointCaveatGrps,
    pointPlaceJa: pointTown === null ? undefined : townPointLabelJa(pointTown.town),
    selectedPoint,
    showRankRange: rankRangeQuestion,
    // アプリの案内の答えのあとの候補だけが使う（道具の説明・型・結果は変えない・261219 §7）。
    selectionSubject: selectionSubjectFor(mapContext, mapPointContext),
    // これからの人口だけを聞く回は、2025 年の人口の断りの添え方を渡さない（将来の答えに断りだけが付いた・261222 §19.3）。
    futureOnly: asksOnlyAboutFuture(question),
    // 質問に書かれた、これからの年（モデルは年を渡し忘れることが多い・260728 §10.9）。続きの質問のために、前の質問も見る。
    askedYears: askedFutureYears(
      conversation.filter(({ role }) => role === 'user').map(({ text }) => text),
      new Date(startedAt).getFullYear(),
    ),
  }
  // 案内の道具は、アプリそのものについての問いの回だけモデルに見せる（2026-12・261128 §6.4）。ほかの問いに
  // 見える道具は main と同じ（見せるだけで、関係の無い問いの道具の選び方が変わった）。
  const appQuestion = asksAboutApp(question)
  // 失敗を記録するとき、提供元の説明に紛れた発話を伏せるために使う（ログには決して出さない）。
  const utterances = conversation.map((message) => message.text)

  // 4) ツールループ＋ストリーミング
  const uiMessages = conversation.map((message) => textMessage(message.role, message.text))

  const stream = createUIMessageStream<ChatUIMessage>({
    execute: async ({ writer }) => {
      // ツールが成果を出すたびに、その時点のパネル/地図操作を先に送る（fail-soft）。
      // 同じ id で上書きするため、最後に送る完全版が常に権威になる。
      const collector = createCollector((effects) => writeMap(writer, effects, ''))
      const tools = createTools(collector, new URL(request.url).origin, viewport, toolOptions)
      const modelMessages = await convertToModelMessages(uiMessages)
      const abortSignal = AbortSignal.timeout(CHAT_TIMEOUT_MS)
      // モデルの失敗（ターンの失敗）と、ツールの失敗（モデルに差し戻されて手順が続く）は別に数える。
      const failures: unknown[] = []
      const toolFailures: ToolFailure[] = []
      // ツールループ（stopWhen で最大 MAX_TOOL_STEPS 回）。以前は ToolLoopAgent 経由だったが、
      // あれは streamText の薄い包みで `onError` を型の上で渡せない。SDK の既定の `onError` は
      // 失敗のたびに生のエラー（提供元の説明・応答本文）を console.error に出すので、発話が紛れうる。
      // 記録は logFailures の 1 行（発話を伏せる）に一本化するため、ここで受け取って握る。
      // この `onError` が呼ばれるのはストリームの失敗（error パート）だけで、ツールの失敗では呼ばれない。
      const result = streamText({
        model: chatModel(),
        system:
          buildSystemPrompt(promptOptions) +
          mapContext +
          pointText +
          townText +
          mapViewText +
          addressText,
        tools,
        activeTools: activeToolNames(tools, appQuestion),
        stopWhen: stepCountIs(MAX_TOOL_STEPS),
        temperature: CHAT_TEMPERATURE,
        // 対話は fail-fast 寄りに。既定 2 だと無料枠 429 の retry-after を待って長く固まる。
        maxRetries: 1,
        messages: modelMessages,
        abortSignal,
        onError: ({ error }) => {
          failures.push(error)
        },
        // ツールの失敗は、手順の記録から呼び出し 1 回につき 1 件取る（chat-errors.ts の toolFailuresOf）。
        onStepFinish: ({ content }) => {
          toolFailures.push(...toolFailuresOf(content))
        },
      })
      // テキスト/ツールパートを即時ストリーム。ここは画面に送る 1 文を選ぶだけで、記録はしない。
      // SDK はこれを、ストリームの失敗に加えて**ツールの失敗**（形の合わない引数・無いツール）でも呼ぶ——
      // 以前はそれも「モデルの失敗」に積み、ターンを failed と数えていた。見分けは、上の streamText の
      // onError が先に受け取ったかどうか（同じ error パートは、こちらに届く前にそちらを通る）。
      // 渡さないと SDK 既定の英語 "An error occurred." がクライアントに届く。
      writer.merge(
        result.toUIMessageStream<ChatUIMessage>({
          onError: (error) => (failures.includes(error) ? failureSentence(error) : TOOL_FAILURE_JA),
        }),
      )
      // ループ完了後、domain が決定的に組み立てた MapResponse を data-map で送出。
      // 生成が途中でエラー/中断しても、それまでの副産物からパネル/地図を組み立てて返す
      // （reject を握って二重エラー＋data-map 欠落を防ぐ）。
      const text = await Promise.resolve(result.text).catch((error: unknown) => {
        failures.push(error)
        return ''
      })
      const effects = collector.drain()
      // 本文が空でも必ず一言返す（中断・エラー・ステップ上限のいずれでも無言にしない）。
      const panelCount = assemble(effects, '').panels.length
      const outcome = outcomeOf(abortSignal.aborted, failures.length)
      writeMap(writer, effects, textOrFallback(text, panelCount, outcome))
      // 失敗の中身を 1 件ずつ（種類・HTTP 状態・回数）、ツールの失敗も 1 件ずつ。続けて 1 行サマリ。
      // どれも発話は出さない。
      logFailures(failures, abortSignal.aborted, startedAt, utterances)
      logToolFailures(toolFailures, utterances)
      console.info(
        `[api/chat] ${outcome} ${Date.now() - startedAt}ms effects=${effects.length} panels=${panelCount} text=${text.length > 0}`,
      )
    },
    onError: (error) => {
      logFailures([error], false, startedAt, utterances)
      return failureSentence(error)
    },
  })

  return createUIMessageStreamResponse({ stream })
}

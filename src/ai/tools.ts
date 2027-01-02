/**
 * AI ツール表面（Step2・サーバ専用）＝ 共通API（domain）の薄いアダプタ。
 *
 * 定義の本体（名前・説明・スキーマ・実行）は `tool-specs.ts` の **ToolSpec** にある
 * （`docs/260828_research_claude_auth.md` §4.2 PR-1・MCP と共有する単一の真実）。
 * ここは Spec を AI SDK の `tool()` に包むだけ：`run` が返した副産物（Effect）を
 * EffectCollector へ記録し、LLM へは要約（`forLlm`）だけを返す（幻覚を防ぐ）。
 * assemble.ts が Effect を決定的にパネル/地図操作へ変換するのは従来どおり。
 *
 * `tool()` はツールごとに**具象スキーマのまま**呼ぶ。ジェネリック越しに
 * 渡すと zod スキーマの入力型推論が壊れる（`InferUITools` がツール名ごとの型を失う）。
 *
 * ⚠ `buildDataset` と `getHazardSummary` は**ここに出さない**（§5.6）：どちらも Layer 2
 * （多駅一括・ローカル分析前提）で、アプリ内チャットにはコード実行環境が無い。
 * 当面アプリ内は Layer 1 に限定し、MCP（Claude Code / Cowork）側だけに登録する（`mcp-tools.ts`）。
 */

import { tool, type InferUITools, type UIMessage } from 'ai'
import { type AnswerOrigin } from '@/shared/answer-origin'
import { type PanelPromotions } from '@/shared/promotion'
import { type MapResponse } from '@/shared/protocol'
import { type SelectionSubject } from '@/shared/selection-subject'
import { type AnswerSuggestions } from '@/shared/suggestions'
import { type Viewport } from '@/shared/viewport'
import { withAddressNote } from './address-question'
import { targetsCaveatStation, withPointNote, type SelectedPoint } from './selected-point'
import { type EffectCollector } from './types'
import { TOOL_SPECS, type ToolRunContext, type ToolRunResult } from './tool-specs'
import {
  CHAT_INPUT_SCHEMA as CHAT_AREA_SUMMARY_INPUT_SCHEMA,
  CHAT_POINT_INPUT_SCHEMA as CHAT_POINT_AREA_SUMMARY_INPUT_SCHEMA,
  CHAT_WARD_INPUT_SCHEMA as CHAT_WARD_AREA_SUMMARY_INPUT_SCHEMA,
  CHAT_WARD_POINT_INPUT_SCHEMA as CHAT_WARD_POINT_AREA_SUMMARY_INPUT_SCHEMA,
} from './area-summary/tool'
import { APP_GUIDE_TOOL, appGuideToolFor } from './guide/tool'

/** `executeFromSpec` が要る最小の形（スキーマには触れない＝推論を壊さない）。 */
type RunnableSpec<In, Out> = {
  readonly errorFallbackJa: string | null
  readonly run: (input: In, ctx: ToolRunContext) => Promise<ToolRunResult<Out>>
}

/**
 * Spec の実行部 → AI SDK の execute。
 *
 * - 成功：副産物を**順序どおり**収集器へ押し込み、`forLlm` を返す
 * - 例外：`errorFallbackJa` を言い訳に `{ error }` を返す（LLM が謝って言い直せる形）。
 *   `null` の Spec（純粋な照会）は捕捉しない——分離前の挙動をそのまま保つ
 */
export function executeFromSpec<In, Out>(
  spec: RunnableSpec<In, Out>,
  collector: EffectCollector,
  ctx: ToolRunContext,
): (input: In) => Promise<Out | { error: string }> {
  return async (input) => {
    const runOnce = async (): Promise<Out> => {
      const { effects, forLlm } = await spec.run(input, ctx)
      for (const effect of effects) collector.push(effect)
      return forLlm
    }
    if (spec.errorFallbackJa === null) return runOnce()
    try {
      return await runOnce()
    } catch (error) {
      return { error: error instanceof Error ? error.message : spec.errorFallbackJa }
    }
  }
}

/** その回の道具の見せ方（`/api/chat` が質問と地図から決める）。 */
export type ChatToolOptions = {
  /**
   * モデルに見せる型から地図の範囲（`inMapView`）を外す——質問が「この区」を指し、地図が区を決められる回
   * （`ai/area/ward-question.ts`・`docs/261110_fix_PLAN.md` §3.4.1）。外すのは見せる型だけで、解く型（Spec）は変えない。
   */
  readonly hideMapView?: boolean
  /**
   * 値を返す道具の結果に、住所の断り方（`addressNote`）を添える——質問に住所らしい言い方（丁目・番地）がある回
   * （`ai/address-question.ts`・`docs/261128_fix_PLAN_app_description.md` §7.2 ②-1）。添えるのは結果だけで、道具の説明と型は変えない。
   */
  readonly addressQuestion?: boolean
  /**
   * 地図で地点を選んでいる回、駅の値を返す道具（駅の詳細・駅周辺のプロフィール）がこの駅（grp）を引いた結果に、地点の断り方
   * （`pointNote`）を添える——地点の近くの駅のうち、質問が名前を言っていない駅（`ai/selected-point.ts`・§7.2 ②-2）。
   * 空・無しなら添えない。添えるのは結果だけで、道具の説明と型は変えない。
   */
  readonly pointCaveatGrps?: ReadonlySet<string>
  /**
   * 断り方の地点の呼び名（町丁目の代表点なら「日吉本町三丁目の代表点」・2026-12-09・PR-5）。無ければ「選んだ地点」（前のまま）。
   */
  readonly pointPlaceJa?: string
  /**
   * 地図で選んだ地点と地図の半径（地点を選んでいる回だけ・2026-12-09・`docs/261208_PLAN_point_area.md` §7.1）。あれば、エリアの
   * 要約に「選んだ地点」（`here`）を見せ、その円をこの地点から描く。無い回は、モデルに見せる型を前のまま変えない。
   */
  readonly selectedPoint?: SelectedPoint | null
  /**
   * ランキングの値の範囲と近い順（`maxValue`・`minValue`・`sortBy`）をモデルに見せる——よく行く場所・予算・中古マンションを聞く回
   * （`ai/origin-question.ts`・`condo-question.ts`・2026-12-12・不動産 PR-5・計画 §7.1）。見せない回の型は、引数を足す前（main）と
   * 同じ。外すのは見せる型だけで、解く型（Spec）は変えない。
   */
  readonly showRankRange?: boolean
  /**
   * 地図で選んでいるもの（選んでいる駅が読めた回は駅・地図で選んだ地点の回は地点・2026-12-19・
   * `docs/261219_user_feedback_chat_station_bug.md` §7）。アプリの案内の答えのあとの候補が、それについて聞く。無ければ例のまま。
   * 変えるのは候補（副産物）だけで、道具の説明・型・モデルに返す結果は変えない。
   */
  readonly selectionSubject?: SelectionSubject
  /**
   * 駅の詳細とエリアの要約の結果に、2025 年の人口の断りの添え方を載せない——質問がこれからの人口だけを聞いている回
   * （`ai/future-question.ts`・2026-12-24・`docs/261222_PLAN_population_2025_update.md` §19.3）。変えるのは結果だけで、道具の説明と型は変えない。
   */
  readonly futureOnly?: boolean
  /**
   * 質問に書かれた、これからの年（`ai/asked-year.ts`・2026-12-26・`docs/260728_chat_scatter_plot_timeout_mitigation.md` §10.9）。モデルが
   * 年を渡さなかった将来推計は、この年で決める。無ければ 2050 年。道具の説明と型は変えない。
   */
  readonly askedYears?: readonly number[]
}

/** ランキングの範囲と近い順の引数（見せない回は型から外す）。 */
export const RANK_RANGE_FIELDS = { maxValue: true, minValue: true, sortBy: true } as const

const RANK_SPEC_INPUT = TOOL_SPECS.rankStations.inputSchema
/** ランキングにモデルが見る入力の型（4 通り・作るのは 1 回）。外しても、残る引数の並びは Spec のまま。 */
const RANK_CHAT_INPUT = {
  /** ふだんの回：範囲と近い順を見せない（引数を足す前の main と同じ型）。 */
  plain: RANK_SPEC_INPUT.omit(RANK_RANGE_FIELDS),
  /** 「この区」の回：地図の範囲も外す。 */
  ward: RANK_SPEC_INPUT.omit({ ...RANK_RANGE_FIELDS, inMapView: true }),
  /** よく行く場所・予算・中古マンションの回：Spec のまま。 */
  range: RANK_SPEC_INPUT,
  /** その回で「この区」とも言ったとき。 */
  rangeWard: RANK_SPEC_INPUT.omit({ inMapView: true }),
}

/**
 * ランキングにモデルが見る入力の型：「この区」の回は地図の範囲を外し、範囲と近い順は見せる回だけ（`ChatToolOptions.showRankRange`）。
 */
export function rankStationsInputSchema(hideMapView: boolean, showRankRange: boolean) {
  if (showRankRange) return hideMapView ? RANK_CHAT_INPUT.rangeWard : RANK_CHAT_INPUT.range
  return hideMapView ? RANK_CHAT_INPUT.ward : RANK_CHAT_INPUT.plain
}

/** 道具の実行（入力 → 結果。失敗は `{ error }`）。 */
type Execute<In, Out> = (input: In) => Promise<Out | { error: string }>

/**
 * Spec の実行部 → execute。住所らしい問いの回は、結果に断り方を添える（それ以外の回は `executeFromSpec` そのもの）。
 */
function executeForChat<In, Out>(
  spec: RunnableSpec<In, Out>,
  collector: EffectCollector,
  ctx: ToolRunContext,
  addressQuestion: boolean,
): Execute<In, Out> {
  const execute = executeFromSpec(spec, collector, ctx)
  if (!addressQuestion) return execute
  return async (input) => withAddressNote(await execute(input))
}

/**
 * 駅の値を返す道具の execute に、地点の断り方を足す。地点を選んでいる回に、地点の近くの駅（`grps`）を引いたときだけ
 * （`ai/selected-point.ts`）。ほかの回・ほかの駅は、元の execute そのもの。
 */
function withPointCaveat<In, Out>(
  execute: Execute<In, Out>,
  grps: ReadonlySet<string>,
  placeJa: string | undefined,
): Execute<In, Out> {
  if (grps.size === 0) return execute
  return async (input) => {
    const result = await execute(input)
    return targetsCaveatStation(input, grps) ? withPointNote(result, placeJa) : result
  }
}

/**
 * エリアの要約にモデルが見る入力の型：起点の駅（near）はいつも見せない（2 駅の比較がエリアの比較に流れた・
 * `area-summary/tool.ts`）。「この区」の回は地図の範囲を外し、地点を選んでいる回は「選んだ地点」（here）を足す。
 */
function areaSummaryInputSchema(hideMapView: boolean, pointSelected: boolean) {
  if (pointSelected) {
    return hideMapView
      ? CHAT_WARD_POINT_AREA_SUMMARY_INPUT_SCHEMA
      : CHAT_POINT_AREA_SUMMARY_INPUT_SCHEMA
  }
  return hideMapView ? CHAT_WARD_AREA_SUMMARY_INPUT_SCHEMA : CHAT_AREA_SUMMARY_INPUT_SCHEMA
}

/**
 * リクエストごとにツール群を生成する（collector をクロージャで束ねる）。
 * ツール記述はカタログ由来のダイジェスト（system-prompt.ts）と合わせて LLM を誘導する。
 * `viewport`＝送信時の地図の表示範囲（同じ名前の路線を決める・2026-10-08 L3、「このあたり」の inMapView・2026-10-09 B3）。
 */
export function createTools(
  collector: EffectCollector,
  origin: string,
  viewport: Viewport | null = null,
  options: ChatToolOptions = {},
) {
  const s = TOOL_SPECS
  const selectedPoint = options.selectedPoint ?? null
  const futureOnly = options.futureOnly === true
  const askedYears = options.askedYears ?? []
  const ctx: ToolRunContext = { origin, viewport, selectedPoint, futureOnly, askedYears }
  // 「この区」の回は、地図の範囲で絞る選択肢そのものを見せない（言葉で止めきれない取り違えは型から外す）。
  const hideMapView = options.hideMapView === true
  // 住所らしい問いの回は、値を返す道具の結果に断り方を添える（カタログと案内は値を返さないので添えない）。
  const addressQuestion = options.addressQuestion === true
  const run = <In, Out>(spec: RunnableSpec<In, Out>) =>
    executeForChat(spec, collector, ctx, addressQuestion)
  // 地図で地点を選んでいる回は、駅の値を返す道具が地点の近くの駅を引いた結果に、地点の断り方を添える。
  const pointCaveatGrps = options.pointCaveatGrps ?? new Set<string>()
  const runStationValues = <In, Out>(spec: RunnableSpec<In, Out>) =>
    withPointCaveat(run(spec), pointCaveatGrps, options.pointPlaceJa)
  return {
    searchStations: tool({
      description: s.searchStations.description,
      inputSchema: s.searchStations.inputSchema,
      execute: run(s.searchStations),
    }),
    listStations: tool({
      description: s.listStations.description,
      inputSchema: hideMapView
        ? s.listStations.inputSchema.omit({ inMapView: true })
        : s.listStations.inputSchema,
      execute: run(s.listStations),
    }),
    getStationDetail: tool({
      description: s.getStationDetail.description,
      inputSchema: s.getStationDetail.inputSchema,
      execute: runStationValues(s.getStationDetail),
    }),
    getStationProfile: tool({
      description: s.getStationProfile.description,
      inputSchema: s.getStationProfile.inputSchema,
      execute: runStationValues(s.getStationProfile),
    }),
    getAreaSummary: tool({
      description: s.getAreaSummary.description,
      // 起点の駅（near）を見せない形。地点を選んでいる回だけ「選んだ地点」（here）を足す。解くのは Spec の入力
      inputSchema: areaSummaryInputSchema(hideMapView, selectedPoint !== null),
      execute: run(s.getAreaSummary),
    }),
    rankStations: tool({
      description: s.rankStations.description,
      // 範囲と近い順は、よく行く場所・予算・中古マンションの回だけ見せる（ほかの回の型は main と同じ）。解くのは Spec の入力
      inputSchema: rankStationsInputSchema(hideMapView, options.showRankRange === true),
      execute: run(s.rankStations),
    }),
    compareGrowth: tool({
      description: s.compareGrowth.description,
      inputSchema: hideMapView
        ? s.compareGrowth.inputSchema.omit({ inMapView: true })
        : s.compareGrowth.inputSchema,
      execute: run(s.compareGrowth),
    }),
    getHazardAtPoint: tool({
      description: s.getHazardAtPoint.description,
      inputSchema: s.getHazardAtPoint.inputSchema,
      execute: run(s.getHazardAtPoint),
    }),
    getHazardAlerts: tool({
      description: s.getHazardAlerts.description,
      inputSchema: s.getHazardAlerts.inputSchema,
      execute: run(s.getHazardAlerts),
    }),
    findEvacuationSites: tool({
      description: s.findEvacuationSites.description,
      inputSchema: s.findEvacuationSites.inputSchema,
      execute: run(s.findEvacuationSites),
    }),
    findEscapeDirection: tool({
      description: s.findEscapeDirection.description,
      inputSchema: s.findEscapeDirection.inputSchema,
      execute: run(s.findEscapeDirection),
    }),
    getMetricsCatalog: tool({
      description: s.getMetricsCatalog.description,
      inputSchema: s.getMetricsCatalog.inputSchema,
      execute: executeFromSpec(s.getMetricsCatalog, collector, ctx),
    }),
    // アプリの案内（アプリのチャットだけ・MCP には instructions で同じ中身を渡す・`guide/tool.ts`）。
    // モデルに見せるのは、アプリそのものについての問いの回だけ（下の activeToolNames）。答えのあとの候補は、選んでいるものについて聞く。
    getAppGuide: tool({
      description: APP_GUIDE_TOOL.description,
      inputSchema: APP_GUIDE_TOOL.inputSchema,
      execute: executeFromSpec(appGuideToolFor(options.selectionSubject ?? 'none'), collector, ctx),
    }),
  }
}

/**
 * チャットのカスタムデータパート。data-map＝MapResponse、data-promotions＝その ⤢ の条件
 * （パネルと同じ並び・`shared/promotion.ts`）、data-suggestions＝答えのあとの候補（`shared/suggestions.ts`）、
 * data-origin＝だれが書いた文か（バスの答えだけ・`shared/answer-origin.ts`）。
 */
export type ChatDataParts = {
  map: MapResponse
  promotions: PanelPromotions
  suggestions: AnswerSuggestions
  origin: AnswerOrigin
}

/** ツール群の型（UI メッセージのツールパート推論に使う）。 */
export type ChatTools = ReturnType<typeof createTools>

/** チャットに出す道具の名前。 */
export type ChatToolName = keyof ChatTools

/** チャットの UI メッセージ型（P8b の useChat と共有）。 */
export type ChatUIMessage = UIMessage<unknown, ChatDataParts, InferUITools<ChatTools>>

/**
 * その回にモデルへ見せる道具の名前（`streamText` の `activeTools`）。案内の道具（getAppGuide）は、アプリそのものに
 * ついての問いの回だけ見せる（`ai/guide/app-question.ts`）——見せるだけで、関係の無い問い（「東京駅と新宿駅の人口を
 * 比べて」）の道具の選び方が変わった（2026-12-06）。ほかの回に見せる道具と並びは、案内の道具が無かったとき（main）と同じ。
 * 外すのは見せる道具だけで、道具の組（型・UI メッセージの推論）は変えない。
 */
export function activeToolNames(tools: ChatTools, appQuestion: boolean): ChatToolName[] {
  const names = Object.keys(tools).filter((name): name is ChatToolName => name in tools)
  return appQuestion ? names : names.filter((name) => name !== APP_GUIDE_TOOL.name)
}

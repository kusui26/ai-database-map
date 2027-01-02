/**
 * MCP アダプタ（`docs/260828_research_claude_auth.md` §4.2 PR-2・サーバ専用）。
 *
 * `tool-specs.ts` の **ToolSpec（単一の真実）** を MCP の `registerTool` に写す。
 * Gemini 側（`tools.ts`）と同じ `run` を呼ぶので、**同じ質問に別の答えを出さない**。
 *
 * ここが持つのは「MCP にだけ要る意味づけ」：
 * - **名前の写像**（camelCase → snake_case・ASCII・64 文字以内。Claude のツール名制約）
 * - `title`＋`readOnlyHint`（全ツール読み取り専用。Claude が確認なしで実行する条件・審査基準）
 * - 説明の**日英併記**（本文は Spec の日本語をそのまま・英語は 1 文だけ足す）
 * - `_meta["anthropic/maxResultSizeChars"]`（Claude 側の結果退避の上限を明示）
 * - **ツール別レート制限**（上流：気象庁・国土地理院を叩くものは厳しく・§4.4）
 * - `structuredContent`＝GUI Chat Protocol (Map Edition)（パネル＋地図操作）。
 *   text は Gemini と同じ要約 JSON
 *
 * **UI は持たない**（PR-11・`docs/260912_gui_chat_protocol.md` 決定 11）。MCP Apps の
 * iframe ビューア（`ui://` リソースと `_meta.ui`）は撤収した——描画はこの
 * `structuredContent` を読む側（母艦のプレゼンタ、ビューア・プラグイン、Web UI）が行う。
 * 描画部品自体は `shared/viewer/*`（パネル → VNode）と `domain/map/scene.ts`
 * （mapActions → 描くもの）に純 TS で残してある。
 *
 * **母艦のプレゼンタ向けの出口**（PR-12・§4.3(a)）：数値のパネルを返すツールは表示用パラメータ
 * `present:"echarts"` を受け、`structuredContent.presenters.echarts` に ECharts の option を足す。
 * `run`（＝ドメイン）には渡らないので、Gemini・Web UI・既定の応答は 1 バイトも変わらない。
 *
 * 登録は `tools.ts` と同じ流儀で**ツールごとに具象のまま**ヘルパをツール数ぶん呼ぶ——
 * ユニオンでループすると `run` の入力型が交差型に潰れて呼べなくなるため。
 */

import { AsyncLocalStorage } from 'node:async_hooks'
import { type CallToolResult, type ReadResourceResult } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { toEChartsDocument, type EChartsDocument } from '@/shared/presenters/echarts'
import { type MapAction, type Panel } from '@/shared/protocol'
import { checkRateLimit } from './rate-limit'
import { blockingUnknownArgs, unknownArgsForLlm, unknownArgsOf } from './mcp-unknown-args'
import {
  panelsForAreaSummary,
  panelsForBus,
  panelsForEscape,
  panelsForEvacuation,
  panelsForGrowth,
  panelsForHazardAlerts,
  panelsForHazardPoint,
  panelsForRanking,
  panelsForStationDetail,
  panelsForStationProfile,
  mapActionsForEffect,
} from './assemble'
import { metricsCatalogDigest } from './catalog-digest'
import { MCP_INPUT_SCHEMA as MCP_AREA_SUMMARY_INPUT_SCHEMA } from './area-summary/tool'
import { TOOL_SPECS, type TOOL_SPEC_NAMES, type ToolSpec } from './tool-specs'
import { type ToolEffect } from './types'

/**
 * リクエスト元 IP を run 中のツールへ運ぶ（ツール別レート制限の鍵）。
 * ルート（`app/api/mcp/route.ts`）が `run(ip, …)` で包む。ALS が無い文脈（テスト等）は 'unknown'。
 */
export const mcpIpStore = new AsyncLocalStorage<string>()

/** ツール別レート制限の窓（1 分・固定窓）。 */
const TOOL_WINDOW_MS = 60_000

type SpecKey = (typeof TOOL_SPEC_NAMES)[number]

/** MCP のツール実行結果（SDK の型そのまま＝`McpServer` と互換）。 */
export type McpToolResult = CallToolResult

/**
 * 登録先の最小の面。実体は `@modelcontextprotocol/server` の `McpServer` で、
 * この構造を満たす（テストは同じ型の偽サーバで受ける＝キャスト不要）。
 * 結果型を SDK のもの（`CallToolResult` / `ReadResourceResult`）にしてあるのは、
 * 自前の形だと `McpServer` → この型への代入互換が崩れるため。
 */
export type McpToolRegistry = {
  registerTool(
    name: string,
    config: {
      title: string
      description: string
      inputSchema: z.ZodTypeAny
      annotations: { readOnlyHint: boolean }
      _meta: Record<string, unknown>
    },
    callback: (input: unknown) => Promise<McpToolResult>,
  ): unknown
  registerResource(
    name: string,
    uri: string,
    config: { title: string; description: string; mimeType: string },
    callback: (uri: URL) => Promise<ReadResourceResult>,
  ): unknown
}

/** MCP にだけ要るツールごとの意味づけ。キーは ToolSpec と同じ。 */
export type McpToolConfig = {
  /** MCP のツール名（snake_case・ASCII・64 文字以内）。 */
  readonly mcpName: string
  /** 一覧に出る短い題（日本語）。 */
  readonly titleJa: string
  /** 説明に併記する英語 1 文（本文は Spec の日本語のまま）。 */
  readonly descriptionEn: string
  /** Claude 側の結果退避の上限（文字）。 */
  readonly maxResultSizeChars: number
  /** 1 分あたりの上限（IP×ツール）。上流を叩くものは厳しく。 */
  readonly perMinute: number
  /**
   * 数値のパネルを返すツールか（PR-12）。true のとき入力スキーマに表示用の `present` が 1 つ増え、
   * `present:"echarts"` なら結果に `structuredContent.presenters.echarts` が足される。
   * **`run` には渡らない**ので、指定しなければ応答は従来と同一。
   */
  readonly chartable?: boolean
  /**
   * MCP に見せる入力（Spec と違うときだけ・2026-10-11 B5d）。入れ子の引数（`getAreaSummary` の `areas[].inMapView`）は
   * 一番上の階層しか見ない `withoutChatOnly` では外せないので、地図の範囲を持たない形を明示する。解析は Spec の入力で行う。
   */
  readonly mcpInputSchema?: z.ZodObject
}

/**
 * 表示用パラメータ `present`（**MCP だけ・ドメインには渡らない**）。
 * 説明は Zod の `describe` に置く——ツール説明に足すと、使わないクライアントにも毎回課金される。
 */
const PRESENT_FIELD = z
  .enum(['echarts'])
  .optional()
  .describe(
    'チャート定義も返すか（既定：返さない）。"echarts" を指定すると structuredContent.presenters.echarts に ' +
      'ECharts の option（JSON のみ・単位と年次と ⚠ を反映済み）が入るので、Canvas を持つホストでは ' +
      'その document をそのまま presentChart に渡せる。持たないホストでは指定しないこと。 / ' +
      'EN: Set "echarts" to also receive ECharts options (JSON only) under ' +
      'structuredContent.presenters.echarts, ready to hand to a presentChart-style tool.',
  )

/**
 * アプリのチャットだけの引数（2026-10-09 B3）。`inMapView`＝「このあたり」（利用者の地図に表示中の範囲）は、
 * MCP の呼び出しには地図が無いので広告しない。送られてきたら、広告していない引数として理由つきで断る
 * （`mcp-unknown-args.ts`・2026-10-13。以前は SDK が黙って外し、全国で集計していた）。
 */
const CHAT_ONLY_FIELDS: readonly string[] = ['inMapView']

/** チャットだけの引数を外したスキーマ（無ければ同じ参照のまま＝Gemini と MCP でずれない）。 */
function withoutChatOnly(schema: z.ZodObject): z.ZodObject {
  const entries = Object.entries(schema.shape)
  const kept = entries.filter(([key]) => !CHAT_ONLY_FIELDS.includes(key))
  return kept.length === entries.length ? schema : z.object(Object.fromEntries(kept))
}

/**
 * 広告用の入力スキーマ（チャットだけの引数を外し、`chartable` のツールにだけ `present` を足す。Spec 本体は無改変）。
 * **知らない引数も通す**（loose・2026-10-13）：SDK はこの型で引数を検めるので、strip のままだと広告していない引数が
 * 黙って外れて道具に届く。通しておき、道具を呼ぶ前に見つけて断る（`mcp-unknown-args.ts`）。広告する JSON Schema は
 * 余分な引数を許す宣言（`additionalProperties: {}`）が足されるだけで、以前の strip（宣言なし＝許す）と意味は同じ。
 */
function advertisedSchema(schema: z.ZodTypeAny, chartable: boolean): z.ZodTypeAny {
  if (!(schema instanceof z.ZodObject)) return schema
  const base = withoutChatOnly(schema)
  const advertised = (chartable ? base.extend({ present: PRESENT_FIELD }) : base).loose()
  return schema.description === undefined ? advertised : advertised.describe(schema.description)
}

/** 広告していない引数があれば、集計せずに断る結果（無ければ null・`mcp-unknown-args.ts`）。 */
function unknownArgsRefusal(inputSchema: z.ZodTypeAny, input: unknown): McpToolResult | null {
  const unknown = blockingUnknownArgs(unknownArgsOf(inputSchema, input))
  if (unknown.length === 0) return null
  const text = JSON.stringify(unknownArgsForLlm(unknown))
  return { content: [{ type: 'text', text }], isError: true }
}

/**
 * 生の入力から `present` を読む（型ガード）。
 * Spec の Zod は未知のキーを落とす（`strip` が既定）ので、`run` へ渡る入力には残らない。
 */
function presentOf(input: unknown): 'echarts' | null {
  if (typeof input !== 'object' || input === null || !('present' in input)) return null
  return input.present === 'echarts' ? 'echarts' : null
}

export const MCP_TOOL_CONFIGS: Readonly<Record<SpecKey, McpToolConfig>> = {
  searchStations: {
    mcpName: 'search_stations',
    titleJa: '駅名検索',
    descriptionEn: 'Search Japanese railway stations by name and get their grp ids.',
    maxResultSizeChars: 20_000,
    perMinute: 30,
  },
  listStations: {
    mcpName: 'list_stations',
    titleJa: '駅の一覧（対象集合）',
    descriptionEn:
      'List stations by prefecture / municipality (横浜市 bundles its wards; ward-only names like 港北区 are resolved server-side), operator, route, bbox, or near (within N m of a station given by name, or of a point; each station then carries its distance). Operator and route names may be colloquial (resolved server-side); routes are lines as passengers call them (山手線 = the 30-station loop). Returns ids and coordinates only.',
    maxResultSizeChars: 40_000,
    perMinute: 30,
  },
  buildDataset: {
    mcpName: 'build_dataset',
    titleJa: 'データセット生成（駅×指標の CSV）',
    descriptionEn:
      'Build a stations × metrics CSV in one call. Returns short-lived URLs (csv + meta) with schema, preview and caveats only — analyse locally with pandas. Families without years resolve as in rank_stations (projections: 2050).',
    maxResultSizeChars: 25_000,
    // CSV 生成は 1 回で重いクエリ＋短命 URL の発行なので、検索系より絞る（§4.4）。
    perMinute: 10,
  },
  renderMap: {
    mcpName: 'render_map',
    titleJa: '地図レポート（HTML の短命 URL）',
    descriptionEn:
      'Render the given mapActions as a self-contained HTML map page and return a short-lived URL. Leaflet is inlined and tiles load as <img>, so the page works inside a sandboxed iframe with connect-src none. colorStations ({metricKey, areas, max?}) colors the stations of the areas by a metric with the same classes, colors and legend as the app (up to 3,000 stations — narrow the area otherwise); a near:<grp>@<m> area also gets the origin mark and concentric rings (straight-line distance), and stations above max become small white rings.',
    maxResultSizeChars: 8_000,
    // 駅の座標を DB から引き、URL を発行する。検索系より絞る（上流は GET 時に叩く）。
    perMinute: 10,
  },
  getHazardSummary: {
    mcpName: 'get_hazard_summary',
    titleJa: '駅別ハザード一括（事前計算）',
    descriptionEn:
      'Precomputed static hazard summaries (ordinal levels, assumed-maximum scenarios) for up to 500 stations in one call. Not current alerts.',
    maxResultSizeChars: 80_000,
    perMinute: 20,
  },
  getStationDetail: {
    mcpName: 'get_station_detail',
    titleJa: '駅の詳細',
    descriptionEn:
      'Aggregated open-data metrics (ridership, population, land price, …) around one station for a chosen radius.',
    maxResultSizeChars: 60_000,
    perMinute: 30,
    chartable: true, // trendChart / barChart
  },
  getStationProfile: {
    mcpName: 'get_station_profile',
    titleJa: '駅周辺のプロフィール',
    descriptionEn:
      'One-call profile of the area around a station (chosen radius): key metrics — population with its change and forecast, income, land price level and trend, employees, establishments, retail/food/leisure sales, ridership, bus stops — each with its rank within the prefecture and the city, a rule-based area character (business / mixed / residential / sparse), a precomputed hazard summary, and what the data does not cover (safety, schools, shops, rents, commute, noise).',
    maxResultSizeChars: 40_000,
    perMinute: 30,
  },
  getAreaSummary: {
    mcpName: 'get_area_summary',
    titleJa: 'エリアの要約（区域の値・推移・内訳・比較・色分け）',
    descriptionEn:
      'One-call summary of a whole area — a municipality (incl. 横浜市 as a whole, wards, and towns without stations), a prefecture, Japan, a railway line corridor (stations ± 500/1000/2000 m), a circle around a station, or a circle around any point (point: {lon, lat, withinM}, 100–20,000 m, counted from mesh cells on the fly): population up to the 2025 census with its change (official counts for municipalities and prefectures; for corridors and circles, mesh apportionment whose 2025 figure this service allocated from the census small-area counts), the projection to 2050/2070 with its peak and, where the count is official, its gap from the 2025 census, establishments and employees, a breakdown by ward / municipality / station, a comparison of 2–4 areas, and the distribution of station-radius values. It also colors the stations of the areas on the map by a metric (colorStations). Area totals are official figures or mesh apportionment — never sums of station values. Names are resolved server-side (candidates are returned when ambiguous); follow the returned answerGuide.',
    maxResultSizeChars: 40_000,
    perMinute: 20,
    chartable: true, // trendChart / barChart（要約そのものは表と文なので変換しない）
    mcpInputSchema: MCP_AREA_SUMMARY_INPUT_SCHEMA,
  },
  rankStations: {
    mcpName: 'rank_stations',
    titleJa: '駅ランキング',
    descriptionEn:
      'Rank stations by a catalog metric, filtered by prefecture / municipality (横浜市, 港北区) / within N m of a station (near: {station, withinM} — not radiusM, which is the per-station aggregation radius; rows then carry the distance from the station) / bbox / operator / route. Operator, route, municipality and station names may be colloquial (resolved server-side; routes are lines as passengers call them, e.g. 山手線 = the 30-station loop); names shared by several places (東西線, 中区) return candidates and no chart unless prefectures settle them. prefectures and municipality filter the ranked stations, not the near origin, which may lie outside them (横浜市 within 40 km of 東京); if several stations share the name of the origin and none is settled, retry with the grp of a returned candidate. Without a year, a metric defaults to its latest year and a change metric to the latest 5-year span, except projections, which default to 2050 (pop_pred: 2050, pop_gr_pred: 2020→2050); resolvedMetric and note say which. maxValue / minValue bound the value in the metric\'s own unit (condo70 is in 万円: 6000 = 60 million yen), and sortBy: "distance" (with near) lists the nearest stations first; such a near-only ranking returns a colorStations mapAction (the same view as the app\'s 「よく行く場所」), which render_map draws with rings. condo70 rows carry note (transaction count and mean building age) — quote it with the value.',
    maxResultSizeChars: 60_000,
    perMinute: 30,
    chartable: true, // rankingTable
  },
  compareGrowth: {
    mcpName: 'compare_growth',
    titleJa: '2 指標の散布',
    descriptionEn:
      'Scatter stations on two metrics with deterministic clustering. Filters are the same as rank_stations (prefecture, municipality, near a station, bbox, operator, route). Names may be colloquial (resolved server-side); names shared by several places return candidates and no chart unless prefectures settle them (for the near origin, retry with the grp of a candidate). Families resolve as in rank_stations (projections: 2050).',
    maxResultSizeChars: 60_000,
    perMinute: 30,
    chartable: true, // scatter
  },
  getHazardAtPoint: {
    mcpName: 'get_hazard_at_point',
    titleJa: '地点の災害リスク',
    descriptionEn:
      'Static flood/landslide/storm-surge/tsunami exposure at a station or coordinate (assumed maximum scale).',
    // 公式タイル・浸水ナビ（上流）を読む → やや厳しめ。
    maxResultSizeChars: 60_000,
    perMinute: 15,
  },
  getHazardAlerts: {
    mcpName: 'get_hazard_alerts',
    titleJa: 'いまの警報・注意報',
    descriptionEn:
      'Current JMA warnings/advisories and alert-level equivalents for a station (grp), a coordinate, or a municipality or station name in placeJa (resolved server-side; names shared by several places return candidates). Evacuation orders come from municipalities and are not included.',
    // 気象庁・逆ジオ（上流）を毎回叩く → いちばん厳しく。
    maxResultSizeChars: 40_000,
    perMinute: 10,
  },
  findEvacuationSites: {
    mcpName: 'find_evacuation_sites',
    titleJa: '指定緊急避難場所',
    descriptionEn:
      'Designated emergency evacuation sites near a point, filtered by the disaster type they cover.',
    // 国土地理院タイル（上流）→ 厳しめ。
    maxResultSizeChars: 60_000,
    perMinute: 10,
  },
  findEscapeDirection: {
    mcpName: 'find_escape_direction',
    titleJa: '区域の外へ出る向き',
    descriptionEn:
      'Nearest direction/distance out of the assumed flood zone (flood / inland flood only). Not routing.',
    maxResultSizeChars: 40_000,
    perMinute: 10,
  },
  getMetricsCatalog: {
    mcpName: 'get_metrics_catalog',
    titleJa: 'メトリクス・カタログ',
    descriptionEn: 'Self-describing metrics catalog: exact keys, labels, units, radii, years.',
    maxResultSizeChars: 60_000,
    perMinute: 60,
  },
}

/** MCP に出す説明（本文＝Spec の日本語そのまま・英語 1 文を併記）。 */
export function mcpDescription(specKey: SpecKey): string {
  return `${TOOL_SPECS[specKey].description}\nEN: ${MCP_TOOL_CONFIGS[specKey].descriptionEn}`
}

/**
 * 表示用プレゼンタの出口（PR-12）。**要求されていて、かつチャートが作れるときだけ**足す。
 * 作れないのに器だけ返すと、ホストが空の図を開いてしまう。
 * 将来プレゼンタが増えたら（表計算など）、この 1 か所にキーが増える。
 */
export function presentersFor(
  present: 'echarts' | null,
  panels: readonly Panel[],
): { readonly echarts: EChartsDocument } | null {
  if (present === null) return null
  const echarts = toEChartsDocument(panels)
  return echarts === null ? null : { echarts }
}

/** 副産物 → GUI Chat Protocol のパネル（`assemble.ts` の既存ビルダを 1 か所で束ねる）。 */
function panelsForEffect(effect: ToolEffect): Panel[] {
  switch (effect.kind) {
    case 'stationDetail':
      return panelsForStationDetail(effect)
    case 'stationProfile':
      return panelsForStationProfile(effect)
    case 'areaSummary':
      return panelsForAreaSummary(effect)
    case 'ranking':
      return panelsForRanking(effect)
    case 'growth':
      return panelsForGrowth(effect)
    case 'hazardPoint':
      return panelsForHazardPoint(effect)
    case 'hazardAlerts':
      return panelsForHazardAlerts(effect)
    case 'evacuation':
      return panelsForEvacuation(effect)
    case 'escape':
      return panelsForEscape(effect)
    case 'bus':
      return panelsForBus(effect)
    case 'guide':
      // アプリの案内は MCP に出さない道具（`ai/guide/tool.ts`）で、パネルも作らない。型の網羅のためだけの枝。
      return []
  }
}

/** 副産物列 → structuredContent（パネル＋地図操作）。UI・Gemini と同じ protocol 型。 */
export function structuredContentFor(effects: readonly ToolEffect[]): {
  panels: Panel[]
  mapActions: MapAction[]
} {
  return {
    panels: effects.flatMap(panelsForEffect),
    mapActions: effects.flatMap(mapActionsForEffect),
  }
}

/** レート制限に当たったときの言い方（次に何をすべきかまで言う・日英）。 */
function rateLimitedJa(mcpName: string, retryAfterMs: number): string {
  const seconds = Math.ceil(retryAfterMs / 1000)
  return (
    `このツール（${mcpName}）の呼び出しが多すぎます。約 ${seconds} 秒待ってから再試行してください。` +
    `外部データ（気象庁・国土地理院）を守るための制限です。 / ` +
    `EN: Rate limited for ${mcpName}. Retry after ~${seconds}s.`
  )
}

/** テストから上限を差し替えるための注入口（既定は `MCP_TOOL_CONFIGS.perMinute`）。 */
export type McpRegisterOptions = {
  readonly perMinuteOverrides?: Partial<Record<SpecKey, number>>
  readonly now?: () => number
}

/**
 * 1 本の Spec を MCP ツールとして登録する（具象のまま＝型が崩れない）。
 *
 * 入力は SDK が検証するが、cb には unknown で届くので **Spec と同一の Zod で parse し直す**
 * （キャストではなく検証で型を得る）。text＝Gemini と同じ要約 JSON、structuredContent＝
 * protocol のパネル＋地図操作。例外は Spec の `errorFallbackJa`（null は捕捉しない）で
 * `isError: true` として返す——ホストの LLM が謝って言い直せる形。
 */
function registerSpec<Schema extends z.ZodTypeAny, Out>(
  server: McpToolRegistry,
  key: SpecKey,
  spec: ToolSpec<Schema, Out>,
  origin: string,
  options: McpRegisterOptions,
): void {
  const config = MCP_TOOL_CONFIGS[key]
  const perMinute = options.perMinuteOverrides?.[key] ?? config.perMinute
  const now = options.now ?? Date.now
  const inputSchema = advertisedSchema(
    config.mcpInputSchema ?? spec.inputSchema,
    config.chartable === true,
  )
  server.registerTool(
    config.mcpName,
    {
      title: config.titleJa,
      description: mcpDescription(key),
      inputSchema,
      annotations: { readOnlyHint: true },
      // `ui`（MCP Apps の iframe ビューア）は**付けない**——PR-11 で撤収した（決定 11）。
      // 描画は母艦のプレゼンタ／ビューア・プラグインが structuredContent から行う。
      _meta: { 'anthropic/maxResultSizeChars': config.maxResultSizeChars },
    },
    async (input) => {
      const ip = mcpIpStore.getStore() ?? 'unknown'
      const limited = checkRateLimit(`mcp:${ip}:${config.mcpName}`, {
        limit: perMinute,
        windowMs: TOOL_WINDOW_MS,
        now: now(),
      })
      if (!limited.ok) {
        return {
          content: [{ type: 'text', text: rateLimitedJa(config.mcpName, limited.retryAfterMs) }],
          isError: true,
        }
      }
      const refusal = unknownArgsRefusal(inputSchema, input)
      if (refusal !== null) return refusal
      try {
        // `present` は表示用なので、ドメインへ渡る入力からは落ちる（Zod の strip）。
        const present = config.chartable === true ? presentOf(input) : null
        const parsed = spec.inputSchema.parse(input)
        const { effects, forLlm } = await spec.run(parsed, { origin })
        // ⚠ result を structuredContent にも入れる（260903・PR-7 の実走 eval で発見）。
        // Claude Code の MCP クライアントは structuredContent があると content の text を
        // モデルに見せない。パネルだけを入れていた頃は、パネルなしツール（list/build/一括）が
        // **空の {"panels":[],"mapActions":[]} に見えて**いた——どのクライアントでも
        // 同じ答えになるよう、LLM 向け要約を両方に載せる。
        const structured = structuredContentFor(effects)
        const presenters = presentersFor(present, structured.panels)
        return {
          content: [{ type: 'text', text: JSON.stringify(forLlm) }],
          structuredContent: {
            result: forLlm,
            ...structured,
            ...(presenters === null ? {} : { presenters }),
          },
        }
      } catch (error) {
        if (spec.errorFallbackJa === null) throw error
        const message = error instanceof Error ? error.message : spec.errorFallbackJa
        return {
          content: [{ type: 'text', text: JSON.stringify({ error: message }) }],
          isError: true,
        }
      }
    },
  )
}

/**
 * 全ツール（`TOOL_SPEC_NAMES` の順）＋カタログ resource を登録する。
 * `tools.ts` の `createTools` と同じく**キーを列挙**する（ユニオンでループしない）。
 * ⚠ `buildDataset` は Gemini（`tools.ts`）には出さない（§5.6）が、MCP には出す——
 * Claude Code / Cowork にはコード実行環境があり、CSV をローカルで分析できるため。
 */
export function registerMcpTools(
  server: McpToolRegistry,
  origin: string,
  options: McpRegisterOptions = {},
): void {
  const s = TOOL_SPECS
  registerSpec(server, 'searchStations', s.searchStations, origin, options)
  registerSpec(server, 'listStations', s.listStations, origin, options)
  registerSpec(server, 'buildDataset', s.buildDataset, origin, options)
  registerSpec(server, 'renderMap', s.renderMap, origin, options)
  registerSpec(server, 'getHazardSummary', s.getHazardSummary, origin, options)
  registerSpec(server, 'getStationDetail', s.getStationDetail, origin, options)
  registerSpec(server, 'getStationProfile', s.getStationProfile, origin, options)
  registerSpec(server, 'getAreaSummary', s.getAreaSummary, origin, options)
  registerSpec(server, 'rankStations', s.rankStations, origin, options)
  registerSpec(server, 'compareGrowth', s.compareGrowth, origin, options)
  registerSpec(server, 'getHazardAtPoint', s.getHazardAtPoint, origin, options)
  registerSpec(server, 'getHazardAlerts', s.getHazardAlerts, origin, options)
  registerSpec(server, 'findEvacuationSites', s.findEvacuationSites, origin, options)
  registerSpec(server, 'findEscapeDirection', s.findEscapeDirection, origin, options)
  registerSpec(server, 'getMetricsCatalog', s.getMetricsCatalog, origin, options)

  // カタログは resource としても出す（`@station-data:catalog://metrics` で添付できる）。
  server.registerResource(
    'metrics-catalog',
    'catalog://metrics',
    {
      title: 'メトリクス・カタログ / Metrics catalog',
      description:
        '利用可能な指標のカタログ（キー・ラベル・単位・半径・年次）。ランキング・散布に渡す正確なキーの単一の真実。',
      mimeType: 'application/json',
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(metricsCatalogDigest({})),
        },
      ],
    }),
  )
}

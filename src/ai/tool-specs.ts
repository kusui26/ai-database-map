/**
 * ツールの**純粋定義**（単一の真実・`docs/260828_research_claude_auth.md` §4.2 PR-1）。
 *
 * ここには「名前・説明・入力スキーマ・実行」だけを置き、**AI SDK にも EffectCollector にも
 * 依存しない**。`run` は副産物（Effect）と LLM 向け要約を**値として返す**——押し込む先
 * （Gemini なら収集器、MCP なら `structuredContent`）は消費側のアダプタが決める。
 *
 * - Gemini（AI SDK）: `tools.ts` が `tool()` に具象スキーマのまま渡し、実行は
 *   `executeFromSpec` が包む（挙動は分離前と同一）
 * - MCP（PR-2 予定）: 同じ Spec から `registerTool` を生成する
 *
 * 定義を二重に持たない（CLAUDE.md §3 DRY）。**文言・スキーマをここ以外に書かない。**
 */

import { z } from 'zod'
import { categorySchema, requireEntry } from '@/shared/catalog'
import {
  distanceLabel,
  NEAR_MAX_RADIUS_M,
  NEAR_MIN_RADIUS_M,
  PREFECTURES,
  RADII_M,
  radiusLabel,
  type Category,
  type RadiusM,
  ROUTE_TYPES,
  routeTypeLabel,
} from '@/shared/constants'
import {
  type GrowthResponse,
  type HazardAlertsResponse,
  type HazardEscapeResponse,
  type HazardEvacuationResponse,
  type HazardPointResponse,
  type LineRef,
  type RankingResponse,
  rankSortSchema,
  type StationListItem,
  type StationProfile,
  type StationSummary,
} from '@/shared/api'
import { type Viewport } from '@/shared/viewport'
import { type SelectedPoint } from './selected-point'
import { signedUrlSecret } from './signed-url'
import {
  coloringSummary,
  defaultTitleJa,
  reportNotesJa,
  sceneFor,
  type MapReportColoring,
} from './map-report/build'
import {
  MAP_MAX_ACTIONS,
  MAP_MAX_COLORED_STATIONS,
  mapQuerySchema,
  signMapToken,
} from './map-report/token'
import { formatWithUnit } from '@/shared/format'
import { drawnActionSchema } from '@/shared/protocol'
import {
  DATASET_MAX_VALUE_COLUMNS,
  resolveDatasetColumns,
  type DatasetColumnProblem,
  type DatasetColumnsError,
  type DatasetColumnsOk,
} from './dataset/columns'
import {
  noProjectionNotes,
  passengerColumnNotes,
  projectionBaseKeys,
  provisionalColumnNotes,
} from './dataset/column-notes'
import {
  datasetNotes,
  datasetPreview,
  datasetRowCount,
  type DatasetShape,
  type DatasetValues,
} from './dataset/csv'
import {
  datasetSecret,
  signDatasetToken,
  type DatasetQuery,
  type DatasetSelector,
} from './dataset/token'
import {
  HAZARD_DATASET_COLUMNS,
  hazardCsvCells,
  SUMMARY_HAZARD_GROUPS,
  type HazardGroupSummary,
} from '@/shared/hazard-summary'
import { HAZARD_SUMMARY_LIMITATIONS_JA, hazardSummarySources } from '@/domain/hazard/summary'
import { evacuationDisasterKeySchema, EVACUATION_DISASTERS } from '@/shared/evacuation'
import {
  datasetRows,
  listStations,
  stationByGrp,
  stationHazardSummaries,
  scatterPoints,
  type ListStationsFilter,
  type StationFilter,
  type StationHazardRow,
} from '@/db/queries'
import { loadStationDetail } from '@/domain/stations/load'
import { AGE_STRUCTURE_READING_JA, ageStructurePanel } from '@/domain/stations/age-structure'
import { isWithoutProjection } from '@/domain/stations/projection-base'
import { seriesAt } from '@/domain/stations/series'
import { CONDO_KEYS, condoRankingReadingJa, condoReadingJa } from '@/domain/stations/condo'
import { loadStationProfile } from '@/domain/profile/load'
import { loadRanking, withReferenceMarks } from '@/domain/ranking/load'
import { buildGrowth } from '@/domain/growth/presenter'
import { hazardPointAt } from '@/lib/hazard/point-source'
import {
  hazardAlertsAt,
  hazardAlertsInMunicipality,
  unlocatedAlerts,
} from '@/lib/hazard/alert-source'
import { resolveAlertPlace, type AlertPlace } from '@/ai/hazard/alert-place'
import { summaryAreasDeps } from '@/ai/area-summary/deps'
import { type AreaProblem } from '@/ai/area/problems'
import { evacuationSitesAt } from '@/lib/hazard/evacuation-source'
import { escapeDirectionAt } from '@/lib/hazard/escape-source'
import { reportedAtJa } from '@/domain/hazard/panels'
import { type StationDetailEffect, type ToolEffect } from './types'
import { panelsForStationDetail, summarizePanels } from './assemble'
import { metricsCatalogDigest } from './catalog-digest'
import { resolveMetricKey, type MetricResolution } from './metric-resolver'
import {
  provisionalFigureReadingJa,
  provisionalOfKey,
  provisionalValueGuideJa,
} from './provisional-guide'
import { noneChangedJa, topStationJa, type RankAsked } from './ranking-lead'
import { stationFutureJa } from './station-future'
import { rankRangeOf } from './ranking-range'
import {
  aroundJa,
  baseMetricLabel,
  DEFAULT_RANKING_KEY,
  DEFAULT_SCATTER_X,
  periodOf,
} from '@/domain/metrics'
import { isAboutOneStation, provisionalNoteJa } from '@/domain/metrics/provisional'
import { labelsOfOperators } from '@/domain/operators'
import { areaEcho, areaFilter, type NearArea, type ResolvedArea } from '@/domain/area'
import { displayOperators, placeLabel } from '@/domain/scope'
import { routeNameDeps } from './routes/catalog'
import { resolveNameFilters, type NameResolution } from './routes/resolve'
import { findStations, type Outsiders } from './routes/station-search'
import { areaDeps } from './area/catalog'
import { nearestListedJa, nearestPlottedJa, nearestRankedJa } from './area/nearest-match'
import { missingProjection, type MissingProjection } from './missing-projection'
import { resolveAreaInput, type AreaInput, type AreaInputResolution } from './area/resolve'
import {
  AREA_SUMMARY_DESCRIPTION_JA,
  AREA_SUMMARY_INPUT_SCHEMA,
  runAreaSummary,
} from './area-summary/tool'

/** 既定の集約半径（1km＝アプリ既定）。 */
const DEFAULT_RADIUS_M: RadiusM = 1000
/** ランキング既定件数。 */
const DEFAULT_RANK_LIMIT = 20
/** ランキング最大件数（チャット内は上位に絞る）。 */
const MAX_RANK_LIMIT = 50

/** LLM へ渡す河川の件数（浸水ナビ）。深い順に上位だけで、判断には十分。 */
const MAX_RIVERS_FOR_LLM = 3
/** LLM へ渡す根拠の文の数（§6.5）。 */
const MAX_REASONS_FOR_LLM = 3

/** 事業者種別コードの説明（ツール定義に埋め込む・表示名は constants の単一定義から生成）。 */
const ROUTE_TYPE_HINT = ROUTE_TYPES.map((type) => `${type}:${routeTypeLabel(type)}`).join(' ')

/**
 * 会社・路線の引数の説明（一覧・ランキング・散布・データセットで同じ）。名前はサーバが解決する
 * （`routes/resolve.ts`・2026-10-07 B1）。路線は利用者の呼ぶ路線（運行系統・駅データ.jp）で、
 * 「山手線」は環状の 30 駅（2026-10-08 L3）。以前は「正式名称で」とだけ書いてあり、AI は「東急東横線」
 * 「中央線快速」を推測で渡しては 0 件の図を出していた。
 */
const OPERATORS_DESCRIPTION =
  '運営会社の配列。ふだんの呼び方でよい（例 ["東急"]・["JR東日本"]・["東京メトロ"]・["都営"]）——サーバが正式名に解決し、読み替えを返却の nameNotes に書く。どれか1社でも運営する駅が対象。routes と併せると、routes の名前を当てる会社の範囲になる。省略で全社'
const ROUTES_DESCRIPTION =
  '路線名の配列。ふだんの呼び方でよい（例 ["山手線"]・["東急東横線"]・["丸ノ内線"]・["中央線快速"]・["京浜東北線"]）——サーバが利用者の呼ぶ路線（運行系統）に解決し、どれかの路線の駅が対象。' +
  '同じ名前の路線が複数ある（山手線・中央線・東西線・新宿線など）ときは、会話から地域が分かれば prefectures を添える（地図の表示範囲より強い）。決まらなければ候補（problems の candidates）が返る。省略で全路線'
/** 事業者種別の説明（路線と併せると「その路線の、その種別の駅」）。 */
const ROUTE_TYPES_DESCRIPTION = `事業者種別の配列（${ROUTE_TYPE_HINT}）。「新幹線の駅だけ」は [1]。routes と併せると両方に当てはまる駅。省略で全種別`

/**
 * 市区町村・起点の駅・範囲の引数の説明（一覧・ランキング・散布・データセットで同じ・2026-10-08 B2）。
 * 以前はランキング・散布に市区町村も範囲も無く、「横浜市で」を神奈川県で代用し、「竹橋から 5km」を各駅の集計半径
 * （radiusM）に入れて全国の順位で答えていた（計画書 §6.1）。名前はサーバが決める（`src/ai/area/`）。
 */
const MUNICIPALITY_DESCRIPTION =
  '市区町村（例「横浜市」で全区・「世田谷区」・区だけの「港北区」・「東京都港区」）。「横浜市で」は都道府県で代用せずこれを使う。サーバが決めてその都道府県を添え、読み替えを nameNotes に書く。同じ名前が複数あれば候補（problems）が返る'
const NEAR_DESCRIPTION =
  `起点の駅から何 m 以内の駅に絞る（「竹橋から 5km 範囲で」「立川の 3km 以内で」）。station は起点の駅名（例「竹橋」）か searchStations の grp、withinM は m（5km → 5000・${NEAR_MIN_RADIUS_M}〜${NEAR_MAX_RADIUS_M}）。` +
  '**集計半径 radiusM とは別物**——「5km 範囲」を radiusM に入れない。返却の各駅に起点からの距離（distance）が付くので、距離は自分で計算しない'
const BBOX_DESCRIPTION = '範囲 [west, south, east, north]（経度・緯度）。その範囲の駅だけ'
/**
 * 地図に表示中の範囲（「このあたり」・2026-10-09 B3）。範囲はサーバが持っている（送信時の地図の表示範囲）ので、
 * LLM に 4 つの数を書き写させない。地図の無い呼び出し（MCP）には広告しない（`mcp-tools.ts`）。
 * 「この区」の断りは 2026-10-12 B5d：エリアの要約（getAreaSummary）を足すと、システムプロンプトの規則だけでは「この区で人口が
 * 増えている駅は？」が地図の範囲で絞る回が残った（main は 13 回中 13 回が区）。引数を選ぶその場に同じ断りを置き、
 * getAreaSummary の inMapView にもそろえて 6 回中 6 回（`docs/261001_fix_user_feedback_ui.md` §6.17.1）。
 */
const IN_MAP_VIEW_DESCRIPTION =
  'true で、利用者の地図に表示中の範囲の駅だけ（「このあたり」「この辺」「地図に出ている範囲で」）。範囲はサーバが持っているので数は書かない（bbox と一緒に使わない）。' +
  '「この区」「この市」「この町」は地図の範囲ではない（地図の中心の市区町村を municipality に渡す）。' +
  '頼まれていないのに使わない（「全国で」「神奈川県で」はそのとおりに）。地図が日本全体に近い広さだと使えない'

/** 起点の駅と半径（ランキング・散布。図の条件は ⤢ で開き直せるよう駅で受ける）。 */
const nearStationSchema = z
  .object({
    station: z.string().describe('起点の駅名（例「竹橋」）か searchStations が返した grp'),
    withinM: z.number().describe('起点から何 m 以内か（5km → 5000）'),
  })
  .describe(NEAR_DESCRIPTION)

/**
 * 値の範囲と近い順（ランキング・2026-12-12・不動産 PR-5・計画 §7.1）。比べ方と言い方は共通 API（`/api/ranking` の min・max・sort）と
 * 同じ。アプリのチャットでは、よく行く場所・予算・中古マンションを聞く回だけモデルに見せる（`tools.ts`）——新しい引数は、見せる
 * だけで関係の無い問いの道具の選び方を変えうる（12/09 の教訓）。MCP にはいつも見せる。
 */
const MAX_VALUE_DESCRIPTION =
  '値の上限（以下）。指標の単位のまま——70㎡換算は万円（6,000 万円 → 6000）、増減率は %'
const MIN_VALUE_DESCRIPTION = '値の下限（以上）。単位は maxValue と同じ'
const SORT_BY_DESCRIPTION =
  '"distance" で起点（near）から近い順。near と一緒にだけ使う。省略は値の順（order）'
/**
 * 起点からの距離の読み方（起点で絞った順位の返却に添える）。言い方の指示（「直線距離」と書く）は 2026-12-12 の A/B の 1 組目で
 * 足した——読み方だけでは「大手町から 30km 以内」と書き、直線か道のりかを言わなかった。
 */
const DISTANCE_NOTE_JA =
  '距離（distance）は起点の駅からの直線距離で、所要時間・通勤時間ではない。答えで距離や範囲を言うときは「直線距離」と書く。'

/**
 * 実行の文脈（消費側が渡す）。`origin`＝共通API の絶対 URL を組むための自ホスト。
 * `viewport`＝地図の表示範囲（アプリのチャットだけが同送する・MCP には無い）。同じ名前の路線を決めるのに使い
 * （2026-10-08 L3・計画書 §6.8.6）、「このあたり」（`inMapView`）ではこの範囲で駅を絞る（2026-10-09 B3）。
 * `selectedPoint`＝地図で選んだ地点と地図の半径（アプリのチャットの、地点を選んでいる回だけ・MCP には無い）。エリアの要約の
 * 「選んだ地点」（`getAreaSummary` の `areas[].here`）は、この地点から円を描く（2026-12-09・`docs/261208_PLAN_point_area.md` §7.1）。
 * `futureOnly`＝質問がこれからの人口だけを聞いているか（アプリのチャットだけ・MCP は質問を受け取らない）。真の回は、駅の詳細とエリアの
 * 要約に、2025 年の人口の断りの添え方を載せない（2026-12-24・`future-question.ts`）。
 * `askedYears`＝質問に書かれた、これからの年（アプリのチャットだけ・MCP は質問を受け取らない）。モデルが年を渡さなかった将来推計（順位・
 * 散布・色分け）は、この年で決める（無ければ 2050 年・2026-12-26・`asked-year.ts`）。
 */
export type ToolRunContext = {
  readonly origin: string
  readonly viewport?: Viewport | null
  readonly selectedPoint?: SelectedPoint | null
  readonly futureOnly?: boolean
  readonly askedYears?: readonly number[]
}

/** `run` の返り値：副産物（順序どおり）と、LLM に見せる要約。 */
export type ToolRunResult<Out> = {
  readonly effects: readonly ToolEffect[]
  readonly forLlm: Out
}

/**
 * 1 ツールの純粋定義。
 *
 * `errorFallbackJa` は「実行が**投げた**ときに使う言い訳」。`null` は捕捉しない
 * （純粋な照会だけ）。構造化エラー（`{ error, hint }` 等）は例外ではなく
 * **`forLlm` として返す**——LLM に次の一手を伝えるための正常な応答だから。
 */
export type ToolSpec<Schema extends z.ZodTypeAny, Out> = {
  readonly name: string
  readonly description: string
  readonly inputSchema: Schema
  readonly errorFallbackJa: string | null
  readonly run: (input: z.output<Schema>, ctx: ToolRunContext) => Promise<ToolRunResult<Out>>
}

/** 型推論の入口（`TOOL_SPECS` の各値をリテラルどおりに固定する）。 */
function defineSpec<Schema extends z.ZodTypeAny, Out>(
  spec: ToolSpec<Schema, Out>,
): ToolSpec<Schema, Out> {
  return spec
}

/** 副産物なしの返り値（検索・カタログ照会・構造化エラー）。 */
function pure<Out>(forLlm: Out): ToolRunResult<Out> {
  return { effects: [], forLlm }
}

/** `renderMap` が LLM へ返す形（HTML は載せない——URL と「何を描いたか」だけ）。 */
type MapReportForLlm = {
  readonly url: string
  readonly expiresAt: string
  readonly title: string
  readonly drew: {
    readonly points: number
    readonly stations: number
    readonly destinations: number
    readonly radiusM: number | null
  }
  readonly layers: readonly { key: string; labelJa: string; sourceJa: string }[]
  /** 駅の色分け（`colorStations`・凡例と同じ言葉。描いていなければ null）。 */
  readonly coloring: MapReportColoring | null
  readonly unresolvedGrps: readonly string[]
  readonly notesJa: readonly string[]
  readonly howToJa: string
}

/** 構造化エラー（次の一手つき）。例外ではなく `forLlm` として返す正常な応答。 */
type HintErrorJa = { error: string; hint: string }

/** `stationByGrp` の 1 行（null を除いた形）。 */
type StationRow = NonNullable<Awaited<ReturnType<typeof stationByGrp>>>

/** list_stations の既定・上限（RPC 側の least/greatest と同じ値・ずらさない）。 */
const LIST_DEFAULT_LIMIT = 300
const LIST_MAX_LIMIT = 2000

/** 名前配列の前後空白を落とし、空文字を除く（会社名・路線名の共通前処理）。 */
function nonEmptyNames(input: readonly string[] | undefined): string[] {
  return (input ?? []).map((name) => name.trim()).filter((name) => name.length > 0)
}

/** 入力の半径を有効な集約半径に解決（未知は既定 1km）。 */
function resolveRadius(input: number | undefined): RadiusM {
  const found = RADII_M.find((radius) => radius === input)
  return found ?? DEFAULT_RADIUS_M
}

/**
 * 都道府県名を正規化する。厳密一致か「接尾辞（都/道/府/県）抜き」の一致のみ採用し（"神奈川"→"神奈川県"）、
 * それ以外は unknown に集める（曖昧な部分一致で誤県に寄せない＝素通しして 0 件になる混乱を防ぐ）。
 */
function normalizePrefectures(input: readonly string[]): { names: string[]; unknown: string[] } {
  const names: string[] = []
  const unknown: string[] = []
  for (const raw of input) {
    const trimmed = raw.trim()
    if (trimmed.length === 0) continue
    const exact = PREFECTURES.find((pref) => pref.name === trimmed)
    if (exact !== undefined) {
      names.push(exact.name)
      continue
    }
    const stripped = PREFECTURES.find((pref) => pref.name.replace(/[都道府県]$/, '') === trimmed)
    if (stripped !== undefined) {
      names.push(stripped.name)
      continue
    }
    unknown.push(trimmed)
  }
  return { names, unknown }
}

/** 未知の都道府県に対する構造化エラー（LLM に正式名で再指定させる）。 */
function unknownPrefectures(unknown: readonly string[]): { error: string; hint: string } {
  return {
    error: `未知の都道府県: ${unknown.join('・')}`,
    hint: '都道府県は正式名（例「神奈川県」「東京都」）で指定してください。',
  }
}

/** build_dataset の grps 指定の上限（署名 URL に埋め込むため・URL 長の実用範囲）。 */
const DATASET_MAX_GRPS = 500
/** build_dataset のセレクタ既定上限（対象集合は原則全件＝RPC 上限まで）。 */
const DATASET_DEFAULT_STATION_LIMIT = LIST_MAX_LIMIT
/** get_hazard_summary の grps 上限（RPC 側 limit と同値・§5.3 ③）。 */
const HAZARD_SUMMARY_MAX_GRPS = 500

/**
 * 対象集合セレクタ（listStations と buildDataset.stations で**同一**・§5.3 の共通化。一覧だけ「このあたり」の inMapView を足す）。
 * 絞り込みはランキング・散布と同じ述語（DB 側で共有）。市区町村・起点の駅・範囲は、ランキング・散布と同じく
 * 名前をサーバが決める（`src/ai/area/`・2026-10-08 B2）。起点は駅でない地点（lon・lat）でもよい。
 */
const stationSelectorSchema = z.object({
  prefectures: z
    .array(z.string())
    .optional()
    .describe('都道府県名の配列（正式名・例 ["神奈川県"]）。省略で全国'),
  municipality: z.string().optional().describe(MUNICIPALITY_DESCRIPTION),
  operators: z.array(z.string()).optional().describe(OPERATORS_DESCRIPTION),
  routes: z.array(z.string()).optional().describe(ROUTES_DESCRIPTION),
  routeTypes: z.array(z.number().int()).optional().describe(ROUTE_TYPES_DESCRIPTION),
  bbox: z.array(z.number()).length(4).optional().describe(BBOX_DESCRIPTION),
  near: z
    .object({
      station: z.string().optional().describe('起点の駅名（例「竹橋」）か searchStations の grp'),
      lon: z.number().optional().describe('起点の経度（駅でない地点のとき）'),
      lat: z.number().optional().describe('起点の緯度（駅でない地点のとき）'),
      withinM: z.number().optional().describe('起点から何 m 以内か（5km → 5000）'),
      radiusM: z.number().optional().describe('withinM の以前の名前（互換のため受ける）'),
    })
    .optional()
    .describe(`${NEAR_DESCRIPTION}。駅でない地点は lon・lat で`),
  limit: z
    .number()
    .int()
    .optional()
    .describe(`件数上限（既定 ${LIST_DEFAULT_LIMIT}・最大 ${LIST_MAX_LIMIT}。乗降客数の多い順）`),
})
type StationSelector = z.output<typeof stationSelectorSchema>

/**
 * 一覧の入力＝セレクタ＋「このあたり」（地図に表示中の範囲・2026-10-09 B3）。`inMapView` はアプリのチャットの
 * 一覧だけ——データセット（MCP だけ）の `stations` には足さない（MCP には地図が無い）。
 */
const listStationsInputSchema = stationSelectorSchema.extend({
  inMapView: z.boolean().optional().describe(IN_MAP_VIEW_DESCRIPTION),
})
type SelectorInput = StationSelector & { readonly inMapView?: boolean }

/** 会社・路線の言い方（解決する前・前後の空白を落としたもの）。 */
type NameInputs = { readonly operators: string[]; readonly routes: string[] }

type SelectorResolution =
  | {
      readonly ok: true
      /** 会社・路線・エリアを除いた条件（会社・路線・エリアは名前を解決してから足す）。 */
      readonly filter: ListStationsFilter
      readonly prefectures: readonly string[]
      readonly names: NameInputs
      readonly area: AreaInput
      readonly requested: number
    }
  | { readonly ok: false; readonly error: HintErrorJa }

/** セレクタの市区町村・起点・範囲（以前の名前 near.radiusM は withinM として受ける）。 */
function areaInputOf(input: SelectorInput): AreaInput {
  const near =
    input.near === undefined
      ? undefined
      : {
          station: input.near.station,
          lon: input.near.lon,
          lat: input.near.lat,
          withinM: input.near.withinM ?? input.near.radiusM,
        }
  return { municipality: input.municipality, near, bbox: input.bbox, inMapView: input.inMapView }
}

/** セレクタ → DB フィルタの土台（都道府県の正規化と件数。名前の解決は `resolveSelector`）。 */
function selectorToFilter(input: SelectorInput, defaultLimit: number): SelectorResolution {
  const { names: prefectures, unknown } = normalizePrefectures(input.prefectures ?? [])
  if (unknown.length > 0) return { ok: false, error: unknownPrefectures(unknown) }
  const requested = Math.min(Math.max(input.limit ?? defaultLimit, 1), LIST_MAX_LIMIT)
  return {
    ok: true,
    requested,
    prefectures,
    names: { operators: nonEmptyNames(input.operators), routes: nonEmptyNames(input.routes) },
    area: areaInputOf(input),
    filter: {
      routeTypes: (input.routeTypes ?? []).filter((type) => ROUTE_TYPES.some((t) => t === type)),
      limit: requested,
    },
  }
}

/** 駅の集合が 0 件のとき（会社・路線の名前は解決済み＝条件の組合せに当てはまる駅が無い）。 */
const EMPTY_SELECTION_NOTE =
  '該当 0 件でした。会社・路線の名前は解決済みなので、条件（都道府県・市区町村・会社・路線・範囲）の組合せに当てはまる駅がありません。条件を緩めて呼び直すか、0 件だったことを伝えてください。'

/** 一覧・データセットの 0 件の説明（起点で絞ったときは、いちばん近い駅までの距離も）。 */
async function emptySelectionJa(filter: StationFilter, near: NearArea | null): Promise<string> {
  const nearestJa = near === null ? '' : await nearestListedJa(filter, near)
  return `${EMPTY_SELECTION_NOTE}${nearestJa}`
}

/** 会社・路線の名前を決められなかった → LLM 向けの構造化エラー（候補つき・図は作らない）。 */
type NamesErrorJa = {
  error: string
  hint: string
  problems: Extract<NameResolution, { ok: false }>['problems']
}

function namesError(resolution: Extract<NameResolution, { ok: false }>): NamesErrorJa {
  return { error: resolution.error, hint: resolution.hint, problems: resolution.problems }
}

/** 市区町村・起点の駅・範囲を決められなかった → LLM 向けの構造化エラー（候補つき・図は作らない・B2）。 */
type AreaErrorJa = {
  error: string
  hint: string
  problems: Extract<AreaInputResolution, { ok: false }>['problems']
}

function areaError(resolution: Extract<AreaInputResolution, { ok: false }>): AreaErrorJa {
  return { error: resolution.error, hint: resolution.hint, problems: resolution.problems }
}

/** 名前をどう読んだか（無ければ返却に載せない）。 */
function nameNotesOf(notes: readonly string[]): { nameNotes?: readonly string[] } {
  return notes.length > 0 ? { nameNotes: notes } : {}
}

/** 候補のうち、書かれた会社の駅ではないもの（「JR武生」の武生・「近鉄なんば」の難波）。無ければ空。 */
function outsiderNotesJa(
  outsiders: Outsiders | null,
  shown: readonly StationSummary[],
): readonly string[] {
  const stations = (outsiders?.stations ?? []).filter(({ grp }) =>
    shown.some((station) => station.grp === grp),
  )
  if (outsiders === null || stations.length === 0) return []
  const names = stations.map((station) => station.searchLabel ?? station.label).join('、')
  return [`次の駅は「${outsiders.company}」の駅ではなく、同じ名前の、ほかの会社の駅です：${names}`]
}

/**
 * ランキング・散布の絞り込み（正規化・名前の解決済み）。路線は利用者の呼ぶ路線（運行系統）の路線コードで
 * 絞る（`lines`）——法令上の路線（S12 の `routes`）はツールからは使わない（2026-10-08 L3）。
 */
type FigureFilters = {
  readonly prefectures: string[]
  readonly operators: string[]
  /** 会社の表示名（`operators` と同じ順・題と LLM への返却に使う・L4）。 */
  readonly operatorLabels: string[]
  readonly lines: LineRef[]
  readonly routeTypes: number[]
  /** 市区町村・範囲・起点の駅と半径（B2）。 */
  readonly area: ResolvedArea
  readonly nameNotes: readonly string[]
}

type ResolvedFigureFilters =
  | ({ readonly ok: true } & FigureFilters)
  | { readonly ok: false; readonly forLlm: HintErrorJa | NamesErrorJa | AreaErrorJa }

/** 図の絞り込み → DB の絞り込み（ランキング・散布で同じ・法令上の路線はツールからは使わない）。 */
function figureFilter(filters: FigureFilters): StationFilter {
  return {
    prefectures: filters.prefectures,
    operators: filters.operators,
    routeTypes: filters.routeTypes,
    lines: lineCodesOf(filters.lines),
    ...areaFilter(filters.area),
  }
}

/** 路線の参照 → 路線コード（SQL の条件 `line_cds`）。 */
function lineCodesOf(lines: readonly LineRef[]): number[] {
  return lines.map((line) => line.lineCd)
}

/** ランキング・散布の絞り込みの入力（2 つのツールで同じ）。 */
type FigureInput = AreaInput & {
  readonly prefectures?: readonly string[]
  readonly operators?: readonly string[]
  readonly routes?: readonly string[]
  readonly routeTypes?: readonly number[]
}

/**
 * ランキング・散布の絞り込みを正規化し、エリア（市区町村・起点の駅・範囲）と会社・路線の名前を解決する
 * （2 つのツールで同じ）。エリアを先に決める——決めた市区町村の都道府県が、同じ名前の路線を決める手がかりになる。
 * 地図の表示範囲（`viewport`）は、同じ名前を決めるのと、頼まれたとき（「このあたり」の `inMapView`・B3）に駅を絞るのに使う
 * （数の範囲で絞るのは `bbox`）。
 *
 * **呼ぶ側は、指標・年より先にこれを解く**（2026-11-13）。名前が決まらずに候補が返るときは、利用者に聞くしかない。
 * 指標・年の誤り（モデルが自分で直せる）を先に返すと、モデルは年を直した 2 回目でやっと候補を受け取り、
 * 2 回続けて断られたあとに候補の 1 本目を推測で選んだ（「東西線の駅で人口が増えているのは？」で 19 回中 4 回）。
 */
async function resolveFigureFilters(
  input: FigureInput,
  viewport: Viewport | null,
): Promise<ResolvedFigureFilters> {
  const { names: requested, unknown } = normalizePrefectures(input.prefectures ?? [])
  if (unknown.length > 0) return { ok: false, forLlm: unknownPrefectures(unknown) }
  const area = await resolveAreaInput(input, { prefectures: requested, viewport }, areaDeps())
  if (!area.ok) return { ok: false, forLlm: areaError(area) }
  const prefectures = [...area.prefectures]
  const names = await resolveNameFilters(
    { operators: input.operators, routes: input.routes, prefectures, viewport },
    routeNameDeps(),
  )
  if (!names.ok) return { ok: false, forLlm: namesError(names) }
  const routeTypes = (input.routeTypes ?? []).filter((type) => ROUTE_TYPES.some((t) => t === type))
  const operatorLabels = await labelsOfOperators(names.filters.operators)
  const nameNotes = [...area.notes, ...names.notes]
  return {
    ok: true,
    prefectures,
    ...names.filters,
    operatorLabels,
    routeTypes,
    area: area.area,
    nameNotes,
  }
}

/**
 * 該当が 0 件のとき LLM に返すもの。**図は作らない**——空の順位表・散布は、利用者には壊れた画面に見え、
 * 条件の取り違え（路線名の綴りなど）を隠してしまう（2026-10-07 B1・計画書 §6.4「空の図を出さない」）。
 * `nearestJa`＝起点で絞ったとき、いちばん近い駅までの距離（どこまで広げれば届くかを、モデルに計算させない・2026-12-25）。
 * `missing`＝推計が無くて入らなかった駅。当てはまる駅が全部そうなら（双葉町）、0 件とは言わせず、推計が無いと言わせる（2026-12-26）。
 */
function noFigureForLlm(
  subject: string,
  filters: FigureFilters,
  excludeLowN: boolean,
  nearestJa: string,
  missing: MissingProjection | null,
  response?: RankingResponse,
) {
  const range = response === undefined ? {} : rangeForLlm(response)
  const zeroJa = (range.outOfRange ?? 0) > 0 ? NO_FIGURE_IN_RANGE_HINT_JA : NO_FIGURE_HINT_JA
  const everyStation = missing?.everyStation === true
  const reasonJa = everyStation ? NO_PROJECTION_HINT_JA : zeroJa
  const whyJa = everyStation
    ? '条件に当てはまる駅には推計が無い'
    : '条件に当てはまる駅が 0 件だった'
  return {
    total: 0,
    noFigure: `${subject}：${whyJa}ので、図は出していません。`,
    conditions: {
      place: placeLabel({ prefectures: filters.prefectures, ...areaEcho(filters.area) }),
      prefectures: filters.prefectures,
      operators: filters.operatorLabels,
      routes: filters.lines.map((line) => line.name),
      routeTypes: filters.routeTypes.map(routeTypeLabel),
      excludeLowN,
      ...range,
    },
    hint: `${missing?.sentenceJa ?? ''}${reasonJa}${nearestJa}`,
    ...nameNotesOf(filters.nameNotes),
  }
}

/** 条件に当てはまる駅が、どれも推計の無い駅だったとき（前に、駅の名前と理由が付く）。 */
const NO_PROJECTION_HINT_JA = '推計が無いことと、その理由を利用者に伝えてください。'
const NO_FIGURE_HINT_JA =
  '条件（場所・会社・路線・事業者種別・⚠除外）の組合せに当てはまり、指標の値がある駅がありません。条件を緩めて呼び直すか、0 件だったことを利用者に伝えてください（「データが無い」とは言わない）。'
/** 値の範囲で 0 件になったとき（値が範囲の外の駅がある＝conditions.outOfRange が 1 以上・2026-12-12・PR-5）。 */
const NO_FIGURE_IN_RANGE_HINT_JA =
  '値の範囲（conditions.range）に当てはまる駅がありません（範囲の外の駅の数は conditions.outOfRange）。範囲を広げて呼び直すか、0 件だったことと範囲の外の駅の数を利用者に伝えてください（「データが無い」とは言わない）。'

type ResolvedSelector =
  | {
      readonly ok: true
      readonly filter: ListStationsFilter
      /** 起点と半径（0 件の説明に使う）。 */
      readonly near: NearArea | null
      readonly requested: number
      readonly nameNotes: readonly string[]
    }
  | { readonly ok: false; readonly error: HintErrorJa | NamesErrorJa | AreaErrorJa }

/**
 * セレクタ → DB フィルタ（検証のあと、エリアと会社・路線の名前を解決する・2026-10-07 B1 → L3 → B2）。
 * エリアを先に決める（決めた市区町村の都道府県が、同じ名前の路線を決める手がかりになる）。路線は路線コード
 * （`lines`）で絞る。地図の表示範囲（`viewport`）は同じ名前を決めるのと「このあたり」（`inMapView`・B3）に使い、
 * セレクタの `bbox`（数で範囲を絞る）とは別物。
 */
async function resolveSelector(
  input: SelectorInput,
  defaultLimit: number,
  viewport: Viewport | null,
): Promise<ResolvedSelector> {
  const base = selectorToFilter(input, defaultLimit)
  if (!base.ok) return base
  const area = await resolveAreaInput(
    base.area,
    { prefectures: base.prefectures, viewport },
    areaDeps(),
  )
  if (!area.ok) return { ok: false, error: areaError(area) }
  const prefectures = [...area.prefectures]
  const names = await resolveNameFilters({ ...base.names, prefectures, viewport }, routeNameDeps())
  if (!names.ok) return { ok: false, error: namesError(names) }
  const { operators, lines } = names.filters
  const filter = {
    ...base.filter,
    prefectures,
    operators,
    lines: lineCodesOf(lines),
    ...areaFilter(area.area),
  }
  const nameNotes = [...area.notes, ...names.notes]
  return { ok: true, filter, near: area.area.near, requested: base.requested, nameNotes }
}

/** 正規化済みフィルタ → 署名トークンに埋めるセレクタ（空の条件は載せない）。 */
function tokenSelectorOf(filter: ListStationsFilter, requested: number): DatasetSelector {
  const nonEmpty = <T>(values: readonly T[] | undefined): T[] | undefined =>
    values !== undefined && values.length > 0 ? [...values] : undefined
  return {
    prefectures: nonEmpty(filter.prefectures),
    municipality: filter.municipality,
    operators: nonEmpty(filter.operators),
    routes: nonEmpty(filter.routes),
    routeTypes: nonEmpty(filter.routeTypes),
    lines: nonEmpty(filter.lines),
    bbox: filter.bbox === undefined ? undefined : { ...filter.bbox },
    near: filter.near === undefined ? undefined : { ...filter.near },
    limit: requested,
  }
}

/** 指標の解決失敗 → LLM 向けの構造化エラー（次の一手を hint で示す）。 */
function metricError(resolution: Extract<MetricResolution, { ok: false }>): {
  error: string
  hint: string
  didYouMean: readonly string[]
} {
  return { error: resolution.error, hint: resolution.hint, didYouMean: resolution.didYouMean }
}

/** 解決時の補正・既定の説明をまとめる（無ければ undefined＝返却に含めない）。 */
function resolutionNote(...notes: readonly (string | null)[]): string | undefined {
  const merged = notes.filter((note): note is string => note !== null && note.length > 0)
  return merged.length > 0 ? merged.join('・') : undefined
}

/** ハザードを調べる地点（駅 grp か緯度経度）。駅なら座標と呼び名を DB から解決する。 */
async function resolveHazardTarget(input: {
  grp?: string
  lon?: number
  lat?: number
  placeJa?: string
}): Promise<{ lon: number; lat: number; placeJa: string } | HintErrorJa> {
  if (input.grp !== undefined) {
    const station = await stationByGrp(input.grp)
    if (station === null)
      return {
        error: `駅が見つかりません: ${input.grp}`,
        hint: 'searchStations で grp を取り直してください。',
      }
    return { lon: station.lon, lat: station.lat, placeJa: input.placeJa ?? station.label }
  }
  if (input.lon === undefined || input.lat === undefined) {
    return {
      error: '地点を特定できません',
      hint: '駅なら grp を、任意地点なら lon と lat の両方を指定してください。',
    }
  }
  return { lon: input.lon, lat: input.lat, placeJa: input.placeJa ?? 'この地点' }
}

/**
 * 駅一覧 → LLM 向けの要約（**識別子と位置だけ**・値は返さない・§5.3）。
 * 件数が要求上限に達したら truncated（全域を返した保証が無いことを LLM に伝える）。
 */
function listStationsForLlm(
  stations: Awaited<ReturnType<typeof listStations>>,
  requested: number,
  nameNotes: readonly string[],
  note?: string,
) {
  return {
    count: stations.length,
    truncated: stations.length >= requested,
    ...(note === undefined ? {} : { note }),
    ...nameNotesOf(nameNotes),
    stations: stations.map((station) => ({
      grp: station.grp,
      name: station.label,
      prefecture: station.prefecture,
      municipality: station.municipality,
      lon: station.lon,
      lat: station.lat,
      ...distanceOf(station.distM),
    })),
  }
}

/**
 * 列解決の失敗 → LLM 向けの構造化エラー（ok を落として次の一手だけ渡す）。確定できない指定が 2 つ以上なら、
 * 指定ごとの失敗（problems）も渡す——全部を直して 1 回で呼び直せる（2026-12-13）。
 */
function columnsError(result: DatasetColumnsError): {
  error: string
  hint: string
  didYouMean: readonly string[]
  problems?: readonly DatasetColumnProblem[]
} {
  return {
    error: result.error,
    hint: result.hint,
    didYouMean: result.didYouMean,
    ...(result.problems === undefined ? {} : { problems: result.problems }),
  }
}

/** include_hazard の結合結果（事前計算テーブル由来・欠けは missing に列挙）。 */
type HazardJoin = {
  readonly cellsByGrp: ReadonlyMap<string, Readonly<Record<string, string | number>>>
  readonly missing: readonly string[]
  readonly version: number | null
  readonly computedAt: string | null
}

/** 駅別ハザードサマリを CSV セルの形で引く（≤2000 駅・RPC は 500 件ずつ合流）。 */
async function hazardJoinFor(stations: readonly StationListItem[]): Promise<HazardJoin> {
  const grps = stations.map((station) => station.grp)
  const rows = await stationHazardSummaries(grps)
  const cellsByGrp = new Map(rows.map((row) => [row.grp, hazardCsvCells(row.summary)]))
  return {
    cellsByGrp,
    missing: grps.filter((grp) => !cellsByGrp.has(grp)),
    version: rows[0]?.version ?? null,
    computedAt: rows[0]?.computedAt ?? null,
  }
}

/** 指標の値にハザード列を継ぎ足す（未計算の駅はハザード列だけ空欄になる）。 */
function withHazardValues(values: DatasetValues, hazard: HazardJoin): DatasetValues {
  const merged: Record<string, Record<string, string | number>> = {}
  for (const [grp, cells] of hazard.cellsByGrp) {
    merged[grp] = { ...(values[grp] ?? {}), ...cells }
  }
  return { ...values, ...merged }
}

/** include_hazard の注意書き（黙って合成させない・§5.3 ③）。 */
function hazardJoinNotes(hazard: HazardJoin): readonly string[] {
  const notes = [
    `ハザード列（hazard_*）は事前計算（version ${hazard.version ?? '?'}・${hazard.computedAt ?? '?'} 時点）。レベルは順序尺度で足し算できない。none は図上の該当なし・*_uncovered=1 は区域図なし（安全とは言えない）。`,
  ]
  if (hazard.missing.length > 0) {
    notes.push(`ハザード未計算の駅 ${hazard.missing.length} 件（該当列は空欄）`)
  }
  return notes
}

/** グループ要約 → LLM 向けの圧縮形（該当なし・近接なし・図ありは省く＝500 駅でも軽く）。 */
function compactGroupForLlm(
  each: HazardGroupSummary,
): { level: string; worstJa?: string; nearby?: true; uncovered?: true } | undefined {
  if (each.level === 'none' && !each.nearby && !each.uncovered) return undefined
  return {
    level: each.level,
    ...(each.worstJa === null ? {} : { worstJa: each.worstJa }),
    ...(each.nearby ? { nearby: true as const } : {}),
    ...(each.uncovered ? { uncovered: true as const } : {}),
  }
}

/** 駅別ハザード一括 → LLM 向けの要約（限界と出典を**必ず**同梱・§5.3 ③）。 */
function hazardSummaryBulkForLlm(requested: readonly string[], rows: readonly StationHazardRow[]) {
  const found = new Set(rows.map((row) => row.grp))
  const missing = requested.filter((grp) => !found.has(grp))
  return {
    version: rows[0]?.version ?? null,
    computedAt: rows[0]?.computedAt ?? null,
    count: rows.length,
    ...(missing.length > 0 ? { missingCount: missing.length, missing: missing.slice(0, 20) } : {}),
    stations: rows.map(({ summary }) => {
      const hazards: Record<string, NonNullable<ReturnType<typeof compactGroupForLlm>>> = {}
      for (const group of SUMMARY_HAZARD_GROUPS) {
        const compact = compactGroupForLlm(summary.groups[group])
        if (compact !== undefined) hazards[group] = compact
      }
      return {
        grp: summary.grp,
        level: summary.level,
        evacuation: summary.evacuation,
        elevM: summary.elevationM,
        ...(Object.keys(hazards).length > 0 ? { hazards } : {}),
      }
    }),
    limitationsJa: HAZARD_SUMMARY_LIMITATIONS_JA,
    sources: hazardSummarySources(),
  }
}

/** 注意だけのフラグ列の key（除外用と違う値列だけ・2025 年の人口の参考値など）。どの値の印かを、列の対応で言う。 */
function noticeFlagForLlm(column: DatasetColumnsOk['columns'][number]): { noticeFlag?: string } {
  const { noticeFlagKey } = column
  return noticeFlagKey === null || noticeFlagKey === column.reliabilityFlagKey
    ? {}
    : { noticeFlag: noticeFlagKey }
}

/**
 * データセット生成 → LLM 向けの要約（**スキーマとプレビューだけ**・値は URL の CSV に・§5.3）。
 * notes に「既定で埋めた事実」「欠損・フラグ」「見つからない grp」を全部載せる——黙って使わせない。
 */
function buildDatasetForLlm(args: {
  stations: readonly StationListItem[]
  values: DatasetValues
  resolved: DatasetColumnsOk
  hazard: HazardJoin | null
  shape: DatasetShape
  urls: { url: string; metaUrl: string; expiresAtMs: number }
  truncated: boolean
  extraNotes: readonly string[]
}) {
  const { stations, values, resolved, hazard, shape } = args
  const hazardColumns = hazard === null ? [] : HAZARD_DATASET_COLUMNS
  const csvColumns = [...resolved.columns, ...hazardColumns]
  return {
    stationCount: stations.length,
    rowCount: datasetRowCount(stations, values, csvColumns, shape),
    shape,
    truncated: args.truncated,
    url: args.urls.url,
    metaUrl: args.urls.metaUrl,
    expiresAt: new Date(args.urls.expiresAtMs).toISOString(),
    columns: [
      ...resolved.columns.map((column) => ({
        key: column.key,
        role: column.role,
        label: column.labelJa,
        unit: column.unit,
        year: column.year,
        yearBase: column.yearBase,
        radiusM: column.radiusM,
        flag: column.reliabilityFlagKey,
        ...noticeFlagForLlm(column),
      })),
      ...hazardColumns.map((column) => ({
        key: column.key,
        role: column.role,
        label: column.labelJa,
        unit: column.unit,
        year: null,
        yearBase: null,
        radiusM: null,
        flag: null,
      })),
    ],
    preview: datasetPreview(stations, values, csvColumns, shape),
    notes: [
      ...resolved.notes,
      ...passengerColumnNotes(resolved.columns, shape),
      ...provisionalColumnNotes(resolved.columns),
      ...noProjectionNotes(resolved.columns, stations, values),
      ...datasetNotes(stations, values, csvColumns),
      ...(hazard === null ? [] : hazardJoinNotes(hazard)),
      ...args.extraNotes,
    ],
  }
}

/**
 * 中古マンションの回は半径を渡さない（2026-12-11）。値は最寄駅ごとの取引で半径に依らないのに、`radius: 1000` を渡すと
 * 「くぬぎ山駅周辺（半径1km）の中古マンションの平均価格は…」と答えた。ほかのカテゴリの結果は今までどおり。
 */
function radiusForLlm(category: Category | undefined, resolved: RadiusM): { radius?: RadiusM } {
  return category === 'condo' ? {} : { radius: resolved }
}

/** 読み方（人口のタブの回・中古マンションの回だけ）。ほかの回には添えない。 */
function readingForLlm(
  station: StationRow,
  category: Category | undefined,
  effect: StationDetailEffect,
  futureOnly: boolean,
): { reading?: string } {
  if (category === 'condo') return { reading: condoReadingJa(station.label, effect.detail) }
  const reading = isPopulationTab(effect.category)
    ? stationPopulationReadingJa(effect, futureOnly)
    : ''
  return reading === '' ? {} : { reading }
}

/**
 * 人口のタブの読み方：将来の人口を聞かれたときの最初の 1 文（将来を聞く回だけ）→ 2025 年の人口の断りの添え方 → 年齢の読み方。これからの
 * 人口だけを聞く回には断りの添え方を渡さない（`future-question.ts`）が、推計の無い駅では渡す——答えが、実績（2025 年の人口）になる。
 */
function stationPopulationReadingJa(effect: StationDetailEffect, futureOnly: boolean): string {
  const { category, detail, radiusM } = effect
  const asksFuture = futureOnly || category === 'population_forecast'
  const showsMade = !futureOnly || isWithoutProjection(detail, radiusM)
  return [
    asksFuture ? stationFutureJa(detail, radiusM) : '',
    showsMade ? provisionalPopulationGuideJa(effect) : '',
    showsAgeStructure(effect) ? AGE_STRUCTURE_READING_JA : '',
  ].join('')
}

/**
 * 駅詳細 → LLM 向けの要約（パネル要約と同じ文字列を通す）。
 * run の返り型を明示するために関数へ切り出してある（分岐と型推論の分離）。
 */
function stationDetailForLlm(
  station: StationRow,
  resolved: RadiusM,
  category: Category | undefined,
  effect: StationDetailEffect,
  futureOnly: boolean,
) {
  return {
    grp: station.grp,
    name: station.label,
    prefecture: station.prefecture,
    operators: station.operators,
    ...radiusForLlm(category, resolved),
    category: category ?? 'passenger',
    summary: summarizePanels(panelsForStationDetail(effect)),
    ...readingForLlm(station, category, effect, futureOnly),
  }
}

/** 人口タブを出したか（人口の推移・年齢別の人口・増減率の表）。 */
function isPopulationTab(category: StationDetailEffect['category']): boolean {
  return category === 'population' || category === 'population_forecast'
}

/** 人口タブに、年齢別の人口の図があるか（出した半径の年齢が無い駅もある・2020 年に人がいなかった双葉など）。 */
function showsAgeStructure({ detail, radiusM }: StationDetailEffect): boolean {
  return ageStructurePanel(detail, radiusM) !== null
}

/** 参考値の駅の断り（「この駅の周りは…」）には駅名を付ける——2 駅を比べる答えで、どの駅のことか分からなくなる。ほかの駅は無し。 */
function stationOfJa(labelJa: string, noteJa: string): { ofJa?: string } {
  return isAboutOneStation(noteJa) ? { ofJa: `${labelJa}の周りの` } : {}
}

/** 出した半径の人口に、割り振って作った年（2025 年）の値があれば、その添え方（無ければ空）。参考値の駅は、参考値であることまで。 */
function provisionalPopulationGuideJa(effect: StationDetailEffect): string {
  const { label } = effect.detail.station
  const series = seriesAt(effect.detail, 'pop', effect.radiusM)
  const guides = (series?.points ?? []).flatMap(({ key, value, flagged }) => {
    const provisional = value === null ? null : provisionalOfKey(key)
    const noteJa = provisionalNoteJa(requireEntry(key), flagged)
    if (provisional === null || noteJa === null) return []
    const valueJa = formatWithUnit(value, 'int', series?.unit ?? null)
    const target = { valueJa, ...stationOfJa(label, noteJa) }
    return [provisionalValueGuideJa({ ...provisional, noteJa }, target)]
  })
  return guides.join('')
}

/** プロフィールの 1 項目 → LLM 向け（値と位置は整形済みの文字列のまま・順位を作らせない）。 */
function profileItemForLlm(profile: StationProfile, item: ProfileItem) {
  return {
    name: item.labelJa,
    when: item.periodJa,
    value: item.valueJa,
    ...(item.flagged ? { flagged: true as const } : {}),
    ...(item.positions.length > 0 ? { positions: item.positions.map((each) => each.labelJa) } : {}),
    ...profileNoteForLlm(profile, item),
  }
}

type ProfileItem = StationProfile['sections'][number]['items'][number]

/**
 * 項目の注記。割り振って作った 2025 年の人口には、答えへの添え方を続ける——答え方（`answerGuide`）の先頭に置くと、「どんなエリア？」の
 * 答えが、聞かれていない人口の数を毎回言うようになった（2026-12-24）。値の横なら、数を書いた回だけ添える。作り方の注記は人口の数の行だけに
 * ある（増減の行には無い・`domain/profile/build.ts`）ので、注記のある行だけを見ればよい。性格の目安の根拠はいつも 1km圏の人口なので、
 * ほかの半径のプロフィールでは、その数も同じだと言う。
 */
function profileNoteForLlm(profile: StationProfile, item: ProfileItem): { note?: string } {
  const { station, character, radiusM } = profile
  const { key, noteJa } = item
  if (noteJa === null) return {}
  const provisional = provisionalOfKey(key)
  if (provisional === null) return { note: noteJa }
  const basisJa = radiusM === character.radiusM ? '' : '・性格の目安の根拠の人口'
  // 添える文字は注記の文のまま（参考値の駅なら「…参考値」まで入る）
  const target = { valueJa: `${item.valueJa}${basisJa}`, ...stationOfJa(station.label, noteJa) }
  return { note: `${noteJa}${provisionalValueGuideJa({ ...provisional, noteJa }, target)}` }
}

/** 災害の要約 → LLM 向け（事前計算・「もし起きたら」・「安全」と言わない）。 */
function profileHazardForLlm(hazard: StationProfile['hazard']) {
  if (hazard === null)
    return { headline: '災害の要約がありません（安全という意味ではありません）。' }
  return {
    level: hazard.level,
    headline: hazard.headlineJa,
    ...(hazard.hitsJa.length > 0 ? { hits: hazard.hitsJa } : {}),
    ...(hazard.nearbyJa.length > 0 ? { nearby: hazard.nearbyJa } : {}),
    ...(hazard.uncoveredJa.length > 0 ? { uncoveredMaps: hazard.uncoveredJa } : {}),
    caveat: hazard.caveatJa,
  }
}

/**
 * プロフィールの答え方（LLM 向け・返却に同梱する）。**システムプロンプトには書かない**——2026-10-09 B4 の評価で、
 * この答え方をシステムプロンプトに足すと、関係の無い「この区で人口が増えている駅は？」（地図の中心の区で答える問）が
 * 地図の範囲（inMapView）で絞るようになった（3 回中 3 回。プロンプトから外すと 3 回とも区で答える）。
 * 答え方が要るのはこのツールを呼んだあとだけなので、結果と一緒に渡す（`renderMap` の howToJa と同じ）。
 */
export const PROFILE_ANSWER_GUIDE_JA =
  '答え方：性格の目安（character.type の語のまま。「業務地型」「混在型」「住宅地型」「低密度」を言い換えて別の型名を作らない）→ ' +
  '目立つ位置（上位・下位に大きく寄ったものを 2〜3 個。positions の言い方のまま）→ 災害（hazard.headline を「もし起きたら」の話として一言・「安全」と言わない）→ ' +
  '見ていないこと（notCovered から 2〜3 個）の順に、箇条書きにせず 3〜4 文の短い段落で。' +
  '性格と位置はサーバが決めたもの——判定し直したり順位を作ったりしない。「上位」は値が大きい側で、良し悪しではない（地価の上位＝高い）。' +
  'このデータに無い事実（商業施設・名所・再開発・治安・学校・街の雰囲気など）は、知っていても書かない。' +
  'データに無い評価（「人気」「注目されている」「住みやすい」「便利」など）も足さない——言えるのは値と位置までで、良し悪しは利用者が決める。'

/**
 * 駅周辺のプロフィール → LLM 向けの要約（2026-10-09 B4）。性格の目安・位置・注記は**サーバが決めた文字列のまま**渡す——
 * LLM に型を判定させたり順位を数えさせたりしない（計画書 §11）。見ていないことも同梱し、本文に書かせる。
 */
function stationProfileForLlm(profile: StationProfile, radiusNote: string | null) {
  const { station, character } = profile
  return {
    grp: station.grp,
    name: station.label,
    prefecture: station.prefecture,
    municipality: station.municipality,
    radius: `${radiusLabel(profile.radiusM)}圏`,
    ...(radiusNote === null ? {} : { note: radiusNote }),
    character: { type: character.labelJa, meaning: character.summaryJa, basis: character.basisJa },
    positionsLegend: profile.positionsLegendJa,
    sections: profile.sections.map((section) => ({
      title: section.titleJa,
      items: section.items.map((item) => profileItemForLlm(profile, item)),
    })),
    hazard: profileHazardForLlm(profile.hazard),
    notCovered: profile.notCoveredJa,
    notes: profile.notesJa,
    sources: profile.sources.map((each) => each.source),
    answerGuide: PROFILE_ANSWER_GUIDE_JA,
  }
}

/**
 * LLM に返す「どの路線で絞ったか」。引数 `routes` と同じ名前で、利用者の呼ぶ路線（運行系統）の名前を返す——
 * ツールは法令上の路線（応答の `routes`）を使わない（2026-10-08 L3）。
 */
function routeNamesForLlm(response: { readonly lines: readonly LineRef[] }): string[] {
  return response.lines.map((line) => line.name)
}

/** 起点からの距離（サーバが整形・近傍で絞ったときだけ。AI に距離を作らせない・B2）。 */
function distanceOf(distM: number | undefined): { readonly distance?: string } {
  return distM === undefined ? {} : { distance: distanceLabel(distM) }
}

/** LLM に渡す順位の行（上位 10）。 */
const LLM_RANK_ROWS = 10

function shownRows(response: RankingResponse): RankingResponse['rows'] {
  return response.rows.slice(0, LLM_RANK_ROWS)
}

/** 行の注意の印の意味（渡す行に印があるときだけ・2026-11-25）。印が無ければ返却は以前と同じ。 */
function noticeForLlm(response: RankingResponse): { notice?: string } {
  const noticed = shownRows(response).some((row) => row.noticed === true)
  return noticed && response.noticeJa !== undefined ? { notice: response.noticeJa } : {}
}

type RankingRow = RankingResponse['rows'][number]

/**
 * 行の起点からの距離と値の添え書き（共通 API の言い方のまま・2026-12-12・PR-5）。距離は近傍で絞ったときだけ（以前と同じ文字列・
 * 同じ `distanceLabel`）、添え書き（「208件・平均築31.3年」）は 70㎡換算の行だけ（D-12）。
 */
function rowExtrasForLlm(row: RankingRow): { distance?: string; note?: string } {
  return {
    ...(row.distanceJa === undefined ? {} : { distance: row.distanceJa }),
    ...(row.noteJa === undefined ? {} : { note: row.noteJa }),
  }
}

/** 並べ方。近い順なら `sort`（近い順の order は同じ距離の駅の並びにしか効かないので載せない）。 */
function orderForLlm(
  dir: 'asc' | 'desc',
  response: RankingResponse,
): { order?: 'asc' | 'desc'; sort?: 'distance' } {
  return response.sort === 'distance' ? { sort: 'distance' } : { order: dir }
}

/** 値の範囲（指定したときだけ）：「6,000 万円以下」と、値が範囲の外の駅の数（一覧に無い）。 */
function rangeForLlm(response: RankingResponse): { range?: string; outOfRange?: number } {
  const { bounds } = response
  return bounds === undefined
    ? {}
    : { range: bounds.labelJa, outOfRange: response.outOfBoundsCount ?? 0 }
}

/** 70㎡換算の順位の添え方の例（先頭の行の「荒川区役所前 5,780 万円（17件・平均築21.4年）」・添え書きが無ければ null）。 */
function condoExampleJa(response: RankingResponse): string | null {
  const top = shownRows(response)[0]
  if (top === undefined || top.noteJa === undefined) return null
  return `${top.name} ${top.formatted} ${response.metric.unit ?? ''}（${top.noteJa}）`
}

/** 図に使う指標（key と、答えでの呼び名）。 */
type FigureMetric = { readonly key: string; readonly metricJa: string }

/**
 * 作り方の断りの添え方（割り振って作った 2025 年の人口・増減率を使う順位と散布だけ・2026-12-23・計画 261222 §8）。文はカタログのまま。
 * ほかの順位と散布の返却は以前と同じ。
 */
function provisionalReadingJa(metrics: readonly FigureMetric[]): string {
  const [first] = metrics.flatMap(({ key, metricJa }) => {
    const provisional = provisionalOfKey(key)
    if (provisional === null) return []
    const periodJa = periodOf(requireEntry(key))
    return [provisionalFigureReadingJa(provisional, { metricJa, periodJa })]
  })
  return first ?? ''
}

/** 指標の呼び名（「1km圏の人口増減率」・期間は付けない）。半径を言わないと、市区町村の値と読める（独立した点検）。 */
function metricNameJa(key: string): string {
  const entry = requireEntry(key)
  return `${aroundJa(entry)}${baseMetricLabel(entry.baseMetric)}`
}

/** 散布の 2 軸の呼び名。2 つの期間の同じ指標（同じ半径）を比べる回は同じ名前になるので、「横軸の」「縦軸の」を付ける。 */
function axisMetrics(xKey: string, yKey: string): readonly FigureMetric[] {
  const [x, y] = [metricNameJa(xKey), metricNameJa(yKey)]
  const [ofX, ofY] = x === y ? ['横軸の', '縦軸の'] : ['', '']
  return [
    { key: xKey, metricJa: `${ofX}${x}` },
    { key: yKey, metricJa: `${ofY}${y}` },
  ]
}

/** 人口の順位の読み方：答えの最初の 1 文（頼まれた向きの駅が無いこと・終わりの 1 文も渡す順位なら、いちばんの駅）と、終わりの 1 文。 */
function populationReadingJa(response: RankingResponse, asked: RankAsked): string {
  const { key } = response.metric
  const madeJa = provisionalReadingJa([{ key, metricJa: metricNameJa(key) }])
  const topJa = madeJa === '' ? '' : topStationJa(response, asked)
  return `${noneChangedJa(response, asked) || topJa}${madeJa}`
}

/**
 * 答えるときの読み方（関係する順位だけ・2026-12-12・PR-5・計画 §7.1）：70㎡換算の順位は値の読み方（物件の価格ではない・件数と
 * 平均築年数を先頭の行の例で添える・安い順は築年数に触れる）、起点で絞った順位は距離の読み方（直線距離・所要時間ではない）、
 * 増減率で頼まれた向きの駅が無い順位はそのこと、2025 年の人口の順位は、いちばんの駅と、いつの値か・作り方（答えの最初と終わりの
 * 1 文ずつ・2026-12-24・261222 PR-3・`ranking-lead.ts`・`provisional-guide.ts`）。ほかの順位の返却は以前と同じ。
 */
function rankingReadingForLlm(
  response: RankingResponse,
  asked: RankAsked,
): {
  reading?: string
  distanceNote?: string
} {
  const cheapFirst = asked.order === 'asc' && response.sort !== 'distance'
  const condo = { exampleJa: condoExampleJa(response), cheapFirst }
  const { key } = response.metric
  const reading =
    key === CONDO_KEYS.price ? condoRankingReadingJa(condo) : populationReadingJa(response, asked)
  return {
    ...(reading === '' ? {} : { reading }),
    ...(response.near === null ? {} : { distanceNote: DISTANCE_NOTE_JA }),
  }
}

/** ランキング → LLM 向けの要約（上位 10 行に絞る）。 */
function rankingForLlm(
  resolvedKey: string,
  note: string | undefined,
  asked: RankAsked,
  response: RankingResponse,
  nameNotes: readonly string[],
  missing: MissingProjection | null,
) {
  return {
    metric: response.metric.labelJa,
    resolvedMetric: resolvedKey,
    note,
    ...nameNotesOf(nameNotes),
    unit: response.metric.unit,
    place: placeLabel(response),
    prefectures: response.prefectures,
    operators: displayOperators(response.operators, response.operatorLabels),
    routes: routeNamesForLlm(response),
    routeTypes: response.routeTypes.map(routeTypeLabel),
    ...orderForLlm(asked.order, response),
    ...rangeForLlm(response),
    total: response.total,
    ...(missing === null ? {} : { missingStations: missing.sentenceJa }),
    rows: shownRows(response).map((row) => ({
      rank: row.rank,
      name: row.name,
      prefecture: row.prefecture,
      value: row.formatted,
      flagged: row.flagged,
      ...rowExtrasForLlm(row),
      ...(row.noticed === true ? { noticed: true } : {}),
    })),
    ...noticeForLlm(response),
    ...rankingReadingForLlm(response, asked),
  }
}

/** 散布 → LLM 向けの要約（点は数だけ・座標は渡さない）。 */
function growthForLlm(
  xKey: string,
  yKey: string,
  note: string | undefined,
  response: GrowthResponse,
  nameNotes: readonly string[],
) {
  const reading = provisionalReadingJa(axisMetrics(xKey, yKey))
  return {
    x: response.x.labelJa,
    y: response.y.labelJa,
    resolvedMetrics: { x: xKey, y: yKey },
    note,
    ...nameNotesOf(nameNotes),
    place: placeLabel(response),
    prefectures: response.prefectures,
    operators: displayOperators(response.operators, response.operatorLabels),
    routes: routeNamesForLlm(response),
    routeTypes: response.routeTypes.map(routeTypeLabel),
    pointCount: response.points.length,
    clusterCount: response.clusterCount,
    excludedLowN: response.excludedLowN,
    ...(reading === '' ? {} : { reading }),
  }
}

/**
 * 応答 → LLM 向けの要約。**パネルと同じ文字列だけを渡す**（本文とカードがズレない）。
 * `coverageNotesJa` を削らないのは、「白＝安全ではない」を LLM に忘れさせないため（§7.5-2）。
 */
function hazardSummaryForLlm(point: HazardPointResponse) {
  return {
    placeJa: point.point.placeJa,
    meshCode: point.mesh.code,
    level: point.verdict.level,
    headlineJa: point.verdict.headlineJa,
    evacuation: point.verdict.evacuation,
    certainty: point.certainty,
    elevMeanM: point.terrain.elevMeanM,
    hazards: point.hazards.map((item) => ({
      labelJa: item.labelJa,
      valueJa: item.valueJa,
      level: item.level,
      source: item.source,
    })),
    rivers: point.rivers.slice(0, MAX_RIVERS_FOR_LLM),
    reasonsJa: point.verdict.reasonsJa.slice(0, MAX_REASONS_FOR_LLM),
    coverageNotesJa: point.coverageNotesJa,
    notesJa: point.notesJa,
    disclaimerJa: point.disclaimerJa,
  }
}

/**
 * アラートの応答 → LLM 向けの要約。
 * **`limitationsJa` を削らない**——「レベル2相当」を「レベル4は出ていない」と読ませないための 1 文で、
 * これを落とすと誤った安心を作る（§7.5）。
 */
function alertSummaryForLlm(alerts: HazardAlertsResponse) {
  return {
    placeJa: alerts.placeJa,
    areaJa: alerts.area === null ? null : alerts.area.areas.map((area) => area.nameJa).join('・'),
    municipalityJa: alerts.area?.municipalityJa ?? null,
    alertLevel: alerts.alertLevel,
    level: alerts.level,
    headlineJa: alerts.headlineJa,
    warnings: alerts.warnings.map((warning) => ({
      nameJa: warning.nameJa,
      alertLevel: warning.alertLevel,
      statusJa: warning.statusJa,
      areaJa: warning.areaJa,
      detailJa: warning.detailJa,
    })),
    // 指定河川洪水予報（氾濫危険情報など）。**河川名を落とさない**——いちばん具体的な情報なので。
    floodForecasts: alerts.floodForecasts,
    // 生の ISO ではなく**読める形**で渡す（そのまま本文に出るので）。
    reportedAtJa: reportedAtJa(alerts.reportedAt),
    limitationsJa: alerts.limitationsJa,
    notesJa: alerts.notesJa,
    disclaimerJa: alerts.disclaimerJa,
  }
}

/** 警報の場所を名前で決められなかった → LLM 向け（候補つき）。画面には注意書きのカードを出す。 */
type AlertPlaceErrorJa = {
  readonly error: string
  readonly hint: string
  readonly problems: readonly AreaProblem[]
}

const ALERT_PLACE_HINT_JA =
  'problems を見て、候補があればそれで呼び直し、決められなければどこか利用者に聞いてください（推測で選ばない）。'

/** 名前で場所を決められなかったとき：モデルには問題、画面には「調べていません」と注意書きのカード。 */
function unlocatedResult(
  placeJa: string,
  problem: AreaProblem,
  screenNoteJa: string,
): ToolRunResult<AlertPlaceErrorJa> {
  return {
    effects: [{ kind: 'hazardAlerts' as const, alerts: unlocatedAlerts(placeJa, screenNoteJa) }],
    forLlm: { error: '場所を決められません', hint: ALERT_PLACE_HINT_JA, problems: [problem] },
  }
}

/** 名前の索引（全区域・全駅。どちらもサーバの中で 1 時間持つ・エリアの要約と同じもの）。 */
async function alertPlaceIndexes() {
  const deps = summaryAreasDeps()
  const [admin, stations] = await Promise.all([deps.adminIndex(), deps.stationIndex()])
  return { admin, stations }
}

/** 決めた場所の「今」（市区町村も駅も発表区域で直接・駅は駅の位置に印・駅の市区町村が分からなければ地点で）。 */
async function alertsEffectOf(place: Exclude<AlertPlace, { kind: 'none' }>) {
  const now = Date.now()
  const { placeJa } = place
  if (place.kind === 'municipality') {
    const alerts = await hazardAlertsInMunicipality({ code: place.code, placeJa, now })
    return { kind: 'hazardAlerts' as const, alerts, mapCenter: place.center }
  }
  const point = { lon: place.lon, lat: place.lat }
  const alerts =
    place.code === null
      ? await hazardAlertsAt({ ...point, placeJa, now })
      : await hazardAlertsInMunicipality({ code: place.code, placeJa, now, point })
  return { kind: 'hazardAlerts' as const, alerts }
}

/**
 * 名前（placeJa）だけで呼ばれたときの「今」（2026-10-15・`docs/261001_fix_user_feedback_ui.md` §6.23）。
 * 決まらなければ、モデルには候補を返して聞き返させ、**画面には注意書きのカードを必ず出す**（「避難した方がいい？」の
 * 答えの画面から、市町村の避難情報に従う旨を落とさない）。索引が読めないときも同じ。
 */
async function alertsByName(
  placeJa: string,
  viewport: Viewport | null,
): Promise<ToolRunResult<AlertPlaceErrorJa | ReturnType<typeof alertSummaryForLlm>>> {
  const indexes = await alertPlaceIndexes().catch(() => null)
  if (indexes === null) {
    const problem = {
      input: placeJa,
      problem: '場所の一覧を読めませんでした（一時的な不調の可能性があります）。',
    }
    return unlocatedResult(
      placeJa,
      problem,
      '場所の一覧を読めず、いまの発表を調べていません。少し時間をおいて聞いてください。',
    )
  }
  const place = resolveAlertPlace(placeJa, viewport, indexes)
  if (place.kind === 'none') return unlocatedResult(placeJa, place.problem, place.screenNoteJa)
  const effect = await alertsEffectOf(place)
  return {
    effects: [effect],
    forLlm: { ...alertSummaryForLlm(effect.alerts), ...nameNotesOf(place.notes) },
  }
}

/**
 * 避難先 → LLM 向けの要約（同 §8.5）。
 *
 * **`limitationsJa` を削らない**——「開設されているとは限らない」「直線距離である」
 * 「指定避難所ではない」の 3 つは、落ちた瞬間に誤解が生まれる（§11 リスク 10）。
 * 距離・方角・区域との重なりは**サーバが作った日本語**をそのまま渡す（LLM に計算させない）。
 */
function evacuationSummaryForLlm(evacuation: HazardEvacuationResponse) {
  return {
    placeJa: evacuation.point.placeJa,
    forDisasterJa: evacuation.forDisasterJa,
    siteKindJa: evacuation.siteKindJa,
    headlineJa: evacuation.headlineJa,
    sites: evacuation.sites.map((site) => ({
      nameJa: site.nameJa,
      addressJa: site.addressJa,
      distanceJa: site.distanceJa,
      bearingJa: site.bearingJa,
      hazardAreaJa: site.hazardAreaJa,
      hazardAreaDetailJa: site.hazardAreaDetailJa,
      elevationM: site.elevationM,
      remarksJa: site.remarksJa,
      disastersJa: site.disastersJa,
    })),
    notesJa: evacuation.notesJa,
    limitationsJa: evacuation.limitationsJa,
    disclaimerJa: evacuation.disclaimerJa,
  }
}

/**
 * 脱出方向 → LLM 向けの要約（同 §8.6）。
 *
 * **`limitationsJa` を削らない**——直線距離であること・移動が安全とは限らないことが落ちると、
 * 方向と距離だけが独り歩きして**経路案内**になる。方向も距離もサーバが作った文字列を渡す。
 */
function escapeSummaryForLlm(escape: HazardEscapeResponse) {
  return {
    placeJa: escape.point.placeJa,
    forDisasterJa: escape.forDisasterJa,
    inside: escape.inside,
    headlineJa: escape.headlineJa,
    direction:
      escape.direction === null
        ? null
        : {
            bearingJa: escape.direction.bearingJa,
            distanceJa: escape.direction.distanceJa,
          },
    notesJa: escape.notesJa,
    limitationsJa: escape.limitationsJa,
    disclaimerJa: escape.disclaimerJa,
  }
}

/**
 * 全ツールの純粋定義。キーは Gemini のツール名（camelCase）。
 * ⚠ MCP のツール名（snake_case・ASCII 制約）への写像は PR-2 のアダプタが持つ——
 * ここに二重の名前を置かない。
 */
export const TOOL_SPECS = {
  /** 駅名 → 候補駅（grp を得る起点）。 */
  searchStations: defineSpec({
    name: 'searchStations',
    description:
      '駅名（漢字・一部かな可）から駅を検索し候補を返す。駅を特定する最初の一歩。返る grp を getStationDetail に渡す。',
    inputSchema: z.object({
      query: z.string().min(1).describe('駅名。例: 東京、しんじゅく、尼崎'),
    }),
    errorFallbackJa: '検索に失敗しました',
    run: async ({ query }) => {
      const { stations, outsiders } = await findStations(query)
      const candidates = stations.slice(0, 8)
      // LLM は grp を選ぶだけ（座標・詳細は getStationDetail 側で取得）＝返却は最小限に。
      return pure({
        count: stations.length,
        candidates: candidates.map((station) => ({
          grp: station.grp,
          name: station.searchLabel ?? station.label,
          prefecture: station.prefecture,
          paxLatest: station.paxLatest,
        })),
        ...nameNotesOf(outsiderNotesJa(outsiders, candidates)),
      })
    },
  }),

  /** 条件（都道府県・市区町村・会社・路線・範囲）→ 駅の一覧（対象集合づくり・値は返さない）。 */
  listStations: defineSpec({
    name: 'listStations',
    description:
      '条件に合う駅の一覧（grp・駅名・位置だけ）を返す。「横浜市の駅」「神奈川県の駅」「東急電鉄の駅」のような対象集合づくりの起点。' +
      'municipality は市区町村（例「横浜市」で全区を束ねる。「世田谷区」「港北区」も可）。operators / routes / routeTypes・bbox・near（起点の駅から N m 以内・各駅に距離が付く）でも絞れる（条件は AND）。値の取得や比較は他のツールで行う。',
    inputSchema: listStationsInputSchema,
    errorFallbackJa: '駅一覧の取得に失敗しました',
    run: async (
      input,
      ctx,
    ): Promise<
      ToolRunResult<HintErrorJa | NamesErrorJa | ReturnType<typeof listStationsForLlm>>
    > => {
      const resolved = await resolveSelector(input, LIST_DEFAULT_LIMIT, ctx.viewport ?? null)
      if (!resolved.ok) return pure(resolved.error)
      const stations = await listStations(resolved.filter)
      // 名前はもう解決してある。0 件は条件の組合せのせい（綴りの当てずっぽうをさせない）。
      const emptyNote =
        stations.length === 0 ? await emptySelectionJa(resolved.filter, resolved.near) : undefined
      return pure(listStationsForLlm(stations, resolved.requested, resolved.nameNotes, emptyNote))
    },
  }),

  /**
   * 駅×指標の横持ちデータセット（CSV・短命の署名 URL）。§5.3 の分析グレード本体。
   * 応答は**スキーマとプレビューだけ**——値は URL の CSV にあり、分析はローカル（pandas 等）で行う。
   */
  buildDataset: defineSpec({
    name: 'buildDataset',
    description:
      '多数の駅 × 複数指標のデータセット（CSV）を 1 回で作り、短命のダウンロード URL を返す。' +
      '複数駅の比較・スコアリング・相関などの分析は getStationDetail の繰り返しではなくこれを使い、CSV をローカル（pandas 等）で分析する。' +
      'stations（listStations と同じセレクタ）か grps のどちらか一方で対象を指定。' +
      `metrics はカタログキー（例 pop_2025_1km）でも指標ファミリ（例 pop, pop_gr, lp_med, rate_covid）でもよく、ファミリは radiusM / years で確定（既定 1km・直近。値列は最大 ${DATASET_MAX_VALUE_COLUMNS}）。` +
      '値列の信頼性フラグ列（1=注意）は自動で同伴する。includeHazard: true で駅別ハザードサマリ（事前計算・順序尺度）を hazard_ 接頭辞の列として結合できる（線形加点しない・meta の limitations を読む）。' +
      '応答は列スキーマ・先頭 5 行・注意だけで、値は url の CSV に、列の意味・単位・出典は meta_url にある。URL の有効期限は約 24 時間。',
    inputSchema: z.object({
      stations: stationSelectorSchema
        .optional()
        .describe('対象駅のセレクタ（listStations と同じ）。grps と排他'),
      grps: z
        .array(z.string())
        .min(1)
        .max(DATASET_MAX_GRPS)
        .optional()
        .describe(`対象駅の grp 配列（最大 ${DATASET_MAX_GRPS}）。stations と排他`),
      metrics: z
        .array(z.string())
        .min(1)
        .describe(
          'カタログキーまたは指標ファミリの配列。例 ["pax", "pop", "pop_gr", "lp_med", "rate_covid"]',
        ),
      radiusM: z
        .number()
        .optional()
        .describe('ファミリ解決に使う集約半径(m): 500/1000/2000/5000/10000/20000。省略時 1000'),
      years: z
        .union([z.literal('latest'), z.array(z.number().int())])
        .optional()
        .describe(
          'ファミリ解決に使う年。省略・"latest" は直近（増減率は直近 5 年ペア）。配列なら各年の列を作る（例 [2015, 2020]）',
        ),
      shape: z
        .enum(['wide', 'long'])
        .optional()
        .describe('wide=1 駅 1 行×指標列（既定）/ long=grp,key,value の縦持ち'),
      includeHazard: z
        .boolean()
        .optional()
        .describe('true で駅別ハザードサマリ（事前計算・hazard_ 列）を結合'),
    }),
    errorFallbackJa: 'データセットの生成に失敗しました',
    run: async (
      { stations: selector, grps, metrics, radiusM, years, shape, includeHazard },
      ctx,
    ): Promise<
      ToolRunResult<
        | HintErrorJa
        | NamesErrorJa
        | ReturnType<typeof columnsError>
        | ReturnType<typeof buildDatasetForLlm>
      >
    > => {
      if ((selector === undefined) === (grps === undefined)) {
        return pure({
          error: '対象の指定が不正です',
          hint: 'stations（セレクタ）か grps（駅 ID の配列）のどちらか一方だけを指定してください。',
        })
      }
      // 名前を先に解く（resolveFigureFilters の注記と同じ理由）。grps で選んだときは解く名前が無い。
      const resolvedSelector =
        selector === undefined
          ? null
          : await resolveSelector(selector, DATASET_DEFAULT_STATION_LIMIT, ctx.viewport ?? null)
      if (resolvedSelector !== null && !resolvedSelector.ok) return pure(resolvedSelector.error)
      const resolvedColumns = resolveDatasetColumns(metrics, radiusM, years)
      if (!resolvedColumns.ok) return pure(columnsError(resolvedColumns))
      const resolvedShape: DatasetShape = shape ?? 'wide'
      const allKeys = [...resolvedColumns.valueKeys, ...resolvedColumns.flagKeys]
      const extraNotes: string[] = []
      let listed: StationListItem[]
      let truncated = false
      let tokenQuery: DatasetQuery
      if (resolvedSelector === null) {
        const unique = [...new Set(nonEmptyNames(grps ?? []))]
        if (unique.length === 0) {
          return pure({
            error: '対象駅が指定されていません',
            hint: 'grps に listStations / searchStations が返した grp を入れてください。',
          })
        }
        listed = await listStations({ grps: unique, limit: LIST_MAX_LIMIT })
        if (listed.length === 0) {
          return pure({
            error: '指定した grp の駅が見つかりません',
            hint: 'searchStations / listStations で grp を取り直してください。',
          })
        }
        const found = new Set(listed.map((station) => station.grp))
        const missing = unique.filter((grp) => !found.has(grp))
        if (missing.length > 0) {
          extraNotes.push(
            `見つからない grp を ${missing.length} 件除外: ${missing.slice(0, 5).join('・')}${missing.length > 5 ? ' …' : ''}`,
          )
        }
        tokenQuery = {
          grps: listed.map((station) => station.grp),
          keys: allKeys,
          shape: resolvedShape,
        }
      } else {
        extraNotes.push(...resolvedSelector.nameNotes)
        listed = await listStations(resolvedSelector.filter)
        if (listed.length === 0) {
          return pure({
            error: '条件に合う駅が 0 件でした',
            hint: await emptySelectionJa(resolvedSelector.filter, resolvedSelector.near),
            ...nameNotesOf(resolvedSelector.nameNotes),
          })
        }
        truncated = listed.length >= resolvedSelector.requested
        tokenQuery = {
          selector: tokenSelectorOf(resolvedSelector.filter, resolvedSelector.requested),
          keys: allKeys,
          shape: resolvedShape,
        }
      }
      const values = await datasetRows(
        listed.map((station) => station.grp),
        [...new Set([...allKeys, ...projectionBaseKeys(resolvedColumns.columns)])],
      )
      const hazard = includeHazard === true ? await hazardJoinFor(listed) : null
      const merged = hazard === null ? values : withHazardValues(values, hazard)
      const signed = signDatasetToken(
        { ...tokenQuery, ...(includeHazard === true ? { hazard: true } : {}) },
        { secret: datasetSecret(), now: Date.now() },
      )
      const url = `${ctx.origin}/api/dataset?t=${signed.token}`
      return pure(
        buildDatasetForLlm({
          stations: listed,
          values: merged,
          resolved: resolvedColumns,
          hazard,
          shape: resolvedShape,
          urls: { url, metaUrl: `${url}&kind=meta`, expiresAtMs: signed.expiresAtMs },
          truncated,
          extraNotes,
        }),
      )
    },
  }),

  /**
   * 地図レポート（母艦の `presentHtml` に渡せる 1 ページ・PR-13・
   * `docs/260912_gui_chat_protocol.md` §4.3(b)）。
   *
   * **HTML は応答に載せない**——短命 URL だけを返し、中身は開いたときにサーバが組む。
   * ランキングのように **grp しか無い操作**もサーバが座標を引いて描けるのが、
   * ブラウザのビューアとの違い。
   */
  renderMap: defineSpec({
    name: 'renderMap',
    description:
      '直前のツール結果の mapActions（structuredContent.mapActions）をそのまま渡すと、その内容を描いた地図の HTML ページを作り、短命 URL で返す。' +
      '駅の半径円・起点の印・避難先の番号つきマーカー・ハザードの面を、アプリの地図と同じ意味で描く。' +
      'grp だけの操作（highlightStations＝ランキング等の上位駅）も、サーバが座標を引いて点にする。' +
      `駅の色分け（colorStations）は、アプリと同じ分け方・色で駅を塗り、凡例を付ける（描ける駅は ${MAP_MAX_COLORED_STATIONS.toLocaleString('en-US')} まで・超えたらエリアを絞る）。` +
      'エリアが起点の駅から N m（near:）の色分けは、起点の印と同心円（直線距離）も描き、上限（max）より高い駅は白い小さな輪にする。' +
      'HTML は応答に含めない（大きいため）——URL を保存して、HTML を表示できるツール（presentHtml など）に渡すか、ブラウザで開く。' +
      '約 24 時間で失効する。失効したら呼び直す。地図が描けない入力（座標もレイヤも無い）のときは URL を作らずに理由を返す。',
    inputSchema: z.object({
      mapActions: z
        .array(drawnActionSchema)
        .min(1)
        .max(MAP_MAX_ACTIONS)
        .describe(
          'ツール結果の structuredContent.mapActions を**そのまま**渡す（作り直さない）。' +
            `最大 ${MAP_MAX_ACTIONS} 件。`,
        ),
      title: z
        .string()
        .min(1)
        .max(160)
        .optional()
        .describe('ページの見出し（省略時は内容から決める）'),
    }),
    errorFallbackJa: '地図レポートを作成できませんでした',
    run: async (
      { mapActions, title },
      ctx,
    ): Promise<ToolRunResult<HintErrorJa | MapReportForLlm>> => {
      const query = mapQuerySchema.safeParse({ actions: mapActions, title })
      if (!query.success) {
        return pure({
          error: query.error.issues.map((issue) => issue.message).join(' / '),
          hint: '地図操作は直前のツール結果の structuredContent.mapActions をそのまま渡してください。多すぎるときは対象を絞ってから呼び直します。',
        })
      }
      const scene = await sceneFor(mapActions)
      // 色分けを頼まれたのに描けない（知らない指標・エリア・駅が多すぎる）なら URL を作らない——色の無い地図を渡さない。
      if (scene.coloring !== null && scene.coloring.resolved === null) {
        return pure({
          error: `駅の色分けを描けません：${scene.coloring.issueJa ?? ''}`,
          hint:
            'colorStations の metricKey は getMetricsCatalog の rankable な key、areas はエリアの文字列（jp・pref:14・muni:14100・line:26001・near:<grp>@<m>・bbox:西,南,東,北）。' +
            `駅が ${MAP_MAX_COLORED_STATIONS.toLocaleString('en-US')} を超えるときはエリアを絞ってから呼び直す。`,
        })
      }
      if (!scene.drawable) {
        return pure({
          error: '渡された地図操作から描けるものがありませんでした',
          hint:
            scene.unresolvedGrps.length > 0
              ? '駅の grp が見つかりませんでした。searchStations / listStations が返した grp をそのまま渡してください。'
              : '座標を持つ操作（flyTo・showPoint・highlightPoints）、ハザードのレイヤ（setHazardLayers）、駅の色分け（colorStations）のどれかを含む mapActions を渡してください。',
        })
      }
      const signed = signMapToken(query.data, { secret: signedUrlSecret(), now: Date.now() })
      const notes = [
        ...reportNotesJa({
          scene,
          // 時刻の差し込みは URL を開いたときに行う（ここでは未解決として扱う）。
          layers: scene.layers.map((layer) => ({
            key: layer.key,
            labelJa: layer.labelJa,
            timeLabelJa: null,
          })),
          dropped: [],
        }),
        ...(scene.hasTimedLayer
          ? ['キキクル（危険度分布）は URL を開いた時点の最新の面になります（10 分毎に更新）。']
          : []),
      ]
      return pure({
        url: `${ctx.origin}/api/map?t=${signed.token}`,
        expiresAt: new Date(signed.expiresAtMs).toISOString(),
        title: query.data.title ?? defaultTitleJa(scene),
        drew: {
          points: scene.points.length,
          stations: scene.points.filter((point) => point.kind === 'station').length,
          destinations: scene.points.filter((point) => point.kind === 'destination').length,
          radiusM: scene.circle?.radiusM ?? null,
        },
        layers: scene.layers.map((layer) => ({
          key: layer.key,
          labelJa: layer.labelJa,
          sourceJa: layer.attribution,
        })),
        coloring: coloringSummary(scene),
        unresolvedGrps: scene.unresolvedGrps,
        notesJa: notes,
        howToJa:
          'URL は HTML の 1 ページです。保存してから HTML を表示できるツール（presentHtml など）に渡すか、ブラウザで開いてください。' +
          '応答には HTML を含めません（大きいため）。本文の凡例・出典・注意はそのまま伝えてください。',
      })
    },
  }),

  /** 駅別ハザードの一括取得（事前計算から読む・§5.3 ③）。 */
  getHazardSummary: defineSpec({
    name: 'getHazardSummary',
    description:
      '多数の駅（grps・最大 500）の水害・土砂災害リスクの要約を、事前計算テーブルから一括で返す。' +
      '「浸水リスクの低い駅に絞りたい」のような対象集合のスクリーニングに使う（1 駅ずつ getHazardAtPoint を繰り返さない）。' +
      '返るのは静的な想定（想定最大規模の「もし起きたら」）の順序尺度レベル（none<caution<warning<danger<critical）で、いまの警報ではない。' +
      'none は「区域図の上で該当なし」で、uncovered=true の駅は区域図が無い（安全とは言えない）。' +
      'レベルは足し算・平均ができない——合成するなら足切りか段階減点にし、「安全」とは書かない。' +
      '河川別の実測浸水深・到達時間は含まない（個別の駅は getHazardAtPoint で確認）。',
    inputSchema: z.object({
      grps: z
        .array(z.string())
        .min(1)
        .max(HAZARD_SUMMARY_MAX_GRPS)
        .describe(
          `駅 grp の配列（最大 ${HAZARD_SUMMARY_MAX_GRPS}・listStations / searchStations で得る）`,
        ),
    }),
    errorFallbackJa: 'ハザードサマリの取得に失敗しました',
    run: async ({
      grps,
    }): Promise<ToolRunResult<HintErrorJa | ReturnType<typeof hazardSummaryBulkForLlm>>> => {
      const unique = [...new Set(nonEmptyNames(grps))]
      if (unique.length === 0) {
        return pure({
          error: '駅が指定されていません',
          hint: 'grps に listStations / searchStations が返した grp を入れてください。',
        })
      }
      const rows = await stationHazardSummaries(unique)
      if (rows.length === 0) {
        return pure({
          error: '事前計算データが見つかりません',
          hint: 'grp を searchStations / listStations で取り直してください。個別の駅は getHazardAtPoint でも確認できます。',
        })
      }
      return pure(hazardSummaryBulkForLlm(unique, rows))
    },
  }),

  /** 駅の詳細（焦点カテゴリのチャート）を表示。grp は searchStations で得る。 */
  getStationDetail: defineSpec({
    name: 'getStationDetail',
    description:
      '駅（grp）の詳細を地図とチャートで表示する。category で焦点タブ（人口/地価/バス/事業所/従業者/乗降）を、radiusM で集約半径を指定。数値の要約を返す。',
    inputSchema: z.object({
      grp: z.string().describe('searchStations が返した駅 grp'),
      category: categorySchema.optional().describe('焦点カテゴリ。省略時は乗降客の概要'),
      radiusM: z
        .number()
        .optional()
        .describe('集約半径(m): 500/1000/2000/5000/10000/20000。省略時 1000'),
    }),
    errorFallbackJa: '駅詳細の取得に失敗しました',
    run: async (
      { grp, category, radiusM },
      { futureOnly = false },
    ): Promise<ToolRunResult<{ error: string } | ReturnType<typeof stationDetailForLlm>>> => {
      // 共通 API（/api/stations/[grp]）と同じ組み立て——画面の駅詳細と同じ系列・年齢別の人口を読む。
      const detail = await loadStationDetail(grp)
      if (detail === null) return pure({ error: `駅が見つかりません: ${grp}` })
      const { station } = detail
      const resolved = resolveRadius(radiusM)
      const effect = {
        kind: 'stationDetail' as const,
        detail,
        category: category ?? null,
        radiusM: resolved,
      }
      return {
        effects: [effect],
        forLlm: stationDetailForLlm(station, resolved, category, effect, futureOnly),
      }
    },
  }),

  /**
   * 駅周辺のプロフィール（2026-10-09 B4・`docs/261001_fix_user_feedback_ui.md` §6.4）。
   * 「どんなエリア？」「住むならどう？」に 1 回で答える束。共通 API（`/api/stations/[grp]/profile`）と同じ
   * `loadStationProfile` を呼ぶ——値・位置・性格の目安・見ていないことは画面の「概要」タブと同じになる。
   */
  getStationProfile: defineSpec({
    name: 'getStationProfile',
    description:
      '駅（grp）の周辺がどんなエリアかを 1 回で返す：人口と増減・将来推計、所得、地価の水準と増減、従業者・事業所、売上、乗降客数、バス停の値と、' +
      'それぞれの県内（あれば市内）での位置（「上位 19%」）、エリアの性格の目安（業務地型・混在型・住宅地型・低密度。規則で決めたもの）、災害の要約、このデータで**見ていないこと**。' +
      '「◯◯駅の周辺はどんなエリア？」「◯◯ってどんな街？」「◯◯に住むならどう？」はこれを 1 回呼ぶ（getStationDetail を何度も呼ばない）。' +
      '地図の移動と駅詳細（「概要」タブ）の表示もこのツールが行う。',
    inputSchema: z.object({
      grp: z.string().describe('searchStations が返した駅 grp'),
      radiusM: z
        .number()
        .optional()
        .describe('集約半径(m): 500/1000/2000/5000/10000/20000。省略時 1000'),
    }),
    errorFallbackJa: '駅周辺のプロフィールの取得に失敗しました',
    run: async ({
      grp,
      radiusM,
    }): Promise<ToolRunResult<HintErrorJa | ReturnType<typeof stationProfileForLlm>>> => {
      const resolved = resolveRadius(radiusM)
      const profile = await loadStationProfile(grp, resolved)
      if (profile === null) {
        return pure({
          error: `駅が見つかりません: ${grp}`,
          hint: 'searchStations で grp を取り直してください。',
        })
      }
      const radiusNote =
        radiusM === undefined || radiusM === resolved
          ? null
          : `半径 ${radiusM}m は無いため、${radiusLabel(resolved)}圏で集計しました。`
      return {
        effects: [{ kind: 'stationProfile', profile }],
        forLlm: stationProfileForLlm(profile, radiusNote),
      }
    },
  }),

  /**
   * エリアの要約（2026-10-11 B5d・`docs/261001_fix_user_feedback_ui.md` §6.12.9）。市区町村・都道府県・路線の沿線・
   * 起点の駅から N m・地図の範囲の全体（区域の値・推移・将来・内訳・比較）と、地図の駅の色分けを 1 回で返す。
   * 中身は `area-summary/tool.ts`（入力の形・名前の解決・LLM への要約と答え方）。
   */
  getAreaSummary: defineSpec({
    name: 'getAreaSummary',
    description: AREA_SUMMARY_DESCRIPTION_JA,
    inputSchema: AREA_SUMMARY_INPUT_SCHEMA,
    errorFallbackJa: 'エリアの要約の取得に失敗しました',
    run: runAreaSummary,
  }),

  /**
   * 都道府県×指標のランキング（上位/下位）。指標はキーでもファミリ名でもよい。
   * 会社・路線の名前を解決し（路線は運行系統の路線コード・2026-10-08 L3）、決まらない・0 件のときは図を作らない（2026-10-07 B1）。
   */
  rankStations: defineSpec({
    name: 'rankStations',
    description:
      `指標で駅を並べ替え上位/下位を返す。metric はカタログキー（${DEFAULT_RANKING_KEY}）でも指標ファミリ（pop_gr）でもよく、` +
      'ファミリなら radiusM / year で確定する（未指定は 1km・直近5年）。prefectures 未指定は全国、operators 未指定は全社、routes/routeTypes 未指定は全路線。' +
      '「横浜市で」は municipality、「竹橋から 5km 範囲で」は near（radiusM ではない）、範囲は bbox で絞れる（条件は AND）。' +
      '会社・路線・市区町村・起点の駅の名前はサーバが解決する（決まらなければ図を作らずに候補を返す）。該当が 0 件のときも図は作らない。',
    inputSchema: z.object({
      metric: z
        .string()
        .describe(
          `カタログキー（例 ${DEFAULT_RANKING_KEY}）または指標ファミリ（例 pop_gr, lp_gr）`,
        ),
      radiusM: z
        .number()
        .optional()
        .describe(
          '集約半径(m): 500/1000/2000/5000/10000/20000。省略時 1000。半径非依存の指標では無視',
        ),
      year: z.number().optional().describe('対象年（増減率では新しい方の年）。省略時は直近'),
      yearBase: z.number().optional().describe('増減率の基準年（古い方の年）'),
      prefectures: z
        .array(z.string())
        .optional()
        .describe('都道府県名の配列。例: ["神奈川県"]。省略で全国'),
      municipality: z.string().optional().describe(MUNICIPALITY_DESCRIPTION),
      near: nearStationSchema.optional(),
      bbox: z.array(z.number()).length(4).optional().describe(BBOX_DESCRIPTION),
      inMapView: z.boolean().optional().describe(IN_MAP_VIEW_DESCRIPTION),
      operators: z.array(z.string()).optional().describe(OPERATORS_DESCRIPTION),
      routes: z.array(z.string()).optional().describe(ROUTES_DESCRIPTION),
      routeTypes: z.array(z.number().int()).optional().describe(ROUTE_TYPES_DESCRIPTION),
      order: z.enum(['asc', 'desc']).optional().describe('desc=上位(既定)/asc=下位'),
      limit: z
        .number()
        .int()
        .optional()
        .describe(`件数(1-${MAX_RANK_LIMIT}・既定 ${DEFAULT_RANK_LIMIT})`),
      excludeLowN: z
        .boolean()
        .optional()
        .describe('信頼性の低い値(⚠：母数が小さい・極端値)の駅を除外'),
      maxValue: z.number().optional().describe(MAX_VALUE_DESCRIPTION),
      minValue: z.number().optional().describe(MIN_VALUE_DESCRIPTION),
      sortBy: rankSortSchema.optional().describe(SORT_BY_DESCRIPTION),
    }),
    errorFallbackJa: 'ランキングに失敗しました',
    run: async (
      input,
      ctx,
    ): Promise<
      ToolRunResult<
        | ReturnType<typeof metricError>
        | HintErrorJa
        | NamesErrorJa
        | ReturnType<typeof noFigureForLlm>
        | ReturnType<typeof rankingForLlm>
      >
    > => {
      const { metric, radiusM, year, yearBase, order, limit, excludeLowN } = input
      // 名前を先に解く（resolveFigureFilters の注記）。
      const filters = await resolveFigureFilters(input, ctx.viewport ?? null)
      if (!filters.ok) return pure(filters.forLlm)
      const { askedYears } = ctx
      const resolved = resolveMetricKey({ metric, radiusM, year, yearBase, askedYears })
      if (!resolved.ok) return pure(metricError(resolved))
      // 値の範囲と近い順（2026-12-12・PR-5）。誤り（下限＞上限・起点の無い近い順・円のままの数）は集計せずに直し方を返す。
      const range = rankRangeOf(input, requireEntry(resolved.key), filters.area.near !== null)
      if (!range.ok) return pure({ error: range.error, hint: range.hint })
      const dir = order ?? 'desc'
      const lim = Math.min(Math.max(limit ?? DEFAULT_RANK_LIMIT, 1), MAX_RANK_LIMIT)
      const exclude = excludeLowN ?? false
      const { prefectures, operators, operatorLabels, lines, routeTypes, area } = filters
      const page = { order: dir, limit: lim, offset: 0, excludeLowN: exclude, ...range.range }
      const scope = { operators, operatorLabels, routeTypes, lines, area: areaEcho(area) }
      const response = await loadRanking(
        resolved.key,
        prefectures,
        figureFilter(filters),
        page,
        scope,
      )
      // 推計が無くて入らなかった駅は、少ない順と 0 件のときだけ言う（多い順では話に出ない）。
      const missing =
        dir === 'asc' || response.total === 0
          ? await missingProjection([resolved.key], figureFilter(filters))
          : null
      if (response.total === 0) {
        const nearestJa =
          area.near === null
            ? ''
            : await nearestRankedJa(resolved.key, figureFilter(filters), page, area.near)
        const { labelJa } = response.metric
        return pure(noFigureForLlm(labelJa, filters, exclude, nearestJa, missing, response))
      }
      return {
        effects: [{ kind: 'ranking' as const, response, excludeLowN: exclude }],
        forLlm: rankingForLlm(
          resolved.key,
          resolutionNote(resolved.note),
          { order: dir, excludeLowN: exclude },
          await withReferenceMarks(response),
          filters.nameNotes,
          missing,
        ),
      }
    },
  }),

  /** 2 指標の増減率散布＋クラスタ（決定的 k-means）。会社・路線の扱いはランキングと同じ。 */
  compareGrowth: defineSpec({
    name: 'compareGrowth',
    description:
      '2 つの指標(x,y)で駅を散布しクラスタ化する。x/y はカタログキーでも指標ファミリ（pop_gr, lp_gr, rate_covid …）でもよく、radiusM を添えれば半径依存の指標がそれで確定する（未指定は 1km・直近5年）。prefectures 未指定は全国、operators 未指定は全社、routes/routeTypes 未指定は全路線。' +
      '市区町村（municipality）・起点の駅から N m 以内（near）・範囲（bbox）でも絞れる（ランキングと同じ）。' +
      '会社・路線・市区町村・起点の駅の名前はサーバが解決する（決まらなければ図を作らずに候補を返す）。該当が 0 件のときも図は作らない。',
    inputSchema: z.object({
      x: z
        .string()
        .describe(`x 軸のカタログキーまたは指標ファミリ。例: pop_gr, ${DEFAULT_SCATTER_X}`),
      y: z.string().describe('y 軸のカタログキーまたは指標ファミリ。例: rate_covid, lp_gr'),
      radiusM: z
        .number()
        .optional()
        .describe('集約半径(m): 500/1000/2000/5000/10000/20000。x/y の半径依存の指標に適用'),
      prefectures: z.array(z.string()).optional().describe('都道府県名の配列。省略で全国'),
      municipality: z.string().optional().describe(MUNICIPALITY_DESCRIPTION),
      near: nearStationSchema.optional(),
      bbox: z.array(z.number()).length(4).optional().describe(BBOX_DESCRIPTION),
      inMapView: z.boolean().optional().describe(IN_MAP_VIEW_DESCRIPTION),
      operators: z.array(z.string()).optional().describe(OPERATORS_DESCRIPTION),
      routes: z.array(z.string()).optional().describe(ROUTES_DESCRIPTION),
      routeTypes: z.array(z.number().int()).optional().describe(ROUTE_TYPES_DESCRIPTION),
      excludeLowN: z
        .boolean()
        .optional()
        .describe('信頼性の低い値(⚠：母数が小さい・極端値)の駅を除外'),
    }),
    errorFallbackJa: '散布の集計に失敗しました',
    run: async (
      input,
      ctx,
    ): Promise<
      ToolRunResult<
        | ReturnType<typeof metricError>
        | HintErrorJa
        | NamesErrorJa
        | ReturnType<typeof noFigureForLlm>
        | ReturnType<typeof growthForLlm>
      >
    > => {
      const { x, y, radiusM, excludeLowN } = input
      // 名前を先に解く（resolveFigureFilters の注記）。
      const filters = await resolveFigureFilters(input, ctx.viewport ?? null)
      if (!filters.ok) return pure(filters.forLlm)
      const { askedYears } = ctx
      const xResolved = resolveMetricKey({ metric: x, radiusM, askedYears })
      if (!xResolved.ok) return pure(metricError(xResolved))
      const yResolved = resolveMetricKey({ metric: y, radiusM, askedYears })
      if (!yResolved.ok) return pure(metricError(yResolved))
      const exclude = excludeLowN ?? false
      // 信頼性フラグは除外するときだけ引く（引かなければ DB 側の集計も軽い）。
      const flags = exclude
        ? [
            requireEntry(xResolved.key).reliabilityFlagKey,
            requireEntry(yResolved.key).reliabilityFlagKey,
          ]
        : [null, null]
      const { prefectures, operators, operatorLabels, lines, routeTypes, area } = filters
      const loadGrowth = async (filter: StationFilter): Promise<GrowthResponse> => {
        const [xFlag = null, yFlag = null] = flags
        const rows = await scatterPoints(xResolved.key, yResolved.key, xFlag, yFlag, filter)
        return buildGrowth(rows, xResolved.key, yResolved.key, {
          excludeLowN: exclude,
          prefectures,
          operators,
          operatorLabels,
          routeTypes,
          lines,
          area: areaEcho(area),
        })
      }
      const response = await loadGrowth(figureFilter(filters))
      if (response.points.length === 0) {
        const subject = `${response.x.labelJa} × ${response.y.labelJa}`
        const plottedWithin = async (filter: StationFilter): Promise<string[]> =>
          (await loadGrowth(filter)).points.map((point) => point.grp)
        const nearestJa =
          area.near === null
            ? ''
            : await nearestPlottedJa(figureFilter(filters), area.near, plottedWithin)
        const keys = [xResolved.key, yResolved.key]
        const missing = await missingProjection(keys, figureFilter(filters))
        return pure(noFigureForLlm(subject, filters, exclude, nearestJa, missing))
      }
      return {
        effects: [{ kind: 'growth' as const, response, excludeLowN: exclude }],
        forLlm: growthForLlm(
          xResolved.key,
          yResolved.key,
          resolutionNote(xResolved.note, yResolved.note),
          response,
          filters.nameNotes,
        ),
      }
    },
  }),

  /**
   * 地点（駅または緯度経度）の災害リスク。共通API（`/api/hazard/point`）と**同じ関数**を通る。
   * 意味づけ・危険度・避難の目安はすべてサーバが決めた文字列で、LLM は説明するだけでよい。
   */
  getHazardAtPoint: defineSpec({
    name: 'getHazardAtPoint',
    description:
      '地点の水害・土砂災害リスクを調べる。駅なら grp、任意地点なら lon/lat を渡す。' +
      '洪水（想定最大規模・計画規模）・浸水継続時間・家屋倒壊等氾濫想定区域・内水・高潮・津波・土砂災害の該当と、' +
      '立退き/垂直避難の目安、河川ごとの浸水深(m)・到達時間(分)・継続時間(分)を返す。' +
      '「ここは安全か」「大丈夫か」「浸水するか」「何m浸かるか」「何分後に浸水するか」「水害のリスクは」に必ずこれを使う。',
    inputSchema: z.object({
      grp: z
        .string()
        .optional()
        .describe('searchStations が返した駅 grp（駅について聞かれたとき）'),
      lon: z.number().optional().describe('経度（grp を使わないとき）'),
      lat: z.number().optional().describe('緯度（grp を使わないとき）'),
      placeJa: z.string().optional().describe('地点の呼び名。例: 亀有駅、現在地'),
    }),
    errorFallbackJa: '災害リスクの取得に失敗しました',
    run: async (
      { grp, lon, lat, placeJa },
      ctx,
    ): Promise<ToolRunResult<HintErrorJa | ReturnType<typeof hazardSummaryForLlm>>> => {
      const target = await resolveHazardTarget({ grp, lon, lat, placeJa })
      if ('error' in target) return pure(target)
      const { point } = await hazardPointAt({ ...target, baseUrl: ctx.origin, now: Date.now() })
      return {
        effects: [{ kind: 'hazardPoint' as const, point }],
        forLlm: hazardSummaryForLlm(point),
      }
    },
  }),

  /**
   * **いま**その地点に出ている警報・注意報（`/api/hazard/alerts` と同じ関数を通る）。
   * 平時の `getHazardAtPoint`（もし起きたら）とは**別のツール**。混ぜると誤読される。
   */
  getHazardAlerts: defineSpec({
    name: 'getHazardAlerts',
    description:
      'いまその地点に発表されている気象庁の警報・注意報と、警戒レベル相当を調べる。' +
      '駅なら grp、任意地点なら lon/lat を渡す。' +
      '「今どうなってる」「警報は出てる？」「大雨警報は？」「避難した方がいい？」に使う。' +
      '土砂災害の危険度・指定河川洪水予報（氾濫危険情報など）も含む。' +
      '⚠ 市町村が出す避難情報（避難指示など）は含まれない（返り値の limitationsJa を必ず伝えること）。',
    inputSchema: z.object({
      grp: z.string().optional().describe('searchStations が返した駅 grp'),
      lon: z.number().optional().describe('経度（grp を使わないとき）'),
      lat: z.number().optional().describe('緯度（grp を使わないとき）'),
      placeJa: z.string().optional().describe('地点の呼び名。例: 亀有駅、現在地'),
    }),
    errorFallbackJa: '警戒状況の取得に失敗しました',
    run: async (
      { grp, lon, lat, placeJa },
      ctx,
    ): Promise<
      ToolRunResult<HintErrorJa | AlertPlaceErrorJa | ReturnType<typeof alertSummaryForLlm>>
    > => {
      // 駅（grp）も緯度経度も無く、名前だけなら、名前で場所を決める（「札幌市」「港北区」「亀有駅」）。
      const named =
        grp === undefined && (lon === undefined || lat === undefined) ? (placeJa?.trim() ?? '') : ''
      if (named.length > 0) return alertsByName(named, ctx.viewport ?? null)
      const target = await resolveHazardTarget({ grp, lon, lat, placeJa })
      if ('error' in target) return pure(target)
      const alerts = await hazardAlertsAt({ ...target, now: Date.now() })
      return {
        effects: [{ kind: 'hazardAlerts' as const, alerts }],
        forLlm: alertSummaryForLlm(alerts),
      }
    },
  }),

  /**
   * **どこへ逃げるか**（`/api/hazard/evacuation` と同じ関数を通る）。
   *
   * `for`（災害種別）を**必須**にしてある。既定で洪水に倒すと、土砂災害を心配している人に
   * 洪水にしか対応していない避難場所を返しうる（§11 リスク 10 ＝人命）。
   */
  findEvacuationSites: defineSpec({
    name: 'findEvacuationSites',
    description:
      'その地点の近くにある「指定緊急避難場所」を、災害種別に対応したものだけ調べる。' +
      '駅なら grp、任意地点なら lon/lat を渡し、for に災害種別を必ず指定する。' +
      '「どこに逃げればいい」「避難場所は」「近くの避難所」に使う。' +
      '⚠ 返るのは市町村が指定した一覧で、**いま開設されているかは分からない**。' +
      '返り値の limitationsJa を必ず伝え、「ここへ避難してください」とは書かないこと。',
    inputSchema: z.object({
      grp: z.string().optional().describe('searchStations が返した駅 grp'),
      lon: z.number().optional().describe('経度（grp を使わないとき）'),
      lat: z.number().optional().describe('緯度（grp を使わないとき）'),
      placeJa: z.string().optional().describe('地点の呼び名。例: 亀有駅、現在地'),
      for: evacuationDisasterKeySchema.describe(
        `対応する災害種別（必須）。${EVACUATION_DISASTERS.map((d) => `${d.key}=${d.labelJa}`).join(' / ')}`,
      ),
      radiusM: z.number().optional().describe('探す半径（メートル・既定 5000・最大 20000）'),
    }),
    errorFallbackJa: '避難場所の取得に失敗しました',
    run: async (
      { grp, lon, lat, placeJa, for: disaster, radiusM },
      ctx,
    ): Promise<ToolRunResult<HintErrorJa | ReturnType<typeof evacuationSummaryForLlm>>> => {
      const target = await resolveHazardTarget({ grp, lon, lat, placeJa })
      if ('error' in target) return pure(target)
      const evacuation = await evacuationSitesAt({ ...target, disaster, radiusM }, ctx.origin)
      return {
        effects: [{ kind: 'evacuation' as const, evacuation }],
        forLlm: evacuationSummaryForLlm(evacuation),
      }
    },
  }),

  /**
   * **どちらへ動けば区域の外か**（`/api/hazard/escape` と同じ関数を通る）。
   *
   * 避難先の一覧（`findEvacuationSites`）とは**別の問い**である。あちらは点、こちらは向き。
   */
  findEscapeDirection: defineSpec({
    name: 'findEscapeDirection',
    description:
      'その地点から、いちばん近い「浸水想定区域の外」がどちらへ何 m かを調べる。' +
      '駅なら grp、任意地点なら lon/lat を渡し、for に災害種別を指定する（洪水・内水のみ）。' +
      '「どっちに逃げれば浸水域から出られる？」「区域の外はどこ？」に使う。' +
      '⚠ **経路案内ではない**。返るのは方向と直線距離だけで、道路の冠水は見ていない。' +
      '返り値の limitationsJa を必ず伝え、「そちらへ移動してください」とは書かないこと。',
    inputSchema: z.object({
      grp: z.string().optional().describe('searchStations が返した駅 grp'),
      lon: z.number().optional().describe('経度（grp を使わないとき）'),
      lat: z.number().optional().describe('緯度（grp を使わないとき）'),
      placeJa: z.string().optional().describe('地点の呼び名。例: 亀有駅、現在地'),
      for: evacuationDisasterKeySchema.describe(
        '対応する災害種別。**方向を出せるのは flood（洪水）と inland_flood（内水氾濫）だけ**',
      ),
    }),
    errorFallbackJa: '脱出方向の取得に失敗しました',
    run: async (
      { grp, lon, lat, placeJa, for: disaster },
      ctx,
    ): Promise<ToolRunResult<HintErrorJa | ReturnType<typeof escapeSummaryForLlm>>> => {
      const target = await resolveHazardTarget({ grp, lon, lat, placeJa })
      if ('error' in target) return pure(target)
      const escape = await escapeDirectionAt({ ...target, disaster }, ctx.origin)
      return {
        effects: [{ kind: 'escape' as const, escape }],
        forLlm: escapeSummaryForLlm(escape),
      }
    },
  }),

  /** 利用可能な指標カタログの照会（正確なキーの発見）。 */
  getMetricsCatalog: defineSpec({
    name: 'getMetricsCatalog',
    description:
      '利用可能な指標カタログを照会する。category や baseMetric で絞り込み、rankStations/compareGrowth に渡す正確なキーを得る。',
    inputSchema: z.object({
      category: categorySchema.optional().describe('カテゴリで絞り込み'),
      baseMetric: z
        .string()
        .optional()
        .describe('指標ファミリで絞り込み。例: pop_gr, lp_med, bus_n'),
    }),
    // 純粋な照会（カタログはビルド時に確定）。捕捉せず、投げたらそのまま上へ。
    errorFallbackJa: null,
    run: async ({ category, baseMetric }) => pure(metricsCatalogDigest({ category, baseMetric })),
  }),
} as const

/** ツール名（登録順）。テスト・MCP 側の網羅チェックに使う（キーの増減は satisfies が捕まえる）。 */
export const TOOL_SPEC_NAMES = [
  'searchStations',
  'listStations',
  'buildDataset',
  'renderMap',
  'getHazardSummary',
  'getStationDetail',
  'getStationProfile',
  'getAreaSummary',
  'rankStations',
  'compareGrowth',
  'getHazardAtPoint',
  'getHazardAlerts',
  'findEvacuationSites',
  'findEscapeDirection',
  'getMetricsCatalog',
] as const satisfies readonly (keyof typeof TOOL_SPECS)[]

/**
 * 共通API の入出力契約（Zod・全エンドポイントが従う）。plan_fable §3.3。
 * UI と AI は同じ型（z.infer）を共有し、Route Handler は入力を検証し出力をこの形に整える。
 */

import { z } from 'zod'
import { MAX_AREAS, POINT_AREA_BOUNDS } from './area-ref'
import { categorySchema, formatSchema, kindSchema, unitSchema } from './catalog'
import {
  evacuationActionSchema,
  hazardCertaintySchema,
  hazardGroupSchema,
  hazardLayerSchema,
  hazardLevelSchema,
} from './hazard'
import { jmaWarningKindSchema } from './jma'
import {
  areaCharacterSchema,
  profileHazardSchema,
  profileSectionSchema,
  profileSourceSchema,
} from './profile'
import {
  ALERT_LEVELS,
  MAX_LINES_PER_QUERY,
  NEAR_MAX_RADIUS_M,
  NEAR_MIN_RADIUS_M,
  RADII_M,
} from './constants'
import {
  hazardGroupStateSchema,
  hazardItemSchema,
  rankingRowSchema,
  scatterPointSchema,
  sourceRefSchema,
} from './protocol'
import { evacuationDisasterKeySchema } from './evacuation'

// --- エラー封筒 ---------------------------------------------------------
export const errorEnvelopeSchema = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
})
export type ErrorEnvelope = z.infer<typeof errorEnvelopeSchema>

export const orderSchema = z.enum(['asc', 'desc'])
export type Order = z.infer<typeof orderSchema>

// --- クエリ入力（?query= から。数値は coerce） --------------------------
export const metricsQuerySchema = z.object({ category: categorySchema.optional() })

/**
 * 路線（運行系統・駅データ.jp）の指定：路線コード（GET /api/lines の lineCd）の配列。空＝絞らない（261008 L2）。
 * 法令上の路線（routes＝S12）とは別の条件で、意味は「どれかの路線の駅」。ほかの条件とは AND。
 * 数でないコードは**黙って捨てずに 400**（routeTypes と違い、捨てると別の駅の集合で答えてしまう）。
 */
export const lineCdsQuerySchema = z
  .array(
    z
      .number({
        error: 'lines は路線コード（/api/lines の lineCd）を数でカンマ区切りに指定してください',
      })
      .int({ error: 'lines の路線コードは整数です' })
      .positive({ error: 'lines の路線コードは正の整数です' }),
  )
  .max(MAX_LINES_PER_QUERY, { error: `lines は ${MAX_LINES_PER_QUERY} 本までです` })
  .default([])

/** どの路線（運行系統）で絞ったか（応答に名前つきで返す・題もこの名前で作る）。 */
export const lineRefSchema = z.object({
  lineCd: z.number().int(),
  name: z.string(), // 利用者の呼び方（「JR山手線」「東京メトロ東西線」）
})
export type LineRef = z.infer<typeof lineRefSchema>

/**
 * 応答の会社（`operators`＝S12 の会社名）の表示名（同じ順・駅データ.jp の事業者名・2026-10-08 L4）。
 * 図の題・対象の言い方はこれで作る（「東京都」→「東京都交通局」で都道府県と紛れない）。古い応答には無い（空）。
 */
export const operatorLabelsSchema = z.array(z.string()).default([])

/**
 * エリアの条件（一覧・ランキング・散布で同じ・261008 B2・SQL の絞り込み stations_matching_filters）。
 * municipality は市区町村名か JIS コードの前方一致（「横浜市」で全区）、bbox は "west,south,east,north"（経度・緯度）、
 * nearStation は起点の駅（GET /api/stations?q= の grp）で、withinM（m）と組で使う（起点から何 m 以内）。
 * 形の検証（bbox の並び・起点の有無）はドメイン（`src/domain/area.ts`）がする。
 */
const WITHIN_M_ERROR = `withinM は ${NEAR_MIN_RADIUS_M}〜${NEAR_MAX_RADIUS_M} の整数（m）で指定してください`

export const areaQueryShape = {
  municipality: z
    .string()
    .trim()
    .min(1, { error: 'municipality が空です' })
    .max(40, { error: 'municipality は 40 文字までです' })
    .optional(),
  bbox: z.string().optional(),
  nearStation: z.string().min(1).max(80).optional(),
  withinM: z.coerce
    .number({ error: WITHIN_M_ERROR })
    .int({ error: WITHIN_M_ERROR })
    .min(NEAR_MIN_RADIUS_M, { error: WITHIN_M_ERROR })
    .max(NEAR_MAX_RADIUS_M, { error: WITHIN_M_ERROR })
    .optional(),
}

/** 範囲（経度・緯度の箱）。 */
export const bboxSchema = z.object({
  west: z.number(),
  south: z.number(),
  east: z.number(),
  north: z.number(),
})

/** 近傍（起点の駅と半径）。応答に返す（題・⤢ の条件・画面のチップに使う）。 */
export const nearRefSchema = z.object({
  grp: z.string(),
  /** 起点の駅の表示名（同じ名前の駅は「大塚（東日本旅客鉄道）」）。 */
  label: z.string(),
  radiusM: z.number(),
})
export type NearRef = z.infer<typeof nearRefSchema>

/** 応答に返すエリア（どれも null＝絞っていない・古い応答には無い）。 */
const areaEchoShape = {
  municipality: z.string().nullable().default(null), // 市区町村（前方一致の値・261008 B2）
  bbox: bboxSchema.nullable().default(null), // 範囲（261008 B2）
  near: nearRefSchema.nullable().default(null), // 起点と半径（261008 B2）
}

export const stationsQuerySchema = z.object({
  q: z.string().min(1).optional(),
  bbox: z.string().optional(), // "west,south,east,north"
  near: z.string().optional(), // "lon,lat"
  // 対象集合づくり（260902 PR-4）。municipality は前方一致（「横浜市」で全区を束ねる）。
  municipality: z.string().min(1).optional(),
  prefecture: z.string().min(1).optional(), // municipality と併用可（単独でも一覧になる）
  operators: z.string().min(1).optional(), // カンマ区切り（一覧の絞り込み・260903 PR-5）
  routes: z.string().min(1).optional(), // カンマ区切り（同上）
  routeTypes: z.string().min(1).optional(), // カンマ区切りの整数（1:新幹線 …・routes とは OR）
  lines: z.string().min(1).optional(), // カンマ区切りの路線コード（運行系統・261008 L2・どれかの路線の駅）
  // 起点の駅（grp）から withinM 以内（一覧のとき・261008 B2）。near（"lon,lat"＝最寄りの駅）とは別。
  nearStation: areaQueryShape.nearStation,
  withinM: areaQueryShape.withinM,
  limit: z.coerce.number().int().min(1).max(2000).optional(),
})

const boolFlag = z
  .string()
  .optional()
  .transform((value) => value === 'true' || value === '1')

/**
 * 順位表の並べ方（2026-12-11・不動産 PR-3）：値の順（既定）か、起点の駅からの近い順（`distance`・起点の駅と半径〈nearStation・
 * withinM〉と組でだけ）。近い順の `rank` は近い順の番号。
 */
export const rankSortSchema = z.enum(['value', 'distance'])
export type RankSort = z.infer<typeof rankSortSchema>

/** 値の範囲の端（指標の単位・万円や % のまま・0 と負も受ける）。 */
const boundError = (name: string): string =>
  `${name} は数で指定してください（指標の単位のまま・70㎡換算なら万円、増減率なら %）`
/**
 * 空白だけの値は指定しないのと同じ（空の値と同じ扱い）。数に直すと `Number(' ')` は 0 になり、黙って「0 以下」と読んでしまう
 * ——0 は正しい上限・下限なので、ここで区別する。
 */
const blankAsUndefined = (value: unknown): unknown =>
  typeof value === 'string' && value.trim() === '' ? undefined : value
const boundQuery = (name: string) =>
  z.preprocess(blankAsUndefined, z.coerce.number({ error: boundError(name) }).optional())

export const rankingQuerySchema = z
  .object({
    metric: z.string(),
    prefectures: z.array(z.string()).default([]), // 空＝全国（P6c）
    operators: z.array(z.string()).default([]), // 空＝全社（260801・散布と同じ意味）
    routes: z.array(z.string()).default([]), // 空＝全路線（260801）
    routeTypes: z.array(z.number().int()).default([]), // 空＝全種別（routes とは OR）
    lines: lineCdsQuerySchema, // 空＝絞らない（運行系統・261008 L2）
    ...areaQueryShape, // 市区町村・範囲・近傍（261008 B2）
    order: orderSchema.default('desc'),
    limit: z.coerce.number().int().min(1).max(100).default(50), // P6c: ページサイズ
    offset: z.coerce.number().int().min(0).default(0), // P6c: ページング
    excludeLowN: boolFlag, // P6c: ⚠ 除外
    // 値の範囲（下限以上・上限以下・画面に出る値で比べる）と並べ方（2026-12-11・不動産 PR-3・`domain/metrics/bounds.ts`）
    min: boundQuery('min'),
    max: boundQuery('max'),
    sort: rankSortSchema.default('value'),
  })
  .superRefine((query, context) => {
    if (query.min !== undefined && query.max !== undefined && query.min > query.max) {
      context.addIssue({
        code: 'custom',
        path: ['min'],
        message: `下限（min=${query.min}）が上限（max=${query.max}）より大きい`,
      })
    }
    if (query.sort === 'distance' && query.nearStation === undefined) {
      context.addIssue({
        code: 'custom',
        path: ['sort'],
        message:
          '近い順（sort=distance）は、起点の駅と半径（nearStation と withinM）と組でだけ使えます',
      })
    }
  })

export const growthQuerySchema = z.object({
  x: z.string(),
  y: z.string(),
  prefectures: z.array(z.string()).default([]), // 空＝全国（P6c）
  operators: z.array(z.string()).default([]), // 空＝全社（260730・「・」分割の完全一致 OR）
  routes: z.array(z.string()).default([]), // 空＝全路線（260731）
  routeTypes: z.array(z.number().int()).default([]), // 空＝全種別（1:新幹線 …・routes とは OR）
  lines: lineCdsQuerySchema, // 空＝絞らない（運行系統・261008 L2）
  ...areaQueryShape, // 市区町村・範囲・近傍（261008 B2）
  excludeLowN: boolFlag,
})

// --- 駅（DB 行 → プレゼンタ入力・要約） ---------------------------------
export const stationRowSchema = z.object({
  grp: z.string(),
  stationName: z.string(),
  label: z.string(),
  searchLabel: z.string(),
  prefecture: z.string(),
  municipality: z.string().nullable(), // 市区町村（サイドカー・260902 PR-4。dataset.md §2.1 補）
  lon: z.number(),
  lat: z.number(),
  nOp: z.number().nullable(),
  operators: z.string().nullable(), // 運営会社名（pax規模降順・「・」連結・P5d で追加）
  paxLatest: z.number().nullable(),
  lpNearUse: z.string().nullable(),
  levelComplete: z.boolean().nullable(),
})
export type StationRow = z.infer<typeof stationRowSchema>

export const stationSummarySchema = z.object({
  grp: z.string(),
  stationName: z.string(),
  label: z.string(),
  searchLabel: z.string().optional(), // 検索表示用（label＋都道府県・一意。search_stations のみ）
  prefecture: z.string(),
  municipality: z.string().nullable().optional(), // search_stations / list_stations のみ（260902）
  lon: z.number(),
  lat: z.number(),
  paxLatest: z.number().nullable(),
  distM: z.number().optional(), // near 検索のみ
})
export type StationSummary = z.infer<typeof stationSummarySchema>

/**
 * 駅一覧（対象集合を作る・値は返さない・`docs/260828_research_claude_auth.md` §5.3）。
 * 「横浜市で」は municipality の前方一致で区を束ねる（RPC `list_stations`）。
 */
export const stationListItemSchema = z.object({
  grp: z.string(),
  stationName: z.string(),
  label: z.string(),
  prefecture: z.string(),
  municipality: z.string().nullable(),
  municipalityCode: z.string().nullable(),
  lon: z.number(),
  lat: z.number(),
  nOp: z.number().nullable(),
  // 運営会社名（乗降の多い順・「・」連結・2026-12-13）。乗降客数は駅にある全社の合計なので、build_dataset の CSV の
  // 識別列 operators にして、他社と共用の駅を CSV で見分けられるようにする（駅ごとに詳細を引かせない）。
  operators: z.string().nullable(),
  paxLatest: z.number().nullable(),
  distM: z.number().optional(), // 起点からの距離（m・近傍で絞ったときだけ・261008 B2）
})
export type StationListItem = z.infer<typeof stationListItemSchema>

// --- 駅詳細（presenter が組み立てる：カテゴリ×半径の系列） --------------
export const detailPointSchema = z.object({
  key: z.string(), // カタログ列 key（点を一意に addressable に：AI が特定点を参照可能）
  year: z.number().nullable(),
  yearBase: z.number().nullable(),
  value: z.number().nullable(),
  formatted: z.string(),
  flagged: z.boolean(),
})
export type DetailPoint = z.infer<typeof detailPointSchema>

export const metricSeriesSchema = z.object({
  baseMetric: z.string(),
  category: categorySchema,
  kind: kindSchema,
  labelJa: z.string(),
  unit: unitSchema,
  format: formatSchema,
  radiusM: z.number().nullable(),
  vintage: z.number().nullable(),
  points: z.array(detailPointSchema),
})
export type MetricSeries = z.infer<typeof metricSeriesSchema>

// --- 駅詳細の年齢別の人口（人口の年齢 PR-3・2026-11-25・計画書 261122 §3.5・§5） -----
/**
 * 年齢の 4 区分（**下から積む順**・凡例も同じ順）。DB の関数 `station_age_profile` の列（`age0_14` …）と同じ並び。
 * 足すと総数になる（年齢不詳は市区町村の不詳補完値に合わせて割り振ってある・`docs/population_mesh.md` §12）。
 */
export const AGE_BANDS = ['0_14', '15_64', '65_74', '75plus'] as const
export const ageBandSchema = z.enum(AGE_BANDS)
export type AgeBand = z.infer<typeof ageBandSchema>

/** 1 つの年の 4 区分の人数（`counts` は `AGE_BANDS` の順）。 */
export const ageYearSchema = z.object({
  year: z.number().int(),
  /** 推計の年か（R6）。国勢調査の年は false。 */
  projected: z.boolean(),
  counts: z.array(z.number().int().nonnegative()).length(AGE_BANDS.length),
  /** 補う前の年齢不詳の人数（国勢調査の年だけ・推計の年は null）。⚠ の割合の分子。 */
  unknown: z.number().int().nonnegative().nullable(),
})
export type AgeYear = z.infer<typeof ageYearSchema>

/** 1 つの半径の年齢（年の昇順）。 */
export const ageRadiusSchema = z.object({
  radiusM: z.number(),
  years: z.array(ageYearSchema),
})
export type AgeRadius = z.infer<typeof ageRadiusSchema>

/**
 * 駅の年齢別の人口（全半径・2015〜2050 年）。駅詳細は全半径を一度に返し、半径の切り替えは手元で選び直す（再取得しない）。
 * 2015・2020 年は国勢調査、2025 年からは R6 推計（どの年が推計かは各年の `projected`）。
 */
export const ageStructureSchema = z.object({
  radii: z.array(ageRadiusSchema),
})
export type AgeStructure = z.infer<typeof ageStructureSchema>

export const stationDetailSchema = z.object({
  station: stationRowSchema,
  series: z.array(metricSeriesSchema),
  /**
   * 年齢別の人口（2026-11-25）。表に無い駅は null。**配備の切り替わりの間にブラウザに残る古い応答**（`max-age=300`）には
   * この項目が無いので、省かれていても null と読む（人口タブの年齢の図だけが出ない）。
   */
  ageStructure: ageStructureSchema.nullable().default(null),
})
export type StationDetail = z.infer<typeof stationDetailSchema>

// --- ランキング / 散布のレスポンス --------------------------------------
export const metricRefSchema = z.object({
  key: z.string(),
  labelJa: z.string(),
  unit: unitSchema,
})
export type MetricRef = z.infer<typeof metricRefSchema>

export const rankingResponseSchema = z.object({
  metric: metricRefSchema,
  prefectures: z.array(z.string()), // 空＝全国（P6c）
  operators: z.array(z.string()).default([]), // 空＝全社（260801）
  operatorLabels: operatorLabelsSchema, // operators の表示名（同じ順・261008 L4）
  routes: z.array(z.string()).default([]), // 空＝全路線（260801）
  routeTypes: z.array(z.number()).default([]), // 空＝全種別（260801）
  lines: z.array(lineRefSchema).default([]), // 空＝絞らない（運行系統・261008 L2）
  ...areaEchoShape,
  order: orderSchema,
  offset: z.number(), // このページの先頭順位-1（P6c）
  total: z.number(), // フィルタ後の総件数（P6c）
  rows: z.array(rankingRowSchema),
  /** 行の注意の印（`rows[].noticed`）の意味。印のある行があるときだけ（2026-11-25・`domain/ranking/notice.ts`）。 */
  noticeJa: z.string().optional(),
  /**
   * 値の範囲（2026-12-11・不動産 PR-3）。範囲を指定したときだけ。`labelJa` は「6,000 万円以下」。`total` は範囲の中の駅の数で、
   * `outOfBoundsCount` は範囲の外の駅の数（絞り込みの中で値のある駅のうち・⚠ を除くなら除いたあと）。
   */
  bounds: z
    .object({ min: z.number().nullable(), max: z.number().nullable(), labelJa: z.string() })
    .optional(),
  outOfBoundsCount: z.number().optional(),
  /** 並べ方。近い順のときだけ `distance`（値の順の応答は以前と同じ形）。 */
  sort: z.literal('distance').optional(),
})
export type RankingResponse = z.infer<typeof rankingResponseSchema>

export const growthResponseSchema = z.object({
  x: metricRefSchema,
  y: metricRefSchema,
  prefectures: z.array(z.string()), // 空＝全国（P6c）
  operators: z.array(z.string()).default([]), // 空＝全社（260730）
  operatorLabels: operatorLabelsSchema, // operators の表示名（同じ順・261008 L4）
  routes: z.array(z.string()).default([]), // 空＝全路線（260731）
  routeTypes: z.array(z.number()).default([]), // 空＝全種別（260731）
  lines: z.array(lineRefSchema).default([]), // 空＝絞らない（運行系統・261008 L2）
  ...areaEchoShape,
  clusterCount: z.number(),
  excludedLowN: z.number(),
  points: z.array(scatterPointSchema),
})
export type GrowthResponse = z.infer<typeof growthResponseSchema>

/** 運営会社の一覧（GET /api/operators）。散布の会社セレクタが参照する。 */
export const operatorSchema = z.object({
  /** 会社の鍵（国土数値情報 S12 の会社名・条件や URL にはこれを使う）。 */
  name: z.string(),
  /**
   * 人に見せる名前（駅データ.jp の事業者名：「JR東日本」「東京メトロ」「東京都交通局」・2026-10-08 L4）。
   * 路線の無い会社は `name` と同じ。古いキャッシュには無いことがあるので optional（無ければ `name` を出す）。
   */
  label: z.string().optional(),
  stationCount: z.number(),
  /**
   * その会社が走行する都道府県（260731・都道府県セレクタとの連動に使う）。
   * 1 日キャッシュの古い応答には無いことがあるため optional＋既定 `[]`（連動が無効になるだけ）。
   */
  prefectures: z.array(z.string()).default([]),
})
export type Operator = z.infer<typeof operatorSchema>

export const operatorsResponseSchema = z.object({
  operators: z.array(operatorSchema), // 駅グループ数の多い順
})
export type OperatorsResponse = z.infer<typeof operatorsResponseSchema>

/** 路線の一覧（GET /api/routes）。散布の路線セレクタが参照する（260731）。 */
export const routeSchema = z.object({
  route: z.string(),
  stationCount: z.number(),
  /** その路線を運営する会社（同名で会社が異なる路線があるため配列・例「本線」は 10 社）。 */
  operators: z.array(z.string()).default([]),
  /** 事業者種別（1:JR新幹線 2:JR在来線 3:公営 4:民営 5:第三セクター）。同名で異なる場合がある。 */
  routeTypes: z.array(z.number()).default([]),
})
export type Route = z.infer<typeof routeSchema>

export const routesResponseSchema = z.object({
  routes: z.array(routeSchema), // 駅グループ数の多い順
})
export type RoutesResponse = z.infer<typeof routesResponseSchema>

/**
 * 路線（運行系統）の一覧（GET /api/lines・261008 L2）。**利用者が呼ぶ路線**で、JR山手線は環状 30 駅
 * （上の routes＝法令上の路線では 17 駅）。共通の条件 `lines` には lineCd を渡す。
 */
export const lineSchema = z.object({
  lineCd: z.number().int(),
  name: z.string(), // 利用者の呼び方（「JR山手線」「JR中央線(快速)」「東京メトロ東西線」）
  formalName: z.string(), // 正式名（「JR京都線」→「JR東海道本線(京都～大阪)」）
  companyName: z.string(), // 事業者名（「JR東日本」「東京メトロ」「東京都交通局」）
  companyShort: z.string(), // 略称（「相鉄」「南海」）
  /** S12 の会社名（`operators` の条件と同じ語彙）。自分の会社名が S12 に無い事業者（線路の持ち主）は null。 */
  operator: z.string().nullable(),
  color: z.string().nullable(), // 路線色（"#80C241"）
  colorName: z.string().nullable(),
  lineType: z.number().int(),
  lineTypeLabel: z.string(), // 「一般」「地下鉄」「路面電車」…
  isLoop: z.boolean(), // 環状（並びの最初と最後がつながる）
  stationCount: z.number().int(), // 駅グループの数
  prefectures: z.array(z.string()), // 駅のある都道府県（駅の多い順）
})
export type Line = z.infer<typeof lineSchema>

export const linesResponseSchema = z.object({
  /** 出典と版（「駅データ.jp 2024-04-26」）。 */
  source: z.string(),
  sourceUrl: z.string(),
  lines: z.array(lineSchema), // 路線コードの順（事業者ごとにまとまる）
})
export type LinesResponse = z.infer<typeof linesResponseSchema>

// --- ハザード・レイヤカタログ（GET /api/hazard/catalog・260824_flood §6） ---

export const hazardCatalogQuerySchema = z.object({ group: hazardGroupSchema.optional() })

/** レイヤ制御の見出し 1 つ（グループ）。レイヤが 0 件のグループは返さない。 */
export const hazardGroupRefSchema = z.object({
  group: hazardGroupSchema,
  labelJa: z.string(),
  layerKeys: z.array(z.string()),
})
export type HazardGroupRef = z.infer<typeof hazardGroupRefSchema>

/** 危険度レベルの自己記述（消費側が constants を知らなくても描ける）。 */
export const hazardLevelRefSchema = z.object({
  level: hazardLevelSchema,
  labelJa: z.string(),
  color: z.string(),
})
export type HazardLevelRef = z.infer<typeof hazardLevelRefSchema>

/**
 * ハザード・カタログの応答。**自己記述的**にするため、レイヤ本体だけでなく
 * グループ・危険度のラベルと色も返す（LLM がそのまま説明に使える・architecture.md §6）。
 */
export const hazardCatalogResponseSchema = z.object({
  version: z.number(),
  groups: z.array(hazardGroupRefSchema),
  levels: z.array(hazardLevelRefSchema),
  /** 全応答に添える免責（UI も AI もこの 1 文を使う）。 */
  disclaimerJa: z.string(),
  layers: z.array(hazardLayerSchema),
})
export type HazardCatalogResponse = z.infer<typeof hazardCatalogResponseSchema>

// --- ハザード：地点（GET /api/hazard/point・260824_flood §6.1） ------------

/**
 * クエリ文字列の数値。**欠落と空文字を 0 にしない。**
 *
 * `z.coerce.number()` は `Number(null)` も `Number('')` も **0** にするので、
 * `?lat=35.7`（lon 欠落）が**経度 0 度**として通ってしまう。地点のハザードでは、
 * これは「500 で落ちる」で済まず、**別の場所について自信満々に『指定区域に入っていません』と
 * 答える**という最悪の壊れ方になりうる（§7.5）。だから欠落として扱い、400 で弾く。
 */
export function queryNumber(min: number, max: number) {
  return z.preprocess(
    (value) => (value === '' || value === null ? undefined : value),
    z.coerce.number({ error: '数値が必要です（未指定・空文字は不可）' }).min(min).max(max),
  )
}

/** 緯度経度は必須。名前は「現在地」「亀有駅」など、呼び名を UI から渡せるようにする。 */
export const hazardPointQuerySchema = z.object({
  lon: queryNumber(-180, 180),
  lat: queryNumber(-90, 90),
  placeJa: z.string().min(1).max(60).optional(),
})
export type HazardPointQuery = z.infer<typeof hazardPointQuerySchema>

// --- バスが 1 路線だけの場所（GET /api/transit/*・2026-12-31・応答の形は `./transit`） -----------------

/** 市区町村を探す言葉の長さの上限（いちばん長い「鹿児島県大島郡…町」の 2 倍ほど）。 */
export const MUNICIPALITY_QUERY_MAX_CHARS = 30

/** まちを探す（`?q=横浜`）。 */
export const transitMunicipalityQuerySchema = z.object({
  q: z
    .string({ error: '市区町村の名前が必要です' })
    .trim()
    .min(1, '市区町村の名前が必要です')
    .max(
      MUNICIPALITY_QUERY_MAX_CHARS,
      `市区町村の名前は ${MUNICIPALITY_QUERY_MAX_CHARS} 文字までです`,
    ),
})

/** 場所に来る路線（`?lon=&lat=`）。日本の範囲だけ（DB の関数 `transit_point` と同じ）。 */
export const transitPointQuerySchema = z.object({
  lon: queryNumber(POINT_AREA_BOUNDS.west, POINT_AREA_BOUNDS.east),
  lat: queryNumber(POINT_AREA_BOUNDS.south, POINT_AREA_BOUNDS.north),
})

/** 浸水ナビ（想定最大規模）の 1 河川。「どの川が・何 m・何分後に・何日続く」がここに揃う。 */
export const hazardRiverSchema = z.object({
  nameJa: z.string(),
  /** 最大浸水深（m）。 */
  maxDepthM: z.number().nullable(),
  /** 最速到達時間（分）。 */
  arriveMin: z.number().nullable(),
  /** 最大継続時間（分）。 */
  continueMin: z.number().nullable(),
})
export type HazardRiver = z.infer<typeof hazardRiverSchema>

/**
 * その点は区域外だが、**近くが区域**のときの手掛かり（§8.3・§6.2 の追記）。
 *
 * 出所で意味が違うので、必ず一緒に運ぶ。
 * - `mesh` … **隣の 250m メッシュ**が区域（混在セルと GPS 誤差を補う）
 * - `tile` … **約 20m 以内**が区域（区域の縁。土砂のようにメッシュを持たない災害で効く）
 */
export const hazardNeighbourSchema = z.object({
  layerKey: z.string(),
  labelJa: z.string(),
  level: hazardLevelSchema,
  source: z.enum(['tile', 'mesh']),
  /** 「約 20m 以内」など、距離感の言い方（UI と AI で割らないようサーバが作る）。 */
  proximityJa: z.string(),
})
export type HazardNeighbour = z.infer<typeof hazardNeighbourSchema>

/** 総合判定（**必ずサーバが決める**。ここをフロントに書くと AI が同じ判断をできなくなる）。 */
export const hazardVerdictSchema = z.object({
  level: hazardLevelSchema,
  headlineJa: z.string(),
  /** 立退き／垂直避難／その場に留まる。**情報が足りないときは null**（断定しない）。 */
  evacuation: evacuationActionSchema.nullable(),
  reasonsJa: z.array(z.string()),
})
export type HazardVerdict = z.infer<typeof hazardVerdictSchema>

/**
 * 地点のハザード（意味づけ済み）。UI も AI もこの 1 つの形を読む。
 * **生の画素値・生のコード値は返さない**（architecture.md §6）。
 */
export const hazardPointResponseSchema = z.object({
  point: z.object({ lon: z.number(), lat: z.number(), placeJa: z.string() }),
  /** その地点を含む 250m メッシュ（コード・1 辺・中心）。 */
  mesh: z.object({
    code: z.string(),
    sizeM: z.number().int(),
    center: z.object({ lon: z.number(), lat: z.number() }),
  }),
  /** 平均標高（m）。配布しているのは平均のみで、無い区画は null。 */
  terrain: z.object({ elevMeanM: z.number().nullable() }),
  hazards: z.array(hazardItemSchema),
  neighbours: z.array(hazardNeighbourSchema),
  rivers: z.array(hazardRiverSchema),
  verdict: hazardVerdictSchema,
  /** 応答全体の確からしさ＝`hazards` のうち最も弱いもの。 */
  certainty: hazardCertaintySchema,
  /** 網羅性の注記（「白＝安全」と読ませない・§7.5-2）。 */
  coverageNotesJa: z.array(z.string()),
  /**
   * 災害の種類ごとの状態（5 種類・`docs/261110_fix_PLAN.md` §8.4）。`pointHazard` は必ず埋める。
   * 下の 2 つと合わせて**省略できる**のは、配備の切り替わりの間にキャッシュに残る古い応答
   * （3 つが無い）も、新しい画面がそのまま受けられるようにするため。
   */
  groupStates: z.array(hazardGroupStateSchema).optional(),
  /** 畳まずに見せる注意（0〜2 文）。「該当なし」などを安全と読ませない 1 文。 */
  keyNotesJa: z.array(z.string()).optional(),
  /** その場所にしか無い具体的な事実（0〜2 文。浸水ナビの到達・継続の時間）。 */
  highlightsJa: z.array(z.string()).optional(),
  sources: z.array(sourceRefSchema),
  /** 取得できなかったものの説明。**部分応答であることを隠さない**（§6.3）。 */
  notesJa: z.array(z.string()),
  disclaimerJa: z.string(),
})
export type HazardPointResponse = z.infer<typeof hazardPointResponseSchema>

// --- ハザード：アラート（GET /api/hazard/alerts・260824_flood §3.3(d)・§8.4） ------

/** 地点は必須。呼び名は UI から渡せる（「現在地」「亀有駅」）。 */
export const hazardAlertQuerySchema = z.object({
  lon: queryNumber(-180, 180),
  lat: queryNumber(-90, 90),
  placeJa: z.string().min(1).max(60).optional(),
})
export type HazardAlertQuery = z.infer<typeof hazardAlertQuerySchema>

/** 警戒レベル**相当**（0＝発表なし）。市町村が出す「警戒レベル◯」そのものではない。 */
export const alertLevelSchema = z.literal([...ALERT_LEVELS])

/** 気象庁が発表している 1 件（意味づけ済み）。 */
export const hazardAlertWarningSchema = z.object({
  code: z.string(),
  nameJa: z.string(),
  /** 未知のコードは種別も分からない（`null`）。**黙って落とさない**。 */
  kindJa: jmaWarningKindSchema.nullable(),
  alertLevel: alertLevelSchema,
  /** どの二次細分区域の発表か（市が複数区域に分かれるとき効く）。 */
  areaJa: z.string(),
  statusJa: z.string(),
  /** 気象庁が添えている補足（例「２７日８時から１３時まで、警戒レベル４相当」）。 */
  detailJa: z.string().nullable(),
})
export type HazardAlertWarning = z.infer<typeof hazardAlertWarningSchema>

/** 指定河川洪水予報の 1 件（氾濫注意〜氾濫発生）。 */
export const hazardFloodForecastSchema = z.object({
  riverNameJa: z.string(),
  nameJa: z.string(),
  alertLevel: alertLevelSchema,
  reportedAt: z.string().nullable(),
})
export type HazardFloodForecast = z.infer<typeof hazardFloodForecastSchema>

/** 地点が属する気象庁の区域。 */
export const hazardAlertAreaSchema = z.object({
  municipalityCode: z.string(),
  municipalityJa: z.string(),
  prefectureJa: z.string(),
  areas: z.array(z.object({ code: z.string(), nameJa: z.string() })),
})
export type HazardAlertArea = z.infer<typeof hazardAlertAreaSchema>

/**
 * 「いま、その地点はどうなっているか」。**平時の「もし起きたら」（`/api/hazard/point`）とは別物**で、
 * 混ぜて表示しない（§7.4 は 2 段に分けている）。
 */
export const hazardAlertsResponseSchema = z.object({
  /**
   * どの場所の答えか（見出しやカードの主語）。地点で引けば地点の呼び名（「亀有駅」「この地点」）、市区町村の名前で引けば
   * その市区町村（「横浜市港北区」）、名前で場所を決められなければ言われた名前のまま（2026-10-15）。
   */
  placeJa: z.string(),
  /**
   * 地点で引いたときの地点（`/api/hazard/alerts` は常に地点）。AI の道具が**市区町村の名前で引いたとき**と、名前で場所を
   * 決められなかったときは null——警報は区域に出るもので、名前から 1 点を作ると「その点の話」に読める（2026-10-15）。
   */
  point: z.object({ lon: z.number(), lat: z.number(), placeJa: z.string() }).nullable(),
  /** 海上・国外など、市区町村が決まらないとき（名前で場所を決められなかったときも）は null。 */
  area: hazardAlertAreaSchema.nullable(),
  alertLevel: alertLevelSchema,
  /** カードや地図で使う危険度（警戒レベル相当からの写像）。 */
  level: hazardLevelSchema,
  headlineJa: z.string(),
  warnings: z.array(hazardAlertWarningSchema),
  /** その区域を対象にした指定河川洪水予報（発表中のものだけ）。 */
  floodForecasts: z.array(hazardFloodForecastSchema),
  reasonsJa: z.array(z.string()),
  /** 気象庁の発表時刻。**10 分前の情報を「今」と言わない**ため必ず出す（§7.4）。 */
  reportedAt: z.string().nullable(),
  /** **この判定に含まれていないもの**（市町村が出す避難情報）。必ず表示する。 */
  limitationsJa: z.array(z.string()),
  sources: z.array(sourceRefSchema),
  notesJa: z.array(z.string()),
  disclaimerJa: z.string(),
})
export type HazardAlertsResponse = z.infer<typeof hazardAlertsResponseSchema>

// --- ハザード：避難先（GET /api/hazard/evacuation・260824_flood §3.5・§8.5） ------

/**
 * 災害種別は**必須**にする。既定で「洪水」に倒すと、土砂災害を心配している人に
 * **洪水にしか対応していない避難場所**を返しうる（§11 リスク 10 ＝人命）。
 * 呼び出し側（UI もチャットも）が必ず選ぶ。
 */
export const hazardEvacuationQuerySchema = z.object({
  lon: queryNumber(-180, 180),
  lat: queryNumber(-90, 90),
  for: evacuationDisasterKeySchema,
  placeJa: z.string().min(1).max(60).optional(),
  radiusM: queryNumber(500, 20_000).optional(),
  top: queryNumber(1, 20).optional(),
})
export type HazardEvacuationQuery = z.infer<typeof hazardEvacuationQuerySchema>

/** 想定区域との重なり方（`shared/hazard-mesh` の `CellCertainty` と同値）。 */
export const hazardCertaintyOfAreaSchema = z.enum(['outside', 'partial', 'inside'])

/** 避難先 1 件（意味づけ済み。UI も AI もこの形だけを読む）。 */
export const hazardEvacuationSiteSchema = z.object({
  nameJa: z.string(),
  addressJa: z.string(),
  lon: z.number(),
  lat: z.number(),
  distanceM: z.number().int(),
  /** 「約1.2km」。UI と AI で言い方を変えないよう、文字列もサーバが作る。 */
  distanceJa: z.string(),
  /** 八方位（「北東」）。地図が見られない状況でも動ける情報にする。 */
  bearingJa: z.string(),
  /** その場所が指定されている災害種別（表示名）。**洪水だけとは限らない。** */
  disastersJa: z.array(z.string()),
  /**
   * **その災害の**想定区域との重なり方（`null`＝判定できない）。
   * **真偽値にしない**——言い切れるのは両端だけである（§5.9）。
   */
  hazardAreaCertainty: hazardCertaintyOfAreaSchema.nullable(),
  /**
   * どこから読んだか（§6.3 の優先順位）。`tile`＝公式タイルの画素（点そのもの・地図と同じ）、
   * `mesh`＝250m メッシュ（区間でしか言えない）。判定できなければ null。
   * **同じ `inside` でも意味の強さが違う**ので、確からしさと一緒に運ぶ。
   */
  hazardAreaSource: z.enum(['tile', 'mesh']).nullable(),
  /** 上の重なり方の日本語（UI と AI で言い方を割らないよう、サーバが作る）。 */
  hazardAreaJa: z.string(),
  /** 当たった区域の名前（「土砂災害警戒区域（イエローゾーン）」など）。無ければ null。 */
  hazardAreaDetailJa: z.string().nullable(),
  elevationM: z.number().nullable(),
  remarksJa: z.string().nullable(),
})
export type HazardEvacuationSite = z.infer<typeof hazardEvacuationSiteSchema>

/** 避難先の一覧（`/api/hazard/evacuation` と AI ツール `findEvacuationSites` が共有）。 */
export const hazardEvacuationResponseSchema = z.object({
  point: z.object({ lon: z.number(), lat: z.number(), placeJa: z.string() }),
  forDisaster: evacuationDisasterKeySchema,
  forDisasterJa: z.string(),
  /** 「指定緊急避難場所」。滞在する「指定避難所」と混同させないため、応答に必ず入れる。 */
  siteKindJa: z.string(),
  searchRadiusM: z.number().int(),
  headlineJa: z.string(),
  sites: z.array(hazardEvacuationSiteSchema),
  /** **必ず全部表示する**（開設状況は分からない・直線距離である・指定避難所ではない…）。 */
  limitationsJa: z.array(z.string()),
  notesJa: z.array(z.string()),
  sources: z.array(sourceRefSchema),
  disclaimerJa: z.string(),
})
export type HazardEvacuationResponse = z.infer<typeof hazardEvacuationResponseSchema>

// --- ハザード：脱出方向（GET /api/hazard/escape・260824_flood §8.6） ------

/** 災害種別は**必須**（避難先と同じ理由・§11 リスク 10）。 */
export const hazardEscapeQuerySchema = z.object({
  lon: queryNumber(-180, 180),
  lat: queryNumber(-90, 90),
  for: evacuationDisasterKeySchema,
  placeJa: z.string().min(1).max(60).optional(),
})
export type HazardEscapeQuery = z.infer<typeof hazardEscapeQuerySchema>

/** いちばん近い「区域の外」の向き。**経路ではなく方向と直線距離だけ**（§0.4）。 */
export const hazardEscapeDirectionSchema = z.object({
  /** 八方位（「北東」）。地図が見られない状況でも動ける情報にする。 */
  bearingJa: z.string(),
  distanceM: z.number().int(),
  /** 「約620m」。UI と AI で言い方を割らないよう、サーバが作る。 */
  distanceJa: z.string(),
  /** 目標セルの中心（地図に印を出せる）。 */
  lon: z.number(),
  lat: z.number(),
})
export type HazardEscapeDirection = z.infer<typeof hazardEscapeDirectionSchema>

/**
 * 脱出方向（`/api/hazard/escape` と AI ツール `findEscapeDirection` が共有）。
 *
 * ⚠ **これは経路案内ではない。** `limitationsJa` を落とすと、方向と距離だけが独り歩きする。
 */
export const hazardEscapeResponseSchema = z.object({
  point: z.object({ lon: z.number(), lat: z.number(), placeJa: z.string() }),
  forDisaster: evacuationDisasterKeySchema,
  /** 「洪水の想定区域」。見出しにも使う。 */
  forDisasterJa: z.string(),
  /**
   * 起点がその区域の中にあったか（外なら方向は要らない）。
   * **`null` は「判定できない」**——メッシュを持たない災害・読めなかった区画。
   */
  inside: z.boolean().nullable(),
  /** 見つからなかったときは null（**「無い」という意味ではない**）。 */
  direction: hazardEscapeDirectionSchema.nullable(),
  searchRadiusM: z.number().int(),
  headlineJa: z.string(),
  /** **必ず全部表示する**（直線距離である・移動が安全とは限らない・250m の目安…）。 */
  limitationsJa: z.array(z.string()),
  notesJa: z.array(z.string()),
  sources: z.array(sourceRefSchema),
  disclaimerJa: z.string(),
})
export type HazardEscapeResponse = z.infer<typeof hazardEscapeResponseSchema>

// --- 駅周辺のプロフィール（GET /api/stations/[grp]/profile・261009 B4） ----------

/** 集約半径。カタログの列がこの 6 段でしか存在しないので、6 段以外は 400 にする。 */
const radiusParam = z.coerce
  .number()
  .int()
  .refine((value) => RADII_M.some((radius) => radius === value), {
    message: `半径は ${RADII_M.join(' / ')} m のいずれかです`,
  })

/** 集計半径（6 段のどれか・既定 1km）。指標によっては近い半径に替える（応答の各項目の `radiusM`・`noteJa`）。 */
export const stationProfileQuerySchema = z.object({ radiusM: radiusParam.default(1000) })
export type StationProfileQuery = z.infer<typeof stationProfileQuerySchema>

/**
 * 駅周辺のプロフィール（駅×半径の要点・県内／市内での位置・性格の目安・災害の要約・見ていないこと）。
 * 部品の形は `profile.ts`（GUI Chat Protocol のパネルと共有）。
 */
export const stationProfileSchema = z.object({
  station: stationRowSchema,
  /** 選んだ集計半径（m）。 */
  radiusM: z.number(),
  /** 市内の比較に使った市区町村（政令市は市全体）。無ければ null。 */
  area: z.string().nullable(),
  /** 位置の凡例（「県内＝神奈川県、市内＝横浜市の駅と比べた位置です（…）」）。 */
  positionsLegendJa: z.string(),
  character: areaCharacterSchema,
  sections: z.array(profileSectionSchema),
  /** 災害の要約。事前計算が無い駅は null（＝分からない。安全ではない）。 */
  hazard: profileHazardSchema.nullable(),
  /** このプロフィールが**見ていないこと**（治安・学校・生活施設・家賃…）。必ず並べて出す。 */
  notCoveredJa: z.array(z.string()),
  /** 全体に効く注意（順位の意味・円で集計していること・年の違い）。 */
  notesJa: z.array(z.string()),
  /** 使った指標の出典（権利表記を落とさない）。災害の出典は `hazard.sources`。 */
  sources: z.array(profileSourceSchema),
})
export type StationProfile = z.infer<typeof stationProfileSchema>

// --- エリア要約・駅の色分け（GET /api/areas/summary・/api/stations/classes・261010 B5b） -----------

const AREAS_ERROR = `エリア（area）は 1〜${MAX_AREAS} つ（同じパラメータを繰り返す：area=muni:14100&area=muni:14130）`

/**
 * エリアの文字列の並び（`area` を**繰り返して**渡す。範囲の bbox がカンマを含むので、カンマでは区切らない）。
 * 書き方の検証（jp・pref・muni・line・near・bbox）はドメイン（`src/domain/area-summary/refs.ts`）がする。
 */
const areaListParam = z
  .array(z.string().trim().min(1, { error: 'エリアの文字列が空です（例：muni:14100）' }).max(200))
  .min(1, { error: AREAS_ERROR })
  .max(MAX_AREAS, { error: AREAS_ERROR })

/** エリア要約の入力：エリア（1〜4・2 つ以上は比較）・駅の分布の半径（既定 1km）・色分けの指標（省略＝人口の増減・none＝なし）。 */
export const areaSummaryQuerySchema = z.object({
  areas: areaListParam,
  radiusM: radiusParam.default(1000),
  colorBy: z.string().trim().min(1).max(80).optional(),
})
export type AreaSummaryQuery = z.infer<typeof areaSummaryQuerySchema>

/**
 * エリアの図を開いた直後のエリアの入力（2026-10-15 B5e）：選択中の駅（grp）か、地図の見えている範囲（bbox「西,南,東,北」）。
 * 両方あれば駅を先に見る。
 */
export const areaLocateQuerySchema = z.object({
  grp: z.string().trim().min(1).max(80).optional(),
  bbox: z.string().trim().min(1).max(200).optional(),
})
export type AreaLocateQuery = z.infer<typeof areaLocateQuerySchema>

/**
 * 駅の色分けの入力：指標（ランキングできる key）とエリア（1〜4・合わせて 1 つの凡例）。`max` は上限（2026-12-11・不動産 PR-3）：
 * 段は上限で替えず、上限より高い駅に印を付ける（指標の単位・画面に出る値で比べる）。
 */
export const stationClassesQuerySchema = z.object({
  metric: z.string().trim().min(1).max(80),
  areas: areaListParam,
  max: boundQuery('max'),
})
export type StationClassesQuery = z.infer<typeof stationClassesQuerySchema>

export const healthResponseSchema = z.object({ ok: z.literal(true) })
export type HealthResponse = z.infer<typeof healthResponseSchema>

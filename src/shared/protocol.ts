/**
 * GUI Chat Protocol (Map Edition) v1 — 構造化UI（クリック）と LLM（会話）が
 * produce/consume する共通の応答型（architecture.md §4・plan_fable §3.2）。
 *
 * P5/P6 の UI パネルはこの Panel 型を props に取り、Step2 でそのままレンダラになる。
 * すべて Zod で定義し、型は z.infer で導出する（UI と AI が同一の型を共有）。
 */

import { z } from 'zod'
import { categorySchema, formatSchema } from './catalog'
import {
  evacuationActionSchema,
  hazardCertaintySchema,
  hazardLevelSchema,
  hazardSourceSchema,
} from './hazard'
import { summaryHazardGroupSchema } from './hazard-summary'
import { areaCharacterSchema, profileHazardSchema, profileSectionSchema } from './profile'
import {
  areaComparisonTableSchema,
  areaSummaryCardSchema,
  stationLegendSchema,
} from './area-summary'
import { MAX_AREAS } from './area-ref'
import { MUNICIPALITY_CODE_PATTERN } from './transit-codes'

// --- メッセージ ---------------------------------------------------------
export const messageSchema = z.object({
  role: z.enum(['assistant', 'user']),
  text: z.string(),
})
export type Message = z.infer<typeof messageSchema>

// --- 地図アクション（返答ストリーミング中に即時実行） -------------------
/** 駅と地点の地図に描ける操作（MCP の `render_map` が受け取るのもこれ）。 */
export const drawnActionSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('flyTo'),
    lon: z.number(),
    lat: z.number(),
    zoom: z.number().optional(),
  }),
  z.object({ type: z.literal('selectStation'), grp: z.string(), radiusM: z.number().optional() }),
  z.object({ type: z.literal('highlightStations'), grps: z.array(z.string()) }),
  z.object({ type: z.literal('clearOverlays') }),
  /**
   * ハザードレイヤの表示切替（260824_flood §6.4）。`layers` はハザード・カタログに実在する key で、
   * **空配列＝すべて消す**。`opacity` は 0.3–0.9（`constants.HAZARD_OPACITY_*`）。
   * 生の key をそのまま流さない（受け手が `resolveHazardLayerKeys` で正規化する）。
   */
  z.object({
    type: z.literal('setHazardLayers'),
    layers: z.array(z.string()),
    opacity: z.number().optional(),
  }),
  /**
   * 駅ではない**任意の地点**を指す（地図クリック・現在地・避難先）。
   * 水害は「その一点の話」なので、駅選択とは別の操作系が要る（同 §7.1）。
   */
  z.object({
    type: z.literal('showPoint'),
    lon: z.number(),
    lat: z.number(),
    labelJa: z.string().optional(),
  }),
  /**
   * **複数の行き先**を地図に置く（避難先・§8.5）。`showPoint`（今いる・聞かれた 1 点）とは
   * 役割が違うので別の操作にしてある——同じ印にすると「どこからどこへ」が読めなくなる。
   * 並びは一覧と同じで、地図には**番号**が出る（一覧の何番かが分かる）。
   * **空配列＝すべて消す。**
   */
  z.object({
    type: z.literal('highlightPoints'),
    points: z.array(z.object({ lon: z.number(), lat: z.number(), labelJa: z.string() })),
  }),
  /**
   * **エリアの駅を、指標の値で色分けする**（2026-10-11 B5c・`docs/261001_fix_user_feedback_ui.md` §6.12.6）。
   * 値の列ではなく**条件**を運ぶ——全国は 9,273 駅で、値を写すと `render_map` の入力や URL に収まらない。
   * 受け手は共通 API `GET /api/stations/classes` で凡例と駅ごとの段を引いて描く（分け方と色はサーバの 1 か所）。
   *
   * - `metricKey`：駅の指標のカタログの key（ランキングできるもの）。**null＝色分けを消す**（そのとき `areas` は空）
   * - `areas`：エリアの文字列（`shared/area-ref.ts`）を 1〜4 つ。2 つ以上は合わせて 1 つの凡例
   * - 書き方（知らない指標・エリア）の検証は共通 API がする。ここで弾くと、1 つの誤りで応答の地図操作を丸ごと捨ててしまう
   * - 回答が色分けを送らなければ、前の色分けは残る（ハザードのレイヤと同じ）。`clearOverlays` は色分けも消す
   * - `max`：上限（任意・指標の単位・2026-12-11・不動産 PR-3）。段は上限で替えず、上限より高い駅を薄く描く。知らない受け手は
   *   この欄を捨てて今までどおり描く（開いたままの古い画面）
   */
  z
    .object({
      type: z.literal('colorStations'),
      metricKey: z.string().min(1).nullable(),
      areas: z.array(z.string().min(1)).max(MAX_AREAS),
      max: z.number().optional(),
    })
    .refine(
      (action) => (action.metricKey === null ? action.areas.length === 0 : action.areas.length > 0),
      {
        message: `colorStations は、色分けするなら areas を 1〜${MAX_AREAS} つ、消すなら metricKey: null と空の areas を渡す`,
      },
    ),
])

/**
 * **バスの地図で、まちを開く**（`/bus?m=コード`・2027-01-01・PR-4）。`districtJa` があれば、その地区へ寄って印を付ける。
 * バスの画面でないとき（ふだんの地図・知らない受け手）は何もしない——答えの下に、バスの地図への入口がある。
 */
const showMunicipalitySchema = z.object({
  type: z.literal('showMunicipality'),
  code: z.string().regex(MUNICIPALITY_CODE_PATTERN),
  districtJa: z.string().nullable(),
})

export const mapActionSchema = z.discriminatedUnion('type', [
  ...drawnActionSchema.options,
  showMunicipalitySchema,
])
/** 駅と地点の地図に描ける操作。 */
export type DrawnAction = z.infer<typeof drawnActionSchema>
export type MapAction = z.infer<typeof mapActionSchema>
/** バスの地図でまちを開く（`showMunicipality`）操作。 */
export type ShowMunicipalityAction = Extract<MapAction, { type: 'showMunicipality' }>
/** 駅の色分け（`colorStations`）の操作。 */
export type ColorStationsAction = Extract<MapAction, { type: 'colorStations' }>

// --- パネル部品 ---------------------------------------------------------
/** 表示先ヒント（チャット=inline 既定・⤢で drawer/modal へ昇格）。 */
export const placementSchema = z.enum(['inline', 'drawer', 'modal']).optional()
/** 表示バリアント（チャット内=compact／ドロワー・モーダル=full）。 */
export const sizeSchema = z.enum(['compact', 'full']).optional()

/** 信頼性フラグの注意表示（lowbase/lown）。 */
export const reliabilityFlagSchema = z.object({
  label: z.string(),
  level: z.enum(['warn', 'info']),
})
export type ReliabilityFlag = z.infer<typeof reliabilityFlagSchema>

/**
 * 出典の参照（ハザードは「いつの・誰のデータか」を必ず添える・260824_flood §7.5-3）。
 *
 * この 1 件は 2 つの仕事をしている（260828_fix_flood §11.3）。
 * ①**法的な出典表示**（`labelJa`・配信元の verbatim）……同じ文なら 1 回出せばよい
 * ②**凡例・詳細ページへのリンク**（`url`）……データセットごとに要る
 * `forJa` は②のための名前で、「そのリンクが何のためか」（例「洪水」「高潮」）。
 * 表示は `labelJa` で束ね、`forJa` をリンクの文字にする——こうすると①を繰り返さずに
 * ②を 1 本も落とさない（同 §11.5 案 C）。`null` は「束ねる相手がいない」（従来どおりの 1 行）。
 */
export const sourceRefSchema = z.object({
  labelJa: z.string(),
  url: z.string().nullable(),
  license: z.string(),
  forJa: z.string().nullable(),
})
export type SourceRef = z.infer<typeof sourceRefSchema>

/** 地点に該当したハザード 1 件（レイヤ名＋階級ラベル＋危険度）。 */
export const hazardItemSchema = z.object({
  layerKey: z.string(),
  /** レイヤ名（例「洪水浸水想定区域（想定最大規模）」）。 */
  labelJa: z.string(),
  /** 階級のラベル（例「3.0〜5.0m 未満」）。 */
  valueJa: z.string(),
  /** その階級の意味（例「2 階部分が浸水する高さ」）。 */
  meaningJa: z.string().nullable(),
  level: hazardLevelSchema,
  /**
   * 値のあとに括弧で添える言い方（2026-10-15）。無ければ危険度のラベル（「想定区域外」「警戒」…・平時のハザードマップの言い方）、
   * **null なら添えない**——警報・河川の予報の行は値に「警戒レベル3相当」が入っていて、括弧のラベルはレベル 0 では誤り
   * （雷注意報が「想定区域外」と読める）、それ以外では重複になる。
   */
  levelLabelJa: z.string().nullable().optional(),
  /** 公式凡例の色（未確定は null＝色見本を出さない）。 */
  color: z.string().nullable(),
  /** どこから得た値か（浸水ナビ ＞ 公式タイル ＞ メッシュ・260824_flood §6.3）。 */
  source: hazardSourceSchema,
  /**
   * メッシュ由来のときだけ意味を持つ。250m セルのうち区域が占める割合（0–1）。
   * **0 と 1 だけが厳密**で、間は約 6.7 ポイント刻みの近似（同 §5.9）。
   */
  coverage: z.number().nullable(),
  /** この 1 行の確からしさ。UI と AI はこれを見て言い方を変える。 */
  certainty: hazardCertaintySchema,
})
export type HazardItem = z.infer<typeof hazardItemSchema>

/**
 * 災害の種類ごとの状態（`docs/261110_fix_PLAN.md` §8.4）。**5 種類が必ずどれか 1 つに入る。**
 * どれを先に採るかは `domain/hazard/groups.ts` が決める（上から順）。
 *
 * - `hit` … その種類のどれかのレイヤに該当がある（`items` / `hazards` に行がある。250m メッシュの
 *   一部だけが区域のときも含む——その言い方は行の `valueJa` が持つ）
 * - `nearby` … その点は区域外だが、すぐ近く（約 20m 以内／隣の 250m メッシュ）が区域
 * - `uncovered` … その種類のレイヤのどれかに、この地域の想定区域図が無い（未整備の可能性）
 * - `unknown` … 確かめられなかったレイヤがある（公式の地図に届かず、250m メッシュにも無い）
 * - `none` … 確かめたどのレイヤでも区域外。**安全という意味ではない**（`260824` §7.5-1）
 *
 * 図が無いのに「該当なし」と言わない。確かめていないのに「該当なし」と言わない。
 */
export const HAZARD_GROUP_STATES = ['hit', 'nearby', 'uncovered', 'unknown', 'none'] as const
export type HazardGroupStateKind = (typeof HAZARD_GROUP_STATES)[number]

export const hazardGroupStateSchema = z.object({
  group: summaryHazardGroupSchema,
  /** 種類の名前（「洪水」「内水（雨水出水）」…）。 */
  labelJa: z.string(),
  state: z.enum(HAZARD_GROUP_STATES),
  /** 状態の言い方（「該当」「すぐ近くに区域」「想定区域図なし」「未確認」「該当なし」）。 */
  stateJa: z.string(),
  /** `nearby` のときだけ、どれくらい近いか（「約 20m 以内」「隣の 250m メッシュ」）。ほかは null。 */
  proximityJa: z.string().nullable(),
})
export type HazardGroupState = z.infer<typeof hazardGroupStateSchema>

/**
 * 避難先の候補 1 件（`docs/260824_flood.md` §6.4・§8.5）。
 * **意味づけ済みの文字列だけ**を持つ——UI と AI が同じ言い方をするため、
 * 距離も重なり方も「サーバが作った日本語」をそのまま出す。
 */
export const evacuationItemSchema = z.object({
  nameJa: z.string(),
  addressJa: z.string(),
  lon: z.number(),
  lat: z.number(),
  /** 直線距離（メートル）。並び替えの根拠を数値でも残す。 */
  distanceM: z.number().int(),
  /** 「約1.2km」。 */
  distanceJa: z.string(),
  /** 八方位（「北東」）。地図が見られなくても動ける情報にする。 */
  bearingJa: z.string(),
  /** その場所が指定されている災害種別（表示名）。 */
  disastersJa: z.array(z.string()),
  /** 想定区域との重なり（`null`＝判定できない）。**真偽値にしない**（§5.9）。 */
  hazardAreaCertainty: z.enum(['outside', 'partial', 'inside']).nullable(),
  /** どこから読んだか（`tile`＝地図と同じ画素／`mesh`＝250m メッシュ）。 */
  hazardAreaSource: z.enum(['tile', 'mesh']).nullable(),
  /** 上の日本語（「想定区域にかからない」など）。 */
  hazardAreaJa: z.string(),
  /** 当たった区域の名前（「土砂災害警戒区域（イエローゾーン）」など）。無ければ null。 */
  hazardAreaDetailJa: z.string().nullable(),
  elevationM: z.number().nullable(),
  /** 原典の備考（「洪水での避難は◯◯川を対象とする」など。**捨てない**）。 */
  remarksJa: z.string().nullable(),
})
export type EvacuationItem = z.infer<typeof evacuationItemSchema>

/** 時系列の 1 点（y は欠損で null＝チャートのギャップ）。 */
export const seriesPointSchema = z.object({
  x: z.number(),
  y: z.number().nullable(),
  /**
   * 点の補足（「76件・平均築25.3年」・2026-12-10 中古マンション）。ツールチップの値と AI の要約に添える。
   * 値の読み方が点ごとに違う図（件数と築年数で動く平均）だけが持つ。受け手は無ければ何も足さない。
   */
  note: z.string().optional(),
})

/** トレンドチャートの 1 系列（実線/破線・色はカテゴリ駆動）。 */
export const trendSeriesSchema = z.object({
  label: z.string(),
  points: z.array(seriesPointSchema),
  color: z.string().optional(),
  dashed: z.boolean().optional(),
  /**
   * 線を引かず、点に印（菱形）だけを描く系列（2026-12-10・中古マンションの今の値＝2 つの情報を合わせた値）。線の系列とは
   * 別の数であることを形で分ける。知らない受け手は 1 点の折れ線として描く（値は消えない）。
   */
  marker: z.boolean().optional(),
})
export type TrendSeries = z.infer<typeof trendSeriesSchema>

/** パネル内の要約スタッツ（前年比・コロナ前後比など・整形済み文字列＋フラグ）。 */
export const panelStatSchema = z.object({
  label: z.string(),
  value: z.string(),
  flagged: z.boolean(),
})
export type PanelStat = z.infer<typeof panelStatSchema>

/** 棒グラフの 1 本（値＋整形済み文字列・emphasis で強調＝選択半径など）。 */
export const barSchema = z.object({
  label: z.string(),
  value: z.number().nullable(),
  formatted: z.string(),
  flagged: z.boolean(),
  emphasis: z.boolean().optional(),
})
export type Bar = z.infer<typeof barSchema>

export const rankingRowSchema = z.object({
  rank: z.number(),
  grp: z.string(),
  name: z.string(),
  prefecture: z.string(),
  value: z.number(),
  formatted: z.string(),
  flagged: z.boolean(),
  /**
   * 起点からの距離（m・整数）。「竹橋から 5km」のように起点から何 m 以内で絞った順位表だけが持つ（2026-10-08 B2）。
   * 受け手は無ければ出さない（以前の順位表と同じ形のまま読める）。
   */
  distM: z.number().optional(),
  /** 起点からの直線距離の言い方（「6.3km」「850m」）。`distM` のある行だけ（2026-12-11・不動産 PR-3）。 */
  distanceJa: z.string().optional(),
  /**
   * 値に添える言い方（「208件・平均築31.2年」・中古マンションの 70㎡換算の行だけ・2026-12-12・不動産 PR-4・D-12）。
   * 受け手は無ければ出さない（ほかの指標の行は以前と同じ形）。
   */
  noteJa: z.string().optional(),
  /**
   * 読むときの注意がある行（2026-11-25・年齢不詳が多い駅＝年齢の構成の多くを補った値）。**印のある行だけ** true を持つ。
   * ⚠（`flagged`＝信頼性が低い・除外できる）とは別の印で、除外はしない。意味は順位表の `noticeJa`。
   */
  noticed: z.literal(true).optional(),
})
export type RankingRow = z.infer<typeof rankingRowSchema>

export const scatterPointSchema = z.object({
  grp: z.string(),
  name: z.string(),
  x: z.number(),
  y: z.number(),
  /**
   * クラスタ番号。**`0..clusterCount-1` の連番（欠番なし）** が不変条件で、
   * domain の k-means が正規化して保証する（docs/260728_fix_scatter_chart_sparse_cluster_labels.md）。
   * 番号自体に意味はない（k-means の任意 index）ため、凡例は出さず色の区別にのみ使う。
   */
  cluster: z.number(),
})
export type ScatterPoint = z.infer<typeof scatterPointSchema>

export const panelSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('stationCard'),
    grp: z.string(),
    stationName: z.string(),
    label: z.string(),
    prefecture: z.string(),
    operators: z.string().nullable(),
    paxLatest: z.number().nullable(),
    badges: z.array(reliabilityFlagSchema),
    placement: placementSchema,
    size: sizeSchema,
  }),
  z.object({
    type: z.literal('trendChart'),
    title: z.string(),
    unit: z.string().nullable(),
    format: formatSchema, // 値の整形指定（tooltip / 軸ラベル：カタログ駆動）
    category: categorySchema.optional(),
    /**
     * 積み上げ縦棒で描くか（既定＝折れ線）。**内訳の合計そのものが指標**のとき
     * （売上＝小売＋飲食宿泊＋娯楽）だけ true にする。指定しないパネルの描画は変わらない。
     */
    stacked: z.boolean().optional(),
    /**
     * 積み上げの**合計**（`stacked` のときだけ意味を持つ）。棒の上に描く値で、
     * **内訳の丸め和ではなく、丸める前から作った正しい合計**を渡す
     * （売上は `sales_dest` が正。1,469.2+263.3+169.9=1,902.4 だが正解は 1,902.3・docs/sales.md §4.5）。
     * 省略時は表示中の系列を足した値を描く。
     */
    totals: z.array(seriesPointSchema).optional(),
    /**
     * この年（x）から推計（`stacked` のときに使う・2026-11-25 年齢別の人口）。その年からの棒を淡く描き、実績との境に
     * 破線と「推計」を置き、AI の文に「2025年からはR6推計」と添える。指定しないパネルの描画は変わらない。
     * 折れ線は推計を別の系列（`dashed`）で持つので、この項目を使わない。
     */
    projectedFrom: z.number().optional(),
    /**
     * その推計の版の呼び名（「R6推計」・2026-12-24）。推計の始まりを言う文（AI の文・ECharts の副題）が使う。無ければ「推計」とだけ言う。
     * 名前が無いと、AI は、同じ要約の注意に出る前の版の名前（「H30推計は2020年実績を…」）で R6 の値を呼ぶことがあった。
     */
    projectedLabel: z.string().optional(),
    flags: z.array(reliabilityFlagSchema),
    series: z.array(trendSeriesSchema),
    stats: z.array(panelStatSchema).optional(), // 折れ線に添える要約 KPI（前年比・コロナ比等）
    /**
     * 折れ線の凡例を出すか（既定＝出さない）。系列が**別のエリア**のように、実線と破線と色だけでは読めないときに true
     * （エリアの比較・2026-10-10 B5b）。凡例には実線の系列だけを載せ、破線（推計）は同じ色の実線と組で読む。
     */
    legend: z.boolean().optional(),
    placement: placementSchema,
    size: sizeSchema,
  }),
  z.object({
    type: z.literal('statTable'),
    title: z.string(),
    rows: z.array(panelStatSchema), // ラベル付き値の一覧（増減率の年の組など）
    note: z.string().nullable().optional(),
    /**
     * 「題（行の数）」の 1 行に畳み、押すと開く（2026-11-25・人口タブの人口増減率＝D-5）。同じ値が図にもあって、
     * いつも開いておくと画面が長くなる表に使う。**消さずに畳む**——行は応答にも AI の要約にも残る。
     * 行の無い表は畳まない（題だけ・`shared/stat-table.ts` の `showsFolded`）。
     */
    folded: z.boolean().optional(),
    placement: placementSchema,
    size: sizeSchema,
  }),
  z.object({
    type: z.literal('barChart'),
    title: z.string(),
    unit: z.string().nullable(),
    format: formatSchema,
    category: categorySchema.optional(),
    bars: z.array(barSchema), // 半径別・年次対比・内訳などの棒（横棒で描画）
    flags: z.array(reliabilityFlagSchema),
    note: z.string().nullable().optional(),
    placement: placementSchema,
    size: sizeSchema,
  }),
  z.object({
    type: z.literal('rankingTable'),
    title: z.string(),
    metricKey: z.string(),
    unit: z.string().nullable(),
    rows: z.array(rankingRowSchema),
    /** 行の注意の印（`noticed`）の意味（「※ 年齢不詳が多い駅…」）。印のある行があるときだけ持つ（2026-11-25）。 */
    noticeJa: z.string().optional(),
    placement: placementSchema,
    size: sizeSchema,
  }),
  z.object({
    type: z.literal('scatter'),
    title: z.string(),
    xLabel: z.string(),
    yLabel: z.string(),
    xUnit: z.string().nullable(),
    yUnit: z.string().nullable(),
    points: z.array(scatterPointSchema),
    clusterCount: z.number(),
    placement: placementSchema,
    size: sizeSchema,
  }),
  z.object({
    /**
     * 地点のハザード（260824_flood §6.4）。浸水深は「数値」ではなく**レベル**で、
     * 色と行動が紐づく。汎用の `statTable` に流すと `level` が消えて UI は色を付けられず
     * AI は行動を説明できないので、**意味を型に残す**（`trendChart.stacked` と同じ判断）。
     */
    type: z.literal('hazardCard'),
    /** 地点の呼び名（駅名・住所・「現在地」など）。 */
    placeJa: z.string(),
    /** 総合的な危険度（該当した階級のうち最も重いもの・domain が決める）。 */
    level: hazardLevelSchema,
    /**
     * バッジの言い方（2026-10-15）。無ければ危険度のラベル（「想定区域外」「警戒」…・平時のハザードマップの言い方）。
     * **警報のカードは警戒バナーと同じ言い方**にする（「警戒レベル3相当」、体系の外の発表だけなら「警報あり」「注意報あり」、
     * 何も無ければ「発表なし」、発表を確かめられなければ「未確認」）——警報に「想定区域外」は当たらず、「調べていない」を
     * 「なし」と読ませない。
     */
    levelLabelJa: z.string().optional(),
    /** 1 文の結論（例「この場所は家屋倒壊等氾濫想定区域（氾濫流）に入っています」）。 */
    headlineJa: z.string(),
    /** 立退き／垂直避難／その場に留まる。**判定できないときは null**（断定しない）。 */
    evacuation: evacuationActionSchema.nullable(),
    /**
     * カード全体の確からしさ＝**items のうち最も弱いもの**（同 §5.9）。
     * 強い方に丸めると嘘になるので、必ず弱い方へ倒す。
     */
    certainty: hazardCertaintySchema,
    items: z.array(hazardItemSchema),
    /** 結論の根拠。UI は箇条書きで出し、AI は同じ文字列で説明する。 */
    reasonsJa: z.array(z.string()),
    /** 網羅性の注記（「白＝安全ではない」）。該当レイヤぶんを並べる。 */
    coverageNotesJa: z.array(z.string()),
    /**
     * 災害の種類ごとの状態（`docs/261110_fix_PLAN.md` §8.4）。下の 2 つと合わせて**省略できる**——
     * 警報のカードは持たず、配備の切り替わりの間にキャッシュに残る古い応答にも無い。
     */
    groupStates: z.array(hazardGroupStateSchema).optional(),
    /** 畳まずに見せる注意（サーバが決める 0〜2 文）。「該当なし」などを安全と読ませない 1 文。 */
    keyNotesJa: z.array(z.string()).optional(),
    /** その場所にしか無い具体的な事実（0〜2 文。浸水ナビの到達・継続の時間）。 */
    highlightsJa: z.array(z.string()).optional(),
    sources: z.array(sourceRefSchema),
    /** 免責（カタログの 1 文）。**必ず表示する。** */
    disclaimerJa: z.string(),
    placement: placementSchema,
    size: sizeSchema,
  }),
  z.object({
    /**
     * 避難先の候補（`docs/260824_flood.md` §6.4・§8.5）。**`hazardCard` とは別の型**にしてある——
     * あちらは「その場所がどうか」、こちらは「どこへ行くか」で、混ぜると
     * 「危ない場所の一覧」と読まれかねない。
     */
    type: z.literal('evacuationList'),
    /** どの災害向けの一覧か（**必ず出す**。洪水用を土砂災害に使わせない・§11 リスク 10）。 */
    forDisasterJa: z.string(),
    /** 「指定緊急避難場所」。滞在する「指定避難所」と混同させないため、型に持たせる。 */
    siteKindJa: z.string(),
    placeJa: z.string(),
    headlineJa: z.string(),
    items: z.array(evacuationItemSchema),
    /** **必ず全部出す**（開設状況は分からない・直線距離である・指定避難所ではない…）。 */
    limitationsJa: z.array(z.string()),
    notesJa: z.array(z.string()),
    sources: z.array(sourceRefSchema),
    disclaimerJa: z.string(),
    placement: placementSchema,
    size: sizeSchema,
  }),
  z.object({
    /**
     * 脱出方向（`docs/260824_flood.md` §8.6）。**避難先の一覧とは別の型**にしてある——
     * あちらは「どこへ行くか（点）」、こちらは「どちらへ動けば区域を出られるか（向き）」で、
     * 混ぜると**経路案内だと読まれる**。
     */
    type: z.literal('escapeDirection'),
    placeJa: z.string(),
    /** 「洪水の想定区域」。何の外を指しているかを必ず出す。 */
    forDisasterJa: z.string(),
    headlineJa: z.string(),
    /** 見つからなかった・判定できなかったときは null。 */
    direction: z
      .object({
        bearingJa: z.string(),
        distanceM: z.number().int(),
        distanceJa: z.string(),
        lon: z.number(),
        lat: z.number(),
      })
      .nullable(),
    /** **必ず全部出す**（直線距離・移動が安全とは限らない・250m の目安…）。 */
    limitationsJa: z.array(z.string()),
    notesJa: z.array(z.string()),
    sources: z.array(sourceRefSchema),
    disclaimerJa: z.string(),
    placement: placementSchema,
    size: sizeSchema,
  }),
  z.object({
    /**
     * 駅周辺のプロフィール（2026-10-09 B4・`docs/261001_fix_user_feedback_ui.md` §6.4）。
     * 汎用の `statTable` に流すと、県内・市内の**位置**（順位・比べた駅の数・目盛り）と性格の目安、災害の時制が
     * 文字列に潰れ、画面は目盛りを描けず、AI は位置を読めない——`hazardCard` と同じく**意味を型に残す**。
     * 中身は共通 API（`GET /api/stations/[grp]/profile`）の応答そのもの（部品の形は `profile.ts`）。
     */
    type: z.literal('stationProfile'),
    grp: z.string(),
    /** 「横浜の周辺（1km圏）」。 */
    title: z.string(),
    /** 駅の呼び名（「横浜」）。 */
    placeJa: z.string(),
    radiusM: z.number(),
    /** 市内の比較に使った市区町村（政令市は市全体）。無ければ null。 */
    areaJa: z.string().nullable(),
    /** 位置の凡例（行には「県内」「市内」とだけ書くので、どこの県・市かをここで言う）。 */
    positionsLegendJa: z.string(),
    character: areaCharacterSchema,
    sections: z.array(profileSectionSchema),
    /** 災害の要約（事前計算・出典つき）。無い駅は null＝分からない（安全ではない）。 */
    hazard: profileHazardSchema.nullable(),
    /** **見ていないこと**（必ず表示する）。 */
    notCoveredJa: z.array(z.string()),
    notesJa: z.array(z.string()),
    /** 指標の出典（災害の出典は `hazard.sources`）。 */
    sources: z.array(sourceRefSchema),
    placement: placementSchema,
    size: sizeSchema,
  }),
  z.object({
    /**
     * エリアの要約（2026-10-10 B5b・`docs/261001_fix_user_feedback_ui.md` §6.12.7）。区域の値は作り方・出典・年を持ち、
     * 推計には当たり具合が付く——汎用の `statTable` に流すと文字列に潰れ、画面は作り方を出し分けられず、AI は年を読めない
     * （`stationProfile` と同じ判断）。中身は共通 API（`GET /api/areas/summary`）の応答から、図に回すもの（年ごとの値＝
     * `trendChart`・内訳の行＝`barChart`）を除いたもの（部品の形は `area-summary.ts`）。
     */
    type: z.literal('areaSummary'),
    /** 「神奈川県横浜市の要約」「横浜市・川崎市の比較」。 */
    title: z.string(),
    /** エリア（指定の順・1〜4）。 */
    areas: z.array(areaSummaryCardSchema).min(1),
    /** 2 つ以上のときの比べる表（行＝項目・列＝エリア）。1 つなら null。 */
    comparison: areaComparisonTableSchema.nullable(),
    /** 地図の色分けの凡例（色分けしなかったときは理由〔`reasonJa`〕つき）。色分けを求めていなければ null。 */
    legend: stationLegendSchema.nullable(),
    /** 駅の周りを集計した半径（m）。 */
    radiusM: z.number(),
    notesJa: z.array(z.string()),
    /** **見ていないこと**（必ず表示する）。 */
    notIncludedJa: z.array(z.string()),
    sources: z.array(sourceRefSchema),
    placement: placementSchema,
    size: sizeSchema,
  }),
  z.object({
    /**
     * バスが 1 路線だけの地区の一覧（2027-01-01・PR-4・`docs/transit_data.md` §12）。`draft` は、国の「交通空白」リストアップ調査の下調べ用に
     * 頼まれた候補の下書き（人口・面積・わけの列）、そうでなければ地区を聞かれたときの一覧（来る路線・75 歳以上・平日の本数の列）。
     *
     * **表はサーバが作る**（AI は、聞かれたことを条件に直すだけ）。中身は共通 API（`GET /api/transit/municipalities/[code]/districts`）の
     * 応答から作ったもので、同じ条件の CSV と印刷に行ける（`queryString`）。
     */
    type: z.literal('busDistricts'),
    title: z.string(),
    draft: z.boolean(),
    code: z.string().regex(MUNICIPALITY_CODE_PATTERN),
    nameJa: z.string(),
    /** 絞った条件（「平日の本数が片道 5 本以下」）。絞っていなければ null。 */
    conditionsJa: z.string().nullable(),
    orderJa: z.string(),
    /** 見出しに添える、地区の数と人（「118 地区・55,847 人（人の多い順）」「118 地区のうち、人の多い順に 5 地区・9,628 人」）。 */
    countJa: z.string(),
    /** 条件に合う地区の数と、そのうち一覧にする数（「5 地区だけ」と頼まれたら 5。`rows` は、さらに途中までのことがある）。 */
    total: z.number().int(),
    listed: z.number().int(),
    rows: z.array(
      z.object({
        nameJa: z.string(),
        people: z.number().int(),
        over75Ja: z.string(),
        areaKm2: z.number(),
        linesJa: z.array(z.string()),
        weekdayTripsJa: z.string(),
        reasonJa: z.string(),
        /** 地区の一部の人だけを数えた行の、地区の全部の人と、その断り（`reasonJa` にも入っている）。全部を数えていれば null。 */
        wholePeople: z.number().int().nullable(),
        partlyJa: z.string().nullable(),
        lon: z.number(),
        lat: z.number(),
      }),
    ),
    /** 表の下の断り（1 路線だけの所のほかの人・下書きなら、選ぶのは市区町村だということ）。 */
    notesJa: z.array(z.string()),
    /** 共通 API と CSV に付ける `?…`（絞っていなければ空）。 */
    queryString: z.string(),
    placement: placementSchema,
    size: sizeSchema,
  }),
  z.object({
    type: z.literal('markdown'),
    body: z.string(),
    placement: placementSchema,
    size: sizeSchema,
  }),
])
export type Panel = z.infer<typeof panelSchema>

/**
 * パネル部品ごとの型（判別で抽出）。UI コンポーネントはこの型を props に取り、
 * Step2 でチャット応答の同じパネルをそのままレンダリングする（.claude/CLAUDE.md §2）。
 */
export type PanelOf<T extends Panel['type']> = Extract<Panel, { type: T }>
export type StationCardPanel = PanelOf<'stationCard'>
export type TrendChartPanel = PanelOf<'trendChart'>
export type StatTablePanel = PanelOf<'statTable'>
export type BarChartPanel = PanelOf<'barChart'>
export type RankingTablePanel = PanelOf<'rankingTable'>
export type ScatterPanel = PanelOf<'scatter'>
export type MarkdownPanel = PanelOf<'markdown'>
export type HazardCardPanel = PanelOf<'hazardCard'>
export type EvacuationListPanel = PanelOf<'evacuationList'>
export type EscapeDirectionPanel = PanelOf<'escapeDirection'>
export type StationProfilePanel = PanelOf<'stationProfile'>
export type AreaSummaryPanel = PanelOf<'areaSummary'>
export type BusDistrictsPanel = PanelOf<'busDistricts'>

/** パネル表示バリアント（チャット内=compact／ドロワー・モーダル=full）。 */
export type PanelSize = NonNullable<z.infer<typeof sizeSchema>>

// --- 応答本体 -----------------------------------------------------------
export const mapResponseSchema = z.object({
  messages: z.array(messageSchema),
  mapActions: z.array(mapActionSchema),
  panels: z.array(panelSchema),
})
export type MapResponse = z.infer<typeof mapResponseSchema>

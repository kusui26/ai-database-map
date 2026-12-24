/**
 * ドメイン：メトリクス・カタログの問い合わせ（UI ピッカ・既定指標）。
 * カタログ（shared）を参照し、UI/AI が使う「指標の選び方」を組み立てる（純関数）。
 */

import { type CatalogEntry, entries, getEntry, rankableForCategory } from '@/shared/catalog'
import { type Category, radiusLabel } from '@/shared/constants'

/** 推計時点（`vintage`）の呼び名。将来推計人口は R6（2024 年）推計と H30（2018 年）推計の 2 系統。 */
export function vintageLabel(vintage: number): string {
  return vintage === 2024 ? 'R6推計' : 'H30推計'
}

/** 年の書き方（所得は年度、売上は調査の年）。 */
const YEAR_SUFFIX: Readonly<Partial<Record<Category, string>>> = {
  income: '年度',
  sales: '年調査',
}

/** 終点の年が無い値（今のデータ・バス停の数）の言い方。 */
const CURRENT_JA = '現行'

/**
 * いつの値か（「2020年」「2015→2020年」「2020→2040年・R6推計」「2025年度」「2021年調査」「現行」「2010→現行」）。
 * 駅周辺のプロフィール（B4）とエリア要約の駅の分布（B5b）が同じ言い方で書く。
 * 年だけで言えない値（中古マンションの 2 年分の取引・2026-12-10、コロナ前後の増減率・2026-12-13）は、カタログの
 * `periodJa`（「2024年7月〜2026年6月」「原則2019→2024年」）。年の無いほかの値は今のデータ（起点があれば「2010→現行」）。
 */
export function periodOf(entry: CatalogEntry): string {
  if (entry.periodJa !== null) return entry.periodJa
  if (entry.year === null) {
    return entry.yearBase === null ? CURRENT_JA : `${entry.yearBase}→${CURRENT_JA}`
  }
  const suffix = YEAR_SUFFIX[entry.category] ?? '年'
  const vintage = entry.vintage === null ? '' : `・${vintageLabel(entry.vintage)}`
  const span = entry.yearBase === null ? `${entry.year}` : `${entry.yearBase}→${entry.year}`
  return `${span}${suffix}${vintage}`
}

/**
 * 年を持たない値の言い方（指標の誤りの案内とカタログの要約が使う・2026-12-13）。entries は 1 つのファミリの項目。
 * 年でも選べるファミリ（`pax_rate`）では、ファミリ名と年では届かないので、キーを添える（「rate_covid（原則2019→2024年）」）。
 * 年を持たない値が無ければ空。
 */
export function withoutYearLabels(entries: readonly CatalogEntry[]): readonly string[] {
  const undated = entries.filter((entry) => entry.year === null)
  const keyed = undated.length < entries.length
  const labels = undated.map((entry) =>
    keyed ? `${entry.key}（${periodOf(entry)}）` : periodOf(entry),
  )
  return [...new Set(labels)]
}

/** 指標の変種ラベル（年・期間・推計時点。**半径は含めない**＝半径は別セレクタ・P6c）。 */
export function variantLabel(entry: CatalogEntry): string {
  // 年の無い値（バス停・コロナ前後の増減率）は、ピッカの選択肢に指標名を出す（rate_covid が periodJa を持った
  // 2026-12-13 の後も、画面の選択肢は前と同じ）
  if (entry.year === null) return entry.labelJa
  if (entry.periodJa !== null) return entry.periodJa
  const parts: string[] = []
  if (entry.vintage !== null) parts.push(vintageLabel(entry.vintage))
  if (entry.yearBase !== null && entry.year !== null) parts.push(`${entry.yearBase}→${entry.year}`)
  else if (entry.year !== null) parts.push(`${entry.year}年`)
  return parts.length > 0 ? parts.join('・') : entry.labelJa
}

/** 変種トークン（半径非依存の一意アイデンティティ＝同一なら半径違いのみ）。 */
function variantToken(entry: CatalogEntry): string {
  return `${entry.baseMetric}|${entry.year ?? ''}|${entry.yearBase ?? ''}|${entry.vintage ?? ''}`
}

/** metricKey → 変種トークン（未知は undefined）。 */
export function variantTokenOf(key: string): string | undefined {
  const entry = getEntry(key)
  return entry === undefined ? undefined : variantToken(entry)
}

/** 半径依存カテゴリ（radiusM を持つ指標がある＝集計半径で値が変わる）。カタログから導出。 */
const RADIUS_DEPENDENT_CATEGORIES: ReadonlySet<Category> = new Set(
  entries.filter((entry) => entry.radiusM !== null).map((entry) => entry.category),
)

/** カテゴリが集計半径に依存するか（UI の半径セレクタ表示・チャート再計算の判断）。 */
export function isRadiusDependentCategory(category: Category): boolean {
  return RADIUS_DEPENDENT_CATEGORIES.has(category)
}

/** baseMetric → 系列の基底ラベル（年・半径を除いた指標名）。 */
const BASE_LABELS: Readonly<Record<string, string>> = {
  pax: '乗降客数',
  pax_rate: '乗降客 増減率',
  pop: '人口',
  pop_gr: '人口増減率',
  pop_hidden_ratio: '秘匿・合算メッシュ割合',
  pop_pooled: '人口 2025年の参考値フラグ',
  pop_pred: '将来推計人口',
  pop_gr_pred: '将来人口増減率',
  pop_err: '人口予測誤差率',
  // 人口の年齢（2026-11-24・docs/261122_PLAN_population_improvement.md §3.3）。統計の言葉（生産年齢人口・高齢化率）と
  // ふだんの言葉（15〜64歳・65歳以上）の両方を書く。括弧の前はファミリごとに違えておく（日本語名での解決・metric-resolver）。
  pop15_64: '生産年齢人口（15〜64歳）',
  pop15_64_share: '生産年齢人口の割合（15〜64歳）',
  pop65_share: '高齢化率（65歳以上の割合）',
  pop75_share: '75歳以上の割合',
  pop0_14_share: '年少人口の割合（0〜14歳）',
  pop15_64_gr: '生産年齢人口増減率（15〜64歳）',
  pop15_64_gr_pred: '生産年齢人口の将来増減率（15〜64歳）',
  pop65_gr_pred: '65歳以上人口の将来増減率',
  pop65_share_pred: '将来の高齢化率（65歳以上の割合）',
  pop65_lowbase: '65歳以上人口 低基準フラグ',
  pop_ageunk: '年齢不詳 注意フラグ',
  inc_pc: '1人当たり課税対象所得',
  inc_total: '課税対象所得 総額',
  inc_gr: '1人当たり課税対象所得 増減率',
  inc_lown: '所得 低分母フラグ',
  inc_city_only: '所得 政令市フラグ',
  sales_dest: '目的地としての売上',
  sales_retail: '小売の売上',
  sales_food: '飲食・宿泊の売上',
  sales_leisure: '生活関連・娯楽の売上',
  sales_dest_gr: '目的地としての売上 増減率',
  sales_lown: '売上 低分母フラグ',
  sales_asym: '売上 娯楽の集計定義 非対称フラグ',
  sales_gr_unrel: '売上 増減率 信頼性フラグ',
  emp_trade_n: '卸売・小売の従業者数',
  emp_food_n: '宿泊・飲食の従業者数',
  emp_life_n: '生活関連・娯楽の従業者数',
  emp_trade_gr: '卸売・小売の従業者数増減率',
  emp_food_gr: '宿泊・飲食の従業者数増減率',
  emp_life_gr: '生活関連・娯楽の従業者数増減率',
  emp_dest_gr: '売上対象3業種の従業者数増減率',
  lp_near: '最寄地価公示',
  lp_med: '地価中央値',
  lp_n: '地価公示地点数',
  lp_gr: '地価増減率',
  bus_n: 'バス停留所数',
  bus_n_local: '一般バス停留所数',
  bus_n_hw: '高速バス停留所数',
  bus_n2010: 'バス停留所数（2010年度）',
  bus_gr: 'バス停留所数増減率',
  estab_n: '事業所数',
  emp_n: '従業者数',
  estab_gr: '事業所数増減率',
  emp_gr: '従業者数増減率',
  estab_gr_lown: '事業所・従業者 低分母フラグ',
  // 中古マンション（2026-12-10・docs/261210_user_feedback_real_estate.md §8.1）。「取引価格」と書く（売り出し中の価格ではない）。
  // 括弧の前はファミリごとに違えておく（日本語名での解決・metric-resolver）。推移の線は「推移」と情報の名前で今の値と分ける。
  condo70: '中古マンションの取引価格（70㎡換算）',
  condo70_med: '中古マンションの取引価格の中央値（70㎡換算）',
  condo_n: '中古マンションの取引件数',
  condo_n_torihiki: '中古マンションの取引件数（取引価格情報）',
  condo_n_seiyaku: '中古マンションの取引件数（成約価格情報）',
  condo_age: '中古マンションの平均築年数',
  condo_area: '中古マンションの平均面積',
  condo_lown: '中古マンション 件数が少ないフラグ',
  condo70_gr: '中古マンションの取引価格の増減率（70㎡換算）',
  condo70_gr_lown: '中古マンションの増減率 件数が少ないフラグ',
  condo70_t: '中古マンションの取引価格の推移（70㎡換算・取引価格情報）',
  condo_n_t: '中古マンションの取引件数の推移（取引価格情報）',
  condo_age_t: '中古マンションの平均築年数の推移（取引価格情報）',
  condo_lown_t: '中古マンションの推移 件数が少ないフラグ（取引価格情報）',
  condo70_s: '中古マンションの取引価格の推移（70㎡換算・成約価格情報）',
  condo_n_s: '中古マンションの取引件数の推移（成約価格情報）',
  condo_age_s: '中古マンションの平均築年数の推移（成約価格情報）',
  condo_lown_s: '中古マンションの推移 件数が少ないフラグ（成約価格情報）',
}

/** baseMetric の基底ラベル（未定義はキーそのもの）。 */
export function baseMetricLabel(baseMetric: string): string {
  return BASE_LABELS[baseMetric] ?? baseMetric
}

/** 文の中で、指標の前に付ける半径（「1km圏の」人口増減率・半径の無い指標は空）。 */
export function aroundJa({ radiusM }: CatalogEntry): string {
  return radiusM === null ? '' : `${radiusLabel(radiusM)}圏の`
}

/** ランキング/散布ピッカの1グループ（同一 baseMetric の変種＝半径/年）。 */
export type MetricGroup = {
  readonly baseMetric: string
  readonly labelJa: string
  readonly entries: readonly CatalogEntry[]
}

/** カテゴリ内の rankable を baseMetric でまとめる（ピッカの2段目・3段目）。 */
export function rankableGroups(category: Category): readonly MetricGroup[] {
  const groups = new Map<string, CatalogEntry[]>()
  for (const entry of rankableForCategory(category)) {
    const list = groups.get(entry.baseMetric) ?? []
    list.push(entry)
    groups.set(entry.baseMetric, list)
  }
  return [...groups.entries()].map(([baseMetric, entries]) => ({
    baseMetric,
    labelJa: baseMetricLabel(baseMetric),
    entries,
  }))
}

/** 指標の変種（半径非依存）。同一 (baseMetric, year, yearBase, vintage) の entries を半径で束ねる。 */
export type MetricVariant = {
  readonly baseMetric: string
  readonly token: string // <option> の value
  readonly labelJa: string // 半径を除いた変種ラベル
  readonly byRadius: ReadonlyMap<number | null, string> // radiusM → entry key
}
export type VariantGroup = {
  readonly baseMetric: string
  readonly labelJa: string
  readonly variants: readonly MetricVariant[]
}

/**
 * カテゴリ内の rankable を「baseMetric → 変種（半径で束ねる）」にまとめる（指標ピッカ用・P6c）。
 * 各変種は byRadius で半径→key を持ち、UI は半径セグメントで選ばせる。
 */
export function rankableVariantGroups(category: Category): readonly VariantGroup[] {
  const byBase = new Map<
    string,
    Map<string, { label: string; byRadius: Map<number | null, string> }>
  >()
  for (const entry of rankableForCategory(category)) {
    const variants = byBase.get(entry.baseMetric) ?? new Map()
    const token = variantToken(entry)
    const variant = variants.get(token) ?? {
      label: variantLabel(entry),
      byRadius: new Map<number | null, string>(),
    }
    variant.byRadius.set(entry.radiusM, entry.key)
    variants.set(token, variant)
    byBase.set(entry.baseMetric, variants)
  }
  return [...byBase.entries()].map(([baseMetric, variants]) => ({
    baseMetric,
    labelJa: baseMetricLabel(baseMetric),
    variants: [...variants.entries()].map(([token, v]) => ({
      baseMetric,
      token,
      labelJa: v.label,
      byRadius: v.byRadius,
    })),
  }))
}

/** 変種の利用可能半径（昇順・null＝半径非依存は除外）。 */
export function radiiOf(variant: MetricVariant): readonly number[] {
  return [...variant.byRadius.keys()].filter((r): r is number => r !== null).sort((a, b) => a - b)
}

/**
 * 既定のランキング指標（人口増減率 2020→2025・1km圏）。plan_fable P6a・年は 261222 の D-3（2026-12-24）。
 * 図は、この指標を**地図の半径で**開く（`at-radius.ts` の `openingMetricKey`・2026-11-14）。散布の既定も同じ。
 * 地図の色分けの既定と、AI が年を省いたときの期間（どちらもカタログのいちばん新しい 5 年）と同じにする
 * （`tests/domain-metrics-defaults.test.ts` が見る。次の国勢調査が入ったら、そこで落ちる）。
 */
export const DEFAULT_RANKING_KEY = 'pop_gr_2025_2020_1km'
/** 既定の散布 x/y（人口増減率 × 乗降客コロナ前後比）。plan_fable P6b。x の半径は地図の半径に替える。 */
export const DEFAULT_SCATTER_X = 'pop_gr_2025_2020_2km'
export const DEFAULT_SCATTER_Y = 'rate_covid'

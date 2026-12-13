/**
 * メトリクス・カタログのダイジェスト（Step2・純関数）。
 *
 * 自己記述カタログ（単一の真実）を、LLM が「どの指標が使えるか／正確なキーは何か」を
 * 把握できるコンパクトな要約に射影する。system-prompt.ts と getMetricsCatalog ツールが共有し、
 * 指標追加が UI/AI に同時反映される（.claude/CLAUDE.md §2「API こそがプロダクト」）。
 */

import { type CatalogEntry, rankableForCategory } from '@/shared/catalog'
import { CATEGORIES, CATEGORY_LABELS_JA, type Category } from '@/shared/constants'
import { baseMetricLabel, withoutYearLabels } from '@/domain/metrics'
import { defaultKeyForBaseMetric } from './metric-resolver'

/**
 * 指標ファミリの詳細（**変種を全列挙しない**）。
 *
 * 以前は 1 ファミリで最大 114 変種・7〜15KB を返しており、ツールループの各ステップで
 * その全文が入力に積み上がっていた（docs/260728_chat_scatter_plot_timeout_mitigation.md §2.5）。
 * キーの確定は metric-resolver がサーバ側で行うため、LLM には
 * 「どの半径・どの年が使えるか」と「既定キー」だけを渡せば足りる。
 */
export type BaseMetricDetail = {
  readonly baseMetric: string
  readonly labelJa: string
  readonly variantCount: number
  /** 対応する集約半径（m・昇順）。空＝半径に依存しない指標。 */
  readonly radii: readonly number[]
  /** 対象年（増減率は `2015→2020` 形式）。年を持たない値は入れない（`withoutYear`）。 */
  readonly years: readonly string[]
  /** 将来推計の推計時点（2024=R6 / 2018=H30）。無い指標では省略。 */
  readonly vintages?: readonly number[]
  /** 年を持たない値（「現行」「2010→現行」「rate_covid（原則2019→2024年）」）。年を付けずに指定する。無い指標では省略。 */
  readonly withoutYear?: readonly string[]
  /** 既定で選ばれるキー（rank/compare に metric として渡せる）。 */
  readonly defaultKey: string | null
  readonly unit: string | null
  /** 指標の指定方法（LLM への案内）。 */
  readonly usage: string
}

/**
 * baseMetric（指標ファミリ）の要約。年（years）はファミリの詳細と同じ形（2026-12-13）：カテゴリで引いたモデルは
 * ファミリごとに引き直さないので、年が無いと推測した——「今後 10 年」で、15〜64 歳の将来（2030・2040・2050 年だけ）に
 * 無い 2035 年を頼み、build_dataset を作り直していた（東急東横線の需要分析で 6 回中 5 回）。
 */
export type BaseMetricDigest = {
  readonly baseMetric: string
  readonly labelJa: string
  readonly exampleKey: string
  readonly radii: readonly number[]
  /** 対象年（増減率は `2020→2030` 形式・ファミリの詳細と同じ）。年を持たない値は `withoutYear`。 */
  readonly years: readonly string[]
  /** 将来推計の推計時点（キーの最初の年・2024=R6 / 2018=H30）。無い指標では省略。 */
  readonly vintages?: readonly number[]
  /** 年を持たない値（ファミリの詳細と同じ）。無い指標では省略。 */
  readonly withoutYear?: readonly string[]
}

/** カテゴリの要約（rankable な baseMetric の一覧）。 */
export type CategoryDigest = {
  readonly category: Category
  readonly labelJa: string
  readonly baseMetrics: readonly BaseMetricDigest[]
}

/** カテゴリ内の rankable を baseMetric ごとに畳む（登場順を保持）。 */
function groupByBaseMetric(entries: readonly CatalogEntry[]): Map<string, CatalogEntry[]> {
  const groups = new Map<string, CatalogEntry[]>()
  for (const entry of entries) {
    const list = groups.get(entry.baseMetric) ?? []
    list.push(entry)
    groups.set(entry.baseMetric, list)
  }
  return groups
}

/** 昇順・重複排除の半径一覧（null は除外）。 */
function radiiOf(entries: readonly CatalogEntry[]): number[] {
  const set = new Set<number>()
  for (const entry of entries) {
    if (entry.radiusM !== null) set.add(entry.radiusM)
  }
  return [...set].sort((a, b) => a - b)
}

/**
 * カテゴリ 1 件の baseMetric ダイジェスト。
 * 例キーは **metric-resolver が既定で選ぶキー**にそろえる（プロンプトの例と実際の解決を一致させる）。
 */
function baseMetricsFor(category: Category): BaseMetricDigest[] {
  const groups = groupByBaseMetric(rankableForCategory(category))
  return [...groups.entries()].flatMap(([baseMetric, entries]) => {
    const example = entries[0]
    if (example === undefined) return []
    return [
      {
        baseMetric,
        labelJa: baseMetricLabel(baseMetric),
        exampleKey: defaultKeyForBaseMetric(baseMetric) ?? example.key,
        radii: radiiOf(entries),
        years: yearsOf(entries),
        ...optionalPeriodFields(entries),
      },
    ]
  })
}

/** 全カテゴリのダイジェスト（rankable な指標のみ）。 */
export function categoryDigests(): CategoryDigest[] {
  return CATEGORIES.map((category) => ({
    category,
    labelJa: CATEGORY_LABELS_JA[category],
    baseMetrics: baseMetricsFor(category),
  }))
}

/** ファミリに属する rankable エントリ。 */
function entriesForBaseMetric(baseMetric: string): readonly CatalogEntry[] {
  return CATEGORIES.flatMap((category) =>
    rankableForCategory(category).filter((entry) => entry.baseMetric === baseMetric),
  )
}

/** 年（増減率は年ペア）の一覧。 */
function yearsOf(entries: readonly CatalogEntry[]): string[] {
  const labels = new Set(
    entries.flatMap((entry) => {
      if (entry.year === null) return []
      return [entry.yearBase === null ? `${entry.year}` : `${entry.yearBase}→${entry.year}`]
    }),
  )
  return [...labels]
}

/** 推計時点（将来推計のみ・降順）。 */
function vintagesOf(entries: readonly CatalogEntry[]): number[] {
  const vintages = new Set(
    entries.flatMap((entry) => (entry.vintage === null ? [] : [entry.vintage])),
  )
  return [...vintages].sort((a, b) => b - a)
}

/**
 * 無い指標では省く欄（推計時点・年を持たない値）。要約と詳細が同じ値を返す。年を持たない値は、以前は年の欄から黙って
 * 落ちていた（バス停の数は `years: []`、コロナ前後の増減率は 2023→2024 年だけ・2026-12-13）。
 */
function optionalPeriodFields(entries: readonly CatalogEntry[]): {
  readonly vintages?: readonly number[]
  readonly withoutYear?: readonly string[]
} {
  const vintages = vintagesOf(entries)
  const withoutYear = withoutYearLabels(entries)
  return {
    ...(vintages.length > 0 ? { vintages } : {}),
    ...(withoutYear.length > 0 ? { withoutYear } : {}),
  }
}

/**
 * baseMetric の詳細（**畳み込み済み**：半径一覧 × 年一覧 ＋ 既定キー）。
 * 変種の全列挙をやめ、返却量を数百バイト規模に抑える（§8 の決定 4）。
 */
export function baseMetricDetail(baseMetric: string): BaseMetricDetail {
  const entries = entriesForBaseMetric(baseMetric)
  const head = entries[0]
  return {
    baseMetric,
    labelJa: baseMetricLabel(baseMetric),
    variantCount: entries.length,
    radii: radiiOf(entries),
    years: yearsOf(entries),
    ...optionalPeriodFields(entries),
    defaultKey: defaultKeyForBaseMetric(baseMetric),
    unit: head?.unit ?? null,
    usage: `rankStations / compareGrowth には metric="${baseMetric}" と radiusM（必要なら year）を渡せばよい。キーを組み立てる必要はない。`,
  }
}

/** getMetricsCatalog の返却（判別可能な 3 形）。 */
export type MetricsCatalogDigest =
  | BaseMetricDetail
  | CategoryDigest
  | {
      readonly categories: {
        readonly category: Category
        readonly labelJa: string
        readonly baseMetrics: { readonly baseMetric: string; readonly labelJa: string }[]
      }[]
    }

/**
 * getMetricsCatalog ツールの返却本体。
 * - baseMetric 指定：半径一覧 × 年一覧 ＋ 既定キー（**変種は列挙しない**）。
 * - category 指定：その配下の baseMetric 一覧（例キー・半径・年。変種は列挙しない）。
 * - 無指定：カテゴリ一覧。
 */
export function metricsCatalogDigest(input: {
  category?: Category
  baseMetric?: string
}): MetricsCatalogDigest {
  if (input.baseMetric !== undefined) {
    return baseMetricDetail(input.baseMetric)
  }
  if (input.category !== undefined) {
    const digest = categoryDigests().find((entry) => entry.category === input.category)
    return digest ?? { category: input.category, labelJa: '', baseMetrics: [] }
  }
  return {
    categories: categoryDigests().map((entry) => ({
      category: entry.category,
      labelJa: entry.labelJa,
      baseMetrics: entry.baseMetrics.map((base) => ({
        baseMetric: base.baseMetric,
        labelJa: base.labelJa,
      })),
    })),
  }
}

/** 集約半径の表示（system-prompt に埋める）。 */
function radiusHint(radii: readonly number[]): string {
  if (radii.length === 0) return '半径非依存'
  return radii.map((radius) => (radius >= 1000 ? `${radius / 1000}km` : `${radius}m`)).join('/')
}

/** 半径非依存で少数のファミリは**キーを列挙**する上限（別物の指標が同居しうるため）。 */
const ENUMERATE_KEYS_MAX = 4

/**
 * ツールに渡す指標トークン。
 * 通常はファミリ名だが、半径非依存で変種が少ないファミリ（例 `pax_rate` = 前年比／コロナ前後比）は
 * **意味の異なる指標が同居**しているため、キーを列挙して曖昧さを残さない。
 */
function familyToken(baseMetric: string, radii: readonly number[]): string {
  if (radii.length > 0) return baseMetric
  const keys = entriesForBaseMetric(baseMetric).map((entry) => entry.key)
  return keys.length > 0 && keys.length <= ENUMERATE_KEYS_MAX ? keys.join('/') : baseMetric
}

/**
 * 関係する回だけシステムプロンプトに見せるカテゴリ（2026-12-10・中古マンション）。毎回見せると、関係の無い問いの道具の
 * 選び方が変わった（`condo-question.ts`）。見せない回も、getMetricsCatalog と道具の category では選べる。
 */
export const ON_DEMAND_CATEGORIES: ReadonlySet<Category> = new Set(['condo'])

/**
 * 関係する回だけ見せるカテゴリの、値の作り方の一言（2026-12-12・不動産 PR-5）。「70㎡換算って何？」は道具を呼ばずに答えるので、
 * ラベルだけの行からは「70㎡の広さに換算した価格」としか言えなかった（A/B の 1 組目）——駅ごとの取引の 1㎡あたりの平均で、個々の
 * 物件の価格ではないことを、その行に添える（言葉は計画 §8.1 の説明と同じ）。
 */
const ON_DEMAND_DEFINITIONS_JA: Partial<Record<Category, string>> = {
  condo:
    '（70㎡換算＝最寄駅ごとに、取引の 1㎡あたりの価格を平均して 70 倍した値。個々の物件の価格ではない）',
}

/**
 * system-prompt に埋め込むカタログ要約（カテゴリ→**ツールに渡す指標トークン**・対応半径）。
 *
 * ツールにはファミリ名（`pop_gr` 等）をそのまま渡せるため、キー文字列ではなく
 * **ファミリ名を見せる**（LLM がキーを組み立てずに済む）。カタログ駆動で自動更新。
 * `ON_DEMAND_CATEGORIES` のカテゴリは、`shown` に入っている回だけ載せる。
 */
export function systemCatalogSummary(shown: ReadonlySet<Category> = new Set()): string {
  const lines: string[] = []
  for (const category of categoryDigests()) {
    if (ON_DEMAND_CATEGORIES.has(category.category) && !shown.has(category.category)) continue
    const bases = category.baseMetrics
      .map(
        (base) =>
          `${base.labelJa}[${familyToken(base.baseMetric, base.radii)}｜${radiusHint(base.radii)}]`,
      )
      .join('、')
    const definition = ON_DEMAND_DEFINITIONS_JA[category.category] ?? ''
    lines.push(`- ${category.labelJa}(${category.category})：${bases}${definition}`)
  }
  return lines.join('\n')
}

/** 検出できる rankable な baseMetric（不正キー時の再案内・ヒント用）。 */
export function knownBaseMetrics(): string[] {
  const set = new Set<string>()
  for (const category of CATEGORIES) {
    for (const entry of rankableForCategory(category)) set.add(entry.baseMetric)
  }
  return [...set]
}

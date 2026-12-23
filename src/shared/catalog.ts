/**
 * メトリクス・カタログのロード＋Zod 検証（単一の真実）。
 *
 * `catalog.json`（pipeline が生成）をロード時に Zod で検証し、型（`z.infer`）を導出する。
 * UI 選択肢・API 検証・AI ツール記述はすべてこの 1 ファイル経由でカタログを参照する。
 * 破損時はモジュール初期化で即失敗する（fail fast）。
 */

import { z } from 'zod'
import catalogJson from './catalog/catalog.json'
import { CATEGORIES, type Category } from './constants'

export const categorySchema = z.enum([
  'passenger',
  'population',
  'income',
  'sales',
  'population_forecast',
  'land_price',
  'condo',
  'bus',
  'establishment',
  'employee',
])

export const kindSchema = z.enum(['level', 'growth', 'flag', 'error', 'ratio'])
export const unitSchema = z
  .enum([
    '人',
    '人/日',
    '円/㎡',
    '%',
    '箇所',
    '事業所',
    'm',
    '万円/人',
    '百万円',
    '億円',
    // 中古マンション（2026-12-10・docs/261210_user_feedback_real_estate.md §3.11）
    '万円',
    '件',
    '年',
    '㎡',
  ])
  .nullable()
/** `man_yen`＝万円の金額を 10 万円に丸めて 3 桁区切り（中古マンションの 70㎡換算・2026-12-10）。 */
export const formatSchema = z
  .enum(['int', 'decimal1', 'percent1', 'ratio1', 'yen', 'man_yen'])
  .nullable()

export const catalogEntrySchema = z.object({
  key: z.string(),
  baseMetric: z.string(),
  kind: kindSchema,
  category: categorySchema,
  labelJa: z.string(),
  unit: unitSchema,
  format: formatSchema,
  radiusM: z.number().nullable(),
  year: z.number().nullable(),
  yearBase: z.number().nullable(),
  vintage: z.number().nullable(),
  /** **除外**に使うフラグ列の key（＝値が信用できない＝低分母・極端値）。 */
  reliabilityFlagKey: z.string().nullable(),
  /**
   * **バッジ**に使うフラグ列の key（＝読むとき注意が要る）。ほとんどの指標では
   * `reliabilityFlagKey` と同じで、複数条件を束ねたフラグを持つ指標だけ食い違う
   * （rate_covid：除外は低分母のみ／バッジは被覆・参照年も含む・260731）。
   * 古い catalog.json でも壊れないよう既定は null（＝従来どおり除外用を使う）。
   */
  noticeFlagKey: z.string().nullable().default(null),
  rankable: z.boolean(),
  higherIsBetter: z.boolean().nullable(),
  source: z.string(),
  license: z.string(),
  /**
   * いつの値か（年だけで言えない値の言い方・「2024年7月〜2026年6月」「原則2019→2024年」）。中古マンション（2026-12-10）と
   * コロナ前後の増減率 rate_covid（2026-12-13）だけが持つ。ほかの項目の JSON には書かない（既定 null＝年から言う・
   * `domain/metrics` の `periodOf`。年の無いバス停の数は「現行」、増減率は「2010→現行」）。
   */
  periodJa: z.string().nullable().default(null),
  /**
   * 作り方の断り（「2025年は国勢調査の小地域の人口を当サイトで割り振った値です。」・2026-12-23）。国の 2025 年のメッシュが出るまでの、
   * 2025 年の人口と増減率だけが持つ。値の下の 1 行・図の点の補足・AI の返り値は、この文をそのまま出す（受け手で書かない）。
   */
  provisionalJa: z.string().nullable().default(null),
  /** 注意のフラグ（`noticeFlagKey`）が立っている駅だけに続ける断り（「この駅の周りは…参考値です。」・2025 年の人口だけ）。 */
  provisionalFlagJa: z.string().nullable().default(null),
})
export type CatalogEntry = z.infer<typeof catalogEntrySchema>

export const stationAttributeSchema = z.object({
  key: z.string(),
  type: z.enum(['string', 'number', 'boolean']),
  labelJa: z.string(),
  role: z.string(),
})
export type StationAttribute = z.infer<typeof stationAttributeSchema>

export const catalogSchema = z.object({
  version: z.number(),
  generatedFrom: z.string(),
  columnCount: z.number(),
  stationAttributeCount: z.number(),
  entryCount: z.number(),
  radii: z.array(z.number()),
  categories: z.array(categorySchema),
  stationAttributes: z.array(stationAttributeSchema),
  entries: z.array(catalogEntrySchema),
})
export type Catalog = z.infer<typeof catalogSchema>

/** ロード時検証（破損なら throw）。 */
export const catalog: Catalog = catalogSchema.parse(catalogJson)

/**
 * 新しい年が、あとからカタログの後ろに足された系統（2026-12-23・人口の 2025 年）。カタログの並びは DB の列の番号なので、途中に
 * 差し込めない（後ろの列の番号が全部ずれる）。
 */
const NEWEST_YEAR_APPENDED: readonly string[] = ['pop', 'pop_gr']

/** 1 つの系統の、いちばん新しい年の項目を、その系統の最初の項目の前へ移す（ほかの項目の並びは変えない）。 */
function newestYearFirst(all: readonly CatalogEntry[], baseMetric: string): CatalogEntry[] {
  const years = all.flatMap(({ baseMetric: base, year }) =>
    base === baseMetric && year !== null ? [year] : [],
  )
  const newest = Math.max(...years)
  const isNewest = (entry: CatalogEntry): boolean =>
    entry.baseMetric === baseMetric && entry.year === newest
  const head = all.findIndex((entry) => entry.baseMetric === baseMetric)
  const before = all.slice(0, Math.max(head, 0))
  const after = all.slice(Math.max(head, 0)).filter((entry) => !isNewest(entry))
  return [...before, ...all.filter(isNewest), ...after]
}

/**
 * 見せる並び：カタログの並びのまま、あとから足した新しい年の項目だけを、同じ系統の先頭へ移す。指標の一覧・カテゴリの既定・AI に
 * 渡す「使える年」は、この並びの先頭を使う（どれも新しい年から始まる）。
 */
export function inDisplayOrder(all: readonly CatalogEntry[]): CatalogEntry[] {
  return NEWEST_YEAR_APPENDED.reduce<CatalogEntry[]>(newestYearFirst, [...all])
}

/** 指標の項目（見せる並び）。 */
export const entries: readonly CatalogEntry[] = inDisplayOrder(catalog.entries)
export const stationAttributes: readonly StationAttribute[] = catalog.stationAttributes

const byKey = new Map<string, CatalogEntry>(entries.map((entry) => [entry.key, entry]))
const byCategory = new Map<Category, CatalogEntry[]>(
  CATEGORIES.map((category) => [category, entries.filter((entry) => entry.category === category)]),
)

/** key → エントリ（無ければ undefined）。 */
export function getEntry(key: string): CatalogEntry | undefined {
  return byKey.get(key)
}

/** key → エントリ（無ければ throw。API 検証済みの内部利用向け）。 */
export function requireEntry(key: string): CatalogEntry {
  const entry = byKey.get(key)
  if (entry === undefined) throw new Error(`未知のメトリクス key: ${key}`)
  return entry
}

/** カテゴリ内のエントリ（見せる並び）。 */
export function entriesForCategory(category: Category): readonly CatalogEntry[] {
  return byCategory.get(category) ?? []
}

/** ランキング/散布の候補（rankable=true）。 */
export const rankableEntries: readonly CatalogEntry[] = entries.filter((entry) => entry.rankable)

/** カテゴリ内の rankable エントリ。 */
export function rankableForCategory(category: Category): readonly CatalogEntry[] {
  return entriesForCategory(category).filter((entry) => entry.rankable)
}

/** key が実在するランキング可能な指標かを検証（API のホワイトリスト用）。 */
export function isRankableKey(key: string): boolean {
  return byKey.get(key)?.rankable === true
}

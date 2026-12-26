/**
 * ドメイン：駅の将来推計と、そのもとの国勢調査の年（純関数・2026-12-24・`docs/261222_PLAN_population_2025_update.md` §20）。
 *
 * 推計（R6 は 2020 年・H30 は 2015 年が起点）と年齢の統計は、もとの年に人の住んでいた区画だけにある。もとの年が 0 人の駅には推計が無く、DB にも
 * 行が無い（`pipeline/projection_rules.py`。2026-12-26 までは 0 で入っていて、順位や地図の色が「0 人になる」と読んでいた・§21）。駅の詳細は
 * カタログの全部の年に値を当てはめるので、推計の無い版 × 半径は、値が空の系列として来る——ここで系列ごと外す。年齢の表（`station_age_profiles`）
 * には 0 で入っている。外す前は、2025 年に 194 人いる双葉（1km圏）を「2050年 0 人」、2020 年に 5,470 人いる浪江（10km圏・避難していた 2015 年が
 * H30 推計では 0 人）を「H30推計は2020年実績を -100.0% 乖離」と言っていた。区域と地点は `area-summary/based-on-2020.ts`（同じ考え方）。
 *
 * もとの年に 1 人でもいれば、0 人という推計はそのまま出す（小さな集落が減って 0 になる推計は本物）。ただし、2025 年の人口がもとの年から
 * 大きく動いた駅（安比高原 1km圏：5 人 → 406 人・推計は 2050年 0 人）では、推計が 2025 年を反映していないと断る（`projectionBaseNoteJa`）。
 */

import { type CatalogEntry, entries } from '@/shared/catalog'
import { type AgeRadius, type MetricSeries, type StationDetail } from '@/shared/api'
import { ACCURACY_YEAR, FUTURE_LEAD_YEAR, futureBaseNoteJa } from '@/domain/area-summary/totals'
import { vintageLabel } from '@/domain/metrics'
import { seriesAt, valueInYear } from './series'

/** 答えと図に使う推計の版（R6 推計・2024 年）と、そのもとの国勢調査の年。 */
export const R6_VINTAGE = 2024
export const R6_BASE_YEAR = 2020
/** 前の版（H30 推計・2018 年）。当たり具合を見比べるためだけに使う。 */
export const H30_VINTAGE = 2018

/** 将来推計人口（人数）。 */
const PROJECTION = 'pop_pred'
/** 推計と同じ版・半径で、いっしょに外す指標（人数と、実績とのずれ）。増減率は、もとの年が 0 人なら DB に無い。 */
const BASED_METRICS: readonly string[] = [PROJECTION, 'pop_err']

/** 推計の版と半径（H30 の 10km など）。 */
function editionOf({ vintage, radiusM }: Pick<CatalogEntry, 'vintage' | 'radiusM'>): string {
  return `${vintage}|${radiusM}`
}

/** 推計の起点に人がいないか（値が無いのも同じ）。起点は、線のいちばん古い年（点は年の昇順）。 */
function startsFromNobody({ points }: MetricSeries): boolean {
  return (points[0]?.value ?? 0) === 0
}

/** 起点の年に人のいた推計だけを残す（ほかの系列はそのまま）。 */
export function seriesWithBase(series: readonly MetricSeries[]): MetricSeries[] {
  const projections = series.filter(({ baseMetric }) => baseMetric === PROJECTION)
  const without = new Set(projections.filter(startsFromNobody).map(editionOf))
  return series.filter(
    (each) => !BASED_METRICS.includes(each.baseMetric) || !without.has(editionOf(each)),
  )
}

/** 国勢調査の最後の年（2020 年）に人のいた半径の年齢だけを残す。 */
export function ageRadiiWithBase(radii: readonly AgeRadius[]): AgeRadius[] {
  return radii.filter(({ years }) => {
    const census = years.filter(({ projected }) => !projected).at(-1)
    return census?.counts.some((count) => count > 0) ?? false
  })
}

/**
 * もとの 2020 年に人がいなかったので、R6 推計も 2020 年からの年齢も無い半径か。2020 年の人数が分からない駅では、無いと言い切れないので
 * false。
 */
export function isWithoutProjection(detail: StationDetail, radiusM: number): boolean {
  return valueInYear(seriesAt(detail, 'pop', radiusM), R6_BASE_YEAR) === 0
}

/** 版と半径ごとの、もとの年の列（カタログの将来推計人口のうち、いちばん古い年）。 */
const BASE_ENTRIES: ReadonlyMap<string, CatalogEntry> = entries
  .filter(({ baseMetric }) => baseMetric === PROJECTION)
  .reduce((map, entry) => {
    const oldest = map.get(editionOf(entry))
    const isOlder = oldest === undefined || (entry.year ?? 0) < (oldest.year ?? 0)
    return isOlder ? map.set(editionOf(entry), entry) : map
  }, new Map<string, CatalogEntry>())

/** その指標の推計の版の、もとの年の人数の列（増減率や高齢化率の推計も。推計でなければ null）。値の無い駅には、推計が無い。 */
export function editionBaseEntryOf(entry: CatalogEntry): CatalogEntry | null {
  return entry.vintage === null ? null : (BASE_ENTRIES.get(editionOf(entry)) ?? null)
}

/** 推計の無い理由（`base` は、もとの年の人数の列）。「R6推計のもとになる2020年の人口が 0 人」。 */
export function noProjectionReasonJa({ vintage, year }: CatalogEntry): string {
  const editionJa = vintage === null ? '推計' : vintageLabel(vintage)
  return `${editionJa}のもとになる${year}年の人口が 0 人`
}

/** その列の推計のもとの年の列（将来推計人口と、その誤差だけ。ほかの指標は null）。 */
export function projectionBaseEntryOf(entry: CatalogEntry): CatalogEntry | null {
  return BASED_METRICS.includes(entry.baseMetric) ? editionBaseEntryOf(entry) : null
}

/** 駅の将来の人口を読むのに要る人数：国勢調査の 2020・2025 年と、R6 推計の 2020・2050 年（2025 年だけは無いことがある）。 */
export type StationOutlook = {
  readonly census: number
  readonly base: number
  readonly future: number
  readonly actual: number | null
}

/** 値がそろわない駅・推計の無い半径では null。 */
export function stationOutlookOf(detail: StationDetail, radiusM: number): StationOutlook | null {
  const population = seriesAt(detail, 'pop', radiusM)
  const projection = seriesAt(detail, PROJECTION, radiusM, R6_VINTAGE)
  const census = valueInYear(population, R6_BASE_YEAR)
  const base = valueInYear(projection, R6_BASE_YEAR)
  const future = valueInYear(projection, FUTURE_LEAD_YEAR)
  if (census === null || base === null || future === null) return null
  return { census, base, future, actual: valueInYear(population, ACCURACY_YEAR) }
}

/**
 * 推計が 2025 年の人口を反映していないという断り。区域・地点の値の下の 1 行と同じ決まり・同じ文だが、駅の画面には 2020 年の人数が 2 つ
 * （国勢調査の線・推計の線）あるので、どちらから見ても食い違わないときだけ言わない。値がそろわない駅・推計の無い半径でも null。
 */
export function projectionBaseNoteJa(detail: StationDetail, radiusM: number): string | null {
  const outlook = stationOutlookOf(detail, radiusM)
  if (outlook === null) return null
  const { census, base, future, actual } = outlook
  return (
    futureBaseNoteJa({ base, future, actual }) ?? futureBaseNoteJa({ base: census, future, actual })
  )
}

/**
 * ドメイン：**区域の値**（エリア全体の人口・将来推計人口・事業所・従業者）を組み立てる（純関数・2026-10-10 B5b）。
 *
 * `docs/261001_fix_user_feedback_ui.md` §6.12.4。値は区域の種類ごとに作り方が違い、値ごとに名乗る（`method`）：
 * 行政区域は公表値（推計は R6 を市区町村ごとに足した値＝社人研の地域別推計）、沿線はメッシュの按分、
 * 駅から N m は起点の駅の円の値。**駅の値を足したものではない**。
 *
 * - 人口：最新の年の値と、その前の 5 年・さらに前の 5 年の増減（2020→2025 の減少と、2015→2020 の増加を並べて言える）
 * - 将来推計人口：2050 年の値・2020 年（推計の基準）からの増減・山・2025 年の実績との差（推計の当たり具合・公表値の区域だけ）。
 *   増減は**推計の中で比べる**（起点も推計の 2020 年・§12-23）。その向きが 2025 年の実績から見た向きと食い違うときは、値の下で
 *   推計の土台が 2020 年だと断る（2026-12-23）
 * - 事業所・従業者（民営）：最新の年の値と、5 年・9 年の増減
 */

import {
  areaMetricsOf,
  isAreaAgeBase,
  type AreaAgeBase,
  type AreaMetric,
} from '@/shared/area-catalog'
import {
  type AreaAccuracy,
  type AreaChange,
  type AreaPoint,
  type AreaTotal,
  type AreaTotalId,
  type AreaYearValue,
} from '@/shared/area-summary'
import { AGING_RATE_LABEL_JA, buildAgeTotals, WORKING_AGE_LABEL_JA } from './age-totals'
import { METHOD_LABELS_JA, type MethodOf } from './method'
import { changeOf, rateOf, valueJa } from './wording'

/** 将来推計人口で先に言う年。 */
export const FUTURE_LEAD_YEAR = 2050
/** 推計の当たり具合を見る年（実績と推計の両方がある年）。 */
export const ACCURACY_YEAR = 2025
/** 推計の土台の断り（2025 年の実績と食い違うときだけ出す・`futureBaseNoteJa`）。 */
export const FUTURE_BASE_NOTE_JA = `2020年の人口をもとにした推計で、${ACCURACY_YEAR}年の人口は反映していません。`
/** 2025 年の実績が、推計のもとの 2020 年のこの倍以上（またはこの倍ぶんの 1 以下）なら、大きく動いたと見る。 */
const FAR_FROM_BASE_RATIO = 1.5
/** 2020 年からの動きがこの割合以上で、推計の 2050 年までの動きを超えていても、大きく動いたと見る。 */
const NOTABLE_MOVE = 0.1
/** 推計と実績の差がこれ未満（%）なら「ほぼ同じ」。 */
const ACCURACY_SAME_PERCENT = 0.05

/** 年齢の 4 区分以外の系統（1 つの系統が 1 つの区域の値になる）。 */
type PlainBase = Exclude<AreaMetric['baseMetric'], AreaAgeBase>

type TotalSpec = {
  readonly id: AreaTotalId
  readonly baseMetric: PlainBase
  readonly labelJa: string
}

/** 区域の値の名前（指標の種類ごと・漏れは型で落ちる）。About の出典の札も同じ言葉を使う（`sources.ts`）。 */
const TOTAL_LABELS_JA: Readonly<Record<PlainBase, string>> = {
  pop: '人口',
  pop_pred: '将来推計人口',
  estab_n: '事業所（民営）',
  emp_n: '従業者（民営）',
}

/** 年齢の 4 区分から作る区域の値（どの区分も両方に使う：15〜64 歳は生産年齢人口と高齢化率の分母）。 */
const AGE_TOTAL_LABELS_JA: readonly string[] = [WORKING_AGE_LABEL_JA, AGING_RATE_LABEL_JA]

/** 人口の 2 系統（この後に年齢の 2 系統・`age-totals.ts`）と、経済センサスの 2 系統。 */
const POPULATION_SPECS: readonly TotalSpec[] = [
  { id: 'population', baseMetric: 'pop', labelJa: TOTAL_LABELS_JA.pop },
  { id: 'populationFuture', baseMetric: 'pop_pred', labelJa: TOTAL_LABELS_JA.pop_pred },
]
const ECONOMY_SPECS: readonly TotalSpec[] = [
  { id: 'establishments', baseMetric: 'estab_n', labelJa: TOTAL_LABELS_JA.estab_n },
  { id: 'employees', baseMetric: 'emp_n', labelJa: TOTAL_LABELS_JA.emp_n },
]

/**
 * その系統の指標を使う区域の値の名前（画面の「エリア全体の値」の名前・About の出典の札）。年齢の 4 区分は
 * 「生産年齢人口（15〜64歳）」と「高齢化率（65歳以上の割合）」の 2 つ。
 */
export function totalLabelsJa(baseMetric: AreaMetric['baseMetric']): readonly string[] {
  return isAreaAgeBase(baseMetric) ? AGE_TOTAL_LABELS_JA : [TOTAL_LABELS_JA[baseMetric]]
}

/** 値のある年の点（年の古い順）と、使った指標。 */
function pointsOf(
  spec: TotalSpec,
  values: ReadonlyMap<string, number>,
): { readonly points: AreaPoint[]; readonly metrics: AreaMetric[] } {
  const kind: AreaPoint['kind'] = spec.baseMetric === 'pop_pred' ? 'projection' : 'actual'
  const metrics = areaMetricsOf(spec.baseMetric).filter((metric) => values.has(metric.key))
  const points = metrics.map((metric) => ({
    year: metric.year,
    value: values.get(metric.key) ?? 0,
    kind,
  }))
  return { points, metrics }
}

function yearValue(point: AreaPoint, unit: string): AreaYearValue {
  return { year: point.year, value: point.value, valueJa: valueJa(point.value, unit) }
}

function present<T>(items: readonly (T | null | undefined)[]): T[] {
  return items.filter((item): item is T => item !== null && item !== undefined)
}

/** 2 つ目に言う増減：人口はその前の区間（増加から減少に転じたかが分かる）、事業所と従業者は全期間（2012→2021）。 */
function secondChange(spec: TotalSpec, points: readonly AreaPoint[]): AreaChange | null {
  const last = points[points.length - 1]
  const before = points[points.length - 2]
  const earlier = points[points.length - 3]
  const first = points[0]
  if (spec.id === 'population') {
    return earlier === undefined || before === undefined ? null : changeOf(earlier, before)
  }
  if (first === undefined || last === undefined || points.length < 3) return null
  return changeOf(first, last)
}

/** 実績（人口・事業所・従業者）の増減：直近の区間と、2 つ目の増減。 */
function actualChanges(spec: TotalSpec, points: readonly AreaPoint[]): AreaChange[] {
  const last = points[points.length - 1]
  const before = points[points.length - 2]
  if (last === undefined || before === undefined) return []
  return present([changeOf(before, last), secondChange(spec, points)])
}

/** 推計の増減：推計の基準（2020）から 2050・2070 へ。 */
function projectionChanges(points: readonly AreaPoint[]): AreaChange[] {
  const base = points[0]
  if (base === undefined) return []
  const targets = [
    points.find((point) => point.year === FUTURE_LEAD_YEAR),
    points[points.length - 1],
  ]
  const unique = [...new Set(present(targets))].filter((point) => point.year !== base.year)
  return present(unique.map((point) => changeOf(base, point)))
}

/** 推計の当たり具合（2025 年の実績 ÷ 推計 − 1）。 */
export function accuracyOf(values: ReadonlyMap<string, number>): AreaAccuracy | null {
  const actual = values.get(`pop_${ACCURACY_YEAR}`)
  const projected = values.get(`pop_pred_2024_${ACCURACY_YEAR}`)
  if (actual === undefined || projected === undefined) return null
  const gapRate = rateOf(projected, actual)
  if (gapRate === null) return null
  const size = Math.abs(gapRate).toFixed(1)
  const textJa =
    Math.abs(gapRate) < ACCURACY_SAME_PERCENT
      ? `${ACCURACY_YEAR}年の実績は推計とほぼ同じ`
      : `${ACCURACY_YEAR}年の実績は推計より ${size}% ${gapRate < 0 ? '少ない' : '多い'}`
  return { year: ACCURACY_YEAR, projected, actual, gapRate, textJa }
}

function headlineOf(spec: TotalSpec, lead: AreaYearValue, changes: readonly AreaChange[]): string {
  const [first, second] = changes
  if (spec.id === 'populationFuture') {
    const base = first === undefined ? '' : `（推計・${first.fromYear}年比 ${first.rateJa}）`
    return `${lead.year}年 ${lead.valueJa}${base}`
  }
  const head = `${lead.valueJa}（${lead.year}年）`
  const latest = first === undefined ? '' : `・${first.textJa}`
  const previous =
    spec.id === 'population' && second !== undefined
      ? `（${second.fromYear}→${second.toYear}年は ${second.rateJa}）`
      : ''
  return `${head}${latest}${previous}`
}

/**
 * 推計の山（いちばん多い年が**途中**にあるときだけ。はじめか終わりがいちばん多い＝ずっと減る・ずっと増える系列には山が無い）。
 */
export function peakOf(points: readonly AreaPoint[], unit: string): AreaYearValue | null {
  const first = points[0]
  const last = points[points.length - 1]
  if (first === undefined || last === undefined) return null
  const peak = points.reduce((best, point) => (point.value > best.value ? point : best), first)
  return peak === first || peak === last ? null : yearValue(peak, unit)
}

/** 先に言う点（将来推計人口は 2050 年・ほかは最新の年）。 */
function leadPointOf(points: readonly AreaPoint[], isFuture: boolean): AreaPoint | undefined {
  const last = points[points.length - 1]
  return isFuture ? (points.find((point) => point.year === FUTURE_LEAD_YEAR) ?? last) : last
}

/** 出典（年ごとに違えば「／」でつなぐ・2025 年の人口は国勢調査の速報系の表）。 */
function sourcesOf(metrics: readonly AreaMetric[], methodOf: MethodOf): string {
  return [...new Set(metrics.map((metric) => methodOf(metric).sourceJa))].join('／')
}

/** 値の下に出す作り方の断り（使った年のどれかが、割り振って作った値のとき）。無ければ null。 */
function noteOf(metrics: readonly AreaMetric[], methodOf: MethodOf): string | null {
  return (
    metrics.map((metric) => methodOf(metric).provisionalJa).find((note) => note !== null) ?? null
  )
}

/** 推計のもとの 2020 年の人数・2050 年の推計・2025 年の実績（無ければ比べない）。 */
type FutureBasis = {
  readonly base: number
  readonly future: number
  readonly actual: number | null
}

/** 2020 → 2025 年の 5 年で、もう大きく動いたか。推計が 30 年で見込む動きを 5 年で超えた所も、大きく動いたと見る。 */
function hasMovedOn(base: number, future: number, actual: number): boolean {
  const isFar = actual >= base * FAR_FROM_BASE_RATIO || actual * FAR_FROM_BASE_RATIO <= base
  const move = Math.abs(actual - base)
  return isFar || (move >= base * NOTABLE_MOVE && move > Math.abs(future - base))
}

/**
 * 推計の値に添える断り：推計は 2020 年の人口が土台で、そのあとの動き（移ってきた人・災害で離れた人）は入っていない。2025 年の実績と
 * 食い違うときだけ言う（文字を増やさない）：
 * - 2050 年の値が 2020 年からは増えるのに 2025 年の実績より少ない（またはその逆）——断りが無いと、これから大きく減るように読める
 *   （晴海 700m：9,093 人のすぐ下に「2050年 994 人（推計・2020年比 +42.0%）」）
 * - 2025 年までに大きく動いた：安比高原 1km（5 人 → 406 人で、推計は 2050年 0 人）・名古屋市中区（93,100 人 → 107,571 人で、推計は
 *   「2020年比 -0.7%」の 92,444 人）
 *
 * 駅の人口タブと、駅の将来の答えも同じ決まり（`domain/stations/projection-base.ts`）。
 */
export function futureBaseNoteJa({ base, future, actual }: FutureBasis): string | null {
  if (actual === null) return null
  const turnsBack = Math.sign(future - base) * Math.sign(future - actual) < 0
  return turnsBack || hasMovedOn(base, future, actual) ? FUTURE_BASE_NOTE_JA : null
}

/** 区域の将来推計人口の値の下に出す断り（もとの年は、推計の最初の点）。 */
function futureNoteOf(
  values: ReadonlyMap<string, number>,
  points: readonly AreaPoint[],
  lead: AreaYearValue,
): string | null {
  return futureBaseNoteJa({
    base: points[0]?.value ?? lead.value,
    future: lead.value,
    actual: values.get(`pop_${ACCURACY_YEAR}`) ?? null,
  })
}

/** 系統の名乗り（名前・単位・作り方・出典）。 */
function identityOf(
  spec: TotalSpec,
  metrics: readonly AreaMetric[],
  methodOf: MethodOf,
): Pick<AreaTotal, 'id' | 'labelJa' | 'unit' | 'method' | 'methodJa' | 'sourceJa'> | null {
  const first = metrics[0]
  if (first === undefined) return null
  const { method } = methodOf(first)
  return {
    id: spec.id,
    labelJa: spec.labelJa,
    unit: first.unit,
    method,
    methodJa: METHOD_LABELS_JA[method],
    sourceJa: sourcesOf(metrics, methodOf),
  }
}

function totalOf(
  spec: TotalSpec,
  values: ReadonlyMap<string, number>,
  methodOf: MethodOf,
  withAccuracy: boolean,
): AreaTotal | null {
  const { points, metrics } = pointsOf(spec, values)
  const identity = identityOf(spec, metrics, methodOf)
  const isFuture = spec.id === 'populationFuture'
  const leadPoint = leadPointOf(points, isFuture)
  if (identity === null || leadPoint === undefined) return null
  const lead = yearValue(leadPoint, identity.unit)
  const changes = isFuture ? projectionChanges(points) : actualChanges(spec, points)
  return {
    ...identity,
    points,
    lead,
    changes,
    peak: isFuture ? peakOf(points, identity.unit) : null,
    accuracy: isFuture && withAccuracy ? accuracyOf(values) : null,
    headlineJa: headlineOf(spec, lead, changes),
    noteJa: isFuture ? futureNoteOf(values, points, lead) : noteOf(metrics, methodOf),
  }
}

/**
 * 区域の値（区域の指標の key → 値）→ 区域の値の 6 系統（人口・将来推計人口・生産年齢人口・高齢化率・事業所・従業者。
 * 値の無い系統は出さない）。`withAccuracy` は行政区域だけ（推計の当たり具合は、2025 年が公表値の区域だけで言う——沿線・円の
 * 2025 年は当サイトで割り振った値なので、推計の外れと割り振りのずれを分けられない。国のメッシュが出たら沿線・円でも言える）。
 */
export function buildTotals(
  values: ReadonlyMap<string, number>,
  methodOf: MethodOf,
  withAccuracy: boolean,
): AreaTotal[] {
  const totalsOf = (specs: readonly TotalSpec[]): AreaTotal[] =>
    present(specs.map((spec) => totalOf(spec, values, methodOf, withAccuracy)))
  return [
    ...totalsOf(POPULATION_SPECS),
    ...buildAgeTotals(values, methodOf, FUTURE_LEAD_YEAR),
    ...totalsOf(ECONOMY_SPECS),
  ]
}

/**
 * ドメイン：値の範囲（上限・下限）の比べ方と言い方（純関数・2026-12-11・不動産 PR-3・`docs/261210_user_feedback_real_estate.md` §6）。
 *
 * 順位表（`/api/ranking` の `min`・`max`）と色分け（`/api/stations/classes` の `max`）が同じ規則で比べる。
 *
 * - 単位は指標の単位（70㎡換算は万円・増減率は %）。ランキングできる指標は、値を表示の単位のまま持っている（`ratio1` は無い）
 * - **画面に出る値で比べる**：「6,000 万円以下」に、画面で 6,000 万円と出る 6,004.5 万円の駅を入れ、6,010 万円と出る 6,005 万円の駅は
 *   入れない。値は 0.1 万円の精度で持つが、表示は 10 万円に丸める——値のままで比べると、境目の駅が「6,000 万円・上限より高い」と出る。
 *   書式の丸め（`formatNumber`）は四捨五入なので、表示が上限以下＝値が「上限の刻み＋半刻み」より小さい、表示が下限以上＝値が
 *   「下限の刻み−半刻み」以上。上限・下限ちょうどは入る（以下・以上）
 * - 刻みに乗らない上限・下限は、表示の刻みに乗せて読む：上限は下へ（6,007 万円以下＝表示が 6,000 万円以下）、下限は上へ（6,003 万円
 *   以上＝表示が 6,010 万円以上）。言い方（「6,000 万円以下」）も乗せた値で書く——比べ方と言い方が食い違わない
 * - 上限・下限は 0 と負も受ける（増減率）。下限が上限より大きいのは誤り（共通 API のクエリのスキーマが 400 にする）
 *
 * 閾値は「刻みの半分は上へ丸める」で作る。表示（`fixedGrouped`）は負の値の刻みの半分ちょうど（−4.95 → −5.0）だけ 0 から遠い側へ
 * 丸めるので、そこだけ食い違う——値は real（float4）で持ち、小数 1 桁より細かい値は刻みの半分に乗らない。2026-12-11 に、ランキング
 * できる値（約 640 万）のうち、負の値の刻みの半分ちょうどの値が 0 件であることを確かめた（負の値は増減率の約 148 万だけ）。
 */

import { type CatalogEntry } from '@/shared/catalog'
import { formatNumber, formatWithUnit, type MetricFormat } from '@/shared/format'

/** 利用者の言う範囲（指標の単位・どちらも null＝その側は絞らない）。 */
export type ValueBounds = { readonly min: number | null; readonly max: number | null }

/** DB に渡す範囲（`valueMin` 以上・`valueBelow` より小さい・表示の丸めで比べた閾値）。 */
export type StoredBounds = { readonly valueMin: number | null; readonly valueBelow: number | null }

/** 書式ごとの表示の刻み（`formatNumber` の丸め・単位は値のまま）。書式の無い値は整数に丸めて書く。 */
const DISPLAY_STEP: Readonly<Record<MetricFormat, number>> = {
  man_yen: 10,
  int: 1,
  yen: 1,
  decimal1: 0.1,
  percent1: 0.1,
  ratio1: 0.001,
}

/** 浮動小数の割り算の端数（6,000 ÷ 10 が 599.9999… になる類）を吸う幅（刻みの数で）。 */
const STEP_EPSILON = 1e-9

/** 指標の表示の刻み。 */
export function displayStepOf(format: MetricFormat | null): number {
  return format === null ? 1 : DISPLAY_STEP[format]
}

/** 上限を表示の刻みに乗せる（表示が上限以下になる、いちばん大きい表示・6,007 万円 → 6,000 万円）。 */
export function shownMaxOf(max: number, step: number): number {
  return Math.floor(max / step + STEP_EPSILON) * step
}

/** 下限を表示の刻みに乗せる（表示が下限以上になる、いちばん小さい表示・6,003 万円 → 6,010 万円）。 */
export function shownMinOf(min: number, step: number): number {
  return Math.ceil(min / step - STEP_EPSILON) * step
}

/** 上限 → 表示が上限以下になる値の上の端（この値より小さい）。 */
export function valueBelowOf(max: number, step: number): number {
  return shownMaxOf(max, step) + step / 2
}

/** 下限 → 表示が下限以上になる値の下の端（この値以上）。 */
export function valueMinOf(min: number, step: number): number {
  return shownMinOf(min, step) - step / 2
}

/** 範囲を DB に渡す閾値にする（どちらも無ければ両方 null）。 */
export function storedBoundsOf(bounds: ValueBounds, format: MetricFormat | null): StoredBounds {
  const step = displayStepOf(format)
  return {
    valueMin: bounds.min === null ? null : valueMinOf(bounds.min, step),
    valueBelow: bounds.max === null ? null : valueBelowOf(bounds.max, step),
  }
}

/** 値が範囲の中か（`StoredBounds` と同じ比べ方・色分けの「上限より高い」に使う）。 */
export function withinStoredBounds(value: number, stored: StoredBounds): boolean {
  const aboveMin = stored.valueMin === null || value >= stored.valueMin
  const belowMax = stored.valueBelow === null || value < stored.valueBelow
  return aboveMin && belowMax
}

/** 範囲が指定されているか。 */
export function hasBounds(bounds: ValueBounds): boolean {
  return bounds.min !== null || bounds.max !== null
}

/** 増減の指標は符号つきで書く（「+5.0%」）。 */
function signedOf(entry: CatalogEntry): { readonly signed: boolean } {
  return { signed: entry.kind === 'growth' || entry.kind === 'error' }
}

/** 表示の刻みに乗せた範囲（上限は下へ・下限は上へ）。 */
function shownBoundsOf(bounds: ValueBounds, format: MetricFormat | null): ValueBounds {
  const step = displayStepOf(format)
  return {
    min: bounds.min === null ? null : shownMinOf(bounds.min, step),
    max: bounds.max === null ? null : shownMaxOf(bounds.max, step),
  }
}

/** 上限の数と単位（「6,000 万円」「+5.0%」・表示の刻みに乗せた上限）。色分けの「6,000 万円より高い」も同じ言い方。 */
export function shownMaxWithUnitJa(max: number, entry: CatalogEntry): string {
  const shown = shownMaxOf(max, displayStepOf(entry.format))
  return formatWithUnit(shown, entry.format, entry.unit, signedOf(entry))
}

/**
 * 範囲の言い方（「6,000 万円以下」「3,000 万円以上」「3,000〜6,000 万円」「+5.0%以上」）。題と凡例に使う。
 * 数は表示の刻みに乗せた値で書く（比べ方と同じ＝上限 6,007 万円は「6,000 万円以下」、下限 6,003 万円は「6,010 万円以上」）。
 * 単位の付け方は `formatWithUnit`（% は数に付く）。範囲が無ければ null。
 */
export function boundsLabelJa(bounds: ValueBounds, entry: CatalogEntry): string | null {
  const { min, max } = shownBoundsOf(bounds, entry.format)
  const options = signedOf(entry)
  const withUnit = (value: number): string =>
    formatWithUnit(value, entry.format, entry.unit, options)
  if (min !== null && max !== null)
    return `${formatNumber(min, entry.format, options)}〜${withUnit(max)}`
  if (max !== null) return `${withUnit(max)}以下`
  if (min !== null) return `${withUnit(min)}以上`
  return null
}

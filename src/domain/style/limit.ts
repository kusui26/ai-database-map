/**
 * ドメイン：色分けの**上限**（純関数・2026-12-11・不動産 PR-3・`docs/261210_user_feedback_real_estate.md` §5.4・§6）。
 *
 * 段は上限で替えない（上限を動かしても色の意味がぶれない）。上限より高い駅に印（`aboveMax`）を付け、描く側はその駅を薄くする。
 * 比べ方は順位表の上限と同じ（画面に出る値で比べる・`domain/metrics/bounds.ts`）——「6,000 万円以下」の一覧と地図の薄い駅が食い違わない。
 * ⚠ の参考値の駅も、値で比べて数える（参考値でも上限より高ければ薄く）。
 */

import { type StationClassAssignment, type StationLimit } from '@/shared/area-summary'
import { type CatalogEntry } from '@/shared/catalog'
import {
  boundsLabelJa,
  shownMaxWithUnitJa,
  storedBoundsOf,
  withinStoredBounds,
} from '@/domain/metrics/bounds'

/**
 * 上限の言い方（「6,000 万円より高い」・凡例と地図のホバー）。数は表示の刻みに乗せた上限（上限 6,007 万円も「6,000 万円より高い」
 * ——比べ方と同じ）。
 */
export function aboveLabelJa(max: number, entry: CatalogEntry): string {
  return `${shownMaxWithUnitJa(max, entry)}より高い`
}

/** 上限より高い駅に印を付ける（上限が無ければそのまま）。 */
export function markAboveMax(
  rows: readonly StationClassAssignment[],
  entry: CatalogEntry,
  max: number | null,
): StationClassAssignment[] {
  if (max === null) return [...rows]
  const stored = storedBoundsOf({ min: null, max }, entry.format)
  return rows.map((row) =>
    withinStoredBounds(row.value, stored) ? row : { ...row, aboveMax: true as const },
  )
}

/** 上限と、それ以下・より高い駅の数（`markAboveMax` の行から数える）。上限が無ければ null。 */
export function stationLimitOf(
  rows: readonly StationClassAssignment[],
  entry: CatalogEntry,
  max: number | null,
): StationLimit | null {
  if (max === null) return null
  const aboveCount = rows.filter((row) => row.aboveMax === true).length
  return {
    max,
    labelJa: boundsLabelJa({ min: null, max }, entry) ?? '',
    aboveLabelJa: aboveLabelJa(max, entry),
    withinCount: rows.length - aboveCount,
    aboveCount,
  }
}

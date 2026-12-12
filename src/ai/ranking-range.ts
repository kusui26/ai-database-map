/**
 * 順位の道具（`rankStations`・MCP の `rank_stations`）の**値の範囲と並べ方**（純関数・2026-12-12・不動産 PR-5・
 * `docs/261210_user_feedback_real_estate.md` §7.1）。
 *
 * 比べ方（画面に出る値で比べる）と言い方（「6,000 万円以下」）は共通 API と同じ `domain/metrics/bounds.ts` と `loadRanking` が持つ。
 * ここは AI の入力を、共通 API（`/api/ranking` の min・max・sort）と同じ取り方に読むだけ：
 *
 * - 下限が上限より大きい・起点（near）の無い近い順は、集計せずに直し方を返す（共通 API が 400 にするのと同じ条件）
 * - 万円の指標に円のままの数を渡す取り違え（6,000 万円を 60000000）を捕まえる。100 億円（1,000,000 万円）以上は万円の値として
 *   読まない——黙って読むと「60,000,000 万円以下」で全駅が入り、AI が「6,000 万円以下は 748 駅」と答えてしまう
 */

import { type RankSort } from '@/shared/api'
import { type CatalogEntry } from '@/shared/catalog'
import { type ValueBounds } from '@/domain/metrics/bounds'

/** 道具の入力のうち、範囲と並べ方。 */
export type RankRangeInput = {
  readonly maxValue?: number
  readonly minValue?: number
  readonly sortBy?: RankSort
}

/** 共通 API への取り方（指定したものだけ・指定が無ければ空＝今までと同じ取り方）。 */
export type RankRange = {
  readonly bounds?: ValueBounds
  readonly sort?: 'distance'
}

/** 直し方つきの誤り（例外ではなく、AI に返す正常な応答）。 */
export type RankRangeError = { readonly error: string; readonly hint: string }

export type RankRangeResult =
  { readonly ok: true; readonly range: RankRange } | ({ readonly ok: false } & RankRangeError)

/** 万円の値として読まない大きさ（100 億円）。中古マンションの 70㎡換算はいちばん高い駅でも数億円。 */
export const MAN_YEN_IMPLAUSIBLE = 1_000_000

/** 万円の指標に、円のままの数を渡していないか（渡していなければ null）。 */
function unitMistakeOf(bounds: ValueBounds, entry: CatalogEntry): RankRangeError | null {
  if (entry.format !== 'man_yen') return null
  const values = [bounds.min, bounds.max].filter((value): value is number => value !== null)
  const tooLarge = values.find((value) => Math.abs(value) >= MAN_YEN_IMPLAUSIBLE)
  if (tooLarge === undefined) return null
  return {
    error: `${tooLarge} は${entry.unit ?? ''}の値として大きすぎます（100 億円以上）`,
    hint: `maxValue・minValue は指標の単位（${entry.unit ?? ''}）で渡します——6,000 万円なら 6000。円の数なら 10,000 で割ってから呼び直してください。`,
  }
}

/** 範囲と並べ方の誤り（無ければ null）。 */
function rangeErrorOf(
  bounds: ValueBounds,
  sortBy: RankSort | undefined,
  entry: CatalogEntry,
  hasNear: boolean,
): RankRangeError | null {
  const unit = unitMistakeOf(bounds, entry)
  if (unit !== null) return unit
  if (bounds.min !== null && bounds.max !== null && bounds.min > bounds.max) {
    return {
      error: `下限（minValue=${bounds.min}）が上限（maxValue=${bounds.max}）より大きい`,
      hint: '下限と上限を入れ替えるか、片方だけを渡してください。',
    }
  }
  if (sortBy === 'distance' && !hasNear) {
    return {
      error: '近い順（sortBy:"distance"）は、起点の駅（near）と一緒にだけ使えます',
      hint: 'near:{station, withinM} を添えるか、sortBy を外して値の順（order）で並べてください。',
    }
  }
  return null
}

/**
 * 道具の入力 → 共通 API への取り方。`hasNear`＝起点の駅で絞っているか（名前を決めたあとの値）。範囲も近い順も無ければ空
 * （応答は以前と同じ形）。
 */
export function rankRangeOf(
  input: RankRangeInput,
  entry: CatalogEntry,
  hasNear: boolean,
): RankRangeResult {
  const bounds = { min: input.minValue ?? null, max: input.maxValue ?? null }
  const error = rangeErrorOf(bounds, input.sortBy, entry, hasNear)
  if (error !== null) return { ok: false, ...error }
  const hasBounds = bounds.min !== null || bounds.max !== null
  return {
    ok: true,
    range: {
      ...(hasBounds ? { bounds } : {}),
      ...(input.sortBy === 'distance' ? { sort: 'distance' as const } : {}),
    },
  }
}

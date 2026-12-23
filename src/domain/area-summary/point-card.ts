/**
 * ドメイン：地点のカードの「このまわり（N m）」の段（純関数・2026-12-09・`docs/261208_PLAN_point_area.md` §6.1・PR-3）。
 *
 * 地点から N m の要約（共通 API `GET /api/areas/summary?area=point:…` の応答）から、カードに出す 3 行までを選ぶ。値と結論を先に、
 * 画面の文字を増やさない（`docs/261110_fix_PLAN.md` の画面の文字を減らす決まり）：
 *
 * 1. 人口（2025 年と、2020 年からの増減・すぐ下に作り方の断り 1 行）
 * 2. 高齢化率（2020 年 → 2050 年・推計）
 * 3. 将来の人口（2050 年と、2020 年比・推計）
 *
 * 値の文は要約の見出し（`headlineJa`）のまま——エリアの図・AI と同じ文で言う（画面で数を組み立てない）。人の住む区画が無い円
 * （海・山の中）は、値の代わりに 1 文。「くわしく」で開くエリアの図が、事業所・従業者・推移・年齢・比べるを出す。
 */

import { type AreaSummary, type AreaTotalId } from '@/shared/area-summary'
import { radiusLabel } from '@/shared/constants'

/** カードの 1 行（短い名前と、要約の見出しの文。作り方の断りがあれば、値のすぐ下に）。 */
export type PointCardLine = {
  readonly id: AreaTotalId
  readonly labelJa: string
  readonly valueJa: string
  readonly noteJa: string | null
}

/** カードの段の中身（3 行まで。値が 1 つも無ければ、代わりの 1 文）。 */
export type PointCardAround = {
  readonly lines: readonly PointCardLine[]
  readonly emptyJa: string | null
}

/** カードに出す区域の値と、その短い名前（並びはカードの行の順）。 */
const CARD_TOTALS: readonly { readonly id: AreaTotalId; readonly labelJa: string }[] = [
  { id: 'population', labelJa: '人口' },
  { id: 'agingRate', labelJa: '高齢化率' },
  { id: 'populationFuture', labelJa: '将来の人口' },
]

/** 円の中に人の住む区画が無いとき（「0 人」と言わない・`build.ts` の POINT_NO_RESIDENTS_JA の短い言い方）。 */
export const POINT_CARD_EMPTY_JA = 'この円の中に人の住む区画はありません（海・山の中など）。'

/** 段の題（「このまわり（1km）」・半径はヘッダの半径）。 */
export function pointAroundTitleJa(radiusM: number): string {
  return `このまわり（${radiusLabel(radiusM)}）`
}

/** 地点の要約 1 つ → カードの段の中身。 */
export function pointCardAround(summary: AreaSummary): PointCardAround {
  const lines = CARD_TOTALS.flatMap((spec): PointCardLine[] => {
    const total = summary.totals.find((each) => each.id === spec.id)
    return total === undefined
      ? []
      : [
          {
            id: spec.id,
            labelJa: spec.labelJa,
            valueJa: total.headlineJa,
            noteJa: total.noteJa,
          },
        ]
  })
  return { lines, emptyJa: lines.length === 0 ? POINT_CARD_EMPTY_JA : null }
}

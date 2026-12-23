/**
 * 折れ線のツールチップの文（純関数・Chart.js の `tooltip.callbacks.label` が呼ぶ。積み上げの棒は `stackedChart.ts`）。
 *
 * 点に補足（`note`）があれば、値に括弧で添える：中古マンションの「76件・平均築25.3年」（2026-12-10）、2025 年の人口の作り方
 * （2026-12-23）。canvas に描く字は自分では折り返さず、図の端で切れるので、長い補足は値の下の行に折り返す。
 */

import { type TrendChartPanel } from '@/shared/protocol'
import { formatWithUnit } from '@/shared/format'
import { wrapJa } from '@/shared/wrap-ja'

/** ツールチップの 1 行に置く字数（12px の字で約 240px。いちばん狭い図＝携帯のチャットの中でも切れない）。 */
export const TOOLTIP_LINE_CHARS = 20

/** ツールチップ 1 項目のうち、折れ線で使うぶんだけ。 */
export type LineTooltipItem = {
  readonly dataset: { readonly label?: string }
  readonly parsed: { readonly y: number | null }
  readonly datasetIndex: number
  readonly dataIndex: number
}

/** その系列のその年の点の補足（無ければ undefined）。 */
function pointNote(
  panel: TrendChartPanel,
  datasetIndex: number,
  x: number | undefined,
): string | undefined {
  return panel.series[datasetIndex]?.points.find((point) => point.x === x)?.note
}

/** ツールチップの系列 1 つ（系列名: 値＋単位・点の補足があれば括弧で添える。長い補足は次の行から）。`labels` は横軸の年。 */
export function lineTooltipLabel(
  item: LineTooltipItem,
  panel: TrendChartPanel,
  labels: readonly number[],
): string | string[] {
  const value = `${item.dataset.label ?? ''}: ${formatWithUnit(item.parsed.y, panel.format, panel.unit)}`
  const note = pointNote(panel, item.datasetIndex, labels[item.dataIndex])
  if (note === undefined) return value
  return note.length <= TOOLTIP_LINE_CHARS
    ? `${value}（${note}）`
    : [value, ...wrapJa(`（${note}）`, TOOLTIP_LINE_CHARS)]
}

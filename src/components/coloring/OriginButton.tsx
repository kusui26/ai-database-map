'use client'

/**
 * 「よく行く場所にする」（2026-12-12・不動産 PR-4・`docs/261210_user_feedback_real_estate.md` §5.1）。
 *
 * 駅の詳細の見出しと、地点のカード・町丁目のカードの「近くの駅」から押す。押すと、その駅を起点に中古マンション（70㎡換算）で
 * 30km の色分けを始める（いまが同じ指標の起点の色分けなら、半径と上限を保って起点だけ替える・`domain/style/origin.ts`）。
 *
 * 同時に、開いている駅の詳細・地点のカードを閉じる——地図で円と色を見るのが次の一歩で、携帯ではどちらも地図の下を覆う。
 * 書き込みは同じ瞬間に 1 つの履歴にまとまる（nuqs）ので、**戻る 1 回で、押す前の駅の詳細・地点のカードに戻る**。
 * 起点は駅だけ（地点そのものは起点にしない・D-9）。URL に載るのは駅の grp だけ。
 */

import { isOriginOf, originColoring } from '@/domain/style/origin'
import { ORIGIN_METRIC_KEY } from '@/shared/constants'
import { useColoringUrlState } from '@/components/map/useColoringUrlState'
import { useMapUrlState } from '@/components/map/useMapUrlState'
import { cn } from '@/lib/utils'
import { OriginDiamond } from './OriginDiamond'

/** ボタンの言葉（計画 §8.1）。 */
export const ORIGIN_BUTTON_JA = 'よく行く場所にする'
/** その駅がもう起点のとき（押せない）。 */
export const ORIGIN_ACTIVE_JA = 'よく行く場所'

export function OriginButton({
  grp,
  label = ORIGIN_BUTTON_JA,
  className,
}: {
  grp: string
  /** ボタンの言葉（地点のカードは「日吉をよく行く場所にする」＝起点が駅であることを言う）。 */
  label?: string
  className?: string
}) {
  const { coloring, setColoring } = useColoringUrlState()
  const { setGrp, setPoint } = useMapUrlState()
  const active = coloring?.metricKey === ORIGIN_METRIC_KEY && isOriginOf(coloring, grp)
  const onClick = (): void => {
    setColoring(originColoring(grp, coloring))
    setGrp(null)
    setPoint(null)
  }
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={active}
      aria-pressed={active}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold ring-1 transition-colors',
        active
          ? 'bg-slate-100 text-slate-500 ring-slate-200'
          : 'bg-white text-slate-800 ring-slate-300 hover:bg-slate-50',
        className,
      )}
    >
      <OriginDiamond />
      {active ? ORIGIN_ACTIVE_JA : label}
    </button>
  )
}

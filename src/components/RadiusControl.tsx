'use client'

import { RADII_M, RADIUS_LABELS } from '@/shared/constants'
import { useMapUrlState } from './map/useMapUrlState'

/**
 * 何の範囲かの説明（2026-12・`docs/261128_fix_PLAN_app_description.md` §6.3）。以前は「500m〜20km」が何の距離か書いて
 * いなかった。画面の文字は増やさず、ポインタを置いたとき（`title`）と読み上げ（`aria-label`）でだけ言う。
 */
const RADIUS_GROUP_LABEL_JA = '駅からの範囲（半径）'

/** 半径セグメント（?r 同期）。選択駅の半径サークルが即時更新される。 */
export function RadiusControl() {
  const { radiusM, setRadiusM } = useMapUrlState()
  return (
    <div
      role="group"
      aria-label={RADIUS_GROUP_LABEL_JA}
      title={RADIUS_GROUP_LABEL_JA}
      className="flex items-center gap-0.5 rounded-xl bg-white/90 p-1 shadow-lg ring-1 ring-slate-200 backdrop-blur"
    >
      {RADII_M.map((radius) => (
        <button
          key={radius}
          type="button"
          onClick={() => void setRadiusM(radius)}
          aria-pressed={radius === radiusM}
          title={`駅から ${RADIUS_LABELS[radius]} の範囲`}
          className={`rounded-lg px-2.5 py-1 text-xs font-medium tabular-nums transition ${
            radius === radiusM ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          {RADIUS_LABELS[radius]}
        </button>
      ))}
    </div>
  )
}

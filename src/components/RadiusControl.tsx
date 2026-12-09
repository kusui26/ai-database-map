'use client'

import { RADII_M, RADIUS_LABELS, type RadiusM } from '@/shared/constants'
import { useMapUrlState } from './map/useMapUrlState'

/**
 * 何の範囲かの説明（2026-12・`docs/261128_fix_PLAN_app_description.md` §6.3）。以前は「500m〜20km」が何の距離か書いて
 * いなかった。画面の文字は増やさず、ポインタを置いたとき（`title`）と読み上げ（`aria-label`）でだけ言う。
 *
 * 地図で地点を選んでいる間は「地点から」（地点のカードの「このまわり」と地図の円がこの半径・2026-12-09・
 * `docs/261208_PLAN_point_area.md` §6.3）。駅を選んでいる・何も選んでいないときは「駅から」（駅の周りの値の半径）。
 */
export function radiusWordsJa(pointSelected: boolean): {
  readonly groupJa: string
  readonly buttonJa: (radius: RadiusM) => string
} {
  const origin = pointSelected ? '地点' : '駅'
  return {
    groupJa: `${origin}からの範囲（半径）`,
    buttonJa: (radius) => `${origin}から ${RADIUS_LABELS[radius]} の範囲`,
  }
}

/** 半径セグメント（?r 同期）。選択駅・選んだ地点の半径サークルが即時更新される。 */
export function RadiusControl() {
  const { radiusM, setRadiusM, point } = useMapUrlState()
  const words = radiusWordsJa(point !== null)
  return (
    <div
      role="group"
      aria-label={words.groupJa}
      title={words.groupJa}
      className="flex items-center gap-0.5 rounded-xl bg-white/90 p-1 shadow-lg ring-1 ring-slate-200 backdrop-blur"
    >
      {RADII_M.map((radius) => (
        <button
          key={radius}
          type="button"
          onClick={() => void setRadiusM(radius)}
          aria-pressed={radius === radiusM}
          title={words.buttonJa(radius)}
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

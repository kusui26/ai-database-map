'use client'

import { useMapStore } from '@/stores/mapStore'

/**
 * ホバー中の駅名を、カーソル位置の上に小さく表示する（色分けしている駅は、値と段を 2 行目に。70㎡換算の件数と平均築年数・
 * 起点からの距離があれば、その下に 1 行ずつ・2026-12-12）。
 */
export function HoverTooltip() {
  const hovered = useMapStore((state) => state.hovered)
  if (hovered === null || hovered.name === '') return null
  return (
    <div
      className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full rounded-md bg-slate-900/85 px-2 py-1 text-xs font-medium text-white shadow-lg"
      style={{ left: hovered.x, top: hovered.y - 10 }}
    >
      {hovered.name}
      {hovered.detailJa !== null && (
        <span className="block text-[11px] font-normal whitespace-pre-line text-slate-200 tabular-nums">
          {hovered.detailJa}
        </span>
      )}
    </div>
  )
}

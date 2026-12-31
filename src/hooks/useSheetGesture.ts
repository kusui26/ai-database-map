'use client'

/**
 * 携帯の下の引き出しのつまみ（押す・上下に引く）。押したのか引いたのかは、指の動きの大きさで分ける。よく行く場所の札
 * （2026-12-12）とバスの画面（2026-12-31）が使う。
 */

import { useRef, type PointerEvent } from 'react'

/** 引いたとみなす指の動き（px）。これより小さければ「押した」。 */
const SWIPE_THRESHOLD_PX = 24

export function useSheetGesture(expanded: boolean, setExpanded: (next: boolean) => void) {
  const startY = useRef<number | null>(null)
  const swiped = useRef(false)
  return {
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
      startY.current = event.clientY
      swiped.current = false
    },
    onPointerUp: (event: PointerEvent<HTMLButtonElement>) => {
      const dy = startY.current === null ? 0 : event.clientY - startY.current
      startY.current = null
      if (Math.abs(dy) < SWIPE_THRESHOLD_PX) return
      swiped.current = true
      setExpanded(dy < 0)
    },
    onClick: () => {
      if (swiped.current) {
        swiped.current = false
        return
      }
      setExpanded(!expanded)
    },
  }
}

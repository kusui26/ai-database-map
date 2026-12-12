'use client'

/**
 * よく行く場所の札の**入れ物**（2026-12-12・不動産 PR-4・`docs/261210_user_feedback_real_estate.md` §5.2・§5.3）。
 *
 * - 広い画面：地図の右下の札（FAB の行の上・開いて始める）。札の横に地図が残らない幅では畳んで始め（押せば開ける）、
 *   札そのものが入らない幅では 1 行だけ（「◆大手町から 30km・6,000 万円以下 424 駅（近い順）」・開けない＝開いても駅詳細の裏に入る）。
 *   開いたあとで駅詳細を開いて狭くなっても、開いたままにする（近い順の駅を次々に押して見比べる）
 * - 携帯：地図の下の引き出し（地図は上で動かせる）。畳んで始め（条件と近い順の 2 駅）、上へ引く・つまみを押すと広がる
 *   （3 駅・一覧・凡例・出典）。✕ をいつも見せる。畳んだ高さは地図を寄せるときに避ける高さと同じ（`map/padding.ts` の
 *   `originSheetPeekPx`）
 */

import { useRef, useState, type PointerEvent } from 'react'
import {
  ORIGIN_CARD_WIDTH_PX,
  ORIGIN_SHEET_PEEK_MAX_PX,
  POINT_SHEET_HEIGHT_RATIO,
} from '@/components/map/padding'
import { NEAR_LIST_SIZE } from './useNearList'
import { OriginCardBody, type OriginCardProps } from './OriginCard'
import {
  ORIGIN_CARD_MAX_HEIGHT,
  ORIGIN_CARD_MIN_WIDTH_PX,
  type OriginCardFit,
} from './originPlacement'

/** 携帯の引き出しを畳んでいる間の、近い順の行の数。 */
const SHEET_PEEK_ROWS = 2
/** 広げた引き出しの高さの上限（画面の高さに対する割合）。 */
const SHEET_EXPANDED_RATIO = 0.75
/** 畳んだ引き出しの高さ（地図を寄せるときに避ける高さと同じ・`originSheetPeekPx`）。 */
const SHEET_PEEK_HEIGHT = `min(${ORIGIN_SHEET_PEEK_MAX_PX}px, ${POINT_SHEET_HEIGHT_RATIO * 100}dvh)`
/** 引いたとみなす指の動き（px）。これより小さければ「押した」。 */
const SWIPE_THRESHOLD_PX = 24

/** 広い画面の札（右下）。 */
export function OriginPanel({
  props,
  fit,
}: {
  props: OriginCardProps
  fit: Exclude<OriginCardFit, 'none'>
}) {
  // 開くかどうかは、出したときの幅で決める（あとで狭くなっても閉じない）。
  const [open, setOpen] = useState(fit === 'full')
  const expandable = fit !== 'collapsed'
  const shown = open && expandable
  return (
    <section
      aria-label="よく行く場所"
      style={{
        width: expandable ? ORIGIN_CARD_WIDTH_PX : ORIGIN_CARD_MIN_WIDTH_PX,
        maxHeight: ORIGIN_CARD_MAX_HEIGHT,
      }}
      className="pointer-events-auto overflow-y-auto rounded-xl bg-white/95 p-2.5 shadow-lg ring-1 ring-slate-200 backdrop-blur"
    >
      <OriginCardBody
        props={props}
        layout={{ open: shown, content: shown, rows: NEAR_LIST_SIZE, full: true }}
        onToggle={() => {
          if (expandable) setOpen((value) => !value)
        }}
      />
    </section>
  )
}

/** 引き出しのつまみ（押す・上下に引く）。押したのか引いたのかは、指の動きの大きさで分ける。 */
function useSheetGesture(expanded: boolean, setExpanded: (next: boolean) => void) {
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

/** 携帯の引き出し（地図の下）。 */
export function OriginSheet({ props }: { props: OriginCardProps }) {
  const [expanded, setExpanded] = useState(false)
  const gesture = useSheetGesture(expanded, setExpanded)
  return (
    <section
      aria-label="よく行く場所"
      style={
        expanded ? { maxHeight: `${SHEET_EXPANDED_RATIO * 100}dvh` } : { height: SHEET_PEEK_HEIGHT }
      }
      className="pointer-events-auto fixed inset-x-0 bottom-0 z-20 flex flex-col rounded-t-2xl bg-white pb-[env(safe-area-inset-bottom)] shadow-[0_-8px_24px_rgb(15_23_42/0.12)] ring-1 ring-slate-200"
    >
      <button
        type="button"
        aria-label={expanded ? '一覧をたたむ' : '一覧を広げる'}
        aria-expanded={expanded}
        {...gesture}
        className="flex h-5 w-full shrink-0 touch-none items-center justify-center"
      >
        <span aria-hidden className="h-1.5 w-10 rounded-full bg-slate-300" />
      </button>
      <div className="min-h-0 overflow-y-auto px-3 pb-3">
        <OriginCardBody
          props={props}
          layout={{
            open: expanded,
            content: true,
            rows: expanded ? NEAR_LIST_SIZE : SHEET_PEEK_ROWS,
            full: expanded,
          }}
          onToggle={() => setExpanded(!expanded)}
        />
      </div>
    </section>
  )
}

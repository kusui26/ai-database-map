'use client'

/**
 * バスの画面の札の枠（2026-12-31・PR-3）。
 *
 * - 広い画面：駅詳細・地点のカードと同じ右の枠。高さは中身まで
 * - 携帯：地図の下の引き出し。はじめは画面の半分（地図を寄せるときに避ける高さと同じ・`map/padding.ts`）で、つまみを押すか
 *   上へ引くと広がる。まちを探すときも、使う側が広げる——キーボードが下半分を覆うため
 */

import { type ReactNode, type RefObject } from 'react'
import { PANEL_WIDTH_CSS } from '@/shared/constants'
import { TRANSIT_SHEET_RATIO } from '@/components/map/padding'
import { useIsDesktop } from '@/hooks/useIsDesktop'
import { useSheetGesture } from '@/hooks/useSheetGesture'

/** 広げた引き出しの高さ（画面の高さに対する割合）。 */
const SHEET_EXPANDED_RATIO = 0.88

export type TransitFrameProps = {
  readonly labelJa: string
  /** 札そのもの（まちを開いた・閉じたあと、フォーカスを受ける）。 */
  readonly frameRef: RefObject<HTMLElement | null>
  /** 見出し（広い画面・携帯とも、中身を送っても残る）。 */
  readonly header?: ReactNode
  /** 携帯の引き出しを広げているか（広い画面では使わない）。 */
  readonly expanded: boolean
  readonly onExpand: (expanded: boolean) => void
  readonly children: ReactNode
}

function DesktopCard({ labelJa, frameRef, header, children }: TransitFrameProps) {
  return (
    <aside
      ref={frameRef}
      tabIndex={-1}
      aria-label={labelJa}
      style={{ width: PANEL_WIDTH_CSS }}
      className="pointer-events-auto absolute top-20 right-3 z-20 flex max-h-[calc(100%-7.25rem)] flex-col overflow-hidden rounded-2xl bg-white shadow-2xl ring-1 ring-slate-200 outline-none"
    >
      {header}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3.5">{children}</div>
    </aside>
  )
}

function PhoneSheet({
  labelJa,
  frameRef,
  header,
  expanded,
  onExpand,
  children,
}: TransitFrameProps) {
  const gesture = useSheetGesture(expanded, onExpand)
  const ratio = expanded ? SHEET_EXPANDED_RATIO : TRANSIT_SHEET_RATIO
  return (
    <aside
      ref={frameRef}
      tabIndex={-1}
      aria-label={labelJa}
      style={{ height: `${ratio * 100}dvh` }}
      className="pointer-events-auto fixed inset-x-0 bottom-0 z-20 flex flex-col rounded-t-2xl bg-white pb-[env(safe-area-inset-bottom)] shadow-[0_-8px_24px_rgb(15_23_42/0.12)] ring-1 ring-slate-200 outline-none transition-[height] duration-300 motion-reduce:transition-none"
    >
      <button
        type="button"
        aria-label={expanded ? '札をたたむ' : '札を広げる'}
        aria-expanded={expanded}
        {...gesture}
        className="flex h-6 w-full shrink-0 touch-none items-center justify-center"
      >
        <span aria-hidden className="h-1.5 w-10 rounded-full bg-slate-300" />
      </button>
      {header}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">{children}</div>
    </aside>
  )
}

export function TransitFrame(props: TransitFrameProps) {
  return useIsDesktop() ? <DesktopCard {...props} /> : <PhoneSheet {...props} />
}

/**
 * `/bus` のはじめの一瞬（サーバで描く・2026-12-31・PR-3）。地図の部品が届くまでのあいだも、問いと答えの数を、札と同じ場所に出す。
 * 検索や SNS が読むのも、この文字。
 */

import { PANEL_WIDTH_CSS } from '@/shared/constants'
import { type TransitNation } from '@/shared/transit'
import { NationFigures } from './NationFigures'

export function BusSkeleton({ nation }: { nation: TransitNation | null }) {
  return (
    <main className="relative h-dvh w-screen overflow-hidden bg-[#f4f6f9]">
      <div className="absolute inset-x-0 top-0 p-3">
        <div className="h-11 w-full rounded-xl bg-white/80 shadow ring-1 ring-slate-200 sm:w-[30rem]" />
      </div>
      <aside
        // 携帯は画面いっぱい（`max-w-none`）・広い画面は札の幅。
        style={{ maxWidth: PANEL_WIDTH_CSS }}
        className="absolute inset-x-0 bottom-0 h-[50dvh] w-full rounded-t-2xl bg-white px-4 pt-6 shadow-2xl ring-1 ring-slate-200 max-sm:max-w-none! sm:inset-x-auto sm:top-20 sm:right-3 sm:bottom-auto sm:h-auto sm:rounded-2xl sm:pt-3.5 sm:pb-6"
      >
        <NationFigures nation={nation ?? undefined} errorJa={null} />
      </aside>
    </main>
  )
}

'use client'

/**
 * よく行く場所の札の**条件**：起点からの半径（直線距離・10・20・30・50km）と上限（指標の単位・± と「指定なし」）。
 * 2026-12-12・不動産 PR-4・`docs/261210_user_feedback_real_estate.md` §5.2・§5.3。
 *
 * 替えるたびに色分けの条件（URL）を書き直す——履歴に積み、戻るで 1 つ前の条件に戻る（§5.7）。上限は打ってから確かめる
 * （Enter・欄を離れる）。± は刻みに乗せて動く（刻みはエリアの値の桁で決まる・`domain/style/origin.ts`）。
 * 上限は水準の指標だけ（増減率の色分けには出さない）。
 */

import { useState } from 'react'
import { distanceLabel, ORIGIN_RADII_M } from '@/shared/constants'
import { boundStartOf, parseBoundInput, stepDown, stepUp } from '@/domain/style/origin'
import { cn } from '@/lib/utils'

/** 半径の選択肢（決まった 4 つ。いまの半径が違えば、それも並べる＝AI の「竹橋から 5km」も選ばれた形で見える）。 */
export function radiusOptions(withinM: number): readonly number[] {
  return [...new Set([...ORIGIN_RADII_M, withinM])].sort((a, b) => a - b)
}

/** 半径のチップ（直線距離）。 */
export function RadiusChips({
  withinM,
  onChange,
}: {
  withinM: number
  onChange: (withinM: number) => void
}) {
  return (
    <div className="flex items-center gap-2" role="group" aria-label="よく行く場所からの直線距離">
      <span className="w-12 shrink-0 text-[11px] font-medium text-slate-500">直線距離</span>
      <div className="flex min-w-0 flex-wrap gap-1">
        {radiusOptions(withinM).map((radiusM) => (
          <button
            key={radiusM}
            type="button"
            aria-pressed={radiusM === withinM}
            onClick={() => onChange(radiusM)}
            className={cn(
              'rounded-md px-2 py-1 text-xs font-medium tabular-nums transition-colors',
              radiusM === withinM
                ? 'bg-indigo-600 text-white'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200',
            )}
          >
            {distanceLabel(radiusM)}
          </button>
        ))}
      </div>
    </div>
  )
}

/** 上限の欄に出す文（3 桁区切り・指定なしは空）。 */
function draftOf(max: number | null): string {
  return max === null ? '' : max.toLocaleString('en-US', { maximumFractionDigits: 1 })
}

function StepButton({
  label,
  symbol,
  disabled,
  onClick,
}: {
  label: string
  symbol: string
  disabled: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="grid size-7 shrink-0 place-items-center rounded-md bg-slate-100 text-sm font-semibold text-slate-600 transition-colors hover:bg-slate-200 disabled:opacity-40"
    >
      {symbol}
    </button>
  )
}

export type MaxControlProps = {
  /** いまの上限（null＝指定なし）。 */
  readonly max: number | null
  /** 単位（「万円」）。 */
  readonly unit: string | null
  /** ± の刻み（null＝物差しが無い＝打ったあとで ± が使える）。 */
  readonly step: number | null
  /** 物差し（空から ± を押したときの始まりのもと）。 */
  readonly reference: number | null
  readonly onChange: (max: number | null) => void
}

/**
 * ± を押したときの次の上限。もとは欄に打ってある数（読めなければ、いまの上限）——Safari はボタンを押しても欄から焦点が外れず、
 * 打ったばかりの数が確かめられないまま ± が押される。空なら物差しから始める。
 */
function nextMax(props: MaxControlProps, draft: string, direction: 'up' | 'down'): number | null {
  const { step, reference } = props
  const typed = parseBoundInput(draft)
  const current = typed === undefined ? props.max : typed
  if (step === null) return current
  if (current === null) return reference === null ? null : boundStartOf(reference, step)
  return direction === 'up' ? stepUp(current, step) : stepDown(current, step)
}

/**
 * 上限の欄（数・±・指定なし）。欄の中身は打っている間だけ手元に持ち、確かめたら条件にする。条件が替わったら（± ・戻る・進む）
 * 欄の文を合わせる——欄を作り直す（`key` を替える）と、「打ってから ＋ を押す」で、押した瞬間に欄から焦点が外れて上限が確かめられ、
 * 欄が作り直されて ＋ の押下が消える（Chrome）。
 */
export function MaxControl(props: MaxControlProps) {
  const { max, unit, onChange } = props
  const [draft, setDraft] = useState(draftOf(max))
  // 前に見た上限と違えば、欄の文を新しい上限に合わせる（描画の中で合わせる・React の「props が替わったら state を合わせる」）。
  const [seenMax, setSeenMax] = useState(max)
  if (seenMax !== max) {
    setSeenMax(max)
    setDraft(draftOf(max))
  }
  const commit = (): void => {
    const parsed = parseBoundInput(draft)
    if (parsed === undefined) {
      setDraft(draftOf(max))
      return
    }
    if (parsed !== max) onChange(parsed)
    else setDraft(draftOf(max))
  }
  const press = (direction: 'up' | 'down'): void => {
    const next = nextMax(props, draft, direction)
    if (next !== null && next !== max) onChange(next)
  }
  const stepless = props.step === null || (max === null && props.reference === null)
  return (
    <div className="flex items-center gap-2" role="group" aria-label="上限">
      <span className="w-12 shrink-0 text-[11px] font-medium text-slate-500">上限</span>
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        <StepButton
          label="上限を下げる"
          symbol="−"
          disabled={stepless}
          onClick={() => press('down')}
        />
        <input
          type="text"
          inputMode="decimal"
          aria-label={unit === null ? '上限' : `上限（${unit}）`}
          placeholder="指定なし"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            // 日本語入力の変換を確かめる Enter では読まない（確かめる前の文を上限にしない）。
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) commit()
          }}
          className="h-7 w-20 rounded-md border border-slate-200 bg-white px-1.5 text-right text-xs tabular-nums text-slate-800 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none"
        />
        {unit !== null && <span className="text-xs text-slate-500">{unit}</span>}
        <StepButton
          label="上限を上げる"
          symbol="＋"
          disabled={stepless}
          onClick={() => press('up')}
        />
        {max !== null && (
          <button
            type="button"
            onClick={() => onChange(null)}
            className="rounded-md px-1.5 py-1 text-[11px] font-medium text-indigo-700 transition-colors hover:bg-indigo-50"
          >
            指定なし
          </button>
        )}
      </div>
    </div>
  )
}

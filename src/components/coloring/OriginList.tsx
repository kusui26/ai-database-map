'use client'

/**
 * よく行く場所の札の**近い順の先頭**（「6,000 万円以下 424 駅（近い順）」と 3 駅・「一覧 ›」）。
 * 2026-12-12・不動産 PR-4・`docs/261210_user_feedback_real_estate.md` §5.2・D-12。
 *
 * 行の値・距離・添え書き（件数と平均築年数）・⚠ は共通 API（`/api/ranking`）が書いたものをそのまま出す。行を押すと駅を選ぶ
 * （駅の詳細が開き、札は残る）。「一覧 ›」は同じ条件の順位表を開く（広い画面はキャンバス・狭い画面はモーダル）。
 */

import { type RankingResponse } from '@/shared/api'
import { type RankingRow } from '@/shared/protocol'
import { messageJaOf } from '@/lib/fetch-json'
import { cn } from '@/lib/utils'

/** 近い順の見出し（「6,000 万円以下 424 駅（近い順）」・上限が無ければ「値のある 748 駅（近い順）」）。 */
export function nearListHeadingJa(list: RankingResponse): string {
  const count = `${list.total.toLocaleString('en-US')} 駅（近い順）`
  return list.bounds === undefined ? `値のある ${count}` : `${list.bounds.labelJa} ${count}`
}

/** 行の 2 行目（「5.9km・17件・平均築21.2年」）。 */
function subLineOf(row: RankingRow): string {
  return [row.distanceJa, row.noteJa].filter((part) => part !== undefined).join('・')
}

function NearRow({
  row,
  unit,
  onSelect,
}: {
  row: RankingRow
  unit: string | null
  onSelect: (grp: string) => void
}) {
  return (
    <li>
      <button
        type="button"
        onClick={() => onSelect(row.grp)}
        className="flex w-full items-start justify-between gap-2 rounded-lg px-1.5 py-1 text-left transition-colors hover:bg-indigo-50"
      >
        <span className="min-w-0">
          <span className="block truncate text-[13px] leading-5 font-semibold text-slate-900">
            {row.name}
          </span>
          <span className="block truncate text-[11px] leading-4 text-slate-500 tabular-nums">
            {subLineOf(row)}
          </span>
        </span>
        <span
          className={cn(
            'shrink-0 text-[13px] leading-5 font-semibold tabular-nums',
            row.flagged ? 'text-amber-700' : 'text-slate-800',
          )}
        >
          {row.formatted}
          {unit === null ? '' : ` ${unit}`}
          {row.flagged ? ' ⚠' : ''}
        </span>
      </button>
    </li>
  )
}

export type OriginListProps = {
  readonly list: RankingResponse | undefined
  readonly stale: boolean
  readonly error: Error | undefined
  /** 出す行の数（携帯の引き出しを畳んでいる間は少なく）。 */
  readonly rows: number
  /** 「一覧 ›」を出すか（携帯の引き出しを畳んでいる間は出さない）。 */
  readonly showMore: boolean
  readonly onSelect: (grp: string) => void
  readonly onOpenList: () => void
}

export function OriginList({
  list,
  stale,
  error,
  rows,
  showMore,
  onSelect,
  onOpenList,
}: OriginListProps) {
  if (list === undefined) {
    return (
      <p className="rounded-md bg-slate-50 px-2 py-1.5 text-[11px] text-slate-500">
        {error === undefined
          ? '近い順の駅を探しています…'
          : messageJaOf(error, '近い順の駅を取得できませんでした')}
      </p>
    )
  }
  const shown = list.rows.slice(0, rows)
  return (
    <section
      aria-label="近い順"
      aria-busy={stale}
      className={cn('transition-opacity', stale && 'opacity-50')}
    >
      <h3 className="text-[12px] leading-5 font-semibold text-slate-800 tabular-nums">
        {nearListHeadingJa(list)}
      </h3>
      {shown.length === 0 ? (
        <p className="px-1.5 py-1 text-[11px] text-slate-500">該当する駅がありません</p>
      ) : (
        <ol className="-mx-1.5 mt-0.5">
          {shown.map((row) => (
            <NearRow key={row.grp} row={row} unit={list.metric.unit} onSelect={onSelect} />
          ))}
        </ol>
      )}
      {showMore && list.total > 0 && (
        <div className="mt-0.5 flex justify-end">
          <button
            type="button"
            onClick={onOpenList}
            className="rounded-md px-1.5 py-0.5 text-[12px] font-semibold text-indigo-700 transition-colors hover:bg-indigo-50"
          >
            一覧 ›
          </button>
        </div>
      )}
    </section>
  )
}

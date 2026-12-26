'use client'

/**
 * rankingTable Panel のレンダラ（順位表・値 format 済・⚠ 列・注意の ※）。onSelect で行クリック→駅選択。
 * compact（会話の中）は上位だけを出し、残りの数を添える（`rankingRows.ts`）。
 * 起点から N km で絞った順位表は、都道府県の横に起点からの距離を出す（2026-10-08 B2・言い方はサーバの `distanceJa`）。
 * 値に添え書きのある行（70㎡換算の件数と平均築年数・2026-12-12・D-12）は、駅名の下にその 1 行を出す。
 */

import { type RankingRow, type RankingTablePanel } from '@/shared/protocol'
import { distanceLabel } from '@/shared/constants'
import { cn } from '@/lib/utils'
import { visibleRankingRows } from './rankingRows'

/** 起点からの距離（「・5.9km」・サーバの言い方。古い応答は m から書く）。近傍で絞った表の行だけ。 */
function distanceOf(row: RankingRow): string {
  if (row.distanceJa !== undefined) return `・${row.distanceJa}`
  return row.distM === undefined ? '' : `・${distanceLabel(row.distM)}`
}

function RankingRowButton({
  row,
  onSelect,
}: {
  row: RankingRow
  onSelect?: (grp: string) => void
}) {
  return (
    <button
      type="button"
      disabled={onSelect === undefined}
      onClick={() => onSelect?.(row.grp)}
      className={cn(
        'flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left text-sm',
        onSelect !== undefined && 'cursor-pointer hover:bg-indigo-50',
      )}
    >
      <span className="w-6 shrink-0 text-right text-slate-400 tabular-nums">{row.rank}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate">
          <span className="font-medium text-slate-800">{row.name}</span>
          <span className="ml-1.5 text-xs text-slate-400">
            {row.prefecture}
            {distanceOf(row)}
          </span>
        </span>
        {row.noteJa !== undefined && (
          <span className="block truncate text-xs text-slate-500 tabular-nums">{row.noteJa}</span>
        )}
      </span>
      <span
        className={cn(
          'shrink-0 font-medium tabular-nums',
          row.flagged ? 'text-amber-600' : 'text-slate-800',
        )}
      >
        {row.formatted}
        {row.flagged ? ' ⚠' : ''}
        {row.noticed === true && <span className="text-slate-400"> ※</span>}
      </span>
    </button>
  )
}

/**
 * 行の注意の印（※）の意味。見えている行に印があるときだけ、**題のすぐ下**に 1 行（2026-11-25）——図は 50 駅を並べるので、
 * 表の下に置くと、上の行の ※ を見た人が送らないと意味を読めない。
 */
function NoticeNote({ panel, rows }: { panel: RankingTablePanel; rows: readonly RankingRow[] }) {
  if (panel.noticeJa === undefined || !rows.some((row) => row.noticed === true)) return null
  return <p className="mt-1 text-xs text-slate-400">{panel.noticeJa}</p>
}

export function RankingTable({
  panel,
  onSelect,
}: {
  panel: RankingTablePanel
  onSelect?: (grp: string) => void
}) {
  const compact = panel.size === 'compact'
  const { rows, hiddenCount } = visibleRankingRows(panel)

  return (
    <section>
      <div className="flex items-baseline justify-between gap-2">
        <h3 className={cn('font-semibold text-slate-800', compact && 'text-sm')}>{panel.title}</h3>
        {panel.unit !== null && (
          <span className="shrink-0 text-xs text-slate-400">単位: {panel.unit}</span>
        )}
      </div>
      <NoticeNote panel={panel} rows={rows} />

      {rows.length === 0 ? (
        <p className="py-8 text-center text-sm text-slate-400">
          この条件で、値のある駅がありません
        </p>
      ) : (
        <ol className="mt-2 divide-y divide-slate-100">
          {rows.map((row) => (
            <li key={row.grp}>
              <RankingRowButton row={row} onSelect={onSelect} />
            </li>
          ))}
        </ol>
      )}
      {hiddenCount > 0 && <p className="mt-1 px-2 text-xs text-slate-400">ほか {hiddenCount} 駅</p>}
    </section>
  )
}

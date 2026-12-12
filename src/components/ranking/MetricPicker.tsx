'use client'

/**
 * ランキングのピッカ（P6d → 260801）：3段構成。
 * 段A（絞り込み）＝都道府県・運営会社・路線（＋詳しい条件）。散布と同じ並び・同じ連動（StationFilterControls）。
 * 段B（常に同一）＝カテゴリ・変種（年）・上位/下位・⚠除外。半径の有無で位置が動かない。
 * 段C（半径あり指標のときだけ）＝半径セグメントを単独で。
 *
 * 起点の駅から N km で絞っているときは、上位・下位に「近い順」を並べる。値の範囲（地図の札の「一覧 ›」・2026-12-12）は
 * 段A に外せるチップ（「6,000 万円以下 ✕」）で出す——条件が見えないまま効き続けない（場所のチップと同じ考え）。
 *
 * 絞り込みを独立させたのは、672px の 1 段に 7 コントロールが入らないため（実測：段Aの内寸
 * 640px を使い切っており余白 0px）。分けたことで変種セレクトは 245→321px に広がる
 * （docs/260801_ranking_filter.md §4）。
 */

import { type Order, type RankSort } from '@/shared/api'
import { type Category, type RadiusM } from '@/shared/constants'
import { cn } from '@/lib/utils'
import {
  CategorySelect,
  RadiusSegment,
  VariantSelect,
  useMetricParts,
} from '@/components/metrics/MetricSelect'
import { AreaChip } from '@/components/metrics/AreaChips'
import { StationFilterControls } from '@/components/metrics/StationFilterControls'
import { type StationFiltersState } from '@/components/metrics/useStationFilters'

/** 並べ方の切り替え（上位・下位・近い順）。近い順は起点の駅から N km で絞っているときだけ。 */
function OrderSegment({
  order,
  sort,
  nearest,
  onOrder,
  onNearest,
}: {
  order: Order
  sort: RankSort
  nearest: boolean
  onOrder: (order: Order) => void
  onNearest: () => void
}) {
  const options: readonly { key: string; label: string; active: boolean; onClick: () => void }[] = [
    {
      key: 'desc',
      label: '上位',
      active: sort === 'value' && order === 'desc',
      onClick: () => onOrder('desc'),
    },
    {
      key: 'asc',
      label: '下位',
      active: sort === 'value' && order === 'asc',
      onClick: () => onOrder('asc'),
    },
    ...(nearest
      ? [{ key: 'distance', label: '近い順', active: sort === 'distance', onClick: onNearest }]
      : []),
  ]
  return (
    <div className="flex shrink-0 overflow-hidden rounded-lg border border-slate-200">
      {options.map((option) => (
        <button
          key={option.key}
          type="button"
          onClick={option.onClick}
          aria-pressed={option.active}
          className={cn(
            'px-3 py-1.5 text-sm font-medium whitespace-nowrap transition-colors',
            option.active
              ? 'bg-indigo-600 text-white'
              : 'bg-white text-slate-600 hover:bg-slate-50',
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

export function MetricPicker({
  category,
  metricKey,
  mapRadiusM,
  filters,
  originLabel,
  order,
  sort,
  rangeLabel,
  hasRange,
  excludeLowN,
  onCategory,
  onMetric,
  onOrder,
  onNearest,
  onClearRange,
  onExcludeLowN,
}: {
  category: Category
  metricKey: string
  /** 地図の半径（半径の無い指標から替えるときの半径・`useMetricParts`）。 */
  mapRadiusM: RadiusM
  filters: StationFiltersState
  /** 起点の駅の表示名（図の応答の `near.label`・場所のチップに出す・2026-10-08 B2）。 */
  originLabel: string | null
  order: Order
  /** 並べ方（近い順は起点の駅から N km で絞っているときだけ）。 */
  sort: RankSort
  /** 値の範囲の言い方（応答の `bounds.labelJa`・届く前は null）。 */
  rangeLabel: string | null
  /** 値の範囲で絞っているか。 */
  hasRange: boolean
  excludeLowN: boolean
  onCategory: (category: Category) => void
  onMetric: (key: string) => void
  onOrder: (order: Order) => void
  onNearest: () => void
  onClearRange: () => void
  onExcludeLowN: (exclude: boolean) => void
}) {
  const parts = useMetricParts(category, metricKey, onCategory, onMetric, mapRadiusM)

  return (
    <div className="space-y-2">
      {/* 段A：絞り込み（散布と同じ並び・同じ連動）と、値の範囲のチップ */}
      <div className="flex flex-wrap items-center gap-2">
        <StationFilterControls state={filters} originLabel={originLabel} />
        {hasRange && <AreaChip label={rangeLabel ?? '値の範囲'} onRemove={onClearRange} />}
      </div>

      {/* 段B：常に同じ並び・同じ位置 */}
      <div className="flex flex-wrap items-center gap-2">
        <CategorySelect parts={parts} />
        <VariantSelect parts={parts} className="flex-1" />
        <OrderSegment
          order={order}
          sort={sort}
          nearest={filters.values.near !== null}
          onOrder={onOrder}
          onNearest={onNearest}
        />
        <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-sm text-slate-600">
          <input
            type="checkbox"
            checked={excludeLowN}
            onChange={(e) => onExcludeLowN(e.target.checked)}
            className="size-4 accent-indigo-600"
          />
          ⚠除外
        </label>
      </div>

      {/* 段C：半径あり指標のときだけ（半径なしはこの段が出ない） */}
      {parts.radii.length > 0 && (
        <div className="flex items-center gap-2">
          <span className="shrink-0 text-xs font-medium text-slate-400">半径</span>
          <RadiusSegment parts={parts} />
        </div>
      )}
    </div>
  )
}

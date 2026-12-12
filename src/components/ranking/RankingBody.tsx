'use client'

/**
 * ランキングの中身（絞り込み・指標ピッカ・表・ページング）。**枠を持たない**ので、
 * モーダル（`RankingDialog`）とチャットのキャンバス（`ChatCanvas`）の両方に置ける
 * （`StationDetailPanel` が `DetailBody` を共用しているのと同じ形・260802）。
 *
 * /api/ranking をページング（もっと見る）で全件まで。行クリックは `onSelect` に委ねる。
 *
 * 条件は**開いた図**（URL の `?fig`・`figure/url.ts`）から始め、変えたら `onConditions` で知らせる
 * （入れ物が URL へ書き戻す＝戻る・進む・リロードで同じ条件の表が出る・2026-10-02）。
 * 指標の半径は地図の半径に合わせる（FAB で開いたら地図の半径で始め、地図の半径が替われば合わせる・`useMetricChoice`）。
 *
 * 値の範囲（上限・下限）と近い順（2026-12-12・不動産 PR-4）：地図の札の「一覧 ›」が「大手町から 30km・6,000 万円以下・近い順」で
 * 開く。範囲は開いたときの指標の単位なので、**指標を替えたら外す**（6,000 は万円でしか意味を持たない）。近い順は起点の駅と半径の
 * 絞り込みと組でだけ効く（起点のチップを外したら値の順に戻る）。範囲はチップの ✕ で外せる。
 */

import { useEffect, useState } from 'react'
import { type Order, type RankSort } from '@/shared/api'
import { type Category } from '@/shared/constants'
import { getEntry } from '@/shared/catalog'
import { DEFAULT_RANKING_KEY } from '@/domain/metrics'
import { openingMetricKey } from '@/domain/metrics/at-radius'
import { rankingPanel } from '@/domain/ranking/panel'
import { RankingTable } from '@/components/panels/RankingTable'
import { useMapUrlState } from '@/components/map/useMapUrlState'
import { useMetricChoice } from '@/components/metrics/useMetricChoice'
import { useStationFilters } from '@/components/metrics/useStationFilters'
import { type RankingFigure } from '@/components/figure/url'
import { MetricPicker } from './MetricPicker'
import { useRanking } from './useRanking'
import { messageJaOf } from '@/lib/fetch-json'

const DEFAULT_CATEGORY: Category = getEntry(DEFAULT_RANKING_KEY)?.category ?? 'population'

/** 値の範囲（開いたときの指標の単位・どちらも null＝範囲なし）。 */
type Range = { readonly min: number | null; readonly max: number | null }
const NO_RANGE: Range = { min: null, max: null }

/** 開いた図の範囲（開いたときの指標と組で持つ・指標を替えたら外す）。 */
function initialRange(initial: RankingFigure): Range & { readonly metricKey: string | null } {
  return { min: initial.min ?? null, max: initial.max ?? null, metricKey: initial.metricKey }
}

export function RankingBody({
  initial,
  active,
  onSelect,
  onConditions,
}: {
  /** 開いた図（条件の初期値）。FAB で開いた直後は指標が null＝既定の指標。 */
  initial: RankingFigure
  /** 表示中か（false の間は取得しない。モーダルの open／キャンバスの表示状態）。 */
  active: boolean
  onSelect: (grp: string) => void
  /** 条件が変わったら呼ぶ（開いた直後の既定の補完を含む）。入れ物が URL へ書き戻す。 */
  onConditions?: (figure: RankingFigure) => void
}) {
  const { radiusM: mapRadiusM } = useMapUrlState()
  const { category, metricKey, onCategory, onMetric } = useMetricChoice(
    openingMetricKey(initial.metricKey, DEFAULT_RANKING_KEY, mapRadiusM),
    DEFAULT_CATEGORY,
    mapRadiusM,
  )
  // 絞り込みと連動は散布と共有する（260801）。
  const filters = useStationFilters(active, initial)
  const [order, setOrder] = useState<Order>(initial.order)
  // 既定で信頼性の低い値（⚠）を除外する。散布（PR #40）と揃え、同じデータを見ているのに
  // 2 画面で母集団が違う、という食い違いを無くす（チャットからの昇格は AI が使った条件を優先）。
  const [excludeLowN, setExcludeLowN] = useState<boolean>(initial.excludeLowN)
  // 値の範囲は開いたときの指標と組で持つ（指標を替えたら効かせない）。近い順は起点の絞り込みがある間だけ。
  const [range, setRange] = useState(() => initialRange(initial))
  const [sortPick, setSortPick] = useState<RankSort>(initial.sort ?? 'value')

  const { values } = filters
  const { min, max } = range.metricKey === metricKey ? range : NO_RANGE
  const sort: RankSort = sortPick === 'distance' && values.near !== null ? 'distance' : 'value'
  useEffect(() => {
    const rangePart = {
      ...(min === null ? {} : { min }),
      ...(max === null ? {} : { max }),
      ...(sort === 'distance' ? { sort } : {}),
    }
    onConditions?.({ kind: 'ranking', metricKey, order, ...values, excludeLowN, ...rangePart })
  }, [onConditions, metricKey, order, values, excludeLowN, min, max, sort])

  const { ranking, total, isLoading, isLoadingMore, canLoadMore, loadMore, error } = useRanking(
    { metric: metricKey, ...filters.values, order, excludeLowN, min, max, sort },
    active,
  )
  const onOrder = (next: Order): void => {
    setOrder(next)
    setSortPick('value')
  }

  return (
    <>
      <div className="border-b border-slate-100 px-4 py-3">
        <MetricPicker
          category={category}
          metricKey={metricKey}
          mapRadiusM={mapRadiusM}
          filters={filters}
          originLabel={ranking?.near?.label ?? null}
          order={order}
          sort={sort}
          rangeLabel={min === null && max === null ? null : (ranking?.bounds?.labelJa ?? null)}
          hasRange={min !== null || max !== null}
          excludeLowN={excludeLowN}
          onCategory={onCategory}
          onMetric={onMetric}
          onOrder={onOrder}
          onNearest={() => setSortPick('distance')}
          onClearRange={() => setRange({ ...NO_RANGE, metricKey })}
          onExcludeLowN={setExcludeLowN}
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {error !== undefined ? (
          <div className="rounded-xl bg-amber-50 p-4 text-sm text-amber-700 ring-1 ring-amber-200">
            {messageJaOf(
              error,
              'ランキングを取得できませんでした。時間をおいて再度お試しください。',
            )}
          </div>
        ) : ranking === undefined ? (
          <div className="grid h-full place-items-center text-sm text-slate-400">
            {isLoading ? '集計中…' : '指標を選んでください'}
          </div>
        ) : (
          <RankingTable panel={rankingPanel(ranking)} onSelect={onSelect} />
        )}
      </div>

      {ranking !== undefined && (
        <div className="grid grid-cols-3 items-center gap-3 border-t border-slate-100 px-4 py-2.5 text-sm">
          <span className="text-slate-400 tabular-nums">
            {ranking.rows.length} / {total} 件
          </span>
          <div className="flex justify-center">
            {canLoadMore && (
              <button
                type="button"
                onClick={loadMore}
                disabled={isLoadingMore}
                className="rounded-lg bg-indigo-50 px-3 py-1.5 text-sm font-medium text-indigo-700 transition-colors hover:bg-indigo-100 disabled:opacity-50"
              >
                {isLoadingMore ? '読み込み中…' : 'もっと見る'}
              </button>
            )}
          </div>
          <span aria-hidden />
        </div>
      )}
    </>
  )
}

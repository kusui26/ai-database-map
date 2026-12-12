'use client'

/** ランキング（/api/ranking）の取得フック（SWR Infinite・ページング＝もっと見る・P6c）。 */

import useSWRInfinite from 'swr/infinite'
import {
  type Order,
  type RankingResponse,
  rankingResponseSchema,
  type RankSort,
} from '@/shared/api'
import { fetchJson } from '@/lib/fetch-json'
import { appendFilterParams, type FilterQueryValues } from '@/components/metrics/filterQuery'
import { mergeRankingPages } from './pages'

const PAGE_SIZE = 50
const FETCH_TIMEOUT_MS = 12_000

function fetchRankingPage(url: string): Promise<RankingResponse> {
  return fetchJson(url, rankingResponseSchema, {
    timeoutMs: FETCH_TIMEOUT_MS,
    fallbackJa: 'ランキングを取得できませんでした',
  })
}

export type RankingState = {
  readonly ranking: RankingResponse | undefined // rows は全ページ累積
  readonly total: number
  readonly isLoading: boolean
  readonly isLoadingMore: boolean
  readonly canLoadMore: boolean
  readonly loadMore: () => void
  readonly error: Error | undefined
}

/**
 * ランキングの条件（そのままクエリ文字列になる・空＝絞らない）。絞り込みは散布と同じ形。値の範囲（指標の単位）と近い順は
 * 2026-12-12（不動産 PR-4・地図の札の「一覧 ›」）。
 */
export type RankingQuery = FilterQueryValues & {
  readonly metric: string
  readonly order: Order
  readonly excludeLowN: boolean
  readonly min?: number | null
  readonly max?: number | null
  readonly sort?: RankSort
}

/** 値の範囲と近い順をクエリに足す（指定したものだけ）。 */
function appendRangeParams(params: URLSearchParams, query: RankingQuery): void {
  if (query.min !== undefined && query.min !== null) params.set('min', String(query.min))
  if (query.max !== undefined && query.max !== null) params.set('max', String(query.max))
  if (query.sort === 'distance') params.set('sort', 'distance')
}

/** 条件＋ページ番号＋1 ページの件数 → リクエスト URL（絞っていない軸は載せない＝キャッシュが効く）。 */
export function rankingUrl(query: RankingQuery, pageIndex: number, pageSize = PAGE_SIZE): string {
  const params = new URLSearchParams({
    metric: query.metric,
    order: query.order,
    limit: String(pageSize),
    offset: String(pageIndex * pageSize),
  })
  appendFilterParams(params, query)
  appendRangeParams(params, query)
  if (query.excludeLowN) params.set('excludeLowN', 'true')
  return `/api/ranking?${params.toString()}`
}

export function useRanking(query: RankingQuery, enabled: boolean): RankingState {
  const getKey = (pageIndex: number, previous: RankingResponse | null): string | null => {
    if (!enabled) return null
    if (previous !== null && previous.rows.length < PAGE_SIZE) return null // 末尾に到達
    return rankingUrl(query, pageIndex)
  }

  const { data, error, size, setSize, isLoading, isValidating } = useSWRInfinite(
    getKey,
    fetchRankingPage,
    { revalidateFirstPage: false, revalidateOnFocus: false },
  )

  const pages = data ?? []
  const ranking = mergeRankingPages(pages)
  const total = ranking?.total ?? 0
  const loadedCount = ranking?.rows.length ?? 0
  const isLoadingMore = isValidating && pages.length > 0 && pages.length < size

  return {
    ranking,
    total,
    isLoading,
    isLoadingMore,
    canLoadMore: loadedCount < total,
    loadMore: () => void setSize(size + 1),
    error: error instanceof Error ? error : undefined,
  }
}

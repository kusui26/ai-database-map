'use client'

/**
 * よく行く場所の札の**近い順の先頭**（共通 API `GET /api/ranking?…&sort=distance&limit=3`・2026-12-12・不動産 PR-4・
 * `docs/261210_user_feedback_real_estate.md` §5.2）。
 *
 * 札の「一覧 ›」が開く順位表と**同じ条件**（指標・起点の駅と半径・上限・近い順・⚠ も含める）で、先頭の 3 駅だけを引く——札の
 * 「6,000 万円以下 424 駅」と一覧の総数、札の 3 駅と一覧の 1〜3 位が必ず同じになる。⚠ を含めるのは、地図の色分け（参考値も
 * 灰色で描き、上限でも数える）と同じ駅の集合にするため。
 */

import useSWR from 'swr'
import { type RankingResponse, rankingResponseSchema } from '@/shared/api'
import { fetchJson } from '@/lib/fetch-json'
import { DEFAULT_RANKING_FIGURE, type RankingFigure } from '@/components/figure/url'
import { rankingUrl } from '@/components/ranking/useRanking'

/** 札に出す近い順の駅の数（広い画面。携帯の引き出しは畳んだとき 2 駅）。 */
export const NEAR_LIST_SIZE = 3
const FETCH_TIMEOUT_MS = 12_000

/** 札の条件（指標・起点の駅と半径・上限）。 */
export type NearListQuery = {
  readonly metricKey: string
  readonly grp: string
  readonly withinM: number
  readonly max: number | null
}

/** 札の条件 → 「一覧 ›」で開く順位表（近い順・⚠ も含める・上限は指定したときだけ）。 */
export function nearListFigure(query: NearListQuery): RankingFigure {
  return {
    ...DEFAULT_RANKING_FIGURE,
    metricKey: query.metricKey,
    near: { grp: query.grp, radiusM: query.withinM },
    excludeLowN: false,
    sort: 'distance',
    ...(query.max === null ? {} : { max: query.max }),
  }
}

/** 札の条件 → 先頭の駅を引く URL（一覧と同じ条件・件数だけ違う）。 */
export function nearListUrl(query: NearListQuery): string {
  const figure = nearListFigure(query)
  const filters = {
    prefectures: figure.prefectures,
    municipality: figure.municipality,
    operators: figure.operators,
    routes: figure.routes,
    routeTypes: figure.routeTypes,
    lines: figure.lines,
    near: figure.near,
  }
  const range = { max: query.max, sort: figure.sort }
  const order = { metric: query.metricKey, order: figure.order, excludeLowN: figure.excludeLowN }
  return rankingUrl({ ...filters, ...order, ...range }, 0, NEAR_LIST_SIZE)
}

function fetchNearList(url: string): Promise<RankingResponse> {
  return fetchJson(url, rankingResponseSchema, {
    timeoutMs: FETCH_TIMEOUT_MS,
    fallbackJa: '近い順の駅を取得できませんでした',
  })
}

export type NearListState = {
  /** 近い順の先頭（条件を替えた直後は、前の条件の答えを出したまま新しい答えを待つ）。 */
  readonly list: RankingResponse | undefined
  /** いま出している答えが、前の条件のものか（薄く出す）。 */
  readonly stale: boolean
  readonly error: Error | undefined
}

/** 札の条件（null＝札を出していない）から近い順の先頭を引く。 */
export function useNearList(query: NearListQuery | null): NearListState {
  const key = query === null ? null : nearListUrl(query)
  const { data, error, isValidating } = useSWR(key, fetchNearList, {
    keepPreviousData: true,
    revalidateOnFocus: false,
    dedupingInterval: 60_000,
  })
  return {
    list: data,
    stale: isValidating && data !== undefined,
    error: error instanceof Error ? error : undefined,
  }
}

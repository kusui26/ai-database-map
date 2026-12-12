'use client'

/**
 * 駅の色分け（`GET /api/stations/classes?metric=&area=…`）の取得フック（SWR・2026-10-11 B5c）。
 *
 * 分け方・色・凡例の言葉はすべてサーバが決める（`src/domain/style/`）。ここは条件で取って検証するだけ。
 * 4xx（知らない指標・エリア）は叩き直さない（`SwrProvider`）——凡例が API の理由を出す。
 *
 * 条件を替えた直後は、新しい結果が届くまで結果が無い（地図に印を描かない＝凡例と食い違う色を残さない）。ただし**上限だけ**を
 * 替えたとき（指標とエリアが同じ・2026-12-12・不動産 PR-4）は、前の結果を出したまま待つ——段と色は上限で替わらないので、
 * 食い違うのは「上限より高い」の印だけで、± を押すたびに地図の点と凡例が消えてちらつくよりよい（`stale` で薄く出す）。
 */

import { useEffect, useState } from 'react'
import useSWR from 'swr'
import {
  stationClassesResponseSchema,
  type StationClassesResponse,
  type StationColoring,
} from '@/shared/area-summary'
import { fetchJson } from '@/lib/fetch-json'

/** 全国（9,273 駅）は応答が約 560KB（gzip で約 90KB・横浜市は 9KB）。通信の遅い携帯を見込んで長めに。 */
const FETCH_TIMEOUT_MS = 20_000

function fetchStationClasses(url: string): Promise<StationClassesResponse> {
  return fetchJson(url, stationClassesResponseSchema, {
    timeoutMs: FETCH_TIMEOUT_MS,
    fallbackJa: '色分けを取得できませんでした',
  })
}

/** API の URL（エリアは `area` を繰り返す。grp の `#` などは URLSearchParams がエンコードする。上限は指定したときだけ）。 */
export function stationClassesUrl(coloring: StationColoring): string {
  const max: [string, string][] = coloring.max === undefined ? [] : [['max', String(coloring.max)]]
  const params = new URLSearchParams([
    ['metric', coloring.metricKey],
    ...coloring.areas.map((area): [string, string] => ['area', area]),
    ...max,
  ])
  return `/api/stations/classes?${params.toString()}`
}

export type StationClassesState = {
  /**
   * いまの条件の結果。条件を替えた直後は、新しい結果が届くまで undefined——上限だけを替えたときは前の結果（`stale`）。
   */
  readonly classes: StationClassesResponse | undefined
  /** `classes` が前の上限の結果か（新しい結果を待っている）。 */
  readonly stale: boolean
  readonly isLoading: boolean
  readonly error: Error | undefined
}

/** 上限を除いた条件（指標とエリア）。これが同じなら段と色は同じ。 */
export function coloringScopeKey(coloring: StationColoring): string {
  return JSON.stringify([coloring.metricKey, coloring.areas])
}

/** 最後に届いた結果と、その条件（上限を除く）。 */
type LastClasses = { readonly scope: string; readonly classes: StationClassesResponse }

/** 条件（null＝色分けしない）から色分けを取得する。 */
export function useStationClasses(coloring: StationColoring | null): StationClassesState {
  const key = coloring === null ? null : stationClassesUrl(coloring)
  const scope = coloring === null ? null : coloringScopeKey(coloring)
  const { data, error, isLoading } = useSWR(key, fetchStationClasses, {
    revalidateOnFocus: false,
    dedupingInterval: 60_000,
  })
  const [last, setLast] = useState<LastClasses | null>(null)
  useEffect(() => {
    if (data !== undefined && scope !== null) setLast({ scope, classes: data })
  }, [data, scope])
  const failed = error instanceof Error ? error : undefined
  const kept =
    data === undefined && failed === undefined && last !== null && last.scope === scope
      ? last.classes
      : undefined
  return {
    classes: data ?? kept,
    stale: kept !== undefined,
    isLoading,
    error: failed,
  }
}

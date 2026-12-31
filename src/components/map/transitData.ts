'use client'

/**
 * バスの地図（`/bus`）が読む、作り置きのファイル（全国の四角・まちの名前と置き場所・2026-12-31・PR-3）。
 *
 * どれも 1 回だけ読む（失敗は覚えず、次に呼ばれたときに読み直す・`stationsSource.ts` と同じ）。通信の途切れで全国の図が出ないままに
 * ならないよう、失敗したら少し待って、あと 2 回まで取り直す。
 */

import { fetchJson, isClientError } from '@/lib/fetch-json'
import {
  SQUARE_LEVELS,
  TRANSIT_PLACES_PATH,
  transitPlacesSchema,
  transitSquaresSchema,
  type SquareLevel,
  type TransitPlaces,
  type TransitSquares,
} from '@/shared/transit-map'

const FETCH_TIMEOUT_MS = 30_000
/** 取り直すまでに待つ時間（1 回目・2 回目の失敗のあと）。 */
const RETRY_WAITS_MS: readonly number[] = [1_000, 4_000]

type Schema<T> = { readonly parse: (value: unknown) => T }

function waited(durationMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, durationMs))
}

/** 失敗したら、待ってから取り直す（ファイルが無いなど、取り直しても同じ失敗は、そのまま投げる）。 */
async function withRetries<T>(
  load: () => Promise<T>,
  [waitMs, ...restMs]: readonly number[] = RETRY_WAITS_MS,
): Promise<T> {
  try {
    return await load()
  } catch (error) {
    if (waitMs === undefined || isClientError(error)) throw error
    await waited(waitMs)
    return withRetries(load, restMs)
  }
}

/** 1 回だけ読む入口を作る。 */
function once<T>(path: string, schema: Schema<T>, fallbackJa: string): () => Promise<T> {
  let pending: Promise<T> | null = null
  return () => {
    if (pending === null) {
      pending = withRetries(() =>
        fetchJson(path, schema, { timeoutMs: FETCH_TIMEOUT_MS, fallbackJa }),
      )
      pending.catch(() => {
        pending = null
      })
    }
    return pending
  }
}

const squareLoaders: ReadonlyMap<string, () => Promise<TransitSquares>> = new Map(
  SQUARE_LEVELS.map(({ path }) => [
    path,
    once(path, transitSquaresSchema, '全国の地図を取得できませんでした'),
  ]),
)

export function loadSquares({ path }: SquareLevel): Promise<TransitSquares> {
  const load = squareLoaders.get(path)
  if (load === undefined) throw new Error(`知らない四角のファイル: ${path}`)
  return load()
}

export const loadPlaces: () => Promise<TransitPlaces> = once(
  TRANSIT_PLACES_PATH,
  transitPlacesSchema,
  'まちの名前を取得できませんでした',
)

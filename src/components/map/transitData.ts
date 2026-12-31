'use client'

/**
 * バスの地図（`/bus`）が読む、作り置きのファイル（全国の四角・まちの名前と置き場所・2026-12-31・PR-3）。
 *
 * どれも 1 回だけ読む（失敗は覚えず、次に呼ばれたときに読み直す・`stationsSource.ts` と同じ）。
 */

import { fetchJson } from '@/lib/fetch-json'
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

type Schema<T> = { readonly parse: (value: unknown) => T }

/** 1 回だけ読む入口を作る。 */
function once<T>(path: string, schema: Schema<T>, fallbackJa: string): () => Promise<T> {
  let pending: Promise<T> | null = null
  return () => {
    if (pending === null) {
      pending = fetchJson(path, schema, { timeoutMs: FETCH_TIMEOUT_MS, fallbackJa })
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

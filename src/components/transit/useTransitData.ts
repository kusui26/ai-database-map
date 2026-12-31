'use client'

/**
 * バスの画面が読む共通 API（全国・まち・まちの名前の検索・2026-12-31・PR-3）。AI も同じ口を読む。
 */

import { useEffect, useState } from 'react'
import useSWR from 'swr'
import { fetchJson } from '@/lib/fetch-json'
import {
  transitMunicipalitySchema,
  transitMunicipalitySearchSchema,
  transitNationSchema,
  type TransitMunicipality,
  type TransitMunicipalityHit,
  type TransitNation,
} from '@/shared/transit'

const FETCH_TIMEOUT_MS = 15_000
const SEARCH_TIMEOUT_MS = 10_000
/** 打ち終わりを待つ時間（駅名・住所の検索欄と同じ）。 */
const DEBOUNCE_MS = 250
/** 半日動かない値なので、見直すたびに取り直さない。 */
const STEADY = { revalidateOnFocus: false, revalidateOnReconnect: false } as const

export type Loaded<T> = { readonly data: T | undefined; readonly error: Error | undefined }

function errorOf(error: unknown): Error | undefined {
  return error instanceof Error ? error : undefined
}

/** 全国。ページを作ったときの値（`initial`）があれば、それをそのまま使う。 */
export function useTransitNation(initial: TransitNation | null): Loaded<TransitNation> {
  const { data, error } = useSWR(
    '/api/transit',
    (path: string) =>
      fetchJson(path, transitNationSchema, {
        timeoutMs: FETCH_TIMEOUT_MS,
        fallbackJa: '全国の数を取得できませんでした',
      }),
    { ...STEADY, ...(initial === null ? {} : { fallbackData: initial, revalidateOnMount: false }) },
  )
  return { data, error: errorOf(error) }
}

/** まち 1 つ（`null` は読まない）。 */
export function useTransitMunicipality(code: string | null): Loaded<TransitMunicipality> {
  const { data, error } = useSWR(
    code === null ? null : `/api/transit/municipalities/${code}`,
    (path: string) =>
      fetchJson(path, transitMunicipalitySchema, {
        timeoutMs: FETCH_TIMEOUT_MS,
        fallbackJa: 'まちの数を取得できませんでした',
      }),
    STEADY,
  )
  return { data, error: errorOf(error) }
}

export type MunicipalityHits = {
  /** 打った言葉の答え（待っているあいだ・失敗したときは空）。 */
  readonly hits: readonly TransitMunicipalityHit[]
  /** 打った言葉の答えを待っている。 */
  readonly waiting: boolean
  readonly failed: boolean
}

/** 打った言葉（`query`）を、打ち終わってから探す。 */
export function useMunicipalityHits(query: string): MunicipalityHits {
  const typed = query.trim()
  const [asked, setAsked] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setAsked(typed), DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [typed])
  const { data, error, isLoading } = useSWR(
    asked === ''
      ? null
      : `/api/transit/municipalities?${new URLSearchParams({ q: asked }).toString()}`,
    (path: string) =>
      fetchJson(path, transitMunicipalitySearchSchema, {
        timeoutMs: SEARCH_TIMEOUT_MS,
        fallbackJa: 'まちを検索できませんでした',
      }),
    STEADY,
  )
  const current = typed !== '' && asked === typed
  return {
    hits: current ? (data?.municipalities ?? []) : [],
    waiting: typed !== '' && (!current || isLoading),
    failed: current && error !== undefined,
  }
}

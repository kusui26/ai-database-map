'use client'

/**
 * 地図の URL の町丁目（`?town=`）→ 町丁目（名前・市区町村・代表点・2026-12-09・`docs/261208_PLAN_point_area.md` §9・PR-5）。
 *
 * 共通 API `GET /api/towns/[code]` を読む（再読み込み・共有リンク・戻る）。検索欄で選んだときは、選んだ町丁目を先にキャッシュへ
 * 入れる（`primeTown`）——見出しが一瞬「選んだ地点」と出てから名前に替わらないように。
 *
 * **町丁目の名前を付けてよいのは、地点がその代表点のときだけ**（`labeledTown`）。URL を手で書き換えて地点と町丁目が食い違えば、
 * 町丁目の名前を付けない（ほかの場所を「日吉本町三丁目の代表点」と呼ばない）。
 */

import useSWR, { mutate } from 'swr'
import { fetchJson } from '@/lib/fetch-json'
import { roundMapPoint, type MapPoint } from '@/shared/map-point'
import { townSchema, type Town } from '@/shared/town'
import { samePointValue } from '@/components/map/selection'

const FETCH_TIMEOUT_MS = 10_000

type TownKey = readonly ['towns', string]

function townKeyOf(code: string): TownKey {
  return ['towns', code]
}

async function fetchTown([, code]: TownKey): Promise<Town> {
  return fetchJson(`/api/towns/${encodeURIComponent(code)}`, townSchema, {
    timeoutMs: FETCH_TIMEOUT_MS,
    fallbackJa: '町丁目を取得できませんでした',
  })
}

/** 町丁目のコード（null＝町丁目ではない）→ 町丁目（読めていなければ undefined）。データは年 1 回しか変わらない。 */
export function useTown(code: string | null): Town | undefined {
  const { data } = useSWR(code === null ? null : townKeyOf(code), fetchTown, {
    revalidateOnFocus: false,
    revalidateIfStale: false,
  })
  return data
}

/** 検索欄で選んだ町丁目を、先にキャッシュへ入れる（見出しをすぐ町丁目の名前にする）。 */
export function primeTown(town: Town): void {
  void mutate(townKeyOf(town.code), town, { revalidate: false })
}

/** 地点がその町丁目の代表点なら町丁目、そうでなければ null（名前を付けない）。 */
export function labeledTown(town: Town | undefined, point: MapPoint | null): Town | null {
  if (town === undefined || point === null) return null
  return samePointValue(roundMapPoint({ lon: town.lon, lat: town.lat }), point) ? town : null
}

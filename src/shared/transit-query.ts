/**
 * まちの地区の一覧を絞る条件の、URL での書き方（`GET /api/transit/municipalities/[code]/districts?maxTrips=5&order=trips`・
 * 2027-01-01・PR-4）。名前と意味は `transit.ts` の `districtQuerySchema` と同じ。
 *
 * `api.ts` と分けて置く——あちらはふだんの地図（`/`）にも載るので、バスの応答の形の定義まで連れてこない。
 */

import { z } from 'zod'
import { MUNICIPALITY_QUERY_MAX_CHARS, queryNumber } from './api'
import { districtOrderSchema, type DistrictQuery } from './transit'

/** 受け取る数の上限（人・本数・%・返す地区の数〔いちばん多いまちで 416 地区〕）。 */
const PEOPLE_MAX = 1_000_000
const TRIPS_MAX = 1_000
const PERCENT_MAX = 100
export const DISTRICT_LIMIT_MAX = 500

/** 1 つの名前の長さの上限。 */
export const DISTRICT_NAME_MAX_CHARS = MUNICIPALITY_QUERY_MAX_CHARS
const nameSchema = z.string().trim().min(1).max(DISTRICT_NAME_MAX_CHARS)

/** 1 度に名前で聞ける地区の数の上限（AI の道具も同じ。地域の呼び名を、そこにある地区の名前の全部に直すことがある）。 */
export const DISTRICT_NAMES_MAX = 60

export const districtQueryParamsSchema = z.object({
  districts: z.array(nameSchema).max(DISTRICT_NAMES_MAX).optional(),
  line: nameSchema.optional(),
  minPeople: queryNumber(1, PEOPLE_MAX).optional(),
  maxPeople: queryNumber(0, PEOPLE_MAX).optional(),
  maxTrips: queryNumber(0, TRIPS_MAX).optional(),
  minTrips: queryNumber(0, TRIPS_MAX).optional(),
  minOver75: queryNumber(0, PERCENT_MAX).optional(),
  maxFuture: queryNumber(0, PEOPLE_MAX).optional(),
  sunday: z.enum(['none', 'some']).optional(),
  flood: z
    .literal('1')
    .transform(() => true)
    .optional(),
  order: districtOrderSchema.optional(),
  limit: queryNumber(1, DISTRICT_LIMIT_MAX).pipe(z.number().int()).optional(),
})

/** 地区の名前だけは、いくつも書ける（`?district=大浜&district=中浜`）。 */
const DISTRICT_PARAM = 'district'

/** URL の `?…` → 条件（知らない名前は読まない）。 */
export function districtQueryOf(params: URLSearchParams): DistrictQuery {
  const names = params.getAll(DISTRICT_PARAM)
  return districtQueryParamsSchema.parse({
    ...Object.fromEntries(params),
    districts: names.length === 0 ? undefined : names,
  })
}

/** 条件 → URL の `?…`（絞っていなければ空・CSV のリンク）。 */
export function districtQueryString({ districts, flood, ...rest }: DistrictQuery): string {
  const entries = [
    ...(districts ?? []).map((name) => [DISTRICT_PARAM, name]),
    ...Object.entries(rest).flatMap(([name, value]) =>
      value === undefined ? [] : [[name, String(value)]],
    ),
    ...(flood === true ? [['flood', '1']] : []),
  ]
  return entries.length === 0 ? '' : `?${new URLSearchParams(entries).toString()}`
}

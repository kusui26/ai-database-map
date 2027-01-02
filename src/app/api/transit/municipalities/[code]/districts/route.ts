import { CACHE, handle, json } from '@/lib/http'
import { districtQueryOf } from '@/shared/transit-query'
import { districtListAt } from '../municipality'

export const runtime = 'nodejs'

/**
 * GET /api/transit/municipalities/[code]/districts?maxTrips=5&minOver75=50&order=trips — まちの、バスが 1 路線だけの**地区の一覧を、
 * 条件で絞ったもの**（2027-01-01・`docs/transit_data.md` §12）。
 *
 * 条件：`district`・`line`（名前の一部）・`minPeople`／`maxPeople`（人）・`minTrips`／`maxTrips`（平日の片道の本数）・`minOver75`（75 歳
 * 以上の %）・`sunday`（none 来ない・some 来る）・`flood=1`（洪水の浸水想定区域に住む人がいる）。並べ方は `order`、返す数は `limit`。
 * 条件に合う数と、そこに住む人の合計、そのまま出せる文（`summaryJa`・下書きの文 `draftJa`）、地区ごとのわけ（`reasonJa`）を付ける。AI の
 * 下書きも同じもの。
 */
export function GET(
  request: Request,
  context: { params: Promise<{ code: string }> },
): Promise<Response> {
  return handle(async () => {
    const query = districtQueryOf(new URL(request.url).searchParams)
    return json(await districtListAt((await context.params).code, query), CACHE.hour)
  })
}

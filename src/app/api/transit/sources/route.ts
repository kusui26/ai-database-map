import { NOT_LOADED_JA } from '@/domain/transit/notes'
import { loadTransitTimetables } from '@/domain/transit/timetables'
import { CACHE, handle, json, NotFoundError } from '@/lib/http'

export const runtime = 'nodejs'

/**
 * GET /api/transit/sources — 数えるのに使った**時刻表の一覧**（2026-12-31・`docs/transit_data.md` §2）。
 *
 * 時刻表を公開している事業者の全部の、許諾・出典のページ・取った日時・有効期間。停留所の一覧は出さない。
 */
export function GET(): Promise<Response> {
  return handle(async () => {
    const timetables = await loadTransitTimetables()
    if (timetables === null) throw new NotFoundError(NOT_LOADED_JA)
    return json(timetables, CACHE.hour)
  })
}

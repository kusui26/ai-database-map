import { loadTransitNation } from '@/domain/transit/nation'
import { NOT_LOADED_JA } from '@/domain/transit/notes'
import { CACHE, handle, json, NotFoundError } from '@/lib/http'

export const runtime = 'nodejs'

/**
 * GET /api/transit — バスが 1 路線だけの場所の**全国の値**（2026-12-31・`docs/transit_data.md` §10）。
 *
 * 歩いて行ける公共交通の 5 つの分け方ごとの人・交通カバー率・1 路線だけの場所に住む人（75 歳以上・洪水の想定区域・年ごと・根拠・本数）と、
 * 昔との比べ（2010 年・4 年前）。人の数の書いた形（`peopleJa`）は、有効数字 2 桁（「約 1,100 万人」）。
 */
export function GET(): Promise<Response> {
  return handle(async () => {
    const nation = await loadTransitNation()
    if (nation === null) throw new NotFoundError(NOT_LOADED_JA)
    return json(nation, CACHE.hour)
  })
}

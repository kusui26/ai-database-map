import { loadTransitLine } from '@/domain/transit/line'
import { BadRequestError, CACHE, handle, json, NotFoundError } from '@/lib/http'
import { TRANSIT_LINE_ID_PATTERN } from '@/shared/transit-codes'

export const runtime = 'nodejs'

/**
 * GET /api/transit/lines/[id] — バスの**路線 1 つ**（2026-12-31・`docs/transit_data.md` §10）。
 *
 * 番号（10 桁の 16 進）は、まち・場所の応答の `lines[].id`。沿線に住む人・この路線だけが来る場所に住む人（年ごと）・本数・根拠・
 * この路線だけの地区・沿線のマス。
 */
export function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  return handle(async () => {
    const { id } = await context.params
    if (!TRANSIT_LINE_ID_PATTERN.test(id)) {
      throw new BadRequestError('路線の番号は 10 桁の 16 進です（まち・場所の応答の lines[].id）。')
    }
    const line = await loadTransitLine(id)
    if (line === null) throw new NotFoundError(`路線が見つかりません: ${id}`)
    return json(line, CACHE.hour)
  })
}

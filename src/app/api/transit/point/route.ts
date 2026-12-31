import { NOT_LOADED_JA } from '@/domain/transit/notes'
import { loadTransitPoint } from '@/domain/transit/point'
import { CACHE, handle, json, NotFoundError } from '@/lib/http'
import { transitPointQuerySchema } from '@/shared/api'

export const runtime = 'nodejs'

/**
 * GET /api/transit/point?lon=&lat= — **場所 1 つ**：ここに来るバスは、何路線？（2026-12-31・`docs/transit_data.md` §10）。
 *
 * その場所の 250m のマスの分け方・来る路線（平日の本数の多い順）・いま列車の来る近い駅・まちと地区。日本のどこでも、路線の数か
 * 「見つからない」を返す。日本の範囲の外は 400。
 */
export function GET(request: Request): Promise<Response> {
  return handle(async () => {
    const params = new URL(request.url).searchParams
    const { lon, lat } = transitPointQuerySchema.parse({
      lon: params.get('lon'),
      lat: params.get('lat'),
    })
    const point = await loadTransitPoint(lon, lat)
    if (point === null) throw new NotFoundError(NOT_LOADED_JA)
    return json(point, CACHE.hour)
  })
}

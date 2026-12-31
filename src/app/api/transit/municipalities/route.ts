import { NOT_LOADED_JA } from '@/domain/transit/notes'
import { searchTransitMunicipalities } from '@/domain/transit/search'
import { CACHE, handle, json, NotFoundError } from '@/lib/http'
import { transitMunicipalityQuerySchema } from '@/shared/api'

export const runtime = 'nodejs'

/**
 * GET /api/transit/municipalities?q=港北区 — まちを名前で探す（2026-12-31・「自分のまちで見る」の入力欄）。
 *
 * 市区町村（政令指定都市は区ごと）を、名前の近い順に返す。人口と、バスが 1 路線だけの場所に住む人を添える。見つからなければ空。
 */
export function GET(request: Request): Promise<Response> {
  return handle(async () => {
    const { q } = transitMunicipalityQuerySchema.parse({
      q: new URL(request.url).searchParams.get('q') ?? undefined,
    })
    const found = await searchTransitMunicipalities(q)
    if (found === null) throw new NotFoundError(NOT_LOADED_JA)
    return json(found, CACHE.hour)
  })
}

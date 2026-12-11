import { isRankableKey } from '@/shared/catalog'
import { rankingQuerySchema } from '@/shared/api'
import { resolveFilters } from '@/domain/filters'
import { loadRanking } from '@/domain/ranking/load'
import { filterParams, optionalParam } from '@/lib/filter-params'
import { BadRequestError, CACHE, handle, json } from '@/lib/http'

export const runtime = 'nodejs'

/**
 * GET /api/ranking?metric=&prefecture=&municipality=&bbox=&nearStation=&withinM=&operators=&routes=&routeTypes=&lines=
 *   &order=&limit=&offset=&excludeLowN=&min=&max=&sort= — 順位表。
 * lines は路線（運行系統）の路線コード（GET /api/lines の lineCd・261008 L2）。municipality は市区町村の前方一致、
 * bbox は「西,南,東,北」、nearStation（起点の駅の grp）と withinM（m）は組で「起点から N m 以内」（261008 B2）。
 * 近傍のときは行に起点からの距離（distM・distanceJa「6.3km」）が付く。題にも路線・場所の名前が入る。
 *
 * min・max は値の範囲（指標の単位・以上・以下・画面に出る値で比べる・2026-12-11 不動産 PR-3）：応答に範囲（bounds）と範囲の外の
 * 駅の数（outOfBoundsCount）が付く。sort=distance は起点からの近い順（nearStation と withinM と組でだけ・ほかは 400）。
 */
export function GET(request: Request): Promise<Response> {
  return handle(async () => {
    const params = new URL(request.url).searchParams
    const query = rankingQuerySchema.parse({
      metric: params.get('metric') ?? undefined,
      ...filterParams(params),
      order: params.get('order') ?? undefined,
      limit: params.get('limit') ?? undefined,
      offset: params.get('offset') ?? undefined,
      excludeLowN: params.get('excludeLowN') ?? undefined,
      min: optionalParam(params, 'min'),
      max: optionalParam(params, 'max'),
      sort: optionalParam(params, 'sort'),
    })
    if (!isRankableKey(query.metric)) {
      throw new BadRequestError(`ランキング不可の metric です: ${query.metric}`)
    }
    const resolved = await resolveFilters(query)
    if (!resolved.ok) throw new BadRequestError(resolved.messageJa)
    const { filter, lines, operatorLabels, area } = resolved.filters
    const page = {
      order: query.order,
      limit: query.limit,
      offset: query.offset,
      excludeLowN: query.excludeLowN,
      bounds: { min: query.min ?? null, max: query.max ?? null },
      sort: query.sort,
    }
    return json(
      await loadRanking(query.metric, query.prefectures, filter, page, {
        operators: query.operators,
        operatorLabels,
        routes: query.routes,
        routeTypes: query.routeTypes,
        lines,
        area,
      }),
      CACHE.hour,
    )
  })
}

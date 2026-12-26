import { lineCdsQuerySchema, type StationSummary, stationsQuerySchema } from '@/shared/api'
import { areaFilter, resolveArea } from '@/domain/area'
import { resolveLineCodes } from '@/domain/lines'
import { listStations, nearestStations, stationsInBbox } from '@/db/queries'
import { findStations } from '@/ai/routes/station-search'
import { BadRequestError, CACHE, handle, json } from '@/lib/http'

export const runtime = 'nodejs'

function parseNums(raw: string, count: number): number[] {
  const parts = raw.split(',').map(Number)
  if (parts.length !== count || parts.some((n) => Number.isNaN(n))) {
    throw new BadRequestError(`不正なパラメータ: ${raw}`)
  }
  return parts
}

/** カンマ区切り → 空要素を除いた配列（未指定は undefined＝絞らない）。 */
function parseNames(raw: string | undefined): string[] | undefined {
  if (raw === undefined) return undefined
  const names = raw
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name.length > 0)
  return names.length > 0 ? names : undefined
}

/** カンマ区切りの整数（事業者種別）。整数以外は 400。 */
function parseTypes(raw: string | undefined): number[] | undefined {
  const names = parseNames(raw)
  if (names === undefined) return undefined
  const types = names.map(Number)
  if (types.some((type) => !Number.isInteger(type))) {
    throw new BadRequestError(`routeTypes が不正です: ${raw ?? ''}`)
  }
  return types
}

/** カンマ区切りの路線コード → 確かめた路線コード（数でない・知らないコードは黙って捨てずに 400・261008 L2）。 */
async function lineCodes(raw: string | undefined): Promise<number[] | undefined> {
  if (raw === undefined) return undefined
  const lines = await resolveLineCodes(lineCdsQuerySchema.parse(parseNames(raw)?.map(Number) ?? []))
  if (!lines.ok) throw new BadRequestError(lines.messageJa)
  return lines.lines.map((line) => line.lineCd)
}

/**
 * GET /api/stations?q= | bbox=w,s,e,n | near=lon,lat — 駅サマリ（≤50）。
 * GET /api/stations?municipality= | prefecture= | operators= | routes= | routeTypes= | lines= | nearStation=&withinM=
 *   [&bbox=][&limit=] — 駅一覧（対象集合・≤2000・260902 / セレクタ共通化 260903）。
 *   nearStation（起点の駅の grp）と withinM（m）は組で「起点から N m 以内」（各駅に起点からの距離 distM が付く）。
 *   一覧のときは bbox も絞り込みとして効く（261008 B2）。
 * MCP の `list_stations` と同じ RPC を通る（AI と人間で別 API を作らない・CLAUDE.md §2）。
 */
export function GET(request: Request): Promise<Response> {
  return handle(async () => {
    const params = new URL(request.url).searchParams
    const query = stationsQuerySchema.parse({
      q: params.get('q') ?? undefined,
      bbox: params.get('bbox') ?? undefined,
      near: params.get('near') ?? undefined,
      municipality: params.get('municipality') ?? undefined,
      prefecture: params.get('prefecture') ?? undefined,
      operators: params.get('operators') ?? undefined,
      routes: params.get('routes') ?? undefined,
      routeTypes: params.get('routeTypes') ?? undefined,
      lines: params.get('lines') ?? undefined,
      nearStation: params.get('nearStation') ?? undefined,
      withinM: params.get('withinM') ?? undefined,
      limit: params.get('limit') ?? undefined,
    })

    // 対象集合の一覧は件数が多い（横浜市 ≈ 150 駅）ので、50 件の頭切りをしない別枝。
    const wantsList =
      query.municipality !== undefined ||
      query.prefecture !== undefined ||
      query.operators !== undefined ||
      query.routes !== undefined ||
      query.routeTypes !== undefined ||
      query.lines !== undefined ||
      query.nearStation !== undefined ||
      query.withinM !== undefined
    if (wantsList) {
      const area = await resolveArea({
        municipality: query.municipality,
        bbox: query.bbox,
        nearStation: query.nearStation,
        withinM: query.withinM,
      })
      if (!area.ok) throw new BadRequestError(area.messageJa)
      const stations = await listStations({
        prefectures: query.prefecture === undefined ? undefined : [query.prefecture],
        operators: parseNames(query.operators),
        routes: parseNames(query.routes),
        routeTypes: parseTypes(query.routeTypes),
        lines: await lineCodes(query.lines),
        ...areaFilter(area.area),
        limit: query.limit,
      })
      return json(stations, CACHE.short)
    }

    let results: readonly StationSummary[]
    if (query.q !== undefined) {
      results = (await findStations(query.q)).stations
    } else if (query.bbox !== undefined) {
      const [w, s, e, n] = parseNums(query.bbox, 4)
      results = await stationsInBbox(w ?? 0, s ?? 0, e ?? 0, n ?? 0)
    } else if (query.near !== undefined) {
      const [lon, lat] = parseNums(query.near, 2)
      results = await nearestStations(lon ?? 0, lat ?? 0)
    } else {
      throw new BadRequestError('q / bbox / near のいずれかが必要です')
    }

    return json(results.slice(0, 50), CACHE.short)
  })
}

/**
 * ドメイン：エリアの駅を色分けする（DB を読む・2026-10-10 B5b）。共通 API `GET /api/stations/classes` と、エリア要約の凡例が
 * ここを呼ぶ——分け方（`classify.ts`）は 1 つなので、地図の色と要約の凡例は必ず一致する。
 *
 * 2 つ以上のエリアは**合わせて 1 つの凡例**（横浜市と川崎市を同じ物差しで塗る）。駅は grp で 1 回だけ数える
 * （横浜市と神奈川県のように重なっても、二重に数えない）。
 */

import { stationMetricValues, type StationMetricValue } from '@/db/queries'
import { formatAreaRef } from '@/shared/area-ref'
import { type StationClassesResponse } from '@/shared/area-summary'
import { type CatalogEntry } from '@/shared/catalog'
import { parseAreaRefs } from '@/domain/area-summary/refs'
import { resolveAreas, stationFilterOf, type ResolvedArea } from '@/domain/area-summary/resolve'
import { classifyStations, type Classification, type StyleInput } from './classify'
import { colorableEntry, notColorableJa } from './color-metric'
import { markAboveMax, stationLimitOf } from './limit'
import { ringsOfAreas } from './rings'
import { classRows, coloringAreaLabelJa } from './rows'

/** エリアの駅の値（値のある駅だけ）と、エリアの駅の数（値の無い駅も数える）。 */
type AreaStationValues = { readonly inputs: readonly StyleInput[]; readonly stationCount: number }

/** エリアの駅の値を集める（駅は grp で 1 回だけ）。 */
async function areaStationValues(
  entry: CatalogEntry,
  areas: readonly ResolvedArea[],
): Promise<AreaStationValues> {
  const results = await Promise.all(
    areas.map((area) => stationMetricValues(entry.key, stationFilterOf(area))),
  )
  const stations = new Map<string, StationMetricValue>(
    results.flatMap((result) => result.values).map((value) => [value.grp, value]),
  )
  const inputs = [...stations.values()].flatMap((station) =>
    station.value === null
      ? []
      : [{ grp: station.grp, value: station.value, flagged: station.flagged }],
  )
  return { inputs, stationCount: stations.size }
}

/** エリアの駅の値を集めて分ける（駅は grp で 1 回だけ）。 */
export async function classifyAreas(
  entry: CatalogEntry,
  areas: readonly ResolvedArea[],
): Promise<Classification> {
  const { inputs, stationCount } = await areaStationValues(entry, areas)
  return classifyStations(inputs, entry, stationCount)
}

export type StationClassesResult =
  | { readonly ok: true; readonly response: StationClassesResponse }
  | { readonly ok: false; readonly messageJa: string }

/** 色分けの選び方（2026-12-11・不動産 PR-3）。`max` は上限（指標の単位・null＝無し）。 */
export type StationClassesOptions = { readonly max: number | null }

/**
 * 共通 API の色分け：指標とエリア → 凡例と駅ごとの段。上限は段を替えずに印と数だけを足し、`near:` のエリアには同心円を足す
 * ——どちらも、使わない呼び出しの応答は以前と同じ形。
 */
export async function loadStationClasses(
  metric: string,
  areaTexts: readonly string[],
  options: StationClassesOptions = { max: null },
): Promise<StationClassesResult> {
  const entry = colorableEntry(metric)
  if (entry === null) return { ok: false, messageJa: notColorableJa(metric) }
  const parsed = parseAreaRefs(areaTexts)
  if (!parsed.ok) return parsed
  const resolved = await resolveAreas(parsed.refs, { withChildren: false, requireLineWidth: false })
  if (!resolved.ok) return resolved
  const { inputs, stationCount } = await areaStationValues(entry, resolved.areas)
  const { legend, assignments } = classifyStations(inputs, entry, stationCount)
  const stations = markAboveMax(classRows(inputs, assignments, entry), entry, options.max)
  const limit = stationLimitOf(stations, entry, options.max)
  const rings = ringsOfAreas(resolved.areas)
  return {
    ok: true,
    response: {
      areas: parsed.refs.map(formatAreaRef),
      areaLabelsJa: resolved.areas.map(coloringAreaLabelJa),
      legend,
      stations,
      ...(limit === null ? {} : { limit }),
      ...(rings.length === 0 ? {} : { rings }),
    },
  }
}

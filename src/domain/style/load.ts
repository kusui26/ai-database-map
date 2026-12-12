/**
 * ドメイン：エリアの駅を色分けする（DB を読む・2026-10-10 B5b）。共通 API `GET /api/stations/classes` と、エリア要約の凡例が
 * ここを呼ぶ——分け方（`classify.ts`）は 1 つなので、地図の色と要約の凡例は必ず一致する。
 *
 * 2 つ以上のエリアは**合わせて 1 つの凡例**（横浜市と川崎市を同じ物差しで塗る）。駅は grp で 1 回だけ数える
 * （横浜市と神奈川県のように重なっても、二重に数えない）。
 *
 * 駅の行には、値の添え書き（70㎡換算の件数と平均築年数・`metrics/companions.ts`）と、エリアが起点の駅から N m 1 つだけのときの
 * 起点からの距離を足す（2026-12-12・不動産 PR-4・地図のホバー）。距離は順位表の近い順と同じ DB の関数（`rank_by_column_page`）の
 * 距離——地図のホバーと一覧の距離が食い違わない。値・添え書き・距離の取得は並べて走らせる。
 */

import {
  rankByColumn,
  stationMetricValues,
  type RankPage,
  type StationMetricValue,
} from '@/db/queries'
import { formatAreaRef } from '@/shared/area-ref'
import { type StationClassesResponse } from '@/shared/area-summary'
import { type CatalogEntry } from '@/shared/catalog'
import { distanceLabel } from '@/shared/constants'
import { companionNotes, companionOf, stationValuesOf } from '@/domain/metrics/companions'
import { parseAreaRefs } from '@/domain/area-summary/refs'
import { resolveAreas, stationFilterOf, type ResolvedArea } from '@/domain/area-summary/resolve'
import { classifyStations, type Classification, type StyleInput } from './classify'
import { colorableEntry, notColorableJa } from './color-metric'
import { markAboveMax, stationLimitOf } from './limit'
import { ringsOfAreas } from './rings'
import { classRows, coloringAreaLabelJa, withStationExtras, type StationExtras } from './rows'

/** 全国の駅（9,273）より多い件数＝エリアの駅をすべて 1 ページで引く。 */
const EVERY_STATION_LIMIT = 10_000
/** 起点からの距離を引く取り方（近い順・⚠ も含めてすべて・範囲なし）。 */
const ALL_BY_DISTANCE: RankPage = {
  order: 'desc',
  limit: EVERY_STATION_LIMIT,
  offset: 0,
  excludeLowN: false,
  sort: 'distance',
}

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

/** エリアの駅の、1 つの列の値（grp → 値・値の無い駅は null・駅は grp で 1 回だけ）。 */
async function areaColumnValues(
  key: string,
  areas: readonly ResolvedArea[],
): Promise<ReadonlyMap<string, number | null>> {
  const results = await Promise.all(
    areas.map((area) => stationMetricValues(key, stationFilterOf(area))),
  )
  return new Map(
    results.flatMap((result) => result.values).map((value) => [value.grp, value.value]),
  )
}

/** 駅ごとの値の添え書き（添え書きのある指標だけ・無ければ空）。添える列はそれぞれエリアの駅の値を引く。 */
async function stationNotesOf(
  entry: CatalogEntry,
  areas: readonly ResolvedArea[],
): Promise<ReadonlyMap<string, string>> {
  const companion = companionOf(entry.key)
  if (companion === null) return new Map()
  const columns = await Promise.all(
    companion.keys.map(async (key) => [key, await areaColumnValues(key, areas)] as const),
  )
  return companionNotes(companion, stationValuesOf(new Map(columns)))
}

/** 起点の駅からの距離の言い方（grp → 「6.3km」）。エリアが起点の駅から N m 1 つだけのときだけ（ほかは空）。 */
async function stationDistancesOf(
  entry: CatalogEntry,
  areas: readonly ResolvedArea[],
): Promise<ReadonlyMap<string, string>> {
  const [area] = areas
  if (areas.length !== 1 || area === undefined || area.type !== 'near') return new Map()
  const { rows } = await rankByColumn(entry.key, stationFilterOf(area), ALL_BY_DISTANCE)
  return new Map(
    rows.flatMap((row): [string, string][] =>
      row.distM === undefined ? [] : [[row.grp, distanceLabel(row.distM)]],
    ),
  )
}

/** エリアの駅の値と、行に足す添え書き・距離（並べて引く）。 */
async function areaStationData(
  entry: CatalogEntry,
  areas: readonly ResolvedArea[],
): Promise<AreaStationValues & StationExtras> {
  const [values, notes, distances] = await Promise.all([
    areaStationValues(entry, areas),
    stationNotesOf(entry, areas),
    stationDistancesOf(entry, areas),
  ])
  return { ...values, notes, distances }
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
  const { inputs, stationCount, ...extras } = await areaStationData(entry, resolved.areas)
  const { legend, assignments } = classifyStations(inputs, entry, stationCount)
  const rows = withStationExtras(classRows(inputs, assignments, entry), extras)
  const stations = markAboveMax(rows, entry, options.max)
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

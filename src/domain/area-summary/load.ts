/**
 * ドメイン：エリア要約を**一続きで**作る（解決 → 取得 → 組み立て・2026-10-10 B5b）。
 *
 * このファイルは非純粋（DB を読む）。共通 API（`/api/areas/summary`）と AI のツール（B5d `getAreaSummary`）はここを 1 回
 * 呼ぶだけでよい——順番と往復を呼び出し側に持たせると、画面とチャットで別の答えになりうる（B4 と同じ）。
 *
 * 往復：区域の行（内訳の子つき）1 回 →（エリアごとに）駅の分布 1 回・沿線なら路線の駅と駅の円の値・駅から N m なら起点の円の値・
 * 地点から N m なら地点の円の値（その場で数える・2026-12-09）、と色分けの値（エリアごと）を並列に。
 */

import { DbError } from '@/db/client'
import {
  areaStationStats,
  datasetRows,
  lineStationsInOrder,
  pointMeshValues,
  stationAgeProfile,
  type StationStatRow,
} from '@/db/queries'
import { areaCatalog, isAreaAgeBase } from '@/shared/area-catalog'
import { type AreaSummaryResponse } from '@/shared/area-summary'
import { type CatalogEntry, getEntry } from '@/shared/catalog'
import { isRadiusM, NO_COLORING, type RadiusM } from '@/shared/constants'
import { classifyAreas } from '@/domain/style/load'
import { colorableEntry, defaultColorEntry, notColorableJa } from '@/domain/style/color-metric'
import { lineBreakdownEntries } from './breakdown'
import { buildAreaSummaryResponse, stationKeyOf, type AreaSummaryParts } from './build'
import { ageCircleValues } from './near-age'
import { pointCircleOf } from './point-values'
import { parseAreaRefs } from './refs'
import { resolveAreas, stationFilterOf, type ResolvedArea } from './resolve'
import { resolveStationStats } from './stations'

export type AreaSummaryRequest = {
  readonly areas: readonly string[]
  readonly radiusM: RadiusM
  /** 色分けの指標の key（省略＝人口の増減 5 年・`none`＝色分けしない）。 */
  readonly colorBy: string | undefined
}

export type AreaSummaryResult =
  | { readonly ok: true; readonly response: AreaSummaryResponse }
  | { readonly ok: false; readonly messageJa: string }

type ColorChoice =
  | { readonly ok: true; readonly entry: CatalogEntry | null }
  | { readonly ok: false; readonly messageJa: string }

function colorChoiceOf(colorBy: string | undefined, radiusM: RadiusM): ColorChoice {
  if (colorBy === undefined) return { ok: true, entry: defaultColorEntry(radiusM) }
  if (colorBy === NO_COLORING) return { ok: true, entry: null }
  const entry = colorableEntry(colorBy)
  return entry === null ? { ok: false, messageJa: notColorableJa(colorBy) } : { ok: true, entry }
}

/**
 * 沿線の駅（路線の順）と、内訳に使う駅の円の値（駅の人口・人口の増減・将来の人口の増減）。
 */
async function lineParts(
  area: Extract<ResolvedArea, { type: 'line' }>,
): Promise<AreaSummaryParts['line']> {
  const width = area.row.widthM
  if (area.row.lineCd === null || width === null || !isRadiusM(width)) return null
  const stations = await lineStationsInOrder(area.row.lineCd)
  const entries = Object.values(lineBreakdownEntries(width)).filter(
    (entry): entry is CatalogEntry => entry !== null,
  )
  const values = await datasetRows(
    stations.map((station) => station.grp),
    entries.map((entry) => entry.key),
  )
  return { stations, values }
}

/** 断りに続きのある指標（2025 年の人口）の、駅の注意の印の key → 区域の指標の key。 */
function noticeFlagsOf(keys: ReadonlyMap<string, string>): ReadonlyMap<string, string> {
  return new Map(
    [...keys].flatMap(([stationKey, areaKey]): [string, string][] => {
      const entry = getEntry(stationKey)
      const flag = entry?.noticeFlagKey ?? null
      return flag === null || (entry?.provisionalFlagJa ?? null) === null ? [] : [[flag, areaKey]]
    }),
  )
}

/**
 * 駅から N m（6 つの半径のどれか）の、起点の駅の円の値（区域の指標の key へ読み替える・年は沿線と同じ）。
 * 要る key だけを `dataset_rows` で引く（駅詳細と同じ値・1,163,836 人は 1,163,836 人のまま——2026-10-10 に、jsonb で返す関数が
 * 有効 6 桁に丸めていたのを直した・migration `20261010230000_jsonb_number_precision.sql`）。年齢の 4 区分は駅の指標に無いので、
 * 駅詳細と同じ駅の年齢の表（`station_age_profile`）を並列に引く（2026-11-25・`near-age.ts`）。2025 年の人口は、参考値の印も一緒に引く
 * （駅の概要と同じ断りを付ける・2026-12-23）。
 */
async function circleParts(
  area: Extract<ResolvedArea, { type: 'near' }>,
): Promise<Pick<AreaSummaryParts, 'circle' | 'circleNotices'>> {
  const within = area.withinM
  if (!isRadiusM(within)) return { circle: null }
  const metrics = areaCatalog.metrics.filter(
    (metric) => metric.sources.line !== null && !isAreaAgeBase(metric.baseMetric),
  )
  const keys = new Map(metrics.map((metric) => [stationKeyOf(metric, within), metric.key]))
  const flags = noticeFlagsOf(keys)
  const [rows, ageRows] = await Promise.all([
    datasetRows([area.origin.grp], [...keys.keys(), ...flags.keys()]),
    stationAgeProfile(area.origin.grp),
  ])
  const row = rows[area.origin.grp] ?? {}
  const values = Object.entries(row).flatMap(([key, value]): [string, number][] => {
    const areaKey = keys.get(key)
    return areaKey === undefined ? [] : [[areaKey, value]]
  })
  if (values.length === 0) return { circle: null }
  return {
    circle: new Map([...values, ...ageCircleValues(ageRows, within)]),
    circleNotices: new Set(
      [...flags].flatMap(([flag, areaKey]) => (row[flag] === 1 ? [areaKey] : [])),
    ),
  }
}

/**
 * 地点から N m の円の値（DB の関数で問い合わせのたびに数え、駅の値と同じ決まりで整数にする・`point-values.ts`）。
 * 関数の返り値に区域の指標が欠けていれば、DB と食い違っている（黙って欠けた要約を作らない）。
 */
async function pointParts(
  area: Extract<ResolvedArea, { type: 'point' }>,
): Promise<AreaSummaryParts['point']> {
  const raw = await pointMeshValues(area.point.lon, area.point.lat, area.withinM)
  const result = pointCircleOf(raw)
  if (!result.ok) {
    throw new DbError(
      `point_mesh_values の返り値に区域の指標が無い: ${result.missingKeys.join(', ')}`,
    )
  }
  return result.circle
}

async function partsOf(area: ResolvedArea, statKeys: readonly string[]): Promise<AreaSummaryParts> {
  const [stats, line, circle, point] = await Promise.all([
    areaStationStats(statKeys, stationFilterOf(area)),
    area.type === 'line' ? lineParts(area) : Promise.resolve(null),
    area.type === 'near' ? circleParts(area) : Promise.resolve({ circle: null }),
    area.type === 'point' ? pointParts(area) : Promise.resolve(null),
  ])
  const statRows: readonly StationStatRow[] = stats.stats
  return { area, stationCount: stats.stationCount, statRows, line, ...circle, point }
}

/** 共通 API のエリア要約：エリアの文字列（1〜4）・半径・色分けの指標 → 要約（知らないエリアなどは理由）。 */
export async function loadAreaSummary(request: AreaSummaryRequest): Promise<AreaSummaryResult> {
  const parsed = parseAreaRefs(request.areas)
  if (!parsed.ok) return parsed
  const color = colorChoiceOf(request.colorBy, request.radiusM)
  if (!color.ok) return color
  const resolved = await resolveAreas(parsed.refs, { withChildren: true, requireLineWidth: true })
  if (!resolved.ok) return resolved
  const stats = resolveStationStats(request.radiusM, color.entry)
  const statKeys = stats.map((stat) => stat.entry.key)
  const [parts, classification] = await Promise.all([
    Promise.all(resolved.areas.map((area) => partsOf(area, statKeys))),
    color.entry === null ? Promise.resolve(null) : classifyAreas(color.entry, resolved.areas),
  ])
  const legend = classification === null ? null : classification.legend
  return { ok: true, response: buildAreaSummaryResponse(parts, stats, request.radiusM, legend) }
}

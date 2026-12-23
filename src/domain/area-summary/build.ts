/**
 * ドメイン：エリア要約を**組み立てる**（純関数・2026-10-10 B5b・`docs/261001_fix_user_feedback_ui.md` §6.12）。
 *
 * 材料（`load.ts` が DB から集める）→ 共通 API の応答。エリアの種類ごとに、区域の値の作り方・無い値・内訳が違う：
 *
 * | 種類 | 区域の値 | 無い値 | 内訳 |
 * |---|---|---|---|
 * | 行政区域 | 公表値（推計は市区町村ごとの合計） | 区の再編・浜通りの推計など（`areas.missing`） | 区・市区町村・都道府県 |
 * | 沿線 | メッシュの按分 | 1995〜2010 年の人口 | 駅（路線の順） |
 * | 駅から N m | 起点の駅の円の値（6 つの半径のどれかのとき） | 6 つ以外の半径は区域の値なし・2020 年に人がいなければ推計と年齢 | なし |
 * | 地点から N m | 地点の円の値（その場で数えるメッシュの按分・半径は 100〜20,000m） | 1995〜2010 年の人口・円に区画が無い値・同上 | なし |
 * | 地図の範囲 | なし（任意の範囲の合計は持たない） | 区域の値なし | なし |
 *
 * 沿線・駅から N m・地点から N m の 2025 年の人口は、国のメッシュが出るまで、国勢調査の小地域の人口を割り振った値（2026-12-23・
 * `docs/population_mesh.md` §13）。作り方の断りはカタログが持ち、人口の値のすぐ下に出す（`noteJa`）。
 */

import { type LineStation, type StationStatRow } from '@/db/queries'
import {
  areaKindLabel,
  areaMetricsOf,
  getAreaMetric,
  isAreaAgeBase,
  type AreaMetric,
} from '@/shared/area-catalog'
import {
  type AreaMissing,
  type AreaStationStat,
  type AreaSummary,
  type AreaSummaryResponse,
  type StationColoring,
  type StationLegend,
} from '@/shared/area-summary'
import { getEntry } from '@/shared/catalog'
import {
  distanceLabel,
  isRadiusM,
  nearLabel,
  radiusLabel,
  RADII_M,
  type RadiusM,
} from '@/shared/constants'
import { MAP_POINT_LABEL_JA, roundMapPoint, type MapPoint } from '@/shared/map-point'
import { townCircleNameJa, townCircleNameWithMunicipalityJa, TOWN_SOURCE } from '@/shared/town'
import { cityOfWard } from '@/shared/municipality'
import { provisionalNoteJa } from '@/domain/metrics/provisional'
import { sourcesForKeys } from '@/domain/sources'
import { valuesWithBase, withoutBaseJa } from './based-on-2020'
import { adminBreakdown, lineBreakdown } from './breakdown'
import { compareAreas } from './compare'
import { ageSourceHeadOf } from './near-age'
import { nearestContainers, type AdminPlace } from './share'
import { AREA_NOT_INCLUDED_JA, notesFor, sourcesFor } from './notes'
import { type PointCircle } from './point-values'
import { type ResolvedArea } from './resolve'
import { stationStatOf, type ResolvedStationStat } from './stations'
import { type MethodOf } from './method'
import { AGE_LABEL_JA } from './age-totals'
import { buildTotals } from './totals'

/** 沿線・駅の円・地点の円で無い人口の年（メッシュの大きさが違う）。 */
export const MESH_UNAVAILABLE_JA =
  '人口の 1995〜2010 年（500m のメッシュで、250m の年と比べると段差が出る）は無い。'

/** 地図の範囲の区域の値を出さない理由（§6.12.4 d・§12-24）。 */
export const BBOX_UNAVAILABLE_JA =
  '地図の範囲（任意の範囲）の区域の値は出していない（任意の範囲の合計を作るメッシュを持っていない）。駅の分布と色分けは出している。'

/** 円の面積の単位換算（m² → km²）。 */
const SQUARE_METERS_PER_KM2 = 1_000_000
/** 面積の小数の桁（行政区域の面積〔国勢調査〕と同じ 0.01 km²）。 */
const AREA_KM2_SCALE = 100

/** 駅から N m の円の面積（km²・0.01 km² に丸める）。 */
export function circleAreaKm2(radiusM: number): number {
  return (
    Math.round(((Math.PI * radiusM * radiusM) / SQUARE_METERS_PER_KM2) * AREA_KM2_SCALE) /
    AREA_KM2_SCALE
  )
}

/** 駅から N m の区域の値を出さない理由。 */
export function nearUnavailableJa(withinM: number): string {
  return `駅から ${distanceLabel(withinM)} の区域の値は出していない（出せる半径：${RADII_M.map(radiusLabel).join('・')}）。駅の分布と色分けは出している。`
}

/** 地点の円に人の住む区画が無い（海・山の中など）。「0 人」とは言わない（`docs/261208_PLAN_point_area.md` §4.3）。 */
export const POINT_NO_RESIDENTS_JA =
  '円の中に人の住む区画（国勢調査の 250m メッシュ）が無い（海・山の中など）。人口・将来推計人口・年齢は出していない。'

/** 地点の円に事業所のある区画が無い。 */
export const POINT_NO_BUSINESS_JA =
  '円の中に事業所のある区画（経済センサスの 500m メッシュ）が無い。事業所・従業者は出していない。'

/** 地点の円の値が無い（材料に無い・数えていない）。 */
export const POINT_NOT_COUNTED_JA = '地点の円の値を数えていない。'

/** 地点の円に駅が無い（山の中・海辺など・計画書 §5「分布が空・色分けしない、と言う」）。 */
export const POINT_NO_STATIONS_JA = '円の中に駅が無い（駅の周りの値の分布と色分けは無い）。'

/** 材料（`load.ts` が DB から集める）。 */
export type AreaSummaryParts = {
  readonly area: ResolvedArea
  /** エリアの駅の数と、指標ごとの分布（DB の行）。 */
  readonly stationCount: number
  readonly statRows: readonly StationStatRow[]
  /** 沿線の駅（路線の順）と、駅の円の値（grp → 駅の指標の key → 値）。沿線のときだけ。 */
  readonly line: {
    readonly stations: readonly LineStation[]
    readonly values: Readonly<Record<string, Readonly<Record<string, number>>>>
  } | null
  /** 駅から N m（6 つの半径のどれか）の、起点の駅の円の値（区域の指標の key → 値）。それ以外は null。 */
  readonly circle: ReadonlyMap<string, number> | null
  /** 起点の駅の円の値のうち、注意の印が立っている区域の指標（2025 年の人口が参考値の駅・駅から N m だけ・無ければ省く）。 */
  readonly circleNotices?: ReadonlySet<string>
  /** 地点から N m の円の値（駅の値と同じ決まりで整数にした値）と、円にかかる区画の数。地点のときだけ（ほかは null）。 */
  readonly point: PointCircle | null
}

/** 行政区域は公表値（推計は市区町村ごとの合計）・沿線はメッシュの按分。 */
const adminMethod: MethodOf = (metric) => ({
  method: metric.sources.admin.method,
  sourceJa: metric.sources.admin.sourceJa,
  provisionalJa: metric.sources.admin.provisionalJa,
})
const lineMethod: MethodOf = (metric) => ({
  method: 'mesh',
  sourceJa: metric.sources.line?.sourceJa ?? '',
  provisionalJa: metric.sources.line?.provisionalJa ?? null,
})

/** 駅の指標のカタログから読む出典と作り方の断り（駅の円・地点の円＝駅の値と同じセル。`noticed` は注意の印が立っているか）。 */
function stationSourceOf(
  metric: AreaMetric,
  radiusM: RadiusM,
  noticed: boolean,
): Pick<ReturnType<MethodOf>, 'sourceJa' | 'provisionalJa'> {
  const entry = getEntry(sourceKeyOf(metric, radiusM))
  return entry === undefined
    ? { sourceJa: '', provisionalJa: null }
    : { sourceJa: entry.source, provisionalJa: provisionalNoteJa(entry, noticed) }
}

/**
 * 駅から N m は起点の駅の円の値（出典は駅の指標のカタログ）。参考値の印が立っている値には、駅の概要と同じ断りを続ける——同じ駅の
 * 同じ数に、画面によって注意が付いたり付かなかったりしないように。
 */
function nearMethod(radiusM: RadiusM, notices: ReadonlySet<string>): MethodOf {
  return (metric) => ({
    method: 'stationRadius',
    ...stationSourceOf(metric, radiusM, notices.has(metric.key)),
  })
}

/** 区域の指標 → その半径の駅の指標の key（`pop_2020` → `pop_2020_1km`）。年齢の 4 区分は駅の指標に無い（`near-age.ts`）。 */
export function stationKeyOf(metric: AreaMetric, radiusM: RadiusM): string {
  return `${metric.key}_${radiusLabel(radiusM)}`
}

/** 区域の指標 → 出典を持つ、その半径の駅の指標の key（年齢は駅の年齢の表と同じ出典の指標で名乗る）。 */
function sourceKeyOf(metric: AreaMetric, radiusM: RadiusM): string {
  if (!isAreaAgeBase(metric.baseMetric)) return stationKeyOf(metric, radiusM)
  return `${ageSourceHeadOf(metric)}_${radiusLabel(radiusM)}`
}

/** 地点の出典を引く駅の指標の半径（出典は半径によらない・地点の半径は 6 段とは限らない）。 */
const POINT_SOURCE_RADIUS_M: RadiusM = 1000

/** 地点から N m は地点の円の値（駅の値と同じメッシュ・出典は駅の指標のカタログ。参考値の印は駅の値にだけある）。 */
const pointMethod: MethodOf = (metric) => ({
  method: 'pointRadius',
  ...stationSourceOf(metric, POINT_SOURCE_RADIUS_M, false),
})

/** いちばん新しい実績の人口（2020 年より後に人が住んだ所は、この年にだけ人がいる）。 */
const NEWEST_POPULATION_KEY = `pop_${Math.max(...areaMetricsOf('pop').map((metric) => metric.year))}`

/** 事業所・従業者（経済センサスの 500m の区画で数える）。ほかの系統は人の住む 250m の区画。 */
const BUSINESS_BASES: ReadonlySet<AreaMetric['baseMetric']> = new Set(['estab_n', 'emp_n'])

/** 円の中に人の住む区画があるか（2020 年までの国勢調査か R6 の区画・または 2020 年より後に人が住んだ所の 2025 年の人口）。 */
function hasResidents(circle: PointCircle): boolean {
  return circle.residentialCells > 0 || (circle.values.get(NEWEST_POPULATION_KEY) ?? 0) > 0
}

/**
 * 円に区画のある系統の値だけ（人の住む区画が無ければ人口・推計・年齢を、事業所のある区画が無ければ事業所・従業者を外す）。
 * 2020 年に人のいなかった円の推計と年齢も外す（`based-on-2020.ts`）。
 */
export function pointValuesWithCells(circle: PointCircle): ReadonlyMap<string, number> {
  const residential = hasResidents(circle)
  const counted = [...circle.values].filter(([key]) => {
    const metric = getAreaMetric(key)
    if (metric === undefined) return false
    return BUSINESS_BASES.has(metric.baseMetric) ? circle.businessCells > 0 : residential
  })
  return valuesWithBase(new Map(counted))
}

/** 地点の名前（「選んだ地点から 1km」・名前と題の両方）。 */
export function pointNameJa(withinM: number): string {
  return nearLabel(MAP_POINT_LABEL_JA, withinM)
}

/**
 * 同じ名前の地点が並ぶとき（同じ半径の 2 つの地点を比べる）の名前：緯度・経度を添える（「選んだ地点から 1km（北緯 35.55・
 * 東経 139.642）」）。地点が 1 つなら添えない——札・題・比べる表の見出しが長くなる（2026-12-09・PR-3）。
 */
export function pointNameWithPlaceJa(point: MapPoint, withinM: number): string {
  const { lon, lat } = roundMapPoint(point)
  return `${pointNameJa(withinM)}（北緯 ${lat}・東経 ${lon}）`
}

/**
 * 名前が同じになる地点（2 つ以上）の名前と題に、見分けを添える（ほかのエリアはそのまま）：地点は緯度・経度、町丁目の代表点は
 * 市区町村（「本町一丁目（横浜市中区）の代表点から 1km」・2026-12-09・PR-5）。
 */
function withDistinctPointNames(
  summaries: readonly AreaSummary[],
  parts: readonly AreaSummaryParts[],
): AreaSummary[] {
  const pointNames = summaries.filter((summary) => summary.kind === 'point').map((s) => s.nameJa)
  return summaries.map((summary, index) => {
    const area = parts[index]?.area
    const repeated = pointNames.filter((name) => name === summary.nameJa).length > 1
    if (area?.type !== 'point' || !repeated) return summary
    const nameJa =
      area.town === null
        ? pointNameWithPlaceJa(area.point, area.withinM)
        : townCircleNameWithMunicipalityJa(area.town, area.withinM)
    return { ...summary, nameJa, labelJa: nameJa }
  })
}

/** 出せない値の名前（年齢の 4 区分は 1 つにまとめて「年齢別の人口」・漏れは型で落ちる）。 */
const BASE_LABELS_JA: Readonly<Record<AreaMetric['baseMetric'], string>> = {
  pop: '人口',
  pop_pred: '将来推計人口',
  estab_n: '事業所',
  emp_n: '従業者',
  pop0_14: AGE_LABEL_JA,
  pop15_64: AGE_LABEL_JA,
  pop65_74: AGE_LABEL_JA,
  pop75: AGE_LABEL_JA,
}

/** 年の並び（「2012年」「1995〜2015年」）。 */
function yearsText(years: readonly number[]): string {
  const sorted = [...years].sort((a, b) => a - b)
  const first = sorted[0]
  const last = sorted[sorted.length - 1]
  if (first === undefined || last === undefined) return ''
  return first === last ? `${first}年` : `${first}〜${last}年`
}

/**
 * 無い値の言い方（「人口（1995〜2015年）：2024 年 1 月の区の再編…」）。名前ごとに年をまとめる——年齢の 4 区分は
 * 「年齢別の人口（2015〜2050年）」の 1 つ。
 */
export function missingText(missing: AreaMissing): string {
  const metrics = missing.keys
    .map(getAreaMetric)
    .filter((metric): metric is AreaMetric => metric !== undefined)
  const labels = [...new Set(metrics.map((metric) => BASE_LABELS_JA[metric.baseMetric]))]
  const parts = labels.map((label) => {
    const years = metrics
      .filter((metric) => BASE_LABELS_JA[metric.baseMetric] === label)
      .map((metric) => metric.year)
    return `${label}（${yearsText(years)}）`
  })
  return `${parts.join('・')}：${missing.reasonJa}`
}

/** 内訳の親の名前（区 → 市・市区町村 → 都道府県・都道府県 → 全国）。 */
function parentOf(area: Extract<ResolvedArea, { type: 'admin' }>): AreaSummary['parent'] {
  const { row } = area
  if (row.parentKey === null) return null
  if (row.parentKey === 'jp') return { ref: 'jp', nameJa: '全国' }
  const nameJa =
    row.kind === 'ward' ? (cityOfWard(row.nameJa) ?? row.nameJa) : (row.prefecture ?? '')
  return { ref: row.parentKey, nameJa }
}

type AreaHead = Pick<
  AreaSummary,
  | 'ref'
  | 'kind'
  | 'kindJa'
  | 'nameJa'
  | 'labelJa'
  | 'parent'
  | 'areaKm2'
  | 'totals'
  | 'unavailableJa'
  | 'breakdown'
>

function adminHead(area: Extract<ResolvedArea, { type: 'admin' }>): AreaHead {
  return {
    ref: area.ref,
    kind: area.row.kind,
    kindJa: areaKindLabel(area.row.kind),
    nameJa: area.row.nameJa,
    labelJa: area.row.labelJa,
    parent: parentOf(area),
    areaKm2: area.row.areaKm2,
    totals: buildTotals(area.row.values, adminMethod, true),
    unavailableJa: area.row.missing.map(missingText),
    breakdown: adminBreakdown(area.row, area.children),
  }
}

function lineHead(
  area: Extract<ResolvedArea, { type: 'line' }>,
  line: AreaSummaryParts['line'],
): AreaHead {
  const width = area.row.widthM
  const breakdown =
    line === null || width === null || !isRadiusM(width)
      ? null
      : lineBreakdown(width, line.stations, line.values)
  return {
    ref: area.ref,
    kind: 'line',
    kindJa: areaKindLabel('line'),
    nameJa: area.row.nameJa,
    labelJa: area.row.labelJa,
    parent: null,
    areaKm2: area.row.areaKm2,
    totals: buildTotals(area.row.values, lineMethod, false),
    unavailableJa: [MESH_UNAVAILABLE_JA],
    breakdown,
  }
}

function nearHead(
  area: Extract<ResolvedArea, { type: 'near' }>,
  { circle, circleNotices = new Set() }: AreaSummaryParts,
): AreaHead {
  const within = area.withinM
  const label = `${area.origin.label}から ${distanceLabel(within)}`
  const totals =
    circle === null || !isRadiusM(within)
      ? []
      : buildTotals(valuesWithBase(circle), nearMethod(within, circleNotices), false)
  return {
    ref: area.ref,
    kind: 'near',
    kindJa: `駅から ${distanceLabel(within)} の円`,
    nameJa: label,
    labelJa: label,
    parent: null,
    areaKm2: circleAreaKm2(within),
    totals,
    unavailableJa:
      circle === null || totals.length === 0
        ? [nearUnavailableJa(within)]
        : [MESH_UNAVAILABLE_JA, ...withoutBaseJa(circle)],
    breakdown: null,
  }
}

/**
 * 地点の円の無い値（人の住む区画が無ければ人口の年の注記の代わりにその理由・2020 年に人がいなければ推計と年齢の理由・事業所のある
 * 区画が無ければその理由）。
 */
function pointUnavailableJa(circle: PointCircle | null): string[] {
  if (circle === null) return [POINT_NOT_COUNTED_JA]
  return [
    ...(hasResidents(circle)
      ? [MESH_UNAVAILABLE_JA, ...withoutBaseJa(circle.values)]
      : [POINT_NO_RESIDENTS_JA]),
    ...(circle.businessCells > 0 ? [] : [POINT_NO_BUSINESS_JA]),
  ]
}

/** 地点の円の名前と種類（町丁目の代表点なら「日吉本町三丁目の代表点から 1km」「町丁目の代表点から 1km の円」）。 */
function pointNaming(area: Extract<ResolvedArea, { type: 'point' }>): {
  readonly nameJa: string
  readonly kindJa: string
} {
  const within = area.withinM
  if (area.town === null) {
    return { nameJa: pointNameJa(within), kindJa: `地点から ${distanceLabel(within)} の円` }
  }
  return {
    nameJa: townCircleNameJa(area.town, within),
    kindJa: `町丁目の代表点から ${distanceLabel(within)} の円`,
  }
}

function pointHead(
  area: Extract<ResolvedArea, { type: 'point' }>,
  circle: AreaSummaryParts['point'],
): AreaHead {
  const within = area.withinM
  const { nameJa, kindJa } = pointNaming(area)
  return {
    ref: area.ref,
    kind: 'point',
    kindJa,
    nameJa,
    labelJa: nameJa,
    parent: null,
    areaKm2: circleAreaKm2(within),
    totals: circle === null ? [] : buildTotals(pointValuesWithCells(circle), pointMethod, false),
    unavailableJa: pointUnavailableJa(circle),
    breakdown: null,
  }
}

function bboxHead(area: Extract<ResolvedArea, { type: 'bbox' }>): AreaHead {
  return {
    ref: area.ref,
    kind: 'bbox',
    kindJa: '地図の範囲',
    nameJa: '地図の範囲',
    labelJa: '地図の範囲',
    parent: null,
    areaKm2: null,
    totals: [],
    unavailableJa: [BBOX_UNAVAILABLE_JA],
    breakdown: null,
  }
}

function headOf(parts: AreaSummaryParts): AreaHead {
  const { area } = parts
  switch (area.type) {
    case 'admin':
      return adminHead(area)
    case 'line':
      return lineHead(area, parts.line)
    case 'near':
      return nearHead(area, parts)
    case 'point':
      return pointHead(area, parts.point)
    case 'bbox':
      return bboxHead(area)
  }
}

/** エリア 1 つの要約。 */
export function buildAreaSummary(
  parts: AreaSummaryParts,
  stats: readonly ResolvedStationStat[],
  radiusM: RadiusM,
): AreaSummary {
  const rows = new Map(parts.statRows.map((row) => [row.key, row]))
  // 駅の無いエリア（駅の無い町村・駅の無い範囲）は、分布を空にする（値 0 の行を並べない）。地点はそう言う（ほかは前のまま）。
  const statsOf = (stat: ResolvedStationStat): AreaStationStat =>
    stationStatOf(stat, rows.get(stat.entry.key), parts.stationCount, radiusM)
  const head = headOf(parts)
  const noStations = parts.area.type === 'point' && parts.stationCount === 0
  return {
    ...head,
    unavailableJa: noStations ? [...head.unavailableJa, POINT_NO_STATIONS_JA] : head.unavailableJa,
    stationCount: parts.stationCount,
    stations: {
      count: parts.stationCount,
      radiusM,
      stats: parts.stationCount === 0 ? [] : stats.map(statsOf),
    },
  }
}

type SourceRow = { source: string; license: string }

/** 値のある区域の指標。 */
function metricsOf(values: ReadonlyMap<string, number>): AreaMetric[] {
  return [...values.keys()]
    .map(getAreaMetric)
    .filter((metric): metric is AreaMetric => metric !== undefined)
}

/** 駅から N m の出典（区域の値に使った駅の指標の出典）。 */
function nearSourcesOf(withinM: number, circle: AreaSummaryParts['circle']): SourceRow[] {
  if (circle === null || !isRadiusM(withinM)) return []
  const metrics = metricsOf(valuesWithBase(circle))
  return [...sourcesForKeys(metrics.map((metric) => sourceKeyOf(metric, withinM)))]
}

/** 地点から N m の出典（区域の値に使った系統の、駅の指標の出典＝同じメッシュ）。 */
function pointSourcesOf(circle: AreaSummaryParts['point']): SourceRow[] {
  if (circle === null) return []
  const metrics = metricsOf(pointValuesWithCells(circle))
  return [...sourcesForKeys(metrics.map((metric) => sourceKeyOf(metric, POINT_SOURCE_RADIUS_M)))]
}

/** 町丁目の代表点の出典の行（出典の表の形だけ・説明用ページの部品は渡さない）。 */
const TOWN_SOURCE_ROW: SourceRow = { source: TOWN_SOURCE.source, license: TOWN_SOURCE.license }

/** 区域の値の出典（行政区域・沿線はカタログ、駅から N m・地点から N m は駅の指標）。 */
export function areaSourcesOf(parts: AreaSummaryParts): SourceRow[] {
  const { area } = parts
  switch (area.type) {
    case 'admin':
      return metricsOf(area.row.values).map(({ sources }) => ({
        source: sources.admin.sourceJa,
        license: sources.admin.license,
      }))
    case 'line':
      return metricsOf(area.row.values).flatMap(({ sources }) =>
        sources.line === null
          ? []
          : [{ source: sources.line.sourceJa, license: sources.line.license }],
      )
    case 'near':
      return nearSourcesOf(area.withinM, parts.circle)
    case 'point':
      // 町丁目の代表点は位置参照情報（国土交通省）——代表点の出典も添える（位置参照情報利用約款・§9.4）。
      return [...pointSourcesOf(parts.point), ...(area.town === null ? [] : [TOWN_SOURCE_ROW])]
    case 'bbox':
      return []
  }
}

/** 地図の色分けの条件（色分けしなかった〔駅が少ないなど〕なら null——していない色分けを地図に送らない）。 */
function coloringOf(
  legend: StationLegend | null,
  summaries: readonly AreaSummary[],
): StationColoring | null {
  if (legend === null || legend.reasonJa !== null) return null
  return { metricKey: legend.metricKey, areas: summaries.map((summary) => summary.ref) }
}

/** 共通 API の応答（エリアの並びは指定どおり）。 */
/** 比べるエリアのうち行政区域の上下（占める割合の入れ物を決める・沿線・駅から N m・範囲は入れない）。 */
function adminPlacesOf(parts: readonly AreaSummaryParts[]): AdminPlace[] {
  return parts.flatMap(({ area }) =>
    area.type === 'admin'
      ? [
          {
            ref: area.ref,
            kind: area.row.kind,
            prefecture: area.row.prefecture,
            parentRef: area.row.parentKey,
            groupRef: area.row.groupKey,
          },
        ]
      : [],
  )
}

export function buildAreaSummaryResponse(
  parts: readonly AreaSummaryParts[],
  stats: readonly ResolvedStationStat[],
  radiusM: RadiusM,
  legend: StationLegend | null,
): AreaSummaryResponse {
  const summaries = withDistinctPointNames(
    parts.map((each) => buildAreaSummary(each, stats, radiusM)),
    parts,
  )
  return {
    areas: summaries,
    comparison: compareAreas(summaries, nearestContainers(adminPlacesOf(parts))),
    coloring: coloringOf(legend, summaries),
    legend,
    radiusM,
    notesJa: notesFor(summaries, radiusM),
    notIncludedJa: [...AREA_NOT_INCLUDED_JA],
    sources: sourcesFor(summaries, parts.flatMap(areaSourcesOf)),
  }
}

/**
 * ドメイン：ランキング整形（純関数）。
 * rank_by_column_page RPC の生行を、カタログの format/label で整形した RankingResponse にする。
 */

import { type CatalogEntry, requireEntry } from '@/shared/catalog'
import { type LineRef, type Order, type RankingResponse, type RankSort } from '@/shared/api'
import { distanceLabel } from '@/shared/constants'
import { formatNumber } from '@/shared/format'
import { type AreaEcho, areaEchoOf } from '@/domain/area'
import { displayOperators } from '@/domain/scope'
import { boundsLabelJa, hasBounds, type ValueBounds } from '@/domain/metrics/bounds'

/** rank_by_column_page RPC の1行（生）。 */
export type RankRawRow = {
  readonly grp: string
  readonly stationName: string
  readonly prefecture: string
  readonly value: number
  readonly flagValue: number | null
  readonly rank: number
  /** 起点からの距離（m・近傍で絞ったときだけ・2026-10-08 B2）。 */
  readonly distM?: number
}

/** 絞り込み条件（省略時は絞らない）。散布の GrowthOptions と対になる（260801）。 */
export type RankingOptions = {
  readonly operators?: readonly string[]
  /** 会社の表示名（`operators` と同じ順・261008 L4）。無ければ会社名のまま。 */
  readonly operatorLabels?: readonly string[]
  readonly routes?: readonly string[]
  readonly routeTypes?: readonly number[]
  /** 路線（運行系統・名前つき・261008 L2）。絞り込みは DB 側、ここは応答へ載せて題に使う。 */
  readonly lines?: readonly LineRef[]
  /** 市区町村・範囲・近傍（261008 B2）。絞り込みは DB 側、ここは応答へ載せて題に使う。 */
  readonly area?: AreaEcho
  /** 行の注意の印：印のある駅（grp）と印の意味（`load.ts` が引く・2026-11-25・`notice.ts`）。 */
  readonly notice?: { readonly noticeJa: string; readonly grps: ReadonlySet<string> }
  /**
   * 値の添え書き（grp → 「208件・平均築31.2年」・`load.ts` が引く・2026-12-12・`metrics/companions.ts`）。添え書きのある駅の行だけ
   * `noteJa` を持つ。
   */
  readonly notes?: ReadonlyMap<string, string>
  /** 値の範囲（指標の単位・2026-12-11）。範囲があるときだけ応答に載せる。 */
  readonly bounds?: ValueBounds
  /** 範囲の外の駅の数（DB が数える）。 */
  readonly outOfBounds?: number
  /** 並べ方。近い順のときだけ応答に載せる（値の順の応答は以前と同じ形）。 */
  readonly sort?: RankSort
}

/** 注意の印（印のある行があるときだけ、応答に印の意味を載せる）。 */
function noticeJaOf(rows: readonly RankRawRow[], options: RankingOptions): { noticeJa?: string } {
  const notice = options.notice
  if (notice === undefined || !rows.some((row) => notice.grps.has(row.grp))) return {}
  return { noticeJa: notice.noticeJa }
}

/** 範囲と、範囲の外の駅の数（範囲を指定したときだけ）。 */
function boundsOf(
  options: RankingOptions,
  entry: CatalogEntry,
): Pick<RankingResponse, 'bounds' | 'outOfBoundsCount'> {
  const bounds = options.bounds
  if (bounds === undefined || !hasBounds(bounds)) return {}
  return {
    bounds: { min: bounds.min, max: bounds.max, labelJa: boundsLabelJa(bounds, entry) ?? '' },
    outOfBoundsCount: options.outOfBounds ?? 0,
  }
}

/** 起点からの距離（m と言い方・近傍で絞ったときだけ）。 */
function distanceOf(distM: number | undefined): { distM?: number; distanceJa?: string } {
  return distM === undefined ? {} : { distM, distanceJa: distanceLabel(distM) }
}

/** 値の添え書き（添え書きのある駅だけ）。 */
function noteOf(grp: string, options: RankingOptions): { noteJa?: string } {
  const note = options.notes?.get(grp)
  return note === undefined ? {} : { noteJa: note }
}

export function buildRanking(
  metricKey: string,
  prefectures: readonly string[],
  order: Order,
  rows: readonly RankRawRow[],
  total: number,
  offset: number,
  options: RankingOptions = {},
): RankingResponse {
  const entry = requireEntry(metricKey)
  const signed = entry.kind === 'growth' || entry.kind === 'error'
  return {
    metric: { key: entry.key, labelJa: entry.labelJa, unit: entry.unit },
    prefectures: [...prefectures],
    operators: [...(options.operators ?? [])],
    operatorLabels: displayOperators(options.operators ?? [], options.operatorLabels),
    routes: [...(options.routes ?? [])],
    routeTypes: [...(options.routeTypes ?? [])],
    lines: [...(options.lines ?? [])],
    ...areaEchoOf(options.area),
    order,
    offset,
    total,
    rows: rows.map((row) => ({
      rank: row.rank,
      grp: row.grp,
      name: row.stationName,
      prefecture: row.prefecture,
      value: row.value,
      formatted: formatNumber(row.value, entry.format, { signed }),
      flagged: row.flagValue === 1,
      ...distanceOf(row.distM),
      ...noteOf(row.grp, options),
      ...(options.notice?.grps.has(row.grp) === true ? { noticed: true as const } : {}),
    })),
    ...noticeJaOf(rows, options),
    ...boundsOf(options, entry),
    ...(options.sort === 'distance' ? { sort: 'distance' as const } : {}),
  }
}

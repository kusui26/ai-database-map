/**
 * ドメイン：順位表を**一続きで**作る（取得 → 注意の印 → 組み立て・2026-11-25・計画書 261122 §8.2）。
 *
 * このファイルだけが非純粋（DB を読む）。共通 API（`/api/ranking`）と AI のツール（`rankStations`・MCP の `rank_stations`）は
 * ここを 1 回呼ぶだけでよい——往復の順番と回数を呼び出し側に持たせると、画面とチャットで別の答えになりうる（駅詳細の
 * `stations/load.ts` と同じ作法）。往復は順位の 1 回と、注意の印を出す指標（`notice.ts`）か値に添え書きのある指標
 * （`metrics/companions.ts`・70㎡換算の件数と平均築年数・2026-12-12）だけ、並んだ駅（100 駅まで）の値を 1 回（`dataset_rows`）。
 */

import { datasetRows, rankByColumn, type RankRow, type StationFilter } from '@/db/queries'
import { type Order, type RankingResponse, type RankSort } from '@/shared/api'
import { requireEntry } from '@/shared/catalog'
import { storedBoundsOf, type ValueBounds } from '@/domain/metrics/bounds'
import { companionNotes, companionOf } from '@/domain/metrics/companions'
import { rankingNoticeOf, referenceNoticeOf } from './notice'
import { buildRanking, type RankingOptions } from './presenter'

/**
 * 順位表の 1 ページの取り方。範囲（`bounds`）は指標の単位の、利用者の言う値（2026-12-11・不動産 PR-3）——画面に出る値で比べる
 * 閾値（`domain/metrics/bounds.ts`）にするのはここ。並べ方の省略は値の順。
 */
export type RankingPage = {
  readonly order: Order
  readonly limit: number
  readonly offset: number
  readonly excludeLowN: boolean
  readonly bounds?: ValueBounds
  readonly sort?: RankSort
}

type StationValues = Awaited<ReturnType<typeof datasetRows>>

/** フラグの立っている駅。 */
function flaggedIn(
  values: StationValues,
  grps: readonly string[],
  flagKey: string,
): ReadonlySet<string> {
  return new Set(grps.filter((grp) => values[grp]?.[flagKey] === 1))
}

/** 範囲の無い取り方（値の順・範囲なし）。 */
const NO_BOUNDS: ValueBounds = { min: null, max: null }

/**
 * 並んだ駅の注意の印（フラグが立っている駅と印の意味）と、値の添え書き（件数と平均築年数）。どちらも使わない指標・駅が
 * 無いときは引かない。使うときも値は 1 回で引く。
 */
async function rowExtrasOf(
  metricKey: string,
  rows: readonly RankRow[],
): Promise<Pick<RankingOptions, 'notice' | 'notes'>> {
  const notice = rankingNoticeOf(requireEntry(metricKey))
  const companion = companionOf(metricKey)
  const keys = [...(notice === null ? [] : [notice.flagKey]), ...(companion?.keys ?? [])]
  if (keys.length === 0 || rows.length === 0) return {}
  const grps = rows.map((row) => row.grp)
  const values = await datasetRows(grps, keys)
  return {
    ...(notice === null
      ? {}
      : { notice: { noticeJa: notice.noticeJa, grps: flaggedIn(values, grps, notice.flagKey) } }),
    ...(companion === null ? {} : { notes: companionNotes(companion, values) }),
  }
}

/** 指標・絞り込み・ページ → 順位表（題に使う絞り込みの名前は `options`）。 */
export async function loadRanking(
  metricKey: string,
  prefectures: readonly string[],
  filter: StationFilter,
  page: RankingPage,
  options: RankingOptions = {},
): Promise<RankingResponse> {
  const bounds = page.bounds ?? NO_BOUNDS
  const sort = page.sort ?? 'value'
  const stored = storedBoundsOf(bounds, requireEntry(metricKey).format)
  const { rows, total, outOfBounds } = await rankByColumn(metricKey, filter, {
    ...page,
    bounds: stored,
    sort,
  })
  const extras = await rowExtrasOf(metricKey, rows)
  return buildRanking(metricKey, prefectures, page.order, rows, total, page.offset, {
    ...options,
    ...extras,
    bounds,
    sort,
    outOfBounds,
  })
}

/**
 * AI に返す順位：2025 年の人口が参考値の駅の行に、注意の印を付ける（`referenceNoticeOf`・2026-12-24・261222 PR-3）。画面と共通 API の
 * 順位は変えない。印を持たない指標は引かず、印のある駅が無ければ元のまま返す。
 */
export async function withReferenceMarks(response: RankingResponse): Promise<RankingResponse> {
  const notice = referenceNoticeOf(requireEntry(response.metric.key))
  const grps = response.rows.map(({ grp }) => grp)
  if (notice === null || grps.length === 0) return response
  const marked = flaggedIn(await datasetRows(grps, [notice.flagKey]), grps, notice.flagKey)
  if (marked.size === 0) return response
  return {
    ...response,
    noticeJa: notice.noticeJa,
    rows: response.rows.map((row) =>
      marked.has(row.grp) ? { ...row, noticed: true as const } : row,
    ),
  }
}

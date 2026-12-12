/**
 * ドメイン：**よく行く場所**（起点の駅）からの色分けの条件（純関数・2026-12-12・不動産 PR-4・`docs/261210_user_feedback_real_estate.md` §5）。
 *
 * 新しい状態を別に持たない（§5.7）：よく行く場所は、色分けの条件（`?color&colorIn&colorMax`・`colorStations` と同じもの）のエリアが
 * 「起点の駅から N m」（`near:<grp>@<m>`）1 つだけのとき。地図の札・同心円・起点の印は、この形のときに出る。AI が「竹橋から 5km の
 * 人口」で色分けしたときも同じ札になる（§5.2）。
 *
 * - 「よく行く場所にする」：中古マンション（70㎡換算）で起点から 30km（§10 の小さな決め）。いまの色分けが同じ指標の、起点の駅からの
 *   色分けなら、半径と上限を保って起点だけ替える（勤め先を替えても、決めた条件で見比べられる）
 * - 半径を替えても上限は保つ。指標の単位の上限は、指標を替えれば意味が変わるので、指標を替える操作（エリアの図など）は上限を持ち越さない
 * - 上限の ± の刻みは、そのエリアの値の桁で決める（大手町から 30km の 70㎡換算なら 500 万円・§5.3）。刻みはエリアの段から決め、
 *   押すたびに変えない（＋ と − が行って戻る）
 * - チャット・MCP の順位表からも同じ状態を開く（`originColoringOfRanking`・2026-12-12・PR-5・§5.1 の 3 つ目の入口）
 */

import { type RankingResponse } from '@/shared/api'
import { formatAreaRef, parseAreaRef } from '@/shared/area-ref'
import { type StationColoring, type StationLegend } from '@/shared/area-summary'
import { DEFAULT_ORIGIN_RADIUS_M, ORIGIN_METRIC_KEY } from '@/shared/constants'

/** 起点の駅と半径（m）。 */
export type ColoringOrigin = { readonly grp: string; readonly withinM: number }

/** 色分けの条件のエリアが起点の駅から N m 1 つだけなら、その起点と半径（ほかは null）。 */
export function originOf(coloring: StationColoring | null): ColoringOrigin | null {
  if (coloring === null || coloring.areas.length !== 1) return null
  const [area] = coloring.areas
  const parsed = area === undefined ? null : parseAreaRef(area)
  if (parsed === null || !parsed.ok || parsed.ref.type !== 'near') return null
  return { grp: parsed.ref.grp, withinM: parsed.ref.withinM }
}

/** 起点の駅から N m のエリアの文字列（`near:<grp>@<m>`）。 */
function nearArea(grp: string, withinM: number): string {
  return formatAreaRef({ type: 'near', grp, withinM })
}

/**
 * 「よく行く場所にする」の色分け：中古マンション（70㎡換算）で起点から 30km。いまの色分けが同じ指標の起点の色分けなら、
 * 半径と上限を保って起点だけ替える。
 */
export function originColoring(grp: string, current: StationColoring | null): StationColoring {
  const origin = current?.metricKey === ORIGIN_METRIC_KEY ? originOf(current) : null
  const withinM = origin?.withinM ?? DEFAULT_ORIGIN_RADIUS_M
  const max = origin === null ? undefined : current?.max
  return {
    metricKey: ORIGIN_METRIC_KEY,
    areas: [nearArea(grp, withinM)],
    ...(max === undefined ? {} : { max }),
  }
}

/** この駅がいまの色分けの起点か（駅の詳細の「よく行く場所にする」を押した状態で出す）。 */
export function isOriginOf(coloring: StationColoring | null, grp: string): boolean {
  return originOf(coloring)?.grp === grp
}

/** 起点からの半径を替える（指標と上限は保つ）。起点の色分けでなければそのまま。 */
export function withOriginRadius(coloring: StationColoring, withinM: number): StationColoring {
  const origin = originOf(coloring)
  return origin === null ? coloring : { ...coloring, areas: [nearArea(origin.grp, withinM)] }
}

/** 上限を替える（null＝外す）。 */
export function withMax(coloring: StationColoring, max: number | null): StationColoring {
  const base = { metricKey: coloring.metricKey, areas: coloring.areas }
  return max === null ? base : { ...base, max }
}

/** 順位表の絞り込みが、起点の駅から N m だけか（都道府県・会社・路線・事業者種別・市区町村・範囲のどれも無い）。 */
function filtersOnlyNear(response: RankingResponse): boolean {
  const { prefectures, operators, routes, routeTypes, lines, municipality, bbox } = response
  const lists: readonly (readonly unknown[])[] = [prefectures, operators, routes, routeTypes, lines]
  return lists.every((list) => list.length === 0) && (municipality ?? '') === '' && bbox === null
}

/** 順位表の起点と半径 → 色分けのエリアの文字列（エリアの形で言えなければ null）。 */
function nearAreaOfRanking(response: RankingResponse): string | null {
  const { near } = response
  if (near === null || near.grp === '') return null
  const area = nearArea(near.grp, near.radiusM)
  return parseAreaRef(area).ok ? area : null
}

/**
 * 順位表 → 地図に開く色分け（2026-12-12・不動産 PR-5・計画 §5.1・§7.1）。起点の駅から N m だけで絞り、値の範囲か近い順を使った
 * 順位表（「会社は大手町。30km 以内で、70㎡換算 6,000 万円以下の駅を近い順に」）は、「よく行く場所にする」と同じ形の状態——同じ指標・
 * 同じ起点と半径・同じ上限の色分け——を開く。地図に札・同心円・起点の印が出て、MCP の `render_map` も同じものを描く。
 *
 * ほかの絞り込みを併せた順位表は、色分けのエリアで同じ駅の集合を言えないので開かない（今までどおり上位の駅を強調する）。範囲も
 * 近い順も無い順位表（「竹橋から 5km で地価の高い駅」）も今までどおり。色分けに下限は無い（上限だけを持ち越す）。
 */
export function originColoringOfRanking(response: RankingResponse): StationColoring | null {
  if (response.bounds === undefined && response.sort !== 'distance') return null
  if (!filtersOnlyNear(response)) return null
  const area = nearAreaOfRanking(response)
  if (area === null) return null
  return withMax({ metricKey: response.metric.key, areas: [area] }, response.bounds?.max ?? null)
}

// --- 上限の ± ---------------------------------------------------------------------------------

/** 「切りのよい数」の頭（1・2・5・10 × 10 の何乗）。 */
const NICE_MANTISSAS = [1, 2, 5, 10] as const
/** 刻みはエリアの値の桁のおよそ 1/10（大手町から 30km の真ん中の段 4,900 万円なら 500 万円）。 */
const STEP_PER_REFERENCE = 10
/** 浮動小数の割り算の端数を吸う幅（刻みの数で）。 */
const STEP_EPSILON = 1e-9

/**
 * x にいちばん近い「切りのよい数」（1・2・5 × 10^k・比で近いもの＝対数で近いもの）。490 → 500・1,200 → 1,000・1,500 → 2,000。
 * x が 0 以下なら null。「x 以下で最大」にすると、490 が 200 になり、大手町から 30km の刻みが 200 万円になる（計画は 500 万円）。
 */
export function niceStepNear(x: number): number | null {
  if (!(x > 0) || !Number.isFinite(x)) return null
  const power = 10 ** Math.floor(Math.log10(x))
  const distance = (mantissa: number): number => Math.abs(Math.log10(x / (mantissa * power)))
  const best = NICE_MANTISSAS.reduce((a, b) => (distance(b) < distance(a) ? b : a))
  return best * power
}

/**
 * 上限の物差し：そのエリアの値の真ん中あたり（真ん中の段の下の端・無ければほかの段の端）。色分けしなかった（段が無い）ときは null。
 */
export function boundReferenceOf(legend: StationLegend): number | null {
  const middle = legend.classes[Math.floor(legend.classes.length / 2)]
  const candidates = [middle?.lower, ...legend.classes.flatMap((cls) => [cls.lower, cls.upper])]
  return candidates.find((value): value is number => typeof value === 'number' && value > 0) ?? null
}

/** ± の刻み（物差しの 1/10 にいちばん近い切りのよい数・大手町から 30km の 70㎡換算は 500 万円）。 */
export function boundStepOf(reference: number | null): number | null {
  return reference === null ? null : niceStepNear(reference / STEP_PER_REFERENCE)
}

/** 空の上限から ± を押したときの始まり（物差しを刻みに乗せた値）。 */
export function boundStartOf(reference: number, step: number): number {
  return Math.max(step, Math.round(reference / step) * step)
}

/** ＋：いまの値より大きい、次の刻み（6,007 → 6,500）。 */
export function stepUp(value: number, step: number): number {
  return (Math.floor(value / step + STEP_EPSILON) + 1) * step
}

/** −：いまの値より小さい、前の刻み（6,007 → 6,000）。刻み 1 つより下へは行かない（0 以下は「1 駅も無い」だけ）。 */
export function stepDown(value: number, step: number): number {
  return Math.max(step, (Math.ceil(value / step - STEP_EPSILON) - 1) * step)
}

/**
 * 打った上限を読む（全角・3 桁区切り・前後の空白を許す）。空は「指定なし」（null）。数でなければ undefined（打ち直してもらう）。
 */
export function parseBoundInput(text: string): number | null | undefined {
  const normalized = text.normalize('NFKC').replace(/[,\s]/g, '')
  if (normalized === '') return null
  if (!/^\d+(\.\d+)?$/.test(normalized)) return undefined
  return Number(normalized)
}

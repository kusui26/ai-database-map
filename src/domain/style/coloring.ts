/**
 * ドメイン：色分けの応答（`GET /api/stations/classes`）→ **描く印と凡例の言葉**（純関数・2026-10-11 B5c・
 * `docs/261001_fix_user_feedback_ui.md` §6.12.6）。
 *
 * Web 地図（MapLibre）と地図レポート（`render_map`・Leaflet）が同じ規則で描く。段・色・言葉はサーバが決めたものを写すだけで、
 * ここで分け直さない（分け方は `classify.ts` の 1 か所）。
 *
 * - 段のある駅：段の色。⚠ の参考値：灰色（凡例の「参考値（⚠）」）
 * - 色分けしなかった（値のある駅が 5 未満・値が 1 種類など）：色を付けず**強調**（アクセントの色）で出す——
 *   色分けしていないのに、色分けしたように見せない
 * - どの印にも濃い縁を付ける（淡い色が地図の地色や浸水の面に沈まない）。大きさは一定（乗降客数で変えない＝色を読みやすく）
 * - 上限より高い駅（`aboveMax`・2026-12-12・不動産 PR-4）：段はそのまま持つが、**段の色では描かない**（描く側が白い小さな輪にする）。
 *   水準の色は淡いほど小さい値なので、段の色を薄くすると「安い駅」に見える——形と大きさを落として退かせる（計画 §5.4）
 * - ホバーの文：値と段（上限より高い駅は値と「6,000 万円より高い」）・値の添え書き（件数と平均築年数）・起点からの距離（直線）
 */

import {
  type StationClassesResponse,
  type StationColoring,
  type StationLegend,
} from '@/shared/area-summary'
import { ACCENT_COLOR } from '@/shared/constants'

/** 印の縁（slate-900）。 */
export const COLORED_STROKE_COLOR = '#0f172a'

/**
 * 上限より高い駅の印（2026-12-12・不動産 PR-4）：**白い小さな輪**（中は白・縁は slate-400 の細い線）。段の色は使わない。
 * 地図の層と凡例の見本が同じ値を使う。
 *
 * 灰色の点にしなかったのは、参考値（⚠・#9ca3af の塗った円）と色で見分けられないから。薄い灰色は、下に描くふだんの駅の点と
 * 重なって ⚠ の灰色に近づく（dataviz の検証でふつうの見え方の差 ΔE 6.9・15 未満は不合格・2026-12-12）。どの濃さの灰色も、
 * ⚠ の灰色か淡い段の色（#c7e9b4）のどちらかに近づくので、**形**（塗った円か輪か）と大きさで分ける——計画 §5.4 の
 * 「形と大きさを落とす」。中を白で塗るので、下のふだんの駅の点も隠れる。
 */
export const ABOVE_MAX_FILL = '#ffffff'
export const ABOVE_MAX_STROKE = '#94a3b8'

/** 段のある駅・⚠ の参考値・色分けしなかった駅（強調）。 */
export type ColoredStationKind = 'class' | 'flagged' | 'plain'

export type ColoredStation = {
  readonly grp: string
  readonly kind: ColoredStationKind
  readonly color: string
  /** 段の名前（「25,000〜32,000 人」「参考値（⚠）」）。色分けしなかった駅は null。 */
  readonly classLabelJa: string | null
  /** 駅の値（「31,640 人」「+7.2%」）。 */
  readonly valueJa: string
  /** 上限より高い駅の言い方（「6,000 万円より高い」・その駅だけ）。あれば段の色で描かない。 */
  readonly aboveLabelJa?: string
  /** 値の添え書き（「208件・平均築31.0年」・70㎡換算の駅だけ）。 */
  readonly noteJa?: string
  /** 起点の駅からの距離（「大手町から 6.4km（直線）」・エリアが起点の駅から N m 1 つだけのとき）。 */
  readonly distanceJa?: string
}

/** 応答全体で決まる、駅の印の言い方の材料（上限より高いときの言い方・起点の駅の名前）。 */
type StationContext = {
  readonly aboveLabelJa: string | null
  readonly originLabelJa: string | null
}

/** 応答 → 印の材料。起点は同心円が 1 つ（エリアが起点の駅から N m 1 つだけ）のときだけ。 */
function contextOf(response: StationClassesResponse): StationContext {
  const rings = response.rings ?? []
  const origin = rings.length === 1 ? (rings[0]?.origin.labelJa ?? null) : null
  return { aboveLabelJa: response.limit?.aboveLabelJa ?? null, originLabelJa: origin }
}

/** 駅の添え書き・距離・上限より高いこと（あるものだけ）。 */
function extrasOf(
  station: StationClassesResponse['stations'][number],
  context: StationContext,
): Pick<ColoredStation, 'aboveLabelJa' | 'noteJa' | 'distanceJa'> {
  const above = station.aboveMax === true ? context.aboveLabelJa : null
  const { originLabelJa } = context
  const distance =
    originLabelJa === null || station.distanceJa === undefined
      ? null
      : `${originLabelJa}から ${station.distanceJa}（直線）`
  return {
    ...(above === null ? {} : { aboveLabelJa: above }),
    ...(station.noteJa === undefined ? {} : { noteJa: station.noteJa }),
    ...(distance === null ? {} : { distanceJa: distance }),
  }
}

/** 色分けしたか（段を作れなかったときは、理由を持って段が空）。 */
export function isColored(legend: StationLegend): boolean {
  return legend.reasonJa === null && legend.classes.length > 0
}

/** 駅 1 つの印（段の index が凡例に無いときは参考値と同じ灰色に倒す——黙って消さない）。 */
function coloredStationOf(
  legend: StationLegend,
  station: StationClassesResponse['stations'][number],
  context: StationContext,
): ColoredStation {
  const base = { grp: station.grp, valueJa: station.valueJa, ...extrasOf(station, context) }
  if (!isColored(legend)) return { ...base, kind: 'plain', color: ACCENT_COLOR, classLabelJa: null }
  const cls = station.cls === null ? undefined : legend.classes[station.cls]
  if (cls === undefined) {
    return {
      ...base,
      kind: 'flagged',
      color: legend.flagged.color,
      classLabelJa: legend.flagged.labelJa,
    }
  }
  return { ...base, kind: 'class', color: cls.color, classLabelJa: cls.labelJa }
}

/** 応答 → 描く印（並びは応答のまま）。 */
export function coloredStations(response: StationClassesResponse): readonly ColoredStation[] {
  const context = contextOf(response)
  return response.stations.map((station) => coloredStationOf(response.legend, station, context))
}

/**
 * ホバーの 2 行目（「31,640 人・25,000〜32,000 人」「+35.2%・参考値（⚠）」）。上限より高い駅は段の代わりに「6,000 万円より高い」
 * （段の色で描いていないので、段の名前を出すと色と食い違う）。
 */
export function coloredStationDetailJa(station: ColoredStation): string {
  const tail = station.aboveLabelJa ?? station.classLabelJa
  return tail === null ? station.valueJa : `${station.valueJa}・${tail}`
}

/** Web の地図のホバーの 2 行目から下（値と段・添え書き・起点からの距離。あるものだけ）。 */
export function coloredStationLinesJa(station: ColoredStation): readonly string[] {
  return [coloredStationDetailJa(station), station.noteJa, station.distanceJa].filter(
    (line): line is string => line !== undefined,
  )
}

/** エリアの駅の数（値のある駅〔段・参考値〕＋値の無い駅）。 */
export function coloringStationCount(response: StationClassesResponse): number {
  return response.stations.length + response.legend.missingCount
}

/** どこの駅を色分けしたか（「神奈川県横浜市の 137 駅」・2 つ以上は「…・…の 189 駅（合わせて 1 つの物差し）」）。 */
export function coloringScopeJa(response: StationClassesResponse): string {
  const count = coloringStationCount(response)
  const names = response.areaLabelsJa.join('・')
  const together = response.areaLabelsJa.length > 1 ? '（合わせて 1 つの物差し）' : ''
  return `${names}の ${count.toLocaleString('en-US')} 駅${together}`
}

/** 凡例の「参考値（⚠）」の行に添える説明。 */
export const FLAGGED_NOTE_JA = '母数が小さいなど。段に入れていない'

/**
 * 凡例の下に添える注意（Web の凡例と地図レポートの「読むときの注意」が同じ文を出す）。
 * 色は**駅ごとの値**で、エリア全体の値ではない（駅の円は重なる・§6.12.5）。
 */
export function coloringNotesJa(response: StationClassesResponse): readonly string[] {
  const { legend } = response
  const missing =
    legend.missingCount === 0 ? [] : [`値の無い ${legend.missingCount} 駅は描いていない。`]
  if (!isColored(legend)) {
    return [
      legend.reasonJa ?? '色分けしていない。',
      '駅は色を付けずに強調して出している。',
      ...missing,
    ]
  }
  return [
    `色は駅ごとの値（${legend.titleJa}）を、このエリアの駅どうしで比べて分けたもの。エリア全体の値ではない。`,
    ...(legend.meaningJa === null ? [] : [legend.meaningJa]),
    ...missing,
  ]
}

/**
 * 同じ色分けの条件か（どちらも無し・指標とエリアの並びと上限が同じ）。同じ条件を URL に書き直さないために使う
 * （上限は 2026-12-12・不動産 PR-4。上限だけ替えたときも書き直す）。
 */
export function sameColoring(a: StationColoring | null, b: StationColoring | null): boolean {
  if (a === null || b === null) return a === b
  return (
    a.metricKey === b.metricKey &&
    a.max === b.max &&
    a.areas.length === b.areas.length &&
    a.areas.every((area, index) => area === b.areas[index])
  )
}

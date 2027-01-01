/**
 * チャットの送信に同送する地図の文脈（純関数・2026-10-08 L3）。
 *
 * - 選択中の駅と半径（P8e）：「この駅」「ここ」を解決する
 * - 地図で選んだ地点（`selectedPoint`＝[経度, 緯度]・2026-12・`docs/261128_fix_PLAN_app_description.md` §7.2 ②-2）：
 *   「ここ」「この場所」を、駅ではないその地点に解決する。駅と地点は同時に選ばない（駅があれば駅だけを送る）。
 *   地点にも地図の半径を添える——AI が地点の周りを数える円の、言われなかったときの半径（2026-12-09・
 *   `docs/261208_PLAN_point_area.md` §7.1。地点のカードの「このまわり」と同じ半径）。検索で選んだ町丁目の代表点なら、その町丁目の
 *   コード（`selectedTown`）も添える——AI の円と呼び名が「日吉本町三丁目の代表点」になる（§9・PR-5）
 * - 地図の表示範囲（`bbox`・丸め済み・パネルに隠れていない部分）：同じ名前の路線（「中央線」＝JR・大阪メトロ）を決める。
 *   「このあたり」の質問の範囲にもなる（2026-10-09 B3）
 *
 * - バスの画面（`/bus`）を開いているときだけ、そのことと、開いているまち（`bus`・2027-01-01・PR-4）：「このまち」を解決する
 *
 * どれも無ければ何も送らない（以前の送信と同じ形）。
 */

import { mapPointToTuple, type MapPoint } from '@/shared/map-point'
import { viewportToTuple, type Viewport } from '@/shared/viewport'

/** `sendMessage` の第 2 引数（無ければ undefined）。 */
export type ChatSendOptions = { readonly body: Readonly<Record<string, unknown>> } | undefined

/** 選択中の駅、無ければ選んだ地点（どちらも無ければ空）。町丁目は、地点がその代表点のときだけ呼び手が渡す。 */
function selection(
  grp: string | null,
  radiusM: number,
  point: MapPoint | null,
  townCode: string | null,
): Readonly<Record<string, unknown>> {
  if (grp !== null) return { selectedGrp: grp, radiusM }
  if (point === null) return {}
  const town = townCode === null ? {} : { selectedTown: townCode }
  return { selectedPoint: mapPointToTuple(point), radiusM, ...town }
}

/** バスの画面の様子（開いているまちのコード・全国なら null）。バスの画面でなければ、これごと null。 */
export type BusSending = { readonly municipality: string | null }

export function chatBody(
  grp: string | null,
  radiusM: number,
  viewport: Viewport | null,
  point: MapPoint | null = null,
  townCode: string | null = null,
  bus: BusSending | null = null,
): ChatSendOptions {
  const range = viewport === null ? {} : { bbox: viewportToTuple(viewport) }
  const screen = bus === null ? {} : { bus }
  const body = { ...selection(grp, radiusM, point, townCode), ...range, ...screen }
  return Object.keys(body).length === 0 ? undefined : { body }
}

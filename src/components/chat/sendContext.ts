/**
 * チャットの送信に同送する地図の文脈（純関数・2026-10-08 L3）。
 *
 * - 選択中の駅と半径（P8e）：「この駅」「ここ」を解決する
 * - 地図で選んだ地点（`selectedPoint`＝[経度, 緯度]・2026-12・`docs/261128_fix_PLAN_app_description.md` §7.2 ②-2）：
 *   「ここ」「この場所」を、駅ではないその地点に解決する。駅と地点は同時に選ばない（駅があれば駅だけを送る）
 * - 地図の表示範囲（`bbox`・丸め済み・パネルに隠れていない部分）：同じ名前の路線（「中央線」＝JR・大阪メトロ）を決める。
 *   「このあたり」の質問の範囲にもなる（2026-10-09 B3）
 *
 * どれも無ければ何も送らない（以前の送信と同じ形）。
 */

import { mapPointToTuple, type MapPoint } from '@/shared/map-point'
import { viewportToTuple, type Viewport } from '@/shared/viewport'

/** `sendMessage` の第 2 引数（無ければ undefined）。 */
export type ChatSendOptions = { readonly body: Readonly<Record<string, unknown>> } | undefined

/** 選択中の駅、無ければ選んだ地点（どちらも無ければ空）。 */
function selection(
  grp: string | null,
  radiusM: number,
  point: MapPoint | null,
): Readonly<Record<string, unknown>> {
  if (grp !== null) return { selectedGrp: grp, radiusM }
  return point === null ? {} : { selectedPoint: mapPointToTuple(point) }
}

export function chatBody(
  grp: string | null,
  radiusM: number,
  viewport: Viewport | null,
  point: MapPoint | null = null,
): ChatSendOptions {
  const range = viewport === null ? {} : { bbox: viewportToTuple(viewport) }
  const body = { ...selection(grp, radiusM, point), ...range }
  return Object.keys(body).length === 0 ? undefined : { body }
}

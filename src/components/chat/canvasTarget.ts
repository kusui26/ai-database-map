/**
 * 「直近の回答をキャンバスに出すべきか」を決める純関数（260802）。
 *
 * 散布・ランキングだけがキャンバスの対象。駅詳細は `selectStation` で
 * **右ドロワーが自動で開く**ため対象外（docs/260802_ai_chat_canvs.md §4）。
 * エリアも対象外（2026-10-15 B5e）——答えの主役は地図の色分けで、図を自動で開くと地図を覆う（⤢ で開く・`presentation.ts`）。
 * 地図に「よく行く場所」の色分けを開いた順位表（`mapFirst`・2026-12-12・不動産 PR-5）も同じ理由で対象外。
 *
 * `key` は「どの回答の、どの条件か」を表す。呼び出し側は**この key が変わったときだけ**
 * 適用することで、(1) 初期表示では出さない (2) ストリーミング中に同じ図で開き直さない
 * (3) ユーザーが閉じたあと勝手に開き直さない、を同時に満たす（§5）。
 */

import {
  type PanelPromotion,
  type RankingPromotion,
  type ScatterPromotion,
} from '@/shared/promotion'
import { type ChatUIMessage } from './types'
import { buildPanelGroups } from './panelGroups'
import { mapResponseOf, panelPromotionsOf } from './messageParts'

/** 回答のたびにキャンバスへ自動で出す図（散布・ランキング）。 */
type AutoOpenPromotion = RankingPromotion | ScatterPromotion

export type CanvasTarget = {
  /** 回答 ID ＋ 条件。同じ図なら同じ値になる。 */
  readonly key: string
  readonly promotion: AutoOpenPromotion
}

/** キャンバスへ自動で出す昇格か（駅詳細は右ドロワー、エリアと地図が主役の順位表は ⤢ が担当する）。 */
function isCanvasKind(promotion: PanelPromotion | null): promotion is AutoOpenPromotion {
  if (promotion === null) return false
  if (promotion.kind === 'scatter') return true
  return promotion.kind === 'ranking' && promotion.mapFirst !== true
}

/**
 * 直近のアシスタント応答からキャンバスの表示対象を求める（無ければ null）。
 * 応答に複数の図があるときは**最後のもの**を採る（assemble は 詳細 → ランキング → 散布 の順で並べる）。
 */
export function canvasTargetOf(messages: readonly ChatUIMessage[]): CanvasTarget | null {
  const message = [...messages].reverse().find((candidate) => candidate.role === 'assistant')
  if (message === undefined) return null

  const response = mapResponseOf(message.parts)
  if (response === null) return null

  const groups = buildPanelGroups(response.panels, panelPromotionsOf(message.parts))
  const promotions = groups.map((group) => group.promotion).filter(isCanvasKind)
  const promotion = promotions[promotions.length - 1]
  if (promotion === undefined) return null

  return { key: `${message.id}:${JSON.stringify(promotion)}`, promotion }
}

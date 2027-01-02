/**
 * `/api/chat` が画面へ送るパート（図・⤢ の条件・答えのあとの候補・本文・だれが書いた文か）。ふだんの回（`app/api/chat/route.ts`）と
 * バスの質問の回（`ai/bus/turn.ts`）が、同じ送り方をする。
 */

import { type UIMessageStreamWriter } from 'ai'
import { type AnswerOrigin } from '@/shared/answer-origin'
import { mapResponseSchema } from '@/shared/protocol'
import { panelPromotionsSchema } from '@/shared/promotion'
import { answerSuggestionsSchema } from '@/shared/suggestions'
import { assemble, promotionsFor, suggestionsFor } from './assemble'
import { type ChatUIMessage } from './tools'
import { type ToolEffect } from './types'

export type ChatWriter = UIMessageStreamWriter<ChatUIMessage>

/**
 * data-map パートの固定 id。ツール成功のたびに同じ id で上書きし、
 * 最後の完全版が権威になる（部分成果の先出し・fail-soft）。
 */
const MAP_PART_ID = 'map'

/** data-promotions（⤢ の条件・パネルと同じ並び）の固定 id。data-map と一緒に上書きする。 */
const PROMOTIONS_PART_ID = 'promotions'

/** data-suggestions（答えのあとの候補・2026-12）の固定 id。候補があるときだけ送る。 */
const SUGGESTIONS_PART_ID = 'suggestions'

/** data-origin（だれが書いた文か・バスの答えだけ・2027-01-01）と、サーバが送る本文の固定 id。 */
const ORIGIN_PART_ID = 'origin'
const TEXT_PART_ID = 'answer'

/**
 * 図（data-map）と、その ⤢ の条件（data-promotions）を送る。条件は図を生んだ副産物から作る
 * （`assemble.ts` の `promotionsFor`）——画面がツール呼び出しとの照合で推し量らないように。
 * 条件を先に送り、図だけが条件の無いまま描かれる瞬間を作らない。
 * 答えのあとの候補（アプリの案内のときの、できること 4 つの代表の質問）も、同じく副産物から作って送る（`suggestionsFor`）。
 */
export function writeMap(writer: ChatWriter, effects: readonly ToolEffect[], text: string): void {
  const promotions = panelPromotionsSchema.parse(promotionsFor(effects))
  writer.write({ type: 'data-promotions', id: PROMOTIONS_PART_ID, data: promotions })
  const suggestions = answerSuggestionsSchema.parse(suggestionsFor(effects))
  if (suggestions.length > 0) {
    writer.write({ type: 'data-suggestions', id: SUGGESTIONS_PART_ID, data: suggestions })
  }
  writer.write({
    type: 'data-map',
    id: MAP_PART_ID,
    data: mapResponseSchema.parse(assemble(effects, text)),
  })
}

/** サーバが決めた本文を送る（照合の済んだ文・データから作った文）。 */
export function writeAnswer(writer: ChatWriter, text: string, origin: AnswerOrigin): void {
  writer.write({ type: 'text-start', id: TEXT_PART_ID })
  writer.write({ type: 'text-delta', id: TEXT_PART_ID, delta: text })
  writer.write({ type: 'text-end', id: TEXT_PART_ID })
  writer.write({ type: 'data-origin', id: ORIGIN_PART_ID, data: origin })
}

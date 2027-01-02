/**
 * チャットメッセージの parts から本文・地図応答を取り出す純関数（260802）。
 *
 * 吹き出しの描画（`ChatMessage`）とキャンバスの自動表示（`canvasTarget`）が
 * **同じ読み取り方**をするよう 1 か所にまとめる（.claude/CLAUDE.md §3 DRY）。
 */

import { answerOriginSchema, type AnswerOrigin } from '@/shared/answer-origin'
import { panelPromotionsSchema, type PanelPromotions } from '@/shared/promotion'
import { type MapResponse } from '@/shared/protocol'
import { answerSuggestionsSchema, type AnswerSuggestions } from '@/shared/suggestions'
import { type ChatUIMessage } from './types'

type Part = ChatUIMessage['parts'][number]

/** text パートを連結する。 */
export function textOf(parts: readonly Part[]): string {
  return parts
    .filter((part) => part.type === 'text')
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join('')
}

/**
 * 最後の data-map（MapResponse）を取り出す。
 * ストリーミング中は段階的に上書きされるため、**最後のもの**が最新の状態。
 */
export function mapResponseOf(parts: readonly Part[]): MapResponse | null {
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = parts[index]
    if (part !== undefined && part.type === 'data-map') return part.data
  }
  return null
}

/** 中身を信用しないパーツの最小の形（data パートの中身は確かめてから使う）。 */
type UncheckedPart = { readonly type: string; readonly data?: unknown }

/**
 * 最後の data-promotions（⤢ の条件・パネルと同じ並び）。data-map と同じく段階的に上書きされる。
 * 形が合わなければ空（＝⤢ を出さない。推し量った条件で開くより安全）。
 */
export function panelPromotionsOf(parts: readonly UncheckedPart[]): PanelPromotions {
  const part = [...parts].reverse().find((candidate) => candidate.type === 'data-promotions')
  const parsed = panelPromotionsSchema.safeParse(part?.data ?? [])
  return parsed.success ? parsed.data : []
}

/** バスの答えの文を、だれが書いたか（`data-origin`・2027-01-01・PR-4）。ほかの答え・形の合わない値では null（何も出さない）。 */
export function answerOriginOf(parts: readonly UncheckedPart[]): AnswerOrigin | null {
  const part = parts.findLast((candidate) => candidate.type === 'data-origin')
  const parsed = answerOriginSchema.safeParse(part?.data)
  return parsed.success ? parsed.data : null
}

/**
 * 直前の答えが開いた、バスの地図のまち（`showMunicipality` のコード・2027-01-01・PR-4）。まちに限らない答えなら null。
 * 答えのあとの候補には、まちの名前が入っていない（開いているまちのこと）ので、ほかのまちへ移ったら出さないために見る。
 */
export function answeredTownOf(messages: readonly Pick<ChatUIMessage, 'parts'>[]): string | null {
  const actions = mapResponseOf(messages.at(-1)?.parts ?? [])?.mapActions ?? []
  return actions.find((action) => action.type === 'showMunicipality')?.code ?? null
}

/** 中身を信用しないメッセージの最小の形（parts だけを読む）。 */
type UncheckedMessage = { readonly parts: readonly UncheckedPart[] }

/**
 * **直前の答え**（会話の最後のメッセージ）に付いてきた候補（`data-suggestions`・2026-12）。前の答えの候補は見ない。
 * 最後が利用者の質問（答えを待っている間。質問は data パートを持たない）・候補の無い答え・形の合わない値では空
 * （＝いつもの候補を出す）。
 */
export function answerSuggestionsOf(messages: readonly UncheckedMessage[]): AnswerSuggestions {
  const parts = messages.at(-1)?.parts ?? []
  const part = [...parts].reverse().find((candidate) => candidate.type === 'data-suggestions')
  const parsed = answerSuggestionsSchema.safeParse(part?.data ?? [])
  return parsed.success ? parsed.data : []
}

/**
 * 吹き出しに出す本文。**モデルの本文が無いときは、サーバが用意した一文に倒す**。
 *
 * サーバは本文が空で終わったターン（打ち切り・本文なしの正常終了）に、状況を言う一文を
 * data-map の `messages` に載せている（`assemble.ts` の `textOrFallback`・fail-soft F2）。
 * ところが画面は text パートしか描いておらず、**その一文が一度も表示されていなかった**
 * ——打ち切りでは本文もエラーも出ず、利用者には無言に見えた（2026-09-25 に判明）。
 */
export function displayTextOf(parts: readonly Part[]): string {
  const streamed = textOf(parts)
  if (streamed.length > 0) return streamed
  return mapResponseOf(parts)?.messages.at(-1)?.text ?? ''
}

/**
 * バスの答えの文を、だれが書いたか（チャットのデータパート `data-origin`・2027-01-01・PR-4・`docs/transit_data.md` §12.4）。
 *
 * - `data`：サーバが、元のデータの値から直接作った文（決まった質問・AI が止まっているとき）
 * - `read`：AI が質問を読んで、まちと条件を決め、文と表はサーバが元のデータの値から作ったもの（条件をつけた下書き・AI の文が照合に
 *   合わなかったとき）。読み違えていないかは、表の「条件」で確かめられる
 * - `ai`：AI が書き、文の中の数字を、渡した値と照らして合っていたもの
 *
 * 画面は、答えの下に小さく出す。ほかの質問の答えには付かない。画面に届いた値は、この形で確かめてから使う。
 */

import { z } from 'zod'

export const answerOriginSchema = z.enum(['data', 'read', 'ai'])
export type AnswerOrigin = z.infer<typeof answerOriginSchema>

export const ANSWER_ORIGIN_LABELS_JA: Readonly<Record<AnswerOrigin, string>> = {
  data: '元のデータから直接作った答え',
  read: 'AI が質問を読み、元のデータから直接作った答え',
  ai: 'AI の答え・数字は元のデータと照合済み',
}

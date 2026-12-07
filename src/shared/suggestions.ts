/**
 * 答えのあとに出す候補（チャットのデータパート `data-suggestions`・2026-12・`docs/261128_fix_PLAN_app_description.md` §6.4）。
 *
 * サーバが副産物から決め（`ai/assemble.ts` の `suggestionsFor`）、画面はそのまま押せるチップにする（`chat/SuggestionChips.tsx`）。
 * いまはアプリの案内（「このアプリで何ができますか？」）のときだけで、できること 4 つの代表の質問が入る。
 * 画面に届いた値は信用せず、この形で確かめてから使う（`data-map` と同じ防御）。
 */

import { z } from 'zod'

/** 候補の数の上限（チップが 2 行に収まる程度）。 */
export const MAX_ANSWER_SUGGESTIONS = 6

export const answerSuggestionsSchema = z.array(z.string().min(1)).max(MAX_ANSWER_SUGGESTIONS)
export type AnswerSuggestions = z.infer<typeof answerSuggestionsSchema>

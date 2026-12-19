/**
 * 答えのあとに出す候補（チャットのデータパート `data-suggestions`・2026-12・`docs/261128_fix_PLAN_app_description.md` §6.4）。
 *
 * サーバが副産物から決め（`ai/assemble.ts` の `suggestionsFor`）、画面はそのまま押せるチップにする（`chat/SuggestionChips.tsx`）。
 * いまはアプリの案内（「このアプリで何ができますか？」）のときだけで、できること 4 つの質問が入る——何も選んでいない回は代表の例、
 * 駅・地点を選んでいる回は「この駅…」「この場所…」（2026-12-19・`docs/261219_user_feedback_chat_station_bug.md` §7）。
 * 画面に届いた値は信用せず、この形で確かめてから使う（`data-map` と同じ防御）。質問を送ったあとに選択が変わったら、画面は出さない
 * （`SuggestionChips.tsx` の `liveAnswerSuggestions`）。
 */

import { z } from 'zod'

/** 候補の数の上限（チップが 2 行に収まる程度）。 */
export const MAX_ANSWER_SUGGESTIONS = 6

export const answerSuggestionsSchema = z.array(z.string().min(1)).max(MAX_ANSWER_SUGGESTIONS)
export type AnswerSuggestions = z.infer<typeof answerSuggestionsSchema>

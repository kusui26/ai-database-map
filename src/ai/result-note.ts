/**
 * 道具の結果に、その回だけの断り方を添える（純関数・2026-12・`docs/261128_fix_PLAN_app_description.md` §7.2）。
 *
 * 住所の問い（②-1・`address-question.ts`）と、地図で選んだ地点の問い（②-2・`selected-point.ts`）で同じ形を使う：
 * 結果に断り方の欄（`addressNote`・`pointNote`）を足し、**答え方（answerGuide）を持つ結果は、その先頭にも同じ括弧の 1 文**を置く。
 * 断り方の欄だけでは、答え方を持つ道具（駅周辺のプロフィール）の回に、夕方の Gemini が答え方をなぞって断りを落とした
 * （4 回中 3 回・2026-12-06）。答え方の先頭に置いて 7 回中 7 回。
 */

/** 添える断り方：欄の名前・中身・答え方の先頭に置く 1 文。 */
export type ResultNote = {
  readonly key: string
  readonly noteJa: string
  readonly guideLeadJa: string
}

/** 中身を確かめていない、キーで読めるオブジェクト。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 答え方の欄を持つ結果なら、その先頭に括弧の 1 文を置く（持たない結果に答え方を足さない）。 */
function guideWithLead(
  result: Record<string, unknown>,
  leadJa: string,
): { readonly answerGuide?: string } {
  const { answerGuide } = result
  return typeof answerGuide === 'string' ? { answerGuide: `${leadJa}${answerGuide}` } : {}
}

/** 道具の結果に断り方を添える。オブジェクトでない結果と、失敗（`error`）の結果はそのまま返す。 */
export function withResultNote<T>(result: T, note: ResultNote): T {
  if (!isRecord(result) || 'error' in result) return result
  return { ...result, ...guideWithLead(result, note.guideLeadJa), [note.key]: note.noteJa }
}

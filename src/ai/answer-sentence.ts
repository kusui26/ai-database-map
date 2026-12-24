/**
 * 答えに入れる 1 文の渡し方（純関数・**AI だけに渡す**・2026-12-24・`docs/261222_PLAN_population_2025_update.md` §19.3・§20）。
 *
 * **条件と置き場所を先に言い、答えに入れる文だけを「」に入れる**。手順で書く（「…と言い、…と添える」）と手順ごと答えに写す回があり、
 * 文のあとに条件を続けても（「…を聞かれたら、最初にそう答える。」）条件ごと写した。答えにそのまま写しても合うように、文は ですます で書く。
 */

/** 「◯◯」を聞かれたときに、答えの最初に書かせる 1 文。 */
export function firstSentenceJa(askedJa: string, sentenceJa: string): string {
  return `「${askedJa}」を聞かれたら、答えの最初に次の 1 文を書く：「${sentenceJa}」`
}

/** どの答えでも、終わりに添えさせる 1 文。 */
export function lastSentenceJa(sentenceJa: string): string {
  return `答えの終わりに、次の 1 文をそのまま添える：「${sentenceJa}」`
}

/**
 * AI の文を出せないときの答え（2027-01-01・PR-4）：AI が止まっている（無料枠の上限・時間切れ・障害）か、書いた文が照合に合わなかった。
 *
 * 質問の言葉から、まちの名前と、聞いていそうなこと（一覧・下書き・先の年）を読み、サーバの文と表で答える。まちが分からなければ、
 * AI を使わずに答えられる質問を候補に出す。
 */

import { loadTransitNation } from '@/domain/transit/nation'
import { municipalityRows } from '@/domain/transit/search'
import { placeNameIn } from '@/domain/transit/place'
import { answerBus, type BusAnswer, type BusAsk, type BusAsker, type BusView } from './answer'
import { BUSY_EN, nationEn, UNSURE_EN, WHICH_PLACE_EN } from './english'
import { plainAnswer } from './place-answer'
import { nationFollowUpsJa } from './suggestions'

/** AI が止まっているときの、はじめの文。 */
const BUSY_JA =
  'いま、AI が答えられません（無料で使える回数の上限か、混み合っている可能性があります）。'
/** AI の文を出せなかったときの、はじめの文。 */
const UNSURE_JA = 'この聞き方には、うまく答えられませんでした。'

/** 言葉から、聞いていそうなことを読む。 */
const DRAFT = /下書き|たたき台|候補|リスト|一覧を(?:作|出)|調査/
const FUTURE = /20[345]\d|将来|これから|この先|今後/

function viewOf(question: string): BusView {
  const text = question.normalize('NFKC')
  if (DRAFT.test(text)) return 'draft'
  return FUTURE.test(text) ? 'outlook' : 'districts'
}

function askFrom(question: string, placeJa: string | null): BusAsk {
  const view = viewOf(question)
  return { view, placeJa, year: null, query: {} }
}

/** 文の頭に、わけを添える。 */
function withLead(leadJa: string, leadEn: string, answer: BusAnswer): BusAnswer {
  return {
    ...answer,
    sentencesJa: [leadJa, ...answer.sentencesJa],
    english: `${leadEn} ${answer.english}`,
  }
}

/** まちの分からない質問への答え（AI を使わずに答えられる質問を勧める）。 */
async function withoutPlace(leadJa: string, leadEn: string): Promise<BusAnswer> {
  const nation = await loadTransitNation()
  return plainAnswer(
    [leadJa, 'まちの名前を選ぶと、地区の一覧や下書きは、AI を使わずにすぐ出せます。'],
    nationFollowUpsJa(),
    `${leadEn} ${nation === null ? WHICH_PLACE_EN : nationEn(nation)}`,
  )
}

/** `busy` は、AI が止まっているとき（書いた文が合わなかったのではなく）。 */
export async function fallbackAnswer(
  question: string,
  asker: BusAsker,
  busy: boolean,
): Promise<BusAnswer> {
  const lead = busy ? BUSY_JA : UNSURE_JA
  const leadEn = busy ? BUSY_EN : UNSURE_EN
  const placeJa = placeNameIn(question, await municipalityRows())
  if (placeJa === null && asker.openCode === null) return withoutPlace(lead, leadEn)
  const answer = await answerBus(askFrom(question, placeJa), asker)
  const next = busy
    ? '代わりに、データから分かることをお見せします。'
    : 'データから分かることは、次のとおりです。'
  return withLead(`${lead}${next}`, leadEn, answer)
}

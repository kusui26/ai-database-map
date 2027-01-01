/**
 * AI の文を出せないときの答え（2027-01-01・PR-4）：AI が止まっている（無料枠の上限・時間切れ・障害）か、書いた文が照合に合わなかった。
 *
 * 質問の言葉から、まちと地区の名前・決まった言い方の条件（`spoken-query.ts`）・聞いていそうなこと（一覧・下書き・先の年）を読み、サーバの
 * 文と表で答える。**条件を読み切れなければ、絞っていないことを、はじめに言う**——黙ってまちの全部を出すと、聞かれた条件で絞ったように
 * 見える。まちが分からなければ、AI を使わずに答えられる質問を候補に出す。
 */

import { loadTransitNation } from '@/domain/transit/nation'
import { municipalityRows } from '@/domain/transit/search'
import { placeNamesIn } from '@/domain/transit/place'
import { type DistrictQuery } from '@/shared/transit'
import { answerAt, type BusAnswer, type BusAsker, type BusView, generalFollowUps } from './answer'
import { type AskedPlace, askedPlaceOf, townAt } from './asked-place'
import { BUSY_EN, nationEn, townEn, UNSURE_EN, WHICH_PLACE_EN } from './english'
import { namesOfTown } from './facts'
import { hintsFor } from './hints'
import { namedAmong } from './names'
import { plainAnswer } from './place-answer'
import { spokenQueryOf } from './spoken-query'
import { askedOfPlaceJa, nationFollowUpsJa } from './suggestions'

/** はじめの文（日本語・英語）。 */
type Lead = { readonly ja: string; readonly en: string }
/** AI が止まっているとき。 */
const BUSY: Lead = {
  ja: 'いま、AI が答えられません（無料で使える回数の上限か、混み合っている可能性があります）。',
  en: BUSY_EN,
}
/** AI の文を出せなかったとき。 */
const UNSURE: Lead = { ja: 'この聞き方には、うまく答えられませんでした。', en: UNSURE_EN }

/** 言葉から、聞いていそうなことを読む。 */
const DRAFT = /下書き|たたき台|候補|リスト|一覧を(?:作|出)|調査/
const FUTURE = /20[345]\d|将来|これから|この先|今後/

function viewOf(text: string): BusView {
  if (DRAFT.test(text)) return 'draft'
  return FUTURE.test(text) ? 'outlook' : 'districts'
}

/** よく聞かれること（数え方・廃止の予定・色の意味…）なら、用意してある文で答える。まちの数を並べても、聞かれたことの答えにならない。 */
async function topicAnswer(
  question: string,
  lead: Lead,
  asker: BusAsker,
): Promise<BusAnswer | null> {
  const nation = await loadTransitNation()
  if (nation === null) return null
  const open = asker.openCode === null ? null : await townAt(asker.openCode)
  const values = { town: open?.municipality ?? null, nation, hasSpot: false }
  const { linesJa } = await hintsFor(question, values)
  if (linesJa.length === 0) return null
  const answer = plainAnswer(
    [...linesJa],
    await generalFollowUps('method', asker),
    open === null ? nationEn(nation) : townEn(open.municipality),
  )
  return withLead(`${lead.ja}代わりに、分かることをお答えします。`, lead.en, answer)
}

/** 読めた条件と、何をお見せするかの文。 */
type Understood = { readonly query: DistrictQuery; readonly nextJa: string }

/** 質問に出てくる地区の名前（路線や会社の名前の一部は取らない）。 */
function districtsSaid(text: string, place: AskedPlace, names: readonly string[]): string[] {
  if (place.kind !== 'town') return []
  const rest = names.reduce((left, name) => left.replaceAll(name, '／'), text)
  const said = namedAmong(rest, [namesOfTown(place.town.municipality)])
  return [...new Set(said.flatMap(({ kind, nameJa }) => (kind === 'district' ? [nameJa] : [])))]
}

/** 1 つのまちに決まらなかったとき（合計・聞き返し）。条件は、区を選び直してもらう候補と、「絞る前の数です」という断りに使う。 */
function understoodOfWhole(text: string, place: AskedPlace, names: readonly string[]): Understood {
  const query = spokenQueryOf(text, names)
  const isDropped = query === null && place.kind === 'area'
  return {
    query: query ?? {},
    nextJa: isDropped ? '代わりに、質問の条件では絞らずに、全体のことをお見せします。' : '',
  }
}

function understoodOf(text: string, place: AskedPlace, names: readonly string[]): Understood {
  if (place.kind !== 'town') return understoodOfWhole(text, place, names)
  // よそのまちと同じ名前の地区（福山市の「田尻町」）は、まちの名前を探すときに見つかっている
  const districts =
    place.districtJa === null ? districtsSaid(text, place, names) : [place.districtJa]
  if (districts.length > 0) {
    const named = districts.map((each) => `「${each}」`).join('と')
    return { query: { districts }, nextJa: `代わりに、${named}について、データから答えます。` }
  }
  const query = spokenQueryOf(text, names)
  return query === null
    ? { query: {}, nextJa: '代わりに、質問の条件では絞らずに、まち全体のことをお見せします。' }
    : { query, nextJa: '代わりに、データから作った答えをお見せします。' }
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
async function withoutPlace(lead: Lead): Promise<BusAnswer> {
  const nation = await loadTransitNation()
  return plainAnswer(
    [lead.ja, 'まちの名前を選ぶと、地区の一覧や下書きは、AI を使わずにすぐ出せます。'],
    nationFollowUpsJa(),
    `${lead.en} ${nation === null ? WHICH_PLACE_EN : nationEn(nation)}`,
  )
}

/** まちを 2 つ以上聞かれたときの答え（1 つずつなら、AI を使わずに出せる。1 つだけを黙って答えない）。 */
function oneByOne(lead: Lead, names: readonly string[], view: BusView): BusAnswer {
  return plainAnswer(
    [lead.ja, 'まちを 1 つずつなら、AI を使わずにすぐ出せます。'],
    names.map((name) => askedOfPlaceJa({ view, query: {} }, name)),
    `${lead.en} ${WHICH_PLACE_EN}`,
  )
}

/** `busy` は、AI が止まっているとき（書いた文が合わなかったのではなく）。 */
export async function fallbackAnswer(
  question: string,
  asker: BusAsker,
  busy: boolean,
): Promise<BusAnswer> {
  const [lead, text] = [busy ? BUSY : UNSURE, question.normalize('NFKC')]
  const topic = await topicAnswer(question, lead, asker)
  if (topic !== null) return topic
  const names = placeNamesIn(text, await municipalityRows())
  const [placeJa = null, ...others] = names
  if (others.length > 0) return oneByOne(lead, names, viewOf(text))
  const place = await askedPlaceOf(placeJa, asker.openCode)
  if (place.kind === 'unsaid') return withoutPlace(lead)
  const { query, nextJa } = understoodOf(text, place, names)
  const ask = { view: viewOf(text), placeJa, year: null, query }
  return withLead(`${lead.ja}${nextJa}`, lead.en, await answerAt(place, ask, asker))
}

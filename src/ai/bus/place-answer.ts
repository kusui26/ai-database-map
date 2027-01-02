/**
 * まちが 1 つに決まらなかったときの答え（2027-01-01・PR-4）：どのまちかを聞く・同じ名前のまちを並べる・政令指定都市と都道府県は合計を言う・
 * 見つからない。どれもサーバの文をそのまま出す（AI に推測で選ばせない）。
 */

import { type TransitMunicipalityListRow } from '@/db/transit'
import { conditionsJa } from '@/domain/transit/district-conditions'
import { DISTRICT_ORDER_LABELS_JA } from '@/domain/transit/district-order'
import { aboutPeopleJa, afterWordJa, peopleJa, shareJa } from '@/domain/transit/numbers'
import { callNameOf, type TransitArea } from '@/domain/transit/place'
import { cityOfWard } from '@/shared/municipality'
import { MAX_ANSWER_SUGGESTIONS } from '@/shared/suggestions'
import { type BusEffect } from '@/ai/types'
import { type BusAnswer } from './answer'
import { WHICH_PLACE_EN } from './english'
import { generalFacts, ofTown } from './facts'
import { type AskedShape, askedOfPlaceJa } from './suggestions'

/** 文の中に並べるまちの名前の数の上限。 */
const NAMES_MAX = 12
/** 例に出すまち（市や会社の案内と照らして選んだ例・`docs/transit_data.md` §11.1）。 */
const EXAMPLES_JA: readonly string[] = ['土佐清水市', '島田市', '横浜市港北区', '西東京市']

/** 地区の一覧を聞く形（聞かれたことの形が分からないときの候補）。 */
export const LIST_SHAPE: AskedShape = { view: 'districts', query: {} }

/** 表も地図も動かさない、サーバの文だけの答え（ほかのまちと一緒に聞かれたのなら、AI がまとめる）。 */
export function plainAnswer(
  sentencesJa: readonly string[],
  suggestionsJa: readonly string[],
  english: string = WHICH_PLACE_EN,
): BusAnswer {
  const effect: BusEffect = {
    ...{ kind: 'bus', code: null, districtJa: null, panel: null },
    suggestionsJa,
  }
  const facts = generalFacts(sentencesJa)
  return { sentencesJa, notesJa: [], guideJa: null, english, facts, effect, final: 'alone' }
}

/** まちを言われていないし、開いてもいない。 */
export function whichPlaceAnswer(): BusAnswer {
  return plainAnswer(
    [
      `どのまちのことですか？市区町村の名前を入れて聞いてください（例：${EXAMPLES_JA.join('・')}）。`,
    ],
    EXAMPLES_JA.map((nameJa) => askedOfPlaceJa(LIST_SHAPE, nameJa)),
  )
}

/** 地区の名前だけで聞かれたのかもしれないとき（どのまちの地区かが分からないと、探せない）。 */
const WITH_TOWN_JA =
  '地区の名前なら、市区町村の名前も一緒に入れてください（例：土佐清水市の中浜）。'

export function notFoundAnswer(askedJa: string): BusAnswer {
  return plainAnswer(
    [
      `「${askedJa}」という市区町村は見つかりませんでした。`,
      `市区町村の名前で聞いてください（例：${EXAMPLES_JA.join('・')}）。${WITH_TOWN_JA}`,
    ],
    EXAMPLES_JA.map((nameJa) => askedOfPlaceJa(LIST_SHAPE, nameJa)),
  )
}

/** 名前の一部だけが当たるまち（1 つでも、そのまちのことだと決めない）。 */
export function nearAnswer(
  askedJa: string,
  rows: readonly TransitMunicipalityListRow[],
  ask: AskedShape,
): BusAnswer {
  const labels = rows.map(({ label }) => label)
  return plainAnswer(
    [
      `「${askedJa}」という市区町村は見つかりませんでした。名前の似たまちは、${namesJa(labels)}です。`,
      WITH_TOWN_JA,
    ],
    labels.slice(0, MAX_ANSWER_SUGGESTIONS).map((label) => askedOfPlaceJa(ask, label)),
  )
}

/** 名前を並べる（多ければ途中まで）。 */
function namesJa(names: readonly string[]): string {
  const shown = names.slice(0, NAMES_MAX).join('・')
  return names.length > NAMES_MAX ? `${shown}ほか` : shown
}

/** 同じ名前のまちがいくつもある（人口の多い順に並べる。1 路線だけの人の数では並べない）。 */
export function manyAnswer(
  askedJa: string,
  rows: readonly TransitMunicipalityListRow[],
  ask: AskedShape,
): BusAnswer {
  const labels = [...rows].sort((a, b) => b.people - a.people).map(({ label }) => label)
  const which = labels.length === 2 ? 'どちら' : 'どれ'
  return plainAnswer(
    [`「${askedJa}」に当たるまちは、${namesJa(labels)}があります。${which}のことですか？`],
    labels.map((label) => askedOfPlaceJa(ask, label)),
  )
}

/** まちを並べて聞かれたとき（1 つの表に、いくつものまちは混ぜない）。 */
export function severalAnswer(
  rows: readonly TransitMunicipalityListRow[],
  ask: AskedShape,
): BusAnswer {
  const labels = rows.map(({ label }) => label)
  return plainAnswer(
    [`まちごとに、1 つずつ見られます（${namesJa(labels)}）。どのまちから見ますか？`],
    labels.slice(0, MAX_ANSWER_SUGGESTIONS).map((label) => askedOfPlaceJa(ask, label)),
  )
}

/** 合計の人数の書き方（都道府県は、路線の分け方で動くので、おおよその数）。 */
function areaPeopleJa({ kind, one }: TransitArea): string {
  return kind === 'prefecture' ? aboutPeopleJa(one) : peopleJa(one)
}

/** 中のまちの数の言い方。政令指定都市は区ごとに数えているので、そう言う（神奈川県は 58 だが、市町村は 33）。 */
function countJa({ kind, municipalities }: TransitArea): string {
  if (kind === 'city') return `${municipalities.length} の区`
  return municipalities.some(({ name }) => cityOfWard(name) !== null)
    ? `政令指定都市は区ごとで、${municipalities.length} に分けています`
    : `${municipalities.length} の市区町村`
}

/** 中のまちごとに見られるもの（聞かれたこと）。 */
function whatJa({ view, query }: AskedShape): string {
  const conditions = conditionsJa(query)
  if (conditions !== null) return `条件（${conditions}）に合う地区`
  if (view === 'draft') return '候補の一覧'
  if (view === 'outlook') return '先の年の推計'
  return query.order === undefined
    ? '地区の一覧'
    : `地区の一覧（${DISTRICT_ORDER_LABELS_JA[query.order]}）`
}

/** 合計の文。条件をつけて聞かれたら、**絞る前の数だと言う**（「日曜に来ない地区は？」に、全部の人の数だけを答えない）。 */
function totalJa(area: TransitArea, { query }: AskedShape): string {
  const { nameJa, people, one } = area
  const total = `${nameJa}の全体では、駅まで 1km より遠く、歩いて行けるバスが 1 路線だけの場所に${afterWordJa(areaPeopleJa(area))}が住んでいます（人口の ${shareJa(one, people)}）。`
  return conditionsJa(query) === null ? total : `${total}これは、条件で絞る前の数です。`
}

/** 政令指定都市・東京 23 区・都道府県：合計と、その中のまち。順位は言わない。条件や並べ方を言われたら、その答え方を先に言う。 */
export function areaAnswer(
  area: TransitArea,
  ask: AskedShape,
  rows: readonly TransitMunicipalityListRow[],
): BusAnswer {
  const { kind, nameJa, municipalities } = area
  const unit = kind === 'city' ? '区' : '市区町村'
  const bySize = [...municipalities].sort((a, b) => b.people - a.people)
  const which = `${whatJa(ask)}は、${unit}ごとに見られます（${countJa(area)}）。どの${unit}を見ますか？`
  const asksMore = conditionsJa(ask.query) !== null || ask.query.order !== undefined
  const answer = plainAnswer(
    [
      ...(asksMore ? [which, totalJa(area, ask)] : [totalJa(area, ask), which]),
      ...(kind === 'prefecture'
        ? ['まちどうしの順位は、路線の分け方が会社によって違うため、出していません。']
        : []),
    ],
    bySize
      .slice(0, MAX_ANSWER_SUGGESTIONS)
      .map((row) => askedOfPlaceJa(ask, callNameOf(row, rows))),
  )
  return { ...answer, facts: ofTown(nameJa, answer.facts) }
}

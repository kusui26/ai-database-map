/**
 * バスの質問 1 つに、サーバが答える（2027-01-01・PR-4・`docs/transit_data.md` §12.3）。
 *
 * AI の道具（`tools.ts`）も、AI を使わない決まった質問（`presets.ts`）も、AI が止まったときの答えも、ここを通る。質問の中身（`BusAsk`）を
 * 渡すと、文・表か図・AI に渡す値を、共通 API と同じ `src/domain/transit/` の値から作る。**AI は、聞かれたことを `BusAsk` に直すだけ。**
 */

import { districtNamed, isNarrowed } from '@/domain/transit/district-conditions'
import { districtListOf } from '@/domain/transit/district-list'
import { leaderJa } from '@/domain/transit/district-sentences'
import { districtsPanel } from '@/domain/transit/district-panel'
import { linesAsked } from '@/domain/transit/line-name'
import { loadTransitNation } from '@/domain/transit/nation'
import { outlookPanel, outlookSentences } from '@/domain/transit/outlook'
import { municipalityRows } from '@/domain/transit/search'
import { callNameOf } from '@/domain/transit/place'
import { type BusPresetId } from '@/shared/bus-questions'
import {
  type DistrictQuery,
  TRANSIT_FUTURE_YEAR,
  type TransitDistrictList,
  type TransitMunicipality,
} from '@/shared/transit'
import { type BusEffect } from '@/ai/types'
import { type AskedPlace, askedPlaceOf, districtsAskedOf, type Town, townAt } from './asked-place'
import { nationEn, townEn } from './english'
import { type Elsewhere, elsewhereOf } from './elsewhere'
import {
  districtFacts,
  type FactLine,
  generalFacts,
  leaderFacts,
  namesOfTown,
  officialFacts,
  ofTown,
  overviewFacts,
  townLineFacts,
  type TownNames,
  withNames,
  yearFacts,
} from './facts'
import {
  areaAnswer,
  manyAnswer,
  nearAnswer,
  notFoundAnswer,
  plainAnswer,
  severalAnswer,
  whichPlaceAnswer,
} from './place-answer'
import { nationOutlookSentences, nationSentences } from './nation-sentences'
import { answeredBy, followUpsJa, nationFollowUpsJa } from './suggestions'
import { PICK_NAMES_JA, unlistedFacts } from './unlisted'

/** 何を答えるか：地区の一覧・候補の下書き・年ごとの推計・まちの内訳・国への届け。 */
export const BUS_VIEWS = ['districts', 'draft', 'outlook', 'overview', 'official'] as const
export type BusView = (typeof BUS_VIEWS)[number]

/** 聞かれたことを、サーバが答えられる形に直したもの。 */
export type BusAsk = {
  readonly view: BusView
  /** 聞かれたまちの名前。言われていなければ null（開いているまち）。 */
  readonly placeJa: string | null
  /** 聞かれた年（推計のとき）。 */
  readonly year: number | null
  readonly query: DistrictQuery
}

/** 聞いている人の画面。 */
export type BusAsker = {
  /** 「このまち」のコード（開いているまちか、選んでいる場所のあるまち）。無ければ null。 */
  readonly openCode: string | null
  /** バスの画面で聞いている（答えたまちが開くので、続けて聞く候補に、まちの名前を入れない）。 */
  readonly onBusScreen: boolean
}

export type BusAnswer = {
  /** 答えの文（そのまま出せる）。 */
  readonly sentencesJa: readonly string[]
  /** 英語の質問で、AI の文を出せないときの文。 */
  readonly english: string
  /** AI に渡す値。 */
  readonly facts: readonly FactLine[]
  /** AI が文を書くときも、落とせない断り（言っていなければ、サーバが足す・`complete.ts`）。 */
  readonly notesJa: readonly string[]
  /** AI への、返り値の使い方（ふつうの使い方なら null）。 */
  readonly guideJa: string | null
  readonly effect: BusEffect
  /**
   * サーバの文をそのまま答えにするか（AI に言い直させないか）：`always` 下書きと先の年の推計（言い直すと、「いまの路線が変わらなかったときの
   * 数」という断りが落ちた）・`alone` まちを聞き返すときと合計（ほかのまちと比べているなら AI がまとめる）・`never` ほか。
   */
  readonly final: 'always' | 'alone' | 'never'
}

/** サーバの文だけで、答えが決まったか。`places` は、質問が挙げているまちの数（2 つなら、2 つとも調べるまで決めない）。 */
export function isSettledBy(answers: readonly BusAnswer[], places: number): boolean {
  if (answers.length === 0 || answers.length < places) return false
  if (answers.every(({ final }) => final === 'always')) return true
  return answers.length === 1 && answers[0]?.final === 'alone'
}

/** ビューごとの、文と値と表・図。 */
type Shown = {
  readonly sentencesJa: readonly string[]
  readonly facts: readonly FactLine[]
  /** 一覧に無い町の名前と、そこに来る路線（照合が、名前の中の数字を値と取り違えないため）。 */
  readonly elsewhere?: Elsewhere['names']
  readonly notesJa?: readonly string[]
  readonly guideJa?: string | null
  readonly panel: BusEffect['panel']
  readonly districtJa?: string | null
}

/** 名前で 1 つの地区を聞かれて、1 つに決まったとき、地図で寄る地区。 */
function focusedDistrict(list: TransitDistrictList, { districts }: DistrictQuery): string | null {
  const [only, ...others] = list.districts
  return districts?.length === 1 && only !== undefined && others.length === 0 ? only.nameJa : null
}

/** 名前で聞かれた地区と路線の値（条件に合う地区が無いときの文は、その地区と路線の、本当の数と本数を言う）。 */
function namedFacts(
  { row, municipality }: Town,
  { districts = [], line }: DistrictQuery,
): FactLine[] {
  const named = municipality.districts.filter(({ nameJa }) =>
    districts.some((part) => districtNamed(nameJa, part)),
  )
  const asked = line === undefined ? [] : linesAsked(row.lines, line)
  const ids = new Set(asked.map(({ id }) => id))
  return [
    ...districtFacts(named),
    ...townLineFacts(municipality.lines.filter(({ id }) => ids.has(id))),
  ]
}

function listFacts(list: TransitDistrictList, { municipality }: Town): FactLine[] {
  const { order, districts } = list
  return [
    ...generalFacts(list.summaryJa),
    // 絞った地区の中での「いちばん」（名前で聞かれた地区の文には入っていないが、AI が言うことがある）
    ...generalFacts(districts.length > 1 ? [leaderJa(order, districts)] : []),
    ...districtFacts(list.districts, municipality.districts),
  ]
}

/** 地区の一覧の見せ方。`sentencesJa` は、一覧に付いた文のうち、聞かれたことに合うもの。 */
function listShown(
  town: Town,
  query: DistrictQuery,
  sentencesOf: (list: TransitDistrictList) => readonly string[],
  draft = false,
): Shown {
  const list = districtListOf(town.row, query)
  const sentencesJa = sentencesOf(list)
  const unlisted = unlistedFacts(town.municipality, query)
  return {
    sentencesJa,
    facts: [
      ...listFacts(list, town),
      ...(list.districts.length === 0 ? namedFacts(town, query) : []),
      ...generalFacts(sentencesJa),
      ...unlisted,
    ],
    notesJa: list.caveatsJa,
    guideJa: unlisted.length === 0 ? null : PICK_NAMES_JA,
    panel: list.districts.length === 0 ? null : districtsPanel(list, query, draft),
    districtJa: focusedDistrict(list, query),
  }
}

/** 地区や条件を絞って、2050 年のほかの年を聞かれたときの断り。 */
function onlyFutureYearJa(year: number | null): string[] {
  return year === null || year === TRANSIT_FUTURE_YEAR
    ? []
    : [
        `地区ごとの推計があるのは ${TRANSIT_FUTURE_YEAR} 年だけなので、${TRANSIT_FUTURE_YEAR} 年の数です。`,
      ]
}

/** これからの人：まち全体なら年ごと、地区や条件を絞って聞かれたら、絞った地区の 2050 年。 */
function outlookShown(town: Town, { query, year }: BusAsk): Shown {
  if (isNarrowed(query)) {
    return listShown(town, query, ({ futureJa }) => [...futureJa, ...onlyFutureYearJa(year)])
  }
  const { municipality } = town
  const sentencesJa = outlookSentences(municipality, year ?? undefined)
  const facts = [...generalFacts(sentencesJa), ...yearFacts(municipality.oneLine.byYear)]
  return { sentencesJa, facts, panel: outlookPanel(municipality) }
}

/** 何を答えるか。地区や条件を言われていれば、まち全体の数ではなく、その地区の一覧で答える。 */
function viewOf({ view, query }: BusAsk): BusView {
  return view === 'overview' && isNarrowed(query) ? 'districts' : view
}

/** ビューごとの答え。 */
function shownOf(town: Town, ask: BusAsk): Shown {
  const { municipality } = town
  switch (viewOf(ask)) {
    case 'districts':
      return listShown(town, ask.query, ({ summaryJa }) => summaryJa)
    case 'draft':
      return listShown(town, ask.query, ({ draftJa }) => draftJa, true)
    case 'outlook':
      return outlookShown(town, ask)
    case 'overview':
      return { sentencesJa: municipality.summaryJa, facts: [], panel: null }
    case 'official': {
      const facts = officialFacts(municipality)
      return {
        sentencesJa: facts.map(({ textJa }) => `${textJa.replace(/。$/, '')}。`),
        facts,
        panel: null,
      }
    }
  }
}

/** まち全体の値（どのビューでも、AI に一緒に渡す：「まちの人口は？」「予約制は？」にも、道具を呼び直さずに答えられる）。 */
export function townFacts(municipality: TransitMunicipality): FactLine[] {
  return [
    ...generalFacts(municipality.summaryJa),
    ...overviewFacts(municipality),
    ...leaderFacts(municipality.districts),
  ]
}

/**
 * ビューごとの答えに、一覧に無い名前で聞かれた、本当にある町のことを足す。聞かれた名前がどれも一覧に当たらなければ、その町のことだけを答える
 * （「見つかりません」とは言わない）。
 */
async function answerShown(town: Town, ask: BusAsk): Promise<Shown> {
  const found = await elsewhereOf(town.municipality, ask.query)
  if (found === null) return shownOf(town, ask)
  const { sentencesJa, facts, names, notesJa, query } = found
  const first = query === null ? null : shownOf(town, { ...ask, query })
  return {
    sentencesJa: [...(first?.sentencesJa ?? []), ...sentencesJa],
    facts: [...(first?.facts ?? []), ...facts],
    elsewhere: names,
    notesJa: [...(first?.notesJa ?? []), ...notesJa],
    panel: first?.panel ?? null,
  }
}

/** 照合に渡す、まちの名前の全部（一覧に無い町を答えたときは、その名前も）。 */
function namesFor({ districts, lines }: TransitMunicipality, { elsewhere }: Shown): TownNames {
  return namesOfTown({
    districts: [...districts, ...(elsewhere?.districts ?? [])],
    lines: [...lines, ...(elsewhere?.lines ?? [])],
  })
}

/** サーバの文をそのまま答えにするビュー。 */
const SERVER_WRITES: ReadonlySet<BusView> = new Set(['draft', 'outlook'])

/** バス停のデータがほとんど無いまちの断り（数より先に言う）。 */
function fewStopsSentences({ fewStopsJa }: TransitMunicipality): readonly string[] {
  return fewStopsJa === null ? [] : [fewStopsJa]
}

/** 1 路線だけの場所が無いまちで、そのわけ（ほかのまちなら null）。 */
export function whyNoneJa({ zeroReason, summaryJa }: TransitMunicipality): string | null {
  return zeroReason === null ? null : summaryJa.slice(1).join('')
}

/** 落とせない断り：バス停のデータの少ないまち・1 路線だけの場所が無いわけ・一覧の数えた範囲。 */
function notesOf(
  municipality: TransitMunicipality,
  shown: Shown,
  view: BusView,
): readonly string[] {
  // 国への届けを聞かれたときは、1 路線だけの場所の話ではない
  const why = view === 'official' ? null : whyNoneJa(municipality)
  return [
    ...fewStopsSentences(municipality),
    ...(why === null ? [] : [why]),
    ...(shown.notesJa ?? []),
  ]
}

async function answerForTown(town: Town, ask: BusAsk, asker: BusAsker): Promise<BusAnswer> {
  const { municipality } = town
  const shown = await answerShown(town, ask)
  const { code, nameJa } = municipality
  return {
    sentencesJa: [...fewStopsSentences(municipality), ...shown.sentencesJa],
    notesJa: notesOf(municipality, shown, ask.view),
    guideJa: shown.guideJa ?? null,
    english: townEn(municipality),
    facts: ofTown(
      nameJa,
      withNames(namesFor(municipality, shown), [...shown.facts, ...townFacts(municipality)]),
    ),
    effect: {
      ...{ kind: 'bus', code, panel: shown.panel, districtJa: shown.districtJa ?? null },
      suggestionsJa: await townFollowUps(answeredBy(ask), town, asker),
    },
    final: SERVER_WRITES.has(ask.view) ? 'always' : 'never',
  }
}

/** まちについて、続けて聞けること。バスの画面では、答えたまちが開くので、まちの名前は入れない。 */
export async function townFollowUps(
  answered: readonly BusPresetId[],
  { row, municipality }: Town,
  { onBusScreen }: BusAsker,
): Promise<string[]> {
  const placeJa = onBusScreen ? null : callNameOf(row, await municipalityRows())
  return followUpsJa(answered, municipality, placeJa)
}

/** まちに限らない質問（全国の値・数え方）に答えたあと、続けて聞けること。まちを開いていれば、そのまちのこと。 */
export async function generalFollowUps(
  answered: BusPresetId | null,
  asker: BusAsker,
): Promise<string[]> {
  const open = asker.openCode === null ? null : await townAt(asker.openCode)
  if (open === null) return nationFollowUpsJa(answered)
  return townFollowUps(answered === null ? [] : [answered], open, asker)
}

/**
 * まちの名前に続いていた地区の名前（「土佐清水市中浜」の「中浜」）か、開いているまちの地区の名前を、条件に足す。地区の名前は、このまちの
 * 地区と比べられる形にそろえる（「東町地区」「島田市東町」→「東町」）。
 */
function withDistrict(ask: BusAsk, town: Town, districtJa: string | null): BusAsk {
  const asked = ask.query.districts ?? (districtJa === null ? undefined : [districtJa])
  if (asked === undefined) return ask
  const districts = districtsAskedOf(asked, town)
  return {
    ...ask,
    query: { ...ask.query, districts: districts.length === 0 ? undefined : [...districts] },
  }
}

/** 全国のことを聞かれたときの答え（値がまだ入っていなければ、まちの名前を聞く）。 */
async function nationAnswer(view: BusView, asker: BusAsker): Promise<BusAnswer> {
  const nation = await loadTransitNation()
  if (nation === null) return whichPlaceAnswer()
  const sentencesJa = view === 'outlook' ? nationOutlookSentences(nation) : nationSentences(nation)
  const id = view === 'outlook' ? 'outlook' : 'nation'
  return plainAnswer(sentencesJa, await generalFollowUps(id, asker), nationEn(nation))
}

/** どこのことかが決まったあとの答え。 */
export async function answerAt(
  place: AskedPlace,
  ask: BusAsk,
  asker: BusAsker,
): Promise<BusAnswer> {
  const askedJa = ask.placeJa ?? ''
  switch (place.kind) {
    case 'town':
      return answerForTown(place.town, withDistrict(ask, place.town, place.districtJa), asker)
    case 'area':
      return areaAnswer(place.area, ask, await municipalityRows())
    case 'many':
      return manyAnswer(askedJa, place.rows, ask)
    case 'several':
      return severalAnswer(place.rows, ask)
    case 'near':
      return nearAnswer(askedJa, place.rows, ask)
    case 'nation':
      return nationAnswer(ask.view, asker)
    case 'none':
      return notFoundAnswer(askedJa)
    case 'unsaid':
      return whichPlaceAnswer()
  }
}

/** 質問に答える。 */
export async function answerBus(ask: BusAsk, asker: BusAsker): Promise<BusAnswer> {
  return answerAt(await askedPlaceOf(ask.placeJa, asker.openCode), ask, asker)
}

/**
 * バスが 1 路線だけの地区の一覧の言い方（純関数・2027-01-01・PR-4）。画面の下書き・AI の答えが、この文をそのまま使う。
 *
 * - `listSentences`：地区を聞かれたときの文（いくつあるか → いちばんの地区 → 分からないもの）
 * - `draftSentences`：国の調査の下調べ用に、候補の下書きを頼まれたときの文
 * - `reasonJa`：下書きの 1 行の「わけ」
 *
 * 地区ごとの数は表に任せ、文は 4 つまでにする（数を並べた長い文は読まれなかった）。「いちばん」は、並べた順のものだけに言う。
 * 下書きの文はもっと短くする——見たいのは表で、携帯では文が長いと表が画面の外へ出る。
 * はじめの文のまちの名前には都道府県を付ける——同じ名前の市区町村（府中市・北区など）を聞かれても、どこの話かが分かるように。
 */

import { type TransitMunicipalityRow } from '@/db/transit'
import {
  type DistrictOrder,
  type DistrictQuery,
  TRANSIT_BASE_YEAR,
  TRANSIT_FUTURE_YEAR,
  type TransitDistrict,
  type TransitDistrictList,
  type TransitPeople,
} from '@/shared/transit'
import { conditionsJa, namedDistrictsJa } from './district-conditions'
import { missingSentences } from './district-missing'
import { declineOf, DISTRICT_ORDER_LABELS_JA, fewestTripsOf } from './district-order'
import { onlyLinesJa, topDistrictJa } from './districts'
import { shortLineNameJa } from './lines'
import { officialShortSentences, zeroSentences } from './municipality'
import { peopleJa, shareJa } from './numbers'

/**
 * 条件で絞った一覧の地区。`wholePeople` は、条件に合う路線の来る所の人だけを数えたときの、地区の全部の人（全部を数えていれば null）。
 */
export type NarrowedDistrict = TransitDistrict & { readonly wholePeople: number | null }
/** 文にする地区（まちの札の地区は、いつも全部を数えている）。 */
export type ToldDistrict = TransitDistrict & Partial<Pick<NarrowedDistrict, 'wholePeople'>>

/** 住む人（四捨五入する前）：いま・2050 年・洪水の浸水想定区域の中。 */
export type ExactPeople = {
  readonly people: number
  readonly people2050: number
  readonly flood: number
}

export type ListFacts = {
  readonly query: DistrictQuery
  readonly conditionsJa: string | null
  readonly order: DistrictOrder
  readonly total: number
  readonly matched: TransitPeople
  /** 数を決めて頼まれたとき（「多い順に 3 つ」）の、はじめからの地区の数と、そこに住む人。全部なら null。 */
  readonly shown: {
    readonly count: number
    readonly people: TransitPeople
    readonly exact: ExactPeople
  } | null
  readonly unknownTrips: number
  /** 条件に合う所に住む人。 */
  readonly exact: ExactPeople
  /** 条件に合う地区の全部（並べた順）。 */
  readonly districts: readonly NarrowedDistrict[]
  /**
   * 条件に合う地区が 1 つも無いとき、**名前（地区か路線）だけで引き直したもの**。「見つからない」のか、あるが条件に合わないのかを
   * 分ける。名前で聞かれていない・名前のほかに条件が無いなら null。
   */
  readonly byName: NamedOnly | null
}

/** 名前だけで引いた地区の、数・住む人・その文。 */
export type NamedOnly = Pick<ListFacts, 'total' | 'matched'> & {
  readonly sentencesJa: readonly string[]
  /** そこに来る路線のうち、条件に合わないものと、本数が分からず比べられないもの（文に書く短い名前）。 */
  readonly unmatchedLinesJa: readonly string[]
  readonly unknownLinesJa: readonly string[]
}

/** 住む人の言い方。地区の一部だけを数えていれば「5,562 人のうち 448 人」。 */
function livingJa({ people, wholePeople = null }: ToldDistrict): string {
  return wholePeople === null
    ? peopleJa(people)
    : `${peopleJa(wholePeople)}のうち ${peopleJa(people)}`
}

/** 平日の本数の言い方（「平日は片道 5 本」「平日は週 2 日・4 本」「平日は分からない」）。 */
function weekdayJa({ weekdayTripsJa }: TransitDistrict): string {
  return /^\d/.test(weekdayTripsJa) ? `平日は片道 ${weekdayTripsJa}` : `平日は${weekdayTripsJa}`
}

// --- いちばんの地区 ------------------------------------------------------------------------

/** 本数の分からない地区があるときの、比べた範囲（「本数の分かる 3 地区の中で、」）。 */
function knownScopeJa(all: readonly TransitDistrict[]): string {
  const known = all.filter((each) => fewestTripsOf(each) !== null).length
  return known === all.length ? '' : `本数の分かる ${known} 地区の中で、`
}

/** 平日の本数で並べたときの、いちばんの地区（本数の分かる地区が 1 つはある）。同じ本数の地区がほかにもあれば、その数を言う。 */
function tripsLeaderJa(
  word: string,
  top: TransitDistrict,
  all: readonly TransitDistrict[],
): string {
  const same = all.filter((each) => each.weekdayTripsJa === top.weekdayTripsJa).length
  const names = same === 1 ? top.nameJa : `${top.nameJa}など ${same} 地区`
  const line = same === 1 ? `・${onlyLinesJa(top.lines)}` : ''
  return `${knownScopeJa(all)}平日の本数がいちばん${word}のは、${names}（${weekdayJa(top)}${line}）です。`
}

/** 「75 歳以上の割合がいちばん高い地区」に挙げる、住む人の下限（1〜2 人の地区の「100%」を、いちばんと言わない）。 */
const SHARE_LEADER_MIN_PEOPLE = 10

/** 75 歳以上の割合がいちばん高い地区。表の先頭が、人のごく少ない地区なら、外したことを言う。 */
function over75LeaderJa(first: ToldDistrict, all: readonly ToldDistrict[]): string {
  const top = all.find(({ people }) => people >= SHARE_LEADER_MIN_PEOPLE) ?? first
  const scope = top === first ? '' : `${SHARE_LEADER_MIN_PEOPLE} 人以上が住む地区の中で、`
  return `${scope}75 歳以上の割合がいちばん高い地区は、${top.nameJa}の ${top.over75.shareJa}（住んでいる人は ${livingJa(top)}）です。`
}

/** 並べ方ごとの、いちばんの地区の文。 */
const LEADERS: Readonly<
  Record<DistrictOrder, (top: ToldDistrict, all: readonly ToldDistrict[]) => string>
> = {
  people: (top) => topDistrictJa(top, livingJa(top)),
  fewPeople: (top) => `人がいちばん少ない地区は、${top.nameJa}の ${livingJa(top)}です。`,
  over75: over75LeaderJa,
  over75People: (top) =>
    `75 歳以上の人がいちばん多い地区は、${top.nameJa}の ${top.over75.peopleJa}（${top.over75.shareJa}・住んでいる人は ${livingJa(top)}）です。`,
  trips: (top, all) => tripsLeaderJa('少ない', top, all),
  mostTrips: (top, all) => tripsLeaderJa('多い', top, all),
  future: (top) =>
    `${TRANSIT_FUTURE_YEAR} 年の推計がいちばん多い地区は、${top.nameJa}の ${peopleJa(top.people2050)}（${TRANSIT_BASE_YEAR} 年は ${livingJa(top)}）です。`,
  decline: (top) =>
    declineOf(top) <= 0
      ? `${TRANSIT_FUTURE_YEAR} 年までに人が減る推計の地区は、見つかりません。`
      : `${TRANSIT_FUTURE_YEAR} 年までに減る人がいちばん多い地区は、${top.nameJa}（${TRANSIT_BASE_YEAR} 年の ${livingJa(top)}から、${TRANSIT_FUTURE_YEAR} 年には ${peopleJa(top.people2050)}）です。`,
  flood: (top) =>
    top.flood === 0
      ? '洪水の浸水想定区域に住む人は、どの地区にも見つかりません。'
      : `洪水の浸水想定区域に住む人がいちばん多い地区は、${top.nameJa}の ${peopleJa(top.flood)}（住んでいる人は ${livingJa(top)}）です。`,
}

/** 並べた一覧の、いちばんの地区の文（`districts` は `order` の順に並べた、1 つ以上の地区）。 */
export function leaderJa(order: DistrictOrder, districts: readonly ToldDistrict[]): string {
  const [top] = districts
  if (top === undefined) throw new Error('地区が 1 つも無い')
  return LEADERS[order](top, districts)
}

/** いちばんの地区の文。条件に合うのが 1 地区だけなら、その地区を言う。 */
function leaderSentences({ order, districts }: ListFacts): string[] {
  const [top, ...others] = districts
  if (top === undefined) return []
  if (others.length > 0) return [leaderJa(order, districts)]
  return [
    `その地区は、${top.nameJa}（${livingJa(top)}・${onlyLinesJa(top.lines)}・${weekdayJa(top)}）です。`,
  ]
}

/** 地区の一部の人だけを数えた地区があるときの断り（同じ地区の人の数が、まちの札の一覧と違って見えるため）。 */
function partlySentences({ districts }: ListFacts): string[] {
  const partly = districts.filter(({ wholePeople }) => wholePeople !== null).length
  if (partly === 0) return []
  const which = districts.length === 1 ? 'この地区' : `このうち ${partly} 地区`
  return [
    `${which}は、場所によって来る路線が違うので、条件に合う路線の来る所の人だけを数えました。`,
  ]
}

// --- いくつあるか ----------------------------------------------------------------------------

/** 本数が分からずに外した地区の断り。 */
function unknownSentences({ unknownTrips }: ListFacts): string[] {
  return unknownTrips === 0
    ? []
    : [
        `本数の分からない地区が ${unknownTrips} か所あり、この中には入っていません（時刻表のオープンデータが見つからないため）。`,
      ]
}

/** 本数で絞った一覧に、週に何日かだけ来る路線の地区があるときの断り（「5 本以下」に「週 2 日・7 本」が入る）。 */
function averageSentences({ query, districts }: ListFacts): string[] {
  const someDays = districts.some(({ weekdayTripsJa }) => /(?:^|／)週/.test(weekdayTripsJa))
  return query.maxTrips !== undefined && someDays
    ? ['週に何日かだけ来る路線は、平日 1 日の平均の本数で比べました。']
    : []
}

/** 本数の順で頼まれたが、本数がどの地区も分からず、人の多い順に並べたときの断り。 */
function orderSentences({ query, order, districts }: ListFacts): string[] {
  return query.order === undefined || query.order === order || districts.length === 0
    ? []
    : [
        '平日の本数は、どの地区も分からないので、人の多い順に並べました（時刻表のオープンデータが見つからないため）。',
      ]
}

/** 何を数えたかの断り（地区の一部だけを数えた地区・平均で比べた本数・本数が分からずに外した地区・頼まれた順に並べられないとき）。 */
export function scopeSentences(facts: ListFacts): string[] {
  return [
    ...partlySentences(facts),
    ...averageSentences(facts),
    ...unknownSentences(facts),
    ...orderSentences(facts),
  ]
}

/** 地区の数と、そこに住む人（割合の分母は、絞っていなければ人口、絞っていれば 1 路線だけの場所の人）。 */
function countSentence(row: TransitMunicipalityRow, facts: ListFacts): string {
  const { conditionsJa, total, matched } = facts
  const { peopleJa: people } = matched
  return conditionsJa === null
    ? `${row.label}では、バスが 1 路線だけの地区は ${total} か所あり、合わせて ${people}が住んでいます（人口の ${shareJa(row.byClass.one, row.people)}）。`
    : `${row.label}で、条件（${conditionsJa}）に合う地区は ${total} か所あり、合わせて ${people}が住んでいます（バスが 1 路線だけの場所に住む人の ${matched.shareJa}）。`
}

/** 数を決めて頼まれたとき（「多い順に 3 つ」）の、はじめからの地区に住む人。 */
function shownSentences({ order, shown }: ListFacts): string[] {
  return shown === null
    ? []
    : [
        `${DISTRICT_ORDER_LABELS_JA[order]}の上から ${shown.count} 地区に住む人は、合わせて ${shown.people.peopleJa}です（1 路線だけの場所に住む人の ${shown.people.shareJa}）。`,
      ]
}

/** 条件に合う地区が 1 つも無いとき。 */
function noMatchSentences(row: TransitMunicipalityRow, facts: ListFacts): string[] {
  const { districts, line } = facts.query
  if (districts !== undefined || line !== undefined) return missingSentences(row, facts)
  return [
    `${row.label}では、条件（${facts.conditionsJa ?? ''}）に合う地区は見つかりませんでした。`,
    ...caveatSentences(facts),
  ]
}

/** 洪水で絞ったか、並べたか。 */
function asksFlood({ query, order }: ListFacts): boolean {
  return query.flood === true || order === 'flood'
}

/** 洪水を聞かれたときの断り（ほかの災害は数えていない・見つからないことは、安全という意味ではない）。 */
export const FLOOD_NOTE_JA =
  '数えたのは洪水だけです。津波・高潮・土砂災害はふくまず、安全という意味ではありません。'
function floodSentences(facts: ListFacts): string[] {
  return asksFlood(facts) ? [FLOOD_NOTE_JA] : []
}

/** 短く言い直すときも落とせない断り（何を数えたか・洪水のほかの災害のこと）。 */
export function caveatSentences(facts: ListFacts): string[] {
  return [...scopeSentences(facts), ...floodSentences(facts)]
}

/** 洪水を聞かれたときの、想定区域の中に住む人。 */
function floodPeopleSentences(facts: ListFacts): string[] {
  const { flood } = facts.exact
  return asksFlood(facts) && Math.round(flood) > 0
    ? [`そのうち、洪水の浸水想定区域の中に住む人は ${peopleJa(flood)}です。`]
    : []
}

/** 名前だけで聞かれた 1 つの地区。 */
function districtSentences(district: TransitDistrict): string[] {
  const { nameJa, people, over75, people2050, lines } = district
  const [only, ...others] = lines
  const trips = only !== undefined && others.length === 0 ? only.trips.textJa : weekdayJa(district)
  return [
    `${nameJa}では、駅まで 1km より遠く、歩いて行けるバスが 1 路線だけの場所に ${peopleJa(people)}が住んでいます（75 歳以上は ${over75.shareJa}）。`,
    `来るのは、${onlyLinesJa(lines)}です（${trips}）。`,
    `${TRANSIT_FUTURE_YEAR} 年の推計は ${peopleJa(people2050)}です。`,
  ]
}

/** いくつかの地区に来る路線（同じ路線は 1 つに）。 */
function linesOfAll(districts: readonly TransitDistrict[]): TransitDistrict['lines'] {
  const byId = new Map(districts.flatMap(({ lines }) => lines).map((line) => [line.id, line]))
  return [...byId.values()]
}

/** 毎日来る路線の本数（「5 本」）か（「週 2 日・8 本」「分からない」ではない）。 */
const DAILY_TRIPS = /^[\d.]+(?= 本$)/

/**
 * いくつかの地区の、平日の本数。毎日来る路線は幅で言い（「平日は片道 3〜6 本」）、そうでない路線は、混ぜずに添える。
 * 毎日来る路線が無ければ、そのまま並べる（「平日は週 2 日・8 本／分からない」）。
 */
function weekdayOfAllJa(districts: readonly TransitDistrict[]): string {
  const parts = [...new Set(districts.flatMap(({ weekdayTripsJa }) => weekdayTripsJa.split('／')))]
  const daily = parts
    .flatMap((part) => DAILY_TRIPS.exec(part)?.[0] ?? [])
    .sort((a, b) => Number(a) - Number(b))
  const [fewest, most] = [daily[0], daily.at(-1)]
  if (fewest === undefined) return `平日は${parts.join('／')}`
  return [
    `平日は片道 ${fewest === most ? fewest : `${fewest}〜${most}`} 本`,
    ...(parts.some((part) => part.startsWith('週')) ? ['毎日は来ない路線もある'] : []),
    ...(parts.includes('分からない') ? ['分からない路線もある'] : []),
  ].join('・')
}

/** 名前だけで聞かれた、いくつかの地区（「川根のほう」）。どの路線が何本来るかまで言う。 */
function namedSentences(
  { label }: TransitMunicipalityRow,
  { districts, matched, total, exact }: ListFacts,
  asked: readonly string[],
): string[] {
  return [
    `${label}で、${namedDistrictsJa(asked)}、バスが 1 路線だけの地区は ${total} か所あり、合わせて ${matched.peopleJa}が住んでいます。`,
    `来るのは、${onlyLinesJa(linesOfAll(districts))}です（${weekdayOfAllJa(districts)}）。`,
    `${TRANSIT_FUTURE_YEAR} 年の推計は、合わせて ${peopleJa(exact.people2050)}です。`,
  ]
}

/** 条件が、地区の名前だけか（数を決めて頼まれてもいない）。 */
export function asksOnlyNames({
  query,
  conditionsJa: words,
  shown,
}: Pick<ListFacts, 'query' | 'conditionsJa' | 'shown'>): boolean {
  const { districts } = query
  return districts !== undefined && shown === null && words === conditionsJa({ districts })
}

/** 地区を聞かれたときの文。 */
export function listSentences(row: TransitMunicipalityRow, facts: ListFacts): string[] {
  if (row.districts.length === 0) return zeroSentences(row, row.label)
  const [first, ...others] = facts.districts
  if (first === undefined) return noMatchSentences(row, facts)
  if (asksOnlyNames(facts)) {
    return others.length === 0
      ? districtSentences(first)
      : namedSentences(row, facts, facts.query.districts ?? [])
  }
  return [
    countSentence(row, facts),
    ...shownSentences(facts),
    ...floodPeopleSentences(facts),
    ...leaderSentences(facts),
    ...caveatSentences(facts),
  ]
}

// --- 下書き -------------------------------------------------------------------------------

/** 決めるのは市区町村（候補を並べるだけ）。下書きの表の下に出す。 */
export const CHOICE_JA = '候補を選ぶのは市区町村です。'

function draftLeadJa(row: TransitMunicipalityRow, facts: ListFacts): string {
  const { total, matched, shown, order, conditionsJa } = facts
  const count = `${total} 地区・合わせて ${matched.peopleJa}`
  const lead = `${row.label}の候補を下書きしました`
  if (shown !== null) {
    const among = conditionsJa === null ? '全部では' : `条件（${conditionsJa}）に合うのは`
    return `${lead}（${DISTRICT_ORDER_LABELS_JA[order]}に ${shown.count} 地区・合わせて ${shown.people.peopleJa}。${among} ${count}）。`
  }
  return conditionsJa === null
    ? `${lead}（${count}）。`
    : `${lead}。条件（${conditionsJa}）に合うのは、${count}です。`
}

/** 候補の下書きを頼まれたときの文。国の一覧表は、届けのあるまちだけ（0 と届けたまちの漏れのように見せない）。 */
export function draftSentences(row: TransitMunicipalityRow, facts: ListFacts): string[] {
  return facts.total === 0
    ? listSentences(row, facts)
    : [draftLeadJa(row, facts), ...officialShortSentences(row)]
}

/** 地区の一部の人だけを数えた行の断り（写した先でも、地区の全部の人と取り違えられないように）。全部を数えていれば null。 */
export function partlyJa({ wholePeople = null }: ToldDistrict): string | null {
  return wholePeople === null
    ? null
    : `地区の ${peopleJa(wholePeople)}のうち、条件に合う路線の来る所の人だけ`
}

/** 下書きの 1 行の「わけ」（「バスは「窪津線」だけ・平日は片道 5 本・75 歳以上 22%」）。 */
export function reasonJa(district: ToldDistrict): string {
  const { lines, over75 } = district
  const [only, ...others] = lines.map(({ nameJa }) => shortLineNameJa(nameJa))
  const line =
    others.length === 0
      ? `バスは「${only ?? ''}」だけ`
      : `場所によって違う ${lines.length} 路線の 1 つだけ`
  const partly = partlyJa(district)
  return [
    line,
    weekdayJa(district),
    `75 歳以上 ${over75.shareJa}`,
    ...(partly === null ? [] : [partly]),
  ].join('・')
}

/**
 * 一覧の見出しに添える、地区の数と人（「118 地区・55,847 人（人の多い順）」）。数を決めて頼まれた一覧では、そこまでの数を言う
 * （「118 地区のうち、人の多い順に 5 地区・9,628 人」）。
 */
export function listCountJa({
  total,
  matched,
  shown,
  orderJa,
  districts,
}: Pick<TransitDistrictList, 'total' | 'matched' | 'shown' | 'orderJa' | 'districts'>): string {
  return shown === null
    ? `${total} 地区・${matched.peopleJa}（${orderJa}）`
    : `${total} 地区のうち、${orderJa}に ${districts.length} 地区・${shown.peopleJa}`
}

/**
 * この一覧（1 路線だけの所）のほかに、歩いて行ける定時のバスも駅も無い所に住む人。どちらも 0 人なら null。
 * 「入っていないのは、〜です」とは書かない——条件で絞った一覧には、1 路線だけの所のほかの地区も入っていない。
 */
export function notListedJa(row: TransitMunicipalityRow): string | null {
  const parts = [
    { people: row.byClass.none, whereJa: '歩いて行けるバス停が見つからない場所' },
    { people: row.byClass.booked, whereJa: '予約制の乗り物か定期船がある場所' },
  ]
    .filter(({ people }) => Math.round(people) > 0)
    .map(({ people, whereJa }) => `${whereJa}に ${peopleJa(people)}`)
  return parts.length === 0 ? null : `このほかに、${parts.join('、')}が住んでいます。`
}

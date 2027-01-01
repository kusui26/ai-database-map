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
  type TransitPeople,
} from '@/shared/transit'
import { conditionsJa, lineNamed } from './district-conditions'
import { DISTRICT_ORDER_LABELS_JA, fewestTripsOf } from './district-order'
import { onlyLinesJa, topDistrictJa } from './districts'
import { shortLineNameJa } from './lines'
import { officialShortSentences, zeroSentences } from './municipality'
import { peopleJa, shareJa } from './numbers'

export type ListFacts = {
  readonly query: DistrictQuery
  readonly conditionsJa: string | null
  readonly order: DistrictOrder
  readonly total: number
  readonly matched: TransitPeople
  /** 数を決めて頼まれたとき（「多い順に 3 つ」）の、はじめからの地区の数と、そこに住む人。全部なら null。 */
  readonly shown: { readonly count: number; readonly people: TransitPeople } | null
  readonly unknownTrips: number
  /** 条件に合う所のうち、洪水の浸水想定区域に住む人（四捨五入する前）。 */
  readonly floodPeople: number
  /** 条件に合う地区の全部（並べた順）。 */
  readonly districts: readonly TransitDistrict[]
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

/** 平日の本数で並べたときの、いちばんの地区。同じ本数の地区がほかにもあれば、その数を言う。 */
function tripsLeaderJa(
  word: string,
  top: TransitDistrict,
  all: readonly TransitDistrict[],
): string {
  if (fewestTripsOf(top) === null) {
    return '平日の本数は、どの地区も分かりません（時刻表のオープンデータが見つからないため）。'
  }
  const same = all.filter((each) => each.weekdayTripsJa === top.weekdayTripsJa).length
  const names = same === 1 ? top.nameJa : `${top.nameJa}など ${same} 地区`
  const line = same === 1 ? `・${onlyLinesJa(top.lines)}` : ''
  return `${knownScopeJa(all)}平日の本数がいちばん${word}のは、${names}（${weekdayJa(top)}${line}）です。`
}

/** 並べ方ごとの、いちばんの地区の文。 */
const LEADERS: Readonly<
  Record<DistrictOrder, (top: TransitDistrict, all: readonly TransitDistrict[]) => string>
> = {
  people: topDistrictJa,
  over75: (top) =>
    `75 歳以上の割合がいちばん高い地区は、${top.nameJa}の ${top.over75.shareJa}（住んでいる人は ${peopleJa(top.people)}）です。`,
  trips: (top, all) => tripsLeaderJa('少ない', top, all),
  mostTrips: (top, all) => tripsLeaderJa('多い', top, all),
  future: (top) =>
    `${TRANSIT_FUTURE_YEAR} 年の推計がいちばん多い地区は、${top.nameJa}の ${peopleJa(top.people2050)}（${TRANSIT_BASE_YEAR} 年は ${peopleJa(top.people)}）です。`,
  flood: (top) =>
    top.flood === 0
      ? '洪水の浸水想定区域に住む人は、どの地区にも見つかりません。'
      : `洪水の浸水想定区域に住む人がいちばん多い地区は、${top.nameJa}の ${peopleJa(top.flood)}（住んでいる人は ${peopleJa(top.people)}）です。`,
}

/** 並べた一覧の、いちばんの地区の文（`districts` は `order` の順に並べた、1 つ以上の地区）。 */
export function leaderJa(order: DistrictOrder, districts: readonly TransitDistrict[]): string {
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
    `その地区は、${top.nameJa}（${peopleJa(top.people)}・${onlyLinesJa(top.lines)}・${weekdayJa(top)}）です。`,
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

/** 名前で聞かれた地区が一覧に無いとき。 */
function districtNotFoundJa(row: TransitMunicipalityRow, asked: readonly string[]): string[] {
  return [
    `「${asked.join('・')}」は、${row.label}の、バスが 1 路線だけの地区の一覧に見つかりません。`,
    '駅の近く・2 路線以上のバスが来る・予約制の交通がある・バス停が見つからない、のどれかの所か、地区の名前の書き方が違うのかもしれません。',
  ]
}

/** 名前で聞かれた路線だけが来る地区が無いとき（路線が来ないのか、来るが 1 路線だけの所が無いのかを分ける）。 */
function lineNotFoundJa(row: TransitMunicipalityRow, asked: string): string[] {
  return row.lines.some((line) => lineNamed(line, asked))
    ? [
        `${row.label}に「${asked}」は来ますが、この路線だけが来る地区は見つかりませんでした。`,
        '沿線のどの場所にも、歩いて行ける駅か、ほかのバスか、予約制の交通があります。',
      ]
    : [`${row.label}に来るバスの中に、「${asked}」という路線は見つかりません。`]
}

/** 条件に合う地区が 1 つも無いとき。 */
function noMatchSentences(row: TransitMunicipalityRow, facts: ListFacts): string[] {
  const { districts, line } = facts.query
  if (districts !== undefined) return districtNotFoundJa(row, districts)
  if (line !== undefined) return lineNotFoundJa(row, line)
  return [
    `${row.label}では、条件（${facts.conditionsJa ?? ''}）に合う地区は見つかりませんでした。`,
    ...unknownSentences(facts),
    ...floodSentences(facts),
  ]
}

/** 洪水で絞ったか、並べたか。 */
function asksFlood({ query, order }: ListFacts): boolean {
  return query.flood === true || order === 'flood'
}

/** 洪水を聞かれたときの断り（ほかの災害は数えていない・見つからないことは、安全という意味ではない）。 */
function floodSentences(facts: ListFacts): string[] {
  return asksFlood(facts)
    ? ['数えたのは洪水だけです。津波・高潮・土砂災害はふくまず、安全という意味ではありません。']
    : []
}

/** 洪水を聞かれたときの、想定区域の中に住む人。 */
function floodPeopleSentences(facts: ListFacts): string[] {
  const { floodPeople } = facts
  return asksFlood(facts) && Math.round(floodPeople) > 0
    ? [`そのうち、洪水の浸水想定区域の中に住む人は ${peopleJa(floodPeople)}です。`]
    : []
}

/** 名前で聞かれた 1 つの地区。 */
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
  { districts, matched, total }: ListFacts,
  asked: readonly string[],
): string[] {
  const names = asked.map((each) => `「${each}」`).join('か')
  return [
    `${label}で、名前に${names}の付く、バスが 1 路線だけの地区は ${total} か所あり、合わせて ${matched.peopleJa}が住んでいます。`,
    `来るのは、${onlyLinesJa(linesOfAll(districts))}です（${weekdayOfAllJa(districts)}）。`,
  ]
}

/** 条件が、地区の名前だけか。 */
function asksOnlyNames({ query, conditionsJa: words, shown }: ListFacts): boolean {
  return shown === null && words === conditionsJa({ districts: query.districts })
}

/** 地区を聞かれたときの文。 */
export function listSentences(row: TransitMunicipalityRow, facts: ListFacts): string[] {
  if (row.districts.length === 0) return zeroSentences(row, row.label)
  const [first, ...others] = facts.districts
  if (first === undefined) return noMatchSentences(row, facts)
  const asked = facts.query.districts
  if (asked?.length === 1 && others.length === 0) return districtSentences(first)
  if (asked !== undefined && asksOnlyNames(facts)) return namedSentences(row, facts, asked)
  return [
    countSentence(row, facts),
    ...shownSentences(facts),
    ...floodPeopleSentences(facts),
    ...leaderSentences(facts),
    ...unknownSentences(facts),
    ...floodSentences(facts),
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

/** 下書きの 1 行の「わけ」（「バスは「窪津線」だけ・平日は片道 5 本・75 歳以上 22%」）。 */
export function reasonJa(district: TransitDistrict): string {
  const { lines, over75 } = district
  const [only, ...others] = lines.map(({ nameJa }) => shortLineNameJa(nameJa))
  const line =
    others.length === 0
      ? `バスは「${only ?? ''}」だけ`
      : `場所によって違う ${lines.length} 路線の 1 つだけ`
  return `${line}・${weekdayJa(district)}・75 歳以上 ${over75.shareJa}`
}

/** この一覧に入っていない所（バス停の見つからない所と、予約制の交通のある所）の断り。どちらも 0 人なら null。 */
export function notListedJa(row: TransitMunicipalityRow): string | null {
  const parts = [
    { people: row.byClass.none, whereJa: '歩いて行けるバス停が見つからない場所' },
    { people: row.byClass.booked, whereJa: '予約制の乗り物か定期船がある場所' },
  ]
    .filter(({ people }) => Math.round(people) > 0)
    .map(({ people, whereJa }) => `${whereJa}に住む ${peopleJa(people)}`)
  return parts.length === 0 ? null : `この一覧に入っていないのは、${parts.join('と、')}です。`
}

/**
 * 駅名の検索（検索欄・共通 API・AI の道具・MCP が同じものを使う・2026-12-25・`docs/261001_fix_user_feedback_ui.md` §6.9.4）。
 *
 * 打ったとおりの言葉の検索（`search_stations`）に、会社名を読み分けた検索（「JR東京」→ JR の「東京」・`station-company.ts`）を
 * 足す。並びは：
 *
 * 1. 打ったとおりの名前の駅（「JR小倉」→ JR小倉）
 * 2. その会社の、同じ名前の駅（「JR小倉」→ 小倉。DB の答えで、その前にある駅も：「JRしんじ」→ 新宿・宍道）
 * 3. 名前に会社名と打った駅名の両方が入っている駅（「JR松山」→ JR松山駅前。JR の松山のあと。「京成電鉄 成田」→ 京成成田）。
 *    会社名と駅名をつないだ名前の駅が先（「幕張（京成）」→ 京成幕張・京成幕張本郷）
 * 4. その会社の、名前に含む駅（「阪急梅田」→ 大阪梅田）と、同じ名前の、ほかの会社の駅（「JR武生」→ 武生）
 * 5. 会社や県の名前だけで当たった駅
 *
 * ほかの会社の駅を出すのは、会社が変わった駅を前の会社名で打つため（武生は 2024 年に JR から ハピラインふくい に変わった）。
 * どれがほかの会社の駅かは `outsiders` で伝える——黙って返すと、AI が JR の駅として答えてしまう。
 */

import { DbError } from '@/db/client'
import { searchCompanyStations, searchStations, type CompanyStation } from '@/db/queries'
import { type StationSummary } from '@/shared/api'
import { PLACE_QUERY_MAX_CHARS } from '@/shared/town'
import { routeNameDeps } from './catalog'
import { nameKey } from './names'
import { type NameIndex } from './match'
import { companyReadings, spokenCompanyReadings, type CompanyReading } from './station-company'

/** 1 回に返す駅の上限（DB の検索と同じ）。 */
const MAX_STATIONS = 10

/** 書かれた会社（「JR」）と、返した駅のうち、その会社の駅ではないもの（同じ名前の、ほかの会社の駅）。 */
export type Outsiders = { readonly company: string; readonly stations: readonly StationSummary[] }

export type StationSearch = {
  readonly stations: readonly StationSummary[]
  /** ほかの会社の駅（無ければ null）。 */
  readonly outsiders: Outsiders | null
}

/** 打ったとおりでは 1 駅も無く、会社名を読み分けた検索はできなかった（「該当なし」とは言えない）。 */
export class CompanySearchError extends DbError {
  constructor(reason: unknown) {
    super(`会社名を読み分けた駅の検索に失敗しました: ${String(reason)}`)
    this.name = 'CompanySearchError'
  }
}

/** 会社名を読み分けて探した結果。 */
type CompanySearch = {
  readonly reading: CompanyReading
  readonly found: readonly CompanyStation[]
}

async function searchReading(reading: CompanyReading): Promise<CompanySearch> {
  const { station, operators, spokenNames } = reading
  return { reading, found: await searchCompanyStations(station, operators, spokenNames) }
}

/** その会社の、同じ名前の駅。 */
function isExact({ sameName, ofCompany }: CompanyStation): boolean {
  return sameName && ofCompany
}

/**
 * 使う読み方：その会社に同じ名前の駅があるもの。無ければ、駅が見つかった、駅名をいちばん長く読むもの（「JR東日本橋」は、都営の
 * 東日本橋。JR東日本の「橋」と読んで、新橋を出さない）。`searches` は、駅名を長く読む順。
 */
function bestSearch(searches: readonly CompanySearch[]): CompanySearch | null {
  return (
    searches.find(({ found }) => found.some(isExact)) ??
    searches.find(({ found }) => found.length > 0) ??
    null
  )
}

/** 会社名と駅名への分け方（`station-company.ts`）。 */
type Split = (q: string, index: NameIndex) => readonly CompanyReading[]

/** 会社名を読み分けて探す（会社名が付いていない・見つからないときは null）。 */
async function searchByCompany(q: string, split: Split): Promise<CompanySearch | null> {
  const readings = split(q, await routeNameDeps().index())
  return bestSearch(await Promise.all(readings.map(searchReading)))
}

/**
 * 会社の検索の答えのうち、足す駅。打ったとおりの名前の駅があれば、その会社の同じ名前の駅だけ（「JR小倉」に小倉。「近鉄奈良」に、
 * JR の奈良や学研奈良登美ヶ丘は足さない）。名前に会社名が入っている駅があれば、その会社の駅だけ。
 */
function stationsToAdd(
  exact: readonly StationSummary[],
  named: readonly StationSummary[],
  found: readonly CompanyStation[],
): readonly CompanyStation[] {
  if (exact.length > 0) return found.filter(isExact)
  return named.length > 0 ? found.filter(({ ofCompany }) => ofCompany) : found
}

const stationOf = ({ station }: CompanyStation): StationSummary => station

/** 会社の検索の答えを、その会社の同じ名前の駅の終わりまでと、そのあとに分ける（それぞれの中は、DB の並びのまま）。 */
function splitAtExact(
  added: readonly CompanyStation[],
): readonly [readonly StationSummary[], readonly StationSummary[]] {
  const end = added.findLastIndex(isExact) + 1
  return [added.slice(0, end).map(stationOf), added.slice(end).map(stationOf)]
}

/**
 * 名前に会社名と打った駅名の両方が入っている駅（会社名と駅名をつないだ名前の駅が先）。かなで打った残りは、DB が会社名の読みも見て並べて
 * いるので、ここでは動かさない（「JRふち」の JR藤森〔ふじのもり〕を、淵野辺より先に出さない）。
 */
function bearingCompany(
  stations: readonly StationSummary[],
  { nameKeys, station }: CompanyReading,
): readonly StationSummary[] {
  const typed = baseKey(station)
  const joined = nameKeys.map((key) => key + typed)
  const bearing = stations.filter(({ stationName }) => {
    const name = nameKey(stationName)
    return name.includes(typed) && nameKeys.some((key) => name.includes(key))
  })
  const first = bearing.filter(({ stationName }) => joined.includes(baseKey(stationName)))
  return [...first, ...bearing]
}

function firstStations(stations: readonly StationSummary[]): StationSummary[] {
  const unique = new Map(stations.map((station) => [station.grp, station]))
  return [...unique.values()].slice(0, MAX_STATIONS)
}

/** 駅名だけの鍵（末尾の「駅」と、括弧の中の県・会社・別名を除く。「西武園駅（東京都）」→ 西武園）。 */
function baseKey(text: string): string {
  return nameKey(text.replace(/[(（].*$/su, '')).replace(/[駅驛]$/u, '')
}

/** 打ったとおりの検索の答えと、会社の検索の答えを、ファイルの頭の順に並べる。 */
function merge(
  q: string,
  asTyped: readonly StationSummary[],
  { reading, found }: CompanySearch,
): StationSearch {
  const typed = baseKey(q)
  const exact = asTyped.filter(({ stationName }) => baseKey(stationName) === typed)
  const added = stationsToAdd(exact, bearingCompany(asTyped, reading), found)
  const [same, rest] = splitAtExact(added)
  const named = bearingCompany([...asTyped, ...rest], reading)
  const stations = firstStations([...exact, ...same, ...named, ...rest, ...asTyped])
  return { stations, outsiders: outsidersOf(reading.company, added, stations) }
}

/** 返した駅のうち、書かれた会社の駅ではないもの。 */
function outsidersOf(
  company: string,
  added: readonly CompanyStation[],
  shown: readonly StationSummary[],
): Outsiders | null {
  const others = added.filter(({ ofCompany }) => !ofCompany).map(stationOf)
  const stations = others.filter(({ grp }) => shown.some((station) => station.grp === grp))
  return stations.length > 0 ? { company, stations } : null
}

/** 会社名もかなで打った言葉（「はんきゅううめだ」）として探す。 */
async function searchSpoken(q: string): Promise<CompanySearch | null> {
  try {
    return await searchByCompany(q, spokenCompanyReadings)
  } catch (error) {
    throw new CompanySearchError(error)
  }
}

/** 駅名の検索（会社名つきの言葉も読む）。長すぎる言葉は、検索欄の上限（100 字）で切る（「𠮷」のような 2 つ組の字の途中では切らない）。 */
export async function findStations(q: string): Promise<StationSearch> {
  const words = [...q.trim()].slice(0, PLACE_QUERY_MAX_CHARS).join('')
  const [asTyped, byCompany] = await Promise.allSettled([
    searchStations(words),
    searchByCompany(words, companyReadings),
  ])
  if (asTyped.status === 'rejected') throw asTyped.reason
  const stations = asTyped.value
  const isEmpty = stations.length === 0
  // 会社名を読み分けられなくても、打ったとおりの答えがあれば返す。無ければ失敗と伝える——「該当なし」と言わない
  if (byCompany.status === 'rejected' && isEmpty) throw new CompanySearchError(byCompany.reason)
  const found = byCompany.status === 'fulfilled' ? byCompany.value : null
  const search = found ?? (isEmpty ? await searchSpoken(words) : null)
  return search === null ? { stations, outsiders: null } : merge(words, stations, search)
}

/**
 * 1 路線だけの地区の一覧に無い、まちの中の町（2027-01-02・PR-4・`docs/transit_data.md` §12.3）。
 *
 * 「本通は？」と自分の町を聞いた人に、「一覧に見つかりません」だけでは、その町がどうなのかが伝わらない。本当にある町丁目なら、その**代表点**
 * （住所の検索と同じもの）のマスで、駅の近くか・何路線来るかを答える。点 1 つで見るので、町の中の場所によっては違う——そう断る。
 */

import { searchStations, type TownRow } from '@/db/queries'
import { transitPoint } from '@/db/transit'
import { foldedText, townKey } from '@/domain/towns/key'
import { type TransitClassId, type TransitPoint } from '@/shared/transit'
import { centerOf } from './cells'
import { isDistrictName } from './district-conditions'
import { CLASS_PLACES_JA } from './one-line'
import { loadTransitPoint, pointOf } from './point'
import { isInTown } from './town-districts'
import { TOWNS_MAX, townsStarting } from './town-search'

/** 町か駅 1 つと、どこを見たかと、そこの値。 */
export type TownPlace = {
  readonly nameJa: string
  readonly whereJa: 'まん中あたり' | 'まわり'
  readonly point: TransitPoint
}

/** ある言葉で始まる名前の町の数と、そのうち値を見たもの。 */
export type TownPlaces = {
  readonly askedJa: string
  readonly total: number
  readonly places: readonly TownPlace[]
}

/** 1 度に値を見る町の数の上限。 */
const PLACES_MAX = 12

/** 町の代表点の値。代表点に人が住んでいなければ（山の中など）、同じ町の、いちばん近い人の住む所の値。 */
async function pointOfTown({ name, lon, lat }: TownRow): Promise<TransitPoint | null> {
  const row = await transitPoint(lon, lat)
  if (row === null) return null
  const home = row.nearestHome
  const isHome = row.cell?.inhabited === true || home === null
  if (isHome || !isInTown(name, home.district)) return pointOf(lon, lat, row)
  const center = centerOf(home)
  return loadTransitPoint(center.lon, center.lat)
}

/** まちの中の、その言葉で始まる名前の町。1 字の言葉なら、名前がそのものの町だけ（「泊」を、泊川町のことにしない）。 */
export async function townsNamed(code: string, askedJa: string): Promise<readonly TownRow[]> {
  const key = townKey(askedJa)
  if (key === '') return []
  const found = await townsStarting(code, key)
  return key.length > 1 ? found : found.filter(({ name }) => isDistrictName(name, askedJa))
}

/** その町の、まん中あたりの値（どこの値も無ければ null）。 */
export async function placesOfTowns(
  askedJa: string,
  towns: readonly TownRow[],
): Promise<TownPlaces | null> {
  const places = await Promise.all(
    towns.slice(0, PLACES_MAX).map(async (town) => {
      const point = await pointOfTown(town)
      return point === null ? [] : [{ nameJa: town.name, whereJa: 'まん中あたり' as const, point }]
    }),
  )
  const known = places.flat()
  return known.length === 0 ? null : { askedJa, total: towns.length, places: known }
}

/** まちの中の、その名前の駅のまわり（「浦和美園の近くは？」と、「駅」を付けずに聞かれたとき）。無ければ null。 */
export async function stationPlaceNamed(
  municipalityJa: string,
  askedJa: string,
): Promise<TownPlaces | null> {
  const name = askedJa.replace(/駅$/, '')
  const found = await searchStations(name)
  const station = found.find(
    ({ stationName, municipality }) =>
      municipality === municipalityJa && foldedText(stationName) === foldedText(name),
  )
  const point = station === undefined ? null : await loadTransitPoint(station.lon, station.lat)
  if (station === undefined || point === null) return null
  const nameJa = `${station.stationName}駅`
  return { askedJa, total: 1, places: [{ nameJa, whereJa: 'まわり', point }] }
}

/** 町か駅 1 つの文（「本通一丁目のまん中あたりは、駅の近くです。歩いて行けるバス停には、平日に 5 路線が来ます。」）。 */
function onePlaceJa({ nameJa, whereJa, point }: TownPlace): string {
  const particle = point.class.id === 'rail' ? 'は' : 'では'
  const sentences = point.summaryJa.filter(
    (each) => whereJa === 'まん中あたり' || !each.startsWith('いちばん近い駅は'),
  )
  return `${nameJa}の${whereJa}${particle}、${sentences.join('')}`
}

/** 分け方ごとの、町の数（多い順）。 */
function classCountsJa(places: readonly TownPlace[]): string {
  const counts = places.reduce<Map<TransitClassId, number>>(
    (sums, { point }) => sums.set(point.class.id, (sums.get(point.class.id) ?? 0) + 1),
    new Map(),
  )
  return [...counts]
    .sort(([, a], [, b]) => b - a)
    .map(([id, count]) => `${CLASS_PLACES_JA[id]}が ${count} か所`)
    .join('・')
}

/** 歩いて行けるバス停に来る路線の数の幅（どこにも来なければ空）。 */
function lineRangeJa(places: readonly TownPlace[]): string {
  const counts = places.map(({ point }) => point.lineCount)
  const [fewest, most] = [Math.min(...counts), Math.max(...counts)]
  if (most === 0) return ''
  const range = fewest === most ? `${most}` : `${fewest}〜${most}`
  return `歩いて行けるバス停に来るのは、平日に ${range} 路線です。`
}

/** その町の文。 */
export function townPlaceSentences({ askedJa, total, places }: TownPlaces): string[] {
  const [first] = places
  if (first === undefined) return []
  if (total === 1) return [onePlaceJa(first)]
  const seen = total > places.length ? `はじめの ${places.length} か所を、` : ''
  const counted = total === TOWNS_MAX ? `${total} か所より多く` : `${total} か所`
  return [
    `名前が「${askedJa}」で始まる町は ${counted}あり、${seen}それぞれのまん中あたりで見ると、${classCountsJa(places)}です。${lineRangeJa(places)}`,
  ]
}

/** 町を、点 1 つで見たことの断り（駅のまわりは、駅を押したときと同じ値なので要らない）。 */
const TOWN_PLACE_NOTE_JA =
  '町のまん中あたりで見た答えなので、町の中の場所によっては違うことがあります。'
export function townPlaceNotes(found: readonly TownPlaces[]): readonly string[] {
  const isTown = found.some(({ places }) =>
    places.some(({ whereJa }) => whereJa === 'まん中あたり'),
  )
  return isTown ? [TOWN_PLACE_NOTE_JA] : []
}

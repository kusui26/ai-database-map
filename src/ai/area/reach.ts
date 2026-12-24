/**
 * 対象の場所（都道府県・市区町村）を手がかりに、同じ名前の起点を決める（純関数・2026-12-25・
 * `docs/261001_fix_user_feedback_ui.md` §6.9.1）。
 *
 * 都道府県・市区町村は**対象の駅**を絞る条件で、起点の場所ではない（半径は県境をまたぐ）。以前は起点の駅名もその県の中だけで
 * 探していて、「横浜市の駅を、東京駅から 40km 以内で」は必ず失敗し、返した候補の grp で呼び直しても同じ失敗になった。
 *
 * 手がかりは 3 つ：頼まれた距離で対象の駅に届くか・対象と同じ県か・乗降客数。結果が出るとき（届く駅があるとき）は、どれか 1 つ
 * だけでは決めない——距離だけだと「八王子市の駅を、霞ヶ関から 30km 以内で」が川越市の霞ヶ関になり（千代田区からは 30.2km で
 * わずかに届かない）、県だけだと「さいたま市の駅を、霞ヶ関から 30km 以内で」が黙って川越市の霞ヶ関になる。割れたら聞き返す。
 */

import { type CatalogStation } from '@/db/queries'
import { distanceM } from '@/shared/geo'
import { type AreaIndex, type LonLat } from './place-index'

/** 対象の駅を絞る場所の条件（決めた市区町村と都道府県）。 */
export type TargetPlace = {
  readonly prefectures: readonly string[]
  readonly municipality: string | null
}

/** 起点から見る相手：対象の場所の都道府県・その場所の駅・頼まれた距離。 */
export type OriginTarget = {
  readonly prefectures: readonly string[]
  readonly stations: readonly CatalogStation[]
  readonly withinM: number
}

/** その場所の駅か（市区町村は SQL と同じ前方一致＝「横浜市」で全区）。 */
function isIn({ prefectures, municipality }: TargetPlace, station: CatalogStation): boolean {
  const inPrefecture = prefectures.length === 0 || prefectures.includes(station.prefecture)
  return inPrefecture && (station.municipality ?? '').startsWith(municipality ?? '')
}

/** 場所の条件 → 起点から見る相手。場所の条件が無い（全国）・その場所に駅が無いときは null（起点を絞る手がかりが無い）。 */
export function originTargetOf(
  place: TargetPlace,
  withinM: number,
  index: AreaIndex,
): OriginTarget | null {
  if (place.prefectures.length === 0 && place.municipality === null) return null
  const stations = [...index.stationsByGrp.values()].filter((station) => isIn(place, station))
  return stations.length === 0 ? null : { prefectures: place.prefectures, stations, withinM }
}

/** 起点から対象の場所までの直線距離（いちばん近い駅まで）。 */
export function distanceTo(origin: LonLat, { stations }: OriginTarget): number {
  return stations.reduce(
    (nearest, { lon, lat }) => Math.min(nearest, distanceM(origin.lon, origin.lat, lon, lat)),
    Infinity,
  )
}

/** 対象と同じ都道府県の駅か。 */
function isLocal({ prefecture }: CatalogStation, { prefectures }: OriginTarget): boolean {
  return prefectures.includes(prefecture)
}

/** 頼まれた距離で、対象の場所のどれかの駅に届くか。 */
export function reaches(origin: LonLat, target: OriginTarget): boolean {
  return distanceTo(origin, target) <= target.withinM
}

/** 頼まれた距離の何倍までを「起点としてありうる」と見るか（「30km 以内で」の、いちばん近い駅が 31km のことがある）。 */
const PLAUSIBLE_REACH = 2

/**
 * 同じ名前の駅のうち、起点としてありうる駅（渡した順のまま）：頼まれた距離の 2 倍までで対象の駅に届く駅。どの駅も頼まれた距離では
 * 届かないときは、いちばん近い駅までの距離の 2 倍まで（「京都市山科区の駅を、伏見から 3km 以内で」は 5km 先の京都の伏見で、
 * 100km 先の名古屋の伏見は入らない）。
 */
export function plausibleOrigins(
  found: readonly CatalogStation[],
  target: OriginTarget,
): readonly CatalogStation[] {
  const nearestM = Math.min(...found.map((station) => distanceTo(station, target)))
  const limitM = PLAUSIBLE_REACH * Math.max(target.withinM, nearestM)
  return found.filter((station) => distanceTo(station, target) <= limitM)
}

/** 乗降客数がこの倍数より離れていれば、少ないほうの駅のこととは考えない（赤坂は東京都港区 7.8 万人・群馬県前橋市 257 人）。 */
const RIVAL_PAX_RATIO = 10

/** `busiest` と、どちらのことか迷う駅か（乗降客数が桁違いに少なくない。分からない駅どうしも迷う）。 */
function isComparable(station: CatalogStation, busiest: CatalogStation): boolean {
  return (station.paxLatest ?? 0) * RIVAL_PAX_RATIO >= (busiest.paxLatest ?? 0)
}

/**
 * ありうる駅（`plausibleOrigins`・乗降の多い順）のうち、聞かずに決めてよい駅。無ければ null。
 *
 * - どの駅も頼まれた距離で届かなければ、どれにしても 0 件なので、乗降のいちばん多い駅
 * - 乗降のいちばん多い駅が届き、ほかに迷う駅が無ければ、その駅。対象と同じ県の駅があれば、迷うのはその県の駅だけ（いちばん多い
 *   駅が県の外なら決めない）。無ければ、届く駅のうち乗降が桁違いに少なくない駅
 */
export function clearOrigin(
  plausible: readonly CatalogStation[],
  target: OriginTarget,
): CatalogStation | null {
  const [busiest] = plausible
  if (busiest === undefined) return null
  const reaching = plausible.filter((station) => reaches(station, target))
  if (reaching.length === 0) return busiest
  const local = plausible.filter((station) => isLocal(station, target))
  const comparable = reaching.filter((station) => isComparable(station, busiest))
  const rivals = local.length > 0 ? local : comparable
  const isOnlyRival = rivals.length === 1 && rivals[0] === busiest
  return isOnlyRival && reaching.includes(busiest) ? busiest : null
}

/**
 * `chosen` に決めたとき、説明に挙げるほかの駅（`found` の順）：ありうる駅と、対象と同じ県の駅（遠くても）。県の外の駅に
 * 決めたときは、桁違いに乗降の多い駅も（栃木県の駅から届く「中野」は、1 日 2 人の群馬県みどり市。東京の中野と取り違えない）。
 */
export function otherOrigins(
  chosen: CatalogStation,
  found: readonly CatalogStation[],
  target: OriginTarget,
): CatalogStation[] {
  const plausible = plausibleOrigins(found, target)
  const isFamous = (station: CatalogStation) =>
    !isLocal(chosen, target) && !isComparable(chosen, station)
  return found.filter(
    (station) =>
      station !== chosen &&
      (plausible.includes(station) || isLocal(station, target) || isFamous(station)),
  )
}

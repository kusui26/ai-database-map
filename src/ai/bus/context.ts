/**
 * バスの質問の回に、はじめから AI に渡す値（2027-01-01・PR-4）：数え方の知識・全国の値・開いているまちの値・選んでいる場所の値。
 *
 * 主語の無い質問（「75 歳以上は？」「どのへん？」）にも、道具を呼ばずに答えられるように、値を先に渡しておく。
 */

import { transitMunicipality } from '@/db/transit'
import { municipalityOf } from '@/domain/transit/municipality'
import { loadTransitNation } from '@/domain/transit/nation'
import { NOT_LOADED_JA } from '@/domain/transit/notes'
import { loadTransitPoint } from '@/domain/transit/point'
import { ttlCache } from '@/lib/ttl-cache'
import { type TransitMunicipality, type TransitNation } from '@/shared/transit'
import { townFacts } from './answer'
import { type FactLine, namesOfTown, nationFacts, ofTown, pointFacts, withNames } from './facts'
import { knowledgeFacts } from './knowledge'
import { type BusPlace } from './prompt'

/** 地図で選んでいる駅か地点・質問に名前の出てくる駅。 */
export type BusSpot = {
  readonly nameJa: string
  readonly lon: number
  readonly lat: number
  /** 同じ名前の駅がほかにもあり、質問からは決まらなかったとき、ほかの駅のある都道府県。 */
  readonly othersJa?: readonly string[]
}

/** 場所 1 つの値と、同じ名前の駅のある、ほかの都道府県（無ければ空）。 */
export type BusSpotPlace = BusPlace & { readonly othersJa: readonly string[] }

export type BusContext = {
  readonly knowledge: readonly FactLine[]
  readonly nation: readonly FactLine[]
  /** 「このまち」：選んでいる場所のあるまち。場所を選んでいなければ（あるまちが分からなければ）、開いているまち。 */
  readonly town: BusPlace | null
  readonly here: BusPlace | null
  /** 質問に名前の出てくる駅（「横浜駅と大宮駅、どっちが…」）。 */
  readonly stations: readonly BusSpotPlace[]
  /** `town` が、選んでいる場所のあるまちか。 */
  readonly isTownOfHere: boolean
  /** そのまちの地区と路線の名前（質問に出てきたら、調べさせる）。 */
  readonly townNames: readonly string[]
  /** 「このまち」のコード。 */
  readonly openCode: string | null
  /** 「このまち」と全国の、もとの値（答えの手本を作る）。 */
  readonly values: {
    readonly town: TransitMunicipality | null
    readonly nation: TransitNation
  }
}

const NATION_TTL_MS = 60 * 60 * 1000
const nationCache = ttlCache(loadTransitNation, NATION_TTL_MS)

/** キャッシュを捨てる（テスト用）。 */
export function clearBusContextCache(): void {
  nationCache.clear()
}

/** 全国の値（サーバの中で 1 時間持つ）。まだデータが入っていなければ投げる（持たずに、次に読み直す）。 */
async function loadedNation(): Promise<TransitNation> {
  const nation = await nationCache.get()
  if (nation !== null) return nation
  nationCache.clear()
  throw new Error(NOT_LOADED_JA)
}

type TownContext = Pick<BusContext, 'town' | 'townNames'> & {
  readonly municipality: TransitMunicipality | null
}
const NO_TOWN: TownContext = { town: null, townNames: [], municipality: null }

async function townContext(code: string | null): Promise<TownContext> {
  const row = code === null ? null : await transitMunicipality(code)
  if (row === null) return NO_TOWN
  const municipality = municipalityOf(row)
  const { labelJa, nameJa, districts, lines } = municipality
  return {
    town: {
      nameJa: labelJa,
      facts: ofTown(nameJa, withNames(namesOfTown(municipality), townFacts(municipality))),
    },
    townNames: [...districts, ...lines].map((each) => each.nameJa),
    municipality,
  }
}

/** 場所の値（まちの値や、ほかの駅の値と取り違えないように、どこの値かを付ける）と、その場所のあるまち。 */
async function spotPlace(
  spot: BusSpot | null,
): Promise<{ readonly place: BusSpotPlace; readonly code: string | null } | null> {
  if (spot === null) return null
  const point = await loadTransitPoint(spot.lon, spot.lat)
  if (point === null) return null
  const where = point.place === null ? '' : `（${point.place.labelJa}）`
  return {
    place: {
      nameJa: `${spot.nameJa}${where}`,
      facts: ofTown(spot.nameJa, pointFacts(point)),
      othersJa: spot.othersJa ?? [],
    },
    code: point.place?.code ?? null,
  }
}

/** 質問に名前の出てくる駅の値。読めない駅は、無いものとして答える。 */
async function stationPlaces(stations: readonly BusSpot[]): Promise<BusSpotPlace[]> {
  const places = await Promise.all(stations.map((each) => spotPlace(each).catch(() => null)))
  return places.flatMap((found) => found?.place ?? [])
}

/** その回の値を集める。`named` は、質問に名前の出てくる駅。バスのデータがまだ入っていなければ投げる。 */
export async function busContext(
  openCode: string | null,
  spot: BusSpot | null,
  named: readonly BusSpot[] = [],
): Promise<BusContext> {
  const [nation, here, stations] = await Promise.all([
    loadedNation(),
    spotPlace(spot),
    stationPlaces(named),
  ])
  const codeOfHere = here?.code ?? null
  // 島田市を開いて藤枝駅を選んでいれば、画面は「現在の対象：藤枝駅」なので、「このまち」は藤枝市。
  const code = codeOfHere ?? openCode
  const { municipality, ...town } = await townContext(code)
  return {
    knowledge: knowledgeFacts(nation),
    nation: nationFacts(nation),
    ...town,
    values: { town: municipality, nation },
    here: here?.place ?? null,
    stations,
    isTownOfHere: codeOfHere !== null,
    openCode: code,
  }
}

/**
 * 旧町村の名前で聞かれた、一覧の地区（2027-01-02・PR-4・`docs/transit_data.md` §12.3）。
 *
 * 一覧の地区の名前には、旧町村の名前が付いていないことが多い——奥州市の「江刺田原」は、一覧では「田原字大日」「田原字土公」…。「江刺のほう
 * は？」と聞かれたら、住所の町の名前（`search_towns`）を間に置いて、当たる地区を探す。
 *
 * **名前が似ているだけの、よその町を入れない**：東広島市の「豊栄」の「飯田」を名前の一部で探すと、八本松町飯田まで入る。「上尾幌」は「尾幌」では
 * ない。前に付く言葉の形・近さ・その名前の町がほかにあるか、の 3 つで確かめる（全国の旧町村の名前で、人の数の 98% が当たり、よその町は 0.1%）。
 */

import { type TownRow } from '@/db/queries'
import { townKey } from '@/domain/towns/key'
import { distanceM } from '@/shared/geo'
import { type TransitDistrict } from '@/shared/transit'
import { DISTRICT_NAME_MAX_CHARS } from '@/shared/transit-query'
import { startingWith } from './district-conditions'
import { townsStarting } from './town-search'

/** 町の名前と、代表点。 */
export type TownAt = Pick<TownRow, 'name' | 'lon' | 'lat'>
type DistrictAt = Pick<TransitDistrict, 'nameJa' | 'lon' | 'lat'>

/** 見分けるのに要る字の数（旧町村の名前も、地区の名前も、1 字では当てない）。 */
const PART_CHARS = 2
/** 前に付くと、別の町の名前になる字（「上尾幌」は「尾幌」ではない・「南方町新中山」は「中山」ではない）。 */
const OTHER_TOWN = /[上下東西南北中新古元本大小今奥前後内外]$/
/** 町の代表点から地区までが、これより遠ければ、名前が似ているだけとみる（山あいの広い町の地区も、ほとんどが 8km まで）。 */
const SAME_TOWN_MAX_M = 8_000

/**
 * 町の名前から、旧町村の名前を除いた部分（「江刺田原」と地区「田原字大日」→「田原」）。地区の名前がそれで始まらなければ null。どちらも `townKey` の
 * 形で渡す。
 */
export function coreOf(town: string, district: string): string | null {
  const start = Array.from({ length: town.length }, (_, index) => index).find(
    (index) =>
      index >= PART_CHARS &&
      index <= town.length - PART_CHARS &&
      district.startsWith(town.slice(index)),
  )
  return start === undefined || OTHER_TOWN.test(town.slice(0, start)) ? null : town.slice(start)
}

/** その地区は、この町の中か。地区の名前は、町の名前のうしろに字の名前が付いたもの（「蒜山下見大下見」）か、旧町村の名前を除いたもの。 */
export function isInTown(townJa: string, districtJa: string): boolean {
  const [town, district] = [townKey(townJa), townKey(districtJa)]
  const isStart = town.length >= PART_CHARS && district.startsWith(town)
  return town === district || isStart || coreOf(town, district) !== null
}

type Keyed = { readonly key: string; readonly lon: number; readonly lat: number }

function awayM(from: Keyed, to: Keyed): number {
  return distanceM(from.lon, from.lat, to.lon, to.lat)
}

/** 当てた地区と、町の名前のうち旧町村の名前を除いた部分。 */
export type OldTownDistrict = { readonly nameJa: string; readonly coreJa: string }
type Candidate = OldTownDistrict & Keyed & { readonly awayM: number }

/** 地区の名前に合う町のうち、いちばん近いもの（無いか、遠すぎれば空）。 */
function candidateOf({ nameJa, lon, lat }: DistrictAt, towns: readonly Keyed[]): Candidate[] {
  const district = { nameJa, key: townKey(nameJa), lon, lat }
  const [nearest] = towns
    .flatMap((town) => {
      const coreJa = coreOf(town.key, district.key)
      return coreJa === null ? [] : [{ ...district, coreJa, awayM: awayM(district, town) }]
    })
    .sort((a, b) => a.awayM - b.awayM)
  return nearest === undefined || nearest.awayM > SAME_TOWN_MAX_M ? [] : [nearest]
}

/** その地区の名前の町（「尾幌」）が、まちの中の、もっと近くにあるか。あれば、そちらの地区。 */
function isOfOther(candidate: Candidate, towns: readonly Keyed[]): boolean {
  return towns.some(
    (town) =>
      town.key.startsWith(candidate.coreJa) &&
      candidate.key.startsWith(town.key) &&
      awayM(candidate, town) < candidate.awayM,
  )
}

function keyed(towns: readonly TownAt[]): readonly Keyed[] {
  return towns.map(({ name, lon, lat }) => ({ key: townKey(name), lon, lat }))
}

/** 「で始まる」の条件で、よその地区と分けられるか。「新田」だけが当たっても、よその「新田字東坂戸」が一緒に出るなら、入れない。 */
function isSeparable(ours: readonly Candidate[], all: readonly string[]) {
  const names = new Set(ours.map(({ nameJa }) => nameJa))
  const others = all.filter((nameJa) => !names.has(nameJa)).map(townKey)
  return ({ key }: Candidate): boolean => !others.some((other) => other.startsWith(key))
}

/** 聞かれた呼び名で始まる町の地区のうち、一覧の名前に、その呼び名の付いていないもの。 */
export async function districtsOfOldTown(
  code: string,
  asked: {
    readonly askedJa: string
    readonly towns: readonly TownAt[]
    readonly districts: readonly DistrictAt[]
  },
): Promise<readonly OldTownDistrict[]> {
  const [askedKey, towns] = [townKey(asked.askedJa), keyed(asked.towns)]
  const candidates = asked.districts
    .filter(({ nameJa }) => !townKey(nameJa).includes(askedKey))
    .flatMap((district) => candidateOf(district, towns))
  const cores = [...new Set(candidates.map(({ coreJa }) => coreJa))]
  const others = keyed((await Promise.all(cores.map((key) => townsStarting(code, key)))).flat())
  const ours = candidates.filter((candidate) => !isOfOther(candidate, others))
  return ours.filter(
    isSeparable(
      ours,
      asked.districts.map(({ nameJa }) => nameJa),
    ),
  )
}

/** 始まりで当てる条件。CSV のリンクに書ける長さまで（50 字を超える名前もある。始まりで当てるので、途中まででも同じ地区に当たる）。 */
function startCondition(nameJa: string): string {
  return startingWith(nameJa).slice(0, DISTRICT_NAME_MAX_CHARS)
}

/**
 * 当てた地区だけが出る、名前の条件。「田原」で始まる地区が全部そうなら「^田原」の 1 つ、よその町も混ざるなら、地区の名前を 1 つずつ。
 */
export function namesForQuery(
  found: readonly OldTownDistrict[],
  districts: readonly Pick<TransitDistrict, 'nameJa'>[],
): readonly string[] {
  const names = new Set(found.map(({ nameJa }) => nameJa))
  const listed = districts.map(({ nameJa }) => ({ nameJa, key: townKey(nameJa) }))
  return [...new Set(found.map(({ coreJa }) => coreJa))].flatMap((core) => {
    const group = listed.filter(({ key }) => key.startsWith(core))
    const ours = group.filter(({ nameJa }) => names.has(nameJa))
    return ours.length === group.length
      ? [startCondition(core)]
      : ours.map(({ nameJa }) => startCondition(nameJa))
  })
}

/**
 * 名前で聞かれた町が、一覧に無いか、一覧では別の名前のとき、答えに足すこと（2027-01-02・PR-4・`docs/transit_data.md` §12.3）。
 *
 * - **一覧では、旧町村の名前が付かない**（「江刺」→「田原字大日」…）：当たる地区を数に入れ、何という名前で載っているかを言う
 * - **一覧に無い、本当の町や駅**（「本通」「浦和美園」。駅の近くや、2 路線以上のバスが来る町は、一覧に無い）：その町のまん中あたりか、駅のまわりの
 *   値で答える
 * - **一覧にあるのは、はずれの少しの地区だけ**（「足助」の 8 人）：町のまん中あたりのほうが便利なら、そのことも言う
 */

import { type TownRow } from '@/db/queries'
import { districtNamed, startsSaidJa } from '@/domain/transit/district-conditions'
import {
  districtsOfOldTown,
  namesForQuery,
  type OldTownDistrict,
} from '@/domain/transit/town-districts'
import {
  placesOfTowns,
  stationPlaceNamed,
  type TownPlace,
  townPlaceNotes,
  type TownPlaces,
  townPlaceSentences,
  townsNamed,
} from '@/domain/transit/town-places'
import { TOWNS_MAX } from '@/domain/transit/town-search'
import { type DistrictQuery, type TransitMunicipality } from '@/shared/transit'
import { DISTRICT_NAMES_MAX } from '@/shared/transit-query'
import { townForms } from './asked-place'
import { type FactLine, generalFacts, type namesOfTown, pointFacts, serviceOf } from './facts'
import { isListedIn } from './unlisted'

/** 聞かれた名前 1 つについて、分かったこと。 */
type AskedName = {
  /** 聞かれた名前（一覧か、住所の町に当たった形：「江刺区」→「江刺」）。 */
  readonly askedJa: string
  /** 一覧に、この名前の付く地区がある。 */
  readonly isListed: boolean
  /** 一覧では、この名前の付かない地区（「江刺」の「田原字大日」）。 */
  readonly others: readonly OldTownDistrict[]
  /** 町が多くて、はじめの分だけから探した。 */
  readonly isCut: boolean
  /** 町のまん中あたりか、駅のまわりの値（言わなくてよければ null）。 */
  readonly places: TownPlaces | null
}

/** 町を見にいく名前の数の上限（名前 1 つで、DB を何度も読む。AI が 39 の名前を入れたことがある）。 */
const LOOKUPS_MAX = 3

/** 町を見にいく名前。多ければ、一覧に無いものだけを、はじめから。 */
function namesToLook(
  municipality: TransitMunicipality,
  { districts: asked = [] }: DistrictQuery,
): readonly string[] {
  return asked.length <= LOOKUPS_MAX
    ? asked
    : asked.filter((each) => !isListedIn(municipality, each)).slice(0, LOOKUPS_MAX)
}

/** 地区の名前だけで聞かれたか（本数や 75 歳以上の条件で絞っていない）。 */
function asksOnlyNames({ districts, ...rest }: DistrictQuery): boolean {
  return districts !== undefined && Object.values(rest).every((each) => each === undefined)
}

/** 一覧に無い名前の、本当の町か駅（無ければ null。調べられなければ、無いものとして答える）。 */
async function placeElsewhere(
  { nameJa }: TransitMunicipality,
  askedJa: string,
  towns: readonly TownRow[],
): Promise<TownPlaces | null> {
  const found = await placesOfTowns(askedJa, towns).catch(() => null)
  return found ?? (await stationPlaceNamed(nameJa, askedJa).catch(() => null))
}

/**
 * 町のまん中（人の住む所）に来るのは、どこも 1 路線より多いか。山の中の代表点と、バス停の見つからない所は数えない——「八幡平」の 16 地区に続けて
 * 「まん中あたりでは見つかりません」と言っても、紛らわしいだけ。
 */
function isBetterServed({ places }: TownPlaces): boolean {
  const classes = places.flatMap(({ point }) =>
    point.place?.here === true ? [point.class.id] : [],
  )
  return classes.some((id) => id === 'rail' || id === 'many') && !classes.includes('one')
}

/** これより多くの地区が一覧にあれば、町の様子は一覧で分かる。 */
const FEW_DISTRICTS = 3

/** 町のまん中あたりの値のうち、言うもの：一覧に無い町なら、いつも。少しの地区だけが一覧にある町なら、まん中のほうが便利なときだけ。 */
async function placesToTell(
  municipality: TransitMunicipality,
  query: DistrictQuery,
  asked: Pick<AskedName, 'askedJa'> & {
    readonly towns: readonly TownRow[]
    readonly count: number
  },
): Promise<TownPlaces | null> {
  const { askedJa, towns, count } = asked
  if (count === 0) return placeElsewhere(municipality, askedJa, towns)
  if (count > FEW_DISTRICTS || !asksOnlyNames(query)) return null
  const found = await placesOfTowns(askedJa, towns).catch(() => null)
  return found !== null && isBetterServed(found) ? found : null
}

/** 聞かれた名前で始まる、本当の町。一覧に無い名前なら、言い方を外した形でも探す。調べられなければ、無いものとする。 */
async function townsAsked(
  municipality: TransitMunicipality,
  askedJa: string,
): Promise<{ readonly formJa: string; readonly towns: readonly TownRow[] }> {
  const forms = isListedIn(municipality, askedJa) ? [askedJa] : townForms(askedJa)
  const found = await Promise.all(
    forms.map(async (formJa) => ({
      formJa,
      towns: await townsNamed(municipality.code, formJa).catch(() => []),
    })),
  )
  return found.find(({ towns }) => towns.length > 0) ?? { formJa: askedJa, towns: [] }
}

async function aboutName(
  municipality: TransitMunicipality,
  query: DistrictQuery,
  spokenJa: string,
): Promise<AskedName> {
  const { code, districts } = municipality
  const { formJa: askedJa, towns } = await townsAsked(municipality, spokenJa)
  const others = await districtsOfOldTown(code, { askedJa, towns, districts }).catch(() => [])
  const listed = districts.filter(({ nameJa }) => districtNamed(nameJa, askedJa)).length
  const count = listed + others.length
  return {
    ...{ askedJa, isListed: listed > 0, others },
    isCut: others.length > 0 && towns.length === TOWNS_MAX,
    places: await placesToTell(municipality, query, { askedJa, towns, count }),
  }
}

/** 一覧では、聞かれた名前が付いていないこと。 */
function renamedSentences({ askedJa, isListed, others, isCut }: AskedName): string[] {
  if (others.length === 0) return []
  const names = startsSaidJa([...new Set(others.map(({ coreJa }) => coreJa))], 'か')
  const renamed = isListed
    ? `「${askedJa}」の地区には、一覧では${names}で始まる名前のもの（「${askedJa}」は付きません）もあり、一緒に数えました。住所の町の名前から当てました。`
    : `「${askedJa}」の地区は、一覧では${names}で始まる名前です（「${askedJa}」は付きません）。住所の町の名前から当てました。`
  const cut = `「${askedJa}」で始まる町は ${TOWNS_MAX} より多いので、はじめの ${TOWNS_MAX} の町から探しました。ほかにも、当たる地区があるかもしれません。`
  return isCut ? [renamed, cut] : [renamed]
}

/** 一覧には無いこと（1 路線だけの地区が無いまちなら、まちの文。どの名前も一覧に当たれば空）。 */
function unlistedSentences(
  { labelJa, zeroReason, summaryJa }: TransitMunicipality,
  asked: readonly AskedName[],
): readonly string[] {
  const missing = asked.filter(({ isListed, others }) => !isListed && others.length === 0)
  if (missing.length === 0) return []
  const names = missing.map(({ askedJa }) => `「${askedJa}」`).join('と')
  return zeroReason === null
    ? [`${labelJa}の${names}は、バスが 1 路線だけの地区の一覧にはありません。`]
    : summaryJa
}

/** 聞かれた名前を、一覧の地区に当たる名前だけにした条件（1 つも当たらなければ null）。 */
function resolvedQuery(
  municipality: TransitMunicipality,
  query: DistrictQuery,
  asked: readonly AskedName[],
): DistrictQuery | null {
  const given = (query.districts ?? []).filter((each) => isListedIn(municipality, each))
  const listed = asked.flatMap(({ askedJa, isListed }) => (isListed ? [askedJa] : []))
  const added = asked.flatMap(({ others }) => namesForQuery(others, municipality.districts))
  const districts = [...new Set([...given, ...listed, ...added])].slice(0, DISTRICT_NAMES_MAX)
  return districts.length === 0 ? null : { ...query, districts }
}

/** 町ごとの値の行。来る路線の 1 つ 1 つは、1 つの町だけを聞かれたときだけ渡す（12 の町の分を渡すと、長すぎる）。 */
function placeFacts(places: readonly TownPlace[]): FactLine[] {
  return places.flatMap(({ nameJa, point }) => {
    const service = serviceOf('district', point.lines)
    const facts = places.length === 1 ? pointFacts(point) : generalFacts([point.summaryJa.join('')])
    return facts.map((fact) =>
      fact.subjectJa === null ? { ...fact, subjectJa: nameJa, service } : fact,
    )
  })
}

/** 聞かれた町の、文と値と名前。 */
export type Elsewhere = {
  readonly sentencesJa: readonly string[]
  readonly facts: readonly FactLine[]
  readonly names: Parameters<typeof namesOfTown>[0]
  /** AI が短くするときに落とせない文（一覧での名前・その町の様子・点 1 つで見たという断り）。 */
  readonly notesJa: readonly string[]
  /** 一覧の地区に当たる名前だけにした条件。1 つも当たらなければ null。 */
  readonly query: DistrictQuery | null
}

/** 聞かれた町のことを言う文と、その値。 */
function toldAbout(
  municipality: TransitMunicipality,
  asked: readonly AskedName[],
): Omit<Elsewhere, 'query'> {
  const found = asked.flatMap(({ places }) => places ?? [])
  const places = found.flatMap((each) => each.places)
  const [renamed, aboutPlaces] = [
    asked.flatMap(renamedSentences),
    found.flatMap(townPlaceSentences),
  ]
  const sentences = [...renamed, ...unlistedSentences(municipality, asked), ...aboutPlaces]
  const notes = townPlaceNotes(found)
  return {
    sentencesJa: [...sentences, ...notes],
    notesJa: [...renamed, ...aboutPlaces, ...notes],
    facts: [...generalFacts(sentences), ...placeFacts(places)],
    names: { districts: places, lines: places.flatMap(({ point }) => point.lines) },
  }
}

/** 聞かれた名前のうち、一覧には無いものと、一覧では別の名前のものと、はずれだけが一覧にあるもののこと（どれも無ければ null）。 */
export async function elsewhereOf(
  municipality: TransitMunicipality,
  query: DistrictQuery,
): Promise<Elsewhere | null> {
  const names = namesToLook(municipality, query)
  const asked = await Promise.all(names.map((each) => aboutName(municipality, query, each)))
  return asked.every(({ others, places }) => others.length === 0 && places === null)
    ? null
    : { ...toldAbout(municipality, asked), query: resolvedQuery(municipality, query, asked) }
}

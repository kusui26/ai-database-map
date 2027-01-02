/**
 * 一覧に無い名前で地区を聞かれたとき、AI に渡す値（2027-01-02・PR-4・`docs/transit_data.md` §12.3）。
 *
 * - **本当にある町や駅の名前**（「本通」「浦和美園」。駅の近くや、2 路線以上のバスが来る町は、一覧に無い）：その町のまん中あたりか、駅のまわりの
 *   値で答える。一覧に、旧町村の名前を付けない形であれば（「宇奈月」→「宇奈月町愛本新」→「愛本新」）、その地区の数も
 * - **地域の呼び名**（「甑島」「五箇山」。一覧にあるのは「上甑町中甑」「下甑町手打」のような町丁目の名前）：本当の名前の一覧を見せて、当たるもの
 *   を選ばせ、もう一度調べさせる（何という名前で調べたかは、`asked-names.ts` が答えに添える）
 * - **施設や店**：場所はデータに無いので、一覧を見せない——見せると、覚えていることで、近くの町を選ぶ
 */

import { districtNamed, namesSaidJa } from '@/domain/transit/district-conditions'
import {
  isTownOfDistrict,
  stationPlaceNamed,
  type TownPlace,
  townPlaceNotes,
  type TownPlaces,
  townPlaceSentences,
  townPlacesNamed,
} from '@/domain/transit/town-places'
import { type DistrictQuery, type TransitMunicipality } from '@/shared/transit'
import { DISTRICT_NAMES_MAX } from '@/shared/transit-query'
import { type FactLine, generalFacts, type namesOfTown, pointFacts, serviceOf } from './facts'

/** 施設や店の名前らしい言葉。 */
const FACILITY =
  /駅|病院|医院|クリニック|学校|[高中小大]学|高校|保育|幼稚園|役所|役場|支所|公園|公民館|センター|ホール|図書館|体育館|会館|スーパー|モール|イオン|アウトレット|店|ホテル|旅館|温泉|空港|港$|城$|寺$|神社|工場|の里|パーク|ランド|館$/

/** 一覧を見せたときの、道具の返り値の使い方。 */
export const PICK_NAMES_JA =
  '聞かれた名前の地区は、一覧にありません。聞かれたのが島・旧町村・地域の呼び名で、factsJa の「地区の名前（のはじめ）の全部」の中に、そこに当たるものがあると分かるなら、**答える前に、当たる名前の全部を districts に入れて、getBusMunicipality をもう一度使う**。当たるものが無いか、分からなければ、districts を入れずに show を overview にして使い、はじめの answerJa の文で答える（当てずっぽうの名前は入れない）。'

type Listed = Pick<TransitMunicipality, 'districts'>

function isListedIn({ districts }: Listed, part: string): boolean {
  return districts.some(({ nameJa }) => districtNamed(nameJa, part))
}

/** 聞かれた名前のうち、一覧に当たる地区が 1 つも無いもの。 */
function missingNames(listed: Listed, { districts: asked = [] }: DistrictQuery): readonly string[] {
  return asked.filter((part) => !isListedIn(listed, part))
}

/** 合併する前の町や村の名前が頭に付いた地区（「上甑町平良」「川根町笹間上」）の、町や村の名前まで。 */
const OLD_TOWN = /^.{1,6}?[町村](?=.)/
function headOf(nameJa: string): string {
  return OLD_TOWN.exec(nameJa)?.[0] ?? nameJa
}

/**
 * 聞かれた名前の地区が 1 つも無いとき、一覧にある地区の名前（当たる地区があるか、施設の名前なら空）。**旧町村の名前は 1 つにまとめる**——
 * 「上甑町平良」「上甑町中甑」…と全部並べると、AI が選び落とし、島の半分の人数を、全部のように答えた。
 */
export function unlistedFacts(
  municipality: Pick<TransitMunicipality, 'districts'>,
  query: DistrictQuery,
): FactLine[] {
  const { districts: asked = [] } = query
  const isMissing = asked.length > 0 && missingNames(municipality, query).length === asked.length
  const names = [...new Set(municipality.districts.map(({ nameJa }) => headOf(nameJa)))]
  return !isMissing || names.length === 0 || asked.some((part) => FACILITY.test(part))
    ? []
    : generalFacts([`この一覧にある地区の名前（のはじめ）の全部：${names.join('・')}`])
}

/** 一覧に無い名前 1 つの、本当の町か駅（無ければ null。調べられなければ、無いものとして答える）。 */
async function placeElsewhere(
  { code, nameJa }: Pick<TransitMunicipality, 'code' | 'nameJa'>,
  askedJa: string,
): Promise<TownPlaces | null> {
  const towns = await townPlacesNamed(code, askedJa).catch(() => null)
  return towns ?? (await stationPlaceNamed(nameJa, askedJa).catch(() => null))
}

/** 町のまん中を見にいく名前の数の上限（名前 1 つで、DB を 10 回ほど読む。AI が 39 の名前を入れたことがある）。 */
const LOOKUPS_MAX = 3

/** 一覧に無い名前のうち、本当にある町か駅（1 つも無ければ空）。 */
async function placesElsewhere(
  municipality: TransitMunicipality,
  query: DistrictQuery,
): Promise<readonly TownPlaces[]> {
  const missing = missingNames(municipality, query).slice(0, LOOKUPS_MAX)
  const found = await Promise.all(missing.map((each) => placeElsewhere(municipality, each)))
  return found.flatMap((each) => each ?? [])
}

/** 地区の名前だけで聞かれたか（本数や 75 歳以上の条件で絞っていない）。 */
function asksOnlyNames({ districts, ...rest }: DistrictQuery): boolean {
  return districts !== undefined && Object.values(rest).every((each) => each === undefined)
}

/**
 * 一覧にもある名前のうち、**町のまん中は 1 路線だけではない**もの。「足助のあたりは？」に、はずれの 1 地区（8 人）だけを答えると、足助の全部の
 * ことに読める。
 */
async function widerPlaces(
  municipality: TransitMunicipality,
  query: DistrictQuery,
): Promise<readonly TownPlaces[]> {
  const { districts: asked = [] } = query
  if (!asksOnlyNames(query) || asked.length > LOOKUPS_MAX) return []
  const listed = asked.filter((part) => isListedIn(municipality, part))
  const found = await Promise.all(
    listed.map((each) => townPlacesNamed(municipality.code, each).catch(() => null)),
  )
  return found
    .flatMap((each) => each ?? [])
    .filter(({ places }) => places.every(({ point }) => point.class.id !== 'one'))
}

/** 町 1 つの値の行。来る路線の 1 つ 1 つは、1 つの町だけを聞かれたときだけ渡す（12 の町の分を渡すと、長すぎる）。 */
function placeFacts({ nameJa, point }: TownPlace, isOnly: boolean): FactLine[] {
  const facts = isOnly ? pointFacts(point) : generalFacts([point.summaryJa.join('')])
  const service = serviceOf('district', point.lines)
  return facts.map((fact) =>
    fact.subjectJa === null ? { ...fact, subjectJa: nameJa, service } : fact,
  )
}

/** 住所の町の名前から当てた、一覧の地区の名前（「宇奈月」→「宇奈月町愛本新」→「愛本新」。一覧の名前には、旧町村の名前が付いていない）。 */
function listedBy({ districts }: Listed, { namesJa }: TownPlaces): readonly string[] {
  return districts
    .map(({ nameJa }) => nameJa)
    .filter((name) => namesJa.some((town) => isTownOfDistrict(town, name)))
}

/** 一覧に無い名前 1 つの、本当の町と、そこにある一覧の地区。 */
type Resolved = { readonly found: TownPlaces; readonly listedJa: readonly string[] }

/** 聞かれた名前を、一覧の地区の名前に直した条件（直すものが無ければ、そのまま）。CSV のリンクに書ける数まで。 */
function resolvedQuery(
  municipality: Listed,
  query: DistrictQuery,
  resolved: readonly Resolved[],
): DistrictQuery {
  const added = resolved.flatMap(({ listedJa }) => listedJa)
  const kept = (query.districts ?? []).filter((part) => isListedIn(municipality, part))
  const names = [...new Set([...kept, ...added])].slice(0, DISTRICT_NAMES_MAX)
  return added.length === 0 ? query : { ...query, districts: names }
}

/** 聞かれた名前と、一覧の名前が違うことの断り。 */
function renamedSentences(resolved: readonly Resolved[]): readonly string[] {
  return resolved
    .filter(({ listedJa }) => listedJa.length > 0)
    .map(
      ({ found, listedJa }) =>
        `「${found.askedJa}」で始まる町の地区は、一覧では${namesSaidJa(listedJa)}という名前です。`,
    )
}

/** 一覧には無いこと（1 路線だけの地区が無いまちなら、まちの文。どの名前も一覧に当たれば空）。 */
function leadSentences(
  { labelJa, zeroReason, summaryJa }: TransitMunicipality,
  resolved: readonly Resolved[],
): readonly string[] {
  const missing = resolved.filter(({ listedJa }) => listedJa.length === 0)
  if (missing.length === 0) return []
  const asked = missing.map(({ found }) => `「${found.askedJa}」`).join('と')
  return zeroReason === null
    ? [`${labelJa}の${asked}は、バスが 1 路線だけの地区の一覧にはありません。`]
    : summaryJa
}

/** 聞かれた町の、文と値と名前。 */
export type Elsewhere = {
  readonly sentencesJa: readonly string[]
  readonly facts: readonly FactLine[]
  readonly names: Parameters<typeof namesOfTown>[0]
  /** AI が落とせない文（一覧での名前・その町の様子・点 1 つで見たという断り）。 */
  readonly notesJa: readonly string[]
  /** 聞かれた名前を、一覧の地区の名前に直した条件。一覧に当たるものが 1 つも無ければ null。 */
  readonly query: DistrictQuery | null
}

/** その町の文と値（`renamed`・`lead` は、先に言うこと）。 */
function aboutTowns(
  renamed: readonly string[],
  lead: readonly string[],
  found: readonly TownPlaces[],
): Omit<Elsewhere, 'query'> {
  const places = found.flatMap((each) => each.places)
  const aboutPlaces = found.flatMap(townPlaceSentences)
  const sentences = [...renamed, ...lead, ...aboutPlaces]
  const notesJa = townPlaceNotes(found)
  return {
    // 何という名前の地区か・その町がどうなのかを、AI が短くするときに落としたことがある
    notesJa: [...renamed, ...aboutPlaces, ...notesJa],
    sentencesJa: [...sentences, ...notesJa],
    facts: [
      ...generalFacts(sentences),
      ...places.flatMap((each) => placeFacts(each, places.length === 1)),
    ],
    names: { districts: places, lines: places.flatMap(({ point }) => point.lines) },
  }
}

/** 聞かれた町のうち、一覧に無いものと、はずれだけが一覧にあるものの、まん中あたりの値（無ければ null）。 */
export async function elsewhereOf(
  municipality: TransitMunicipality,
  query: DistrictQuery,
): Promise<Elsewhere | null> {
  const missing = await placesElsewhere(municipality, query)
  const wider = await widerPlaces(municipality, query)
  if (missing.length + wider.length === 0) return null
  const resolved = missing.map((found) => ({ found, listedJa: listedBy(municipality, found) }))
  const names = resolvedQuery(municipality, query, resolved)
  const isListed = names.districts?.some((part) => isListedIn(municipality, part)) === true
  const lead = leadSentences(municipality, resolved)
  const about = aboutTowns(renamedSentences(resolved), lead, [...missing, ...wider])
  return { ...about, query: isListed ? names : null }
}

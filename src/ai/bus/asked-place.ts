/**
 * 聞かれた名前が、どこのことか（2027-01-01・PR-4・`docs/transit_data.md` §12.3）：まち（と、その地区）・合計・聞き返す・見つからない。
 *
 * AI の道具も、AI を使わない決まった質問も、ここを通る。名前の読み方は `domain/transit/place.ts`（まちを開いていれば、そのまちの地区が先）。
 */

import { transitMunicipality, type TransitMunicipalityRow } from '@/db/transit'
import { districtNamed } from '@/domain/transit/district-conditions'
import { municipalityOf } from '@/domain/transit/municipality'
import { isNamedBy } from '@/domain/transit/municipality-match'
import { type OpenTown, resolveAskedPlace, type TransitPlace } from '@/domain/transit/place'
import { municipalityRows } from '@/domain/transit/search'
import { townsNamed } from '@/domain/transit/town-places'
import { type TransitMunicipality } from '@/shared/transit'

/** まち 1 つの、答えのもと。 */
export type Town = {
  readonly row: TransitMunicipalityRow
  readonly municipality: TransitMunicipality
}

export type AskedPlace =
  /** `districtJa` は、名前に続いていた言葉か、開いているまちの地区の名前（一覧に無い地区・地区ではない言葉のこともある）。 */
  | { readonly kind: 'town'; readonly town: Town; readonly districtJa: string | null }
  | Exclude<TransitPlace, { readonly kind: 'one' }>
  /** 全国（「全国」「日本」）。 */
  | { readonly kind: 'nation' }
  /** まちを言われていないし、開いてもいない。 */
  | { readonly kind: 'unsaid' }

/** 全国を指す言葉。 */
const NATION = /^(?:日本|全国|国内|日本国内)(?:の?全体|中)?$/

/** コードのまち（知らないコードは null）。 */
export async function townAt(code: string): Promise<Town | null> {
  const row = await transitMunicipality(code)
  return row === null ? null : { row, municipality: municipalityOf(row) }
}

function openTownOf(
  open: Town | null,
  rows: Awaited<ReturnType<typeof municipalityRows>>,
): OpenTown | null {
  const row = rows.find(({ code }) => code === open?.row.code)
  if (open === null || row === undefined) return null
  return { row, districtsJa: open.municipality.districts.map(({ nameJa }) => nameJa) }
}

/** 地区の名前のあとに付く、場所の言い方（「東町地区」「川根のほう」「中浜あたり」）。 */
const AREA_ENDING = /(?:の?(?:ほう|方|方面|あたり|辺り|辺|周辺|付近|エリア|近く))$|地区$/

/** 名前のあとに付く、地形などの言葉（「蒜山高原」「足摺半島」「城崎温泉」）。 */
const LANDFORM = /(?:高原|半島|温泉郷?|渓谷|峡谷|海岸|湖畔|台地|盆地|平野)$/

/** 地形の言葉を外した名前（「蒜山高原」→「蒜山」）。外すものが無いか、1 字になれば空。 */
function withoutLandform(text: string): string {
  const name = text.replace(LANDFORM, '')
  return name !== text && name.length > 1 ? name : ''
}

/** 「の」でつないだ言葉の、はじめの名前（「祖谷のかずら橋」→「祖谷」）。1 字なら使わない（「山の手」）。 */
function headPart(text: string): string {
  const [head = ''] = text.split('の')
  return head !== text && head.length > 1 ? head : ''
}

/** 「旧」を外した名前（「旧川根町」→「川根町」）。 */
function withoutFormer(text: string): string {
  return text.replace(/^旧の?/, '')
}

/** 言い方を外した形の候補（はじめが、外していないもの）：「地区」「のほう」・「旧」・「高原」「半島」など・「の」のうしろ。 */
function plainForms(text: string): readonly string[] {
  const bare = withoutFormer(text.replace(AREA_ENDING, ''))
  return [text, bare, withoutLandform(bare), headPart(text)].filter((form) => form !== '')
}

/**
 * 住所の町の名前を探すときの形（一覧に当たらなかった名前だけ）。合併する前の「市」「区」も外す——「江刺区」の町は「江刺田原」。**外していない形を
 * 先に**：「大和町」という本当の町があれば、「大和田」のことにしない。
 */
export function townForms(askedJa: string): readonly string[] {
  const forms = plainForms(askedJa)
  const stems = forms.map((form) => form.replace(/[市町村区郡]$/, ''))
  return [...new Set([...forms, ...stems.filter((stem) => stem.length > 1)])]
}

/** 開いているまちの中に、その名前の町があるか（「江刺」「本通」は、一覧の地区の名前に無くても、住所にはある）。調べられなければ、無いものとする。 */
async function hasTownNamed({ row }: Town, nameJa: string): Promise<boolean> {
  const found = await Promise.all(
    townForms(nameJa).map((form) => townsNamed(row.code, form).catch(() => [])),
  )
  return found.some((towns) => towns.length > 0)
}

/** 市区町村の名前としては見つからなかったとき：開いているまちの中の町なら、そこのこと。 */
async function insideOpen(
  open: Town | null,
  placeJa: string,
  place: Exclude<TransitPlace, { readonly kind: 'one' }>,
): Promise<AskedPlace> {
  const isUnknown = place.kind === 'none' || place.kind === 'near'
  return open !== null && isUnknown && (await hasTownNamed(open, placeJa))
    ? { kind: 'town', town: open, districtJa: placeJa }
    : place
}

/** 聞かれた名前（言われていなければ null）→ どこのことか。`openCode` は、開いているまち。 */
export async function askedPlaceOf(
  placeJa: string | null,
  openCode: string | null,
): Promise<AskedPlace> {
  const open = openCode === null ? null : await townAt(openCode)
  if (placeJa === null) {
    return open === null ? { kind: 'unsaid' } : { kind: 'town', town: open, districtJa: null }
  }
  if (NATION.test(placeJa.normalize('NFKC').trim())) return { kind: 'nation' }
  const rows = await municipalityRows()
  const place = resolveAskedPlace(placeJa, rows, openTownOf(open, rows))
  if (place.kind !== 'one') return insideOpen(open, placeJa, place)
  const town = place.row.code === open?.row.code ? open : await townAt(place.row.code)
  return town === null ? { kind: 'none' } : { kind: 'town', town, districtJa: place.restJa }
}

/** このまちの地区の名前か（一部でもよい）。 */
function isListedIn({ municipality }: Town, part: string): boolean {
  return municipality.districts.some(({ nameJa }) => districtNamed(nameJa, part))
}

/** 聞かれた地区の名前（比べられる形にそろえたもの）。まち自身の名前（「島田市」）は、地区ではなく、まちの全体のことなので外す。 */
export function districtsAskedOf(asked: readonly string[], town: Town): readonly string[] {
  return asked
    .map((each) => districtPartOf(each, town))
    .filter((part) => isListedIn(town, part) || !isNamedBy(part, town.row))
}

/**
 * 聞かれた地区の名前を、このまちの地区の名前と比べられる形にする：頭のまちの名前（「島田市東町」）と、終わりの「地区」「のほう」などを外す。
 * そのままで当たる地区があれば、外さない（「北地区」という名前の地区もある）。
 */
function districtPartOf(asked: string, town: Town): string {
  const { row } = town
  const isListed = (part: string): boolean => isListedIn(town, part)
  const text = asked.normalize('NFKC').trim()
  const own = [row.label, row.name].find((name) => text.startsWith(name) && text !== name) ?? ''
  const inside = text.slice(own.length).replace(/^の/, '').trim()
  return [text, ...plainForms(inside)].find(isListed) ?? inside
}

/**
 * どこのことかが、言葉の残りなしに決まったか（決まった質問を、AI を使わずに答えてよいか）。まちの名前のあとに、地区の名前ではない言葉が
 * 残っていれば（「島田市の人口」「島田市の平日 5 本以下の地区」）、AI が読む。
 */
export function isPlain(place: AskedPlace): boolean {
  if (place.kind === 'area' || place.kind === 'many') return true
  if (place.kind !== 'town') return false
  const { town, districtJa } = place
  return districtJa === null || isListedIn(town, districtPartOf(districtJa, town))
}

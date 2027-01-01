/**
 * まちを名前で探すときの、比べ方と並べ方（純関数・2026-12-31）。共通 API（`GET /api/transit/municipalities?q=`）と、バスの画面の
 * ヘッダの検索欄（打った言葉を外へ送らずに、手元の一覧と比べる）が使う。
 *
 * 打った言葉を、市区町村の呼び方（都道府県つき・政令指定都市の市の名前・区だけ・「市」などを省いた形）と比べる。並びは、当たり方の近い順。
 * 同じ近さなら、人口の多い市から（区は市の人口で見て、区どうしはコードの順）——「横浜」で、青森県の横浜町より先に横浜市の区を出す。
 * **1 路線だけの場所の人の数では並べない**（路線の分け方が会社で違うので、まちの順位にすると誤りになる）。
 */

import { foldedText } from '@/domain/towns/key'
import { cityOfWard, wardOf } from '@/shared/municipality'

/** 比べるのに要る、まちの呼び方。 */
export type NamedMunicipality = {
  readonly code: string
  /** 「横浜市港北区」。 */
  readonly name: string
  /** 「神奈川県横浜市港北区」。 */
  readonly label: string
  readonly prefecture: string
  /** 人口（並べるときの、市の大きさに使う）。 */
  readonly people: number
}

/** 市区町村の名前の、よく打たれる別の字（「梼原町」「塩釜市」「鯵ヶ沢町」「竜ケ崎市」）。名前と打った言葉の両方をそろえる。 */
const SPELLINGS: Readonly<Record<string, string>> = { 檮: '梼', 竈: '釜', 鰺: '鯵', 龍: '竜' }

/** 市区町村の名前を比べる形にそろえる（全角と空白・ゆれる字・よく打たれる別の字）。 */
export function municipalityKey(name: string): string {
  return foldedText(name).replace(/[檮竈鰺龍]/g, (letter) => SPELLINGS[letter] ?? letter)
}

/** 名前の終わりの「市」「区」「町」「村」と、頭の「〜郡」（「高岡郡檮原町」と打たれることがある）。 */
const KIND_ENDING = /[市区町村]$/
const COUNTY = /^.+?郡(?=.+[町村]$)/

/** まちの呼び方（比べる形にそろえたもの）。`city` は、政令指定都市の市の名前（1 つの区だけを指さない）。 */
type Names = Readonly<Record<'whole' | 'ward' | 'city', readonly string[]>>

function namesOf({ label, name, prefecture }: NamedMunicipality): Names {
  const city = cityOfWard(name)
  const ward = wardOf(name)
  return {
    whole: [label, name].map(municipalityKey),
    ward: (ward === null ? [] : [ward]).map(municipalityKey),
    city: (city === null ? [] : [city, `${prefecture}${city}`]).map(municipalityKey),
  }
}

/** 終わりの「市」などを省いた形。 */
function shortened(names: readonly string[]): string[] {
  return names.map((name) => name.replace(KIND_ENDING, ''))
}

/**
 * 当たり方（小さいほど近い）。当たらなければ null。
 * 名前ぴったり → 「市」などを省いてぴったり（政令指定都市は、市の名前でも） → 区の名前だけで、同じく省いてぴったり → 頭から（市か区の
 * 名前だけをぴったり打ったときも、ここ） → 途中。
 */
function closenessOf(query: string, { whole, ward, city }: Names): number | null {
  const all = [...whole, ...city, ...ward]
  const ways = [
    whole.includes(query),
    shortened([...whole, ...city]).includes(query),
    shortened(ward).includes(query),
    all.some((name) => name.startsWith(query)),
    all.some((name) => name.includes(query)),
  ]
  const closeness = ways.indexOf(true)
  return closeness < 0 ? null : closeness
}

/** 打った言葉 → 比べる形（全角と空白・ゆれる字をそろえ、「〜郡」を外す）。 */
function queryKey(query: string, prefectures: readonly string[]): string {
  const folded = municipalityKey(query)
  const prefecture = prefectures.find((name) => folded.startsWith(name)) ?? ''
  return `${prefecture}${folded.slice(prefecture.length).replace(COUNTY, '')}`
}

/** 市の呼び方（政令指定都市の区は、その市）。 */
function cityLabelOf({ name, label, prefecture }: NamedMunicipality): string {
  const city = cityOfWard(name)
  return city === null ? label : `${prefecture}${city}`
}

/** 市ごとの人口（政令指定都市は、区を足す）。 */
function cityPeople(rows: readonly NamedMunicipality[]): ReadonlyMap<string, number> {
  const sizes = new Map<string, number>()
  rows.forEach((row) => {
    const city = cityLabelOf(row)
    sizes.set(city, (sizes.get(city) ?? 0) + row.people)
  })
  return sizes
}

/**
 * 打った言葉が、そのまちの名前そのものか（「市」などを省いても・区の名前だけでも）。政令指定都市の市の名前（「横浜」）は、どの区かを
 * 言っていないので違う。頭だけ・途中だけの当たり（「東京」→ 東京都千代田区）も違う。
 */
export function isNamedBy(query: string, municipality: NamedMunicipality): boolean {
  const { whole, ward } = namesOf(municipality)
  const own = [...whole, ...ward]
  const key = queryKey(query, [municipalityKey(municipality.prefecture)])
  return own.includes(key) || shortened(own).includes(key)
}

/** 名前で探す（近い順。同じ近さなら大きな市から、同じ市の区はコードの順）。 */
export function municipalitiesMatching<T extends NamedMunicipality>(
  query: string,
  rows: readonly T[],
): T[] {
  const prefectures = [...new Set(rows.map(({ prefecture }) => municipalityKey(prefecture)))]
  const key = queryKey(query, prefectures)
  if (key === '') return []
  const sizes = cityPeople(rows)
  return rows
    .flatMap((row) => {
      const closeness = closenessOf(key, namesOf(row))
      return closeness === null ? [] : [{ row, closeness, size: sizes.get(cityLabelOf(row)) ?? 0 }]
    })
    .sort(
      (a, b) =>
        a.closeness - b.closeness || b.size - a.size || a.row.code.localeCompare(b.row.code),
    )
    .map(({ row }) => row)
}

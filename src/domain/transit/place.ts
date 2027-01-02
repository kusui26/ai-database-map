/**
 * まちの名前を 1 つに決める（純関数・2027-01-01・PR-4・AI の道具と、AI を使わない答え）。
 *
 * 画面の検索欄（`municipality-match.ts`）は候補を並べて選んでもらうが、チャットでは 1 つに決めるか、聞き返すかを決める。
 *
 * - 政令指定都市は区ごとに数えているので、市の名前（「横浜市」「横浜」）は市の合計（`area`）にする
 * - 都道府県（「高知県」。「高知」は高知市のほう）と東京 23 区も合計にする。まちどうしの順位は作らない
 * - 同じ名前のまちがいくつもあれば（府中市・北区）、どれのことかを聞く（`many`）。推測で選ばない
 * - 名前の一部だけが当たるまちは、1 つでも、そのまちとは決めない（`near`：「東町」は、熊本県玉東町のことではない）
 * - **まちを開いているときは、そのまちの地区を先に見る**（`resolveAskedPlace`）——島田市を開いて「東町は？」と聞けば、島田市の東町のこと
 */

import { type TransitMunicipalityListRow } from '@/db/transit'
import { cityOfWard, wardOf } from '@/shared/municipality'
import { districtNamed, isDistrictName } from './district-conditions'
import { isNamedBy, municipalitiesMatching, municipalityKey } from './municipality-match'

type Row = TransitMunicipalityListRow

/** まちをまとめたもの（政令指定都市・都道府県）。人は四捨五入する前の数。 */
export type TransitArea = {
  readonly kind: 'city' | 'prefecture'
  readonly nameJa: string
  readonly people: number
  readonly one: number
  readonly municipalities: readonly Row[]
}

export type TransitPlace =
  /** `restJa` は、まちの名前のあとに続いていた言葉（「土佐清水市中浜」の「中浜」）。 */
  | { readonly kind: 'one'; readonly row: Row; readonly restJa: string | null }
  | { readonly kind: 'area'; readonly area: TransitArea }
  | { readonly kind: 'many'; readonly rows: readonly Row[] }
  /** まちを並べた言葉（「島田市と藤枝市」）。1 つずつ答える。 */
  | { readonly kind: 'several'; readonly rows: readonly Row[] }
  /** 名前の一部だけが当たるまち（1 つでも、聞き返す）。 */
  | { readonly kind: 'near'; readonly rows: readonly Row[] }
  | { readonly kind: 'none' }

const NONE: TransitPlace = { kind: 'none' }
/** 終わりの「市」などと、都道府県の「県」など（「北海道」はそのまま）。 */
const KIND_ENDING = /[市区町村]$/
const PREFECTURE_ENDING = /[都府県]$/

function areaOf(kind: TransitArea['kind'], nameJa: string, rows: readonly Row[]): TransitArea {
  return {
    kind,
    nameJa,
    people: rows.reduce((sum, row) => sum + row.people, 0),
    one: rows.reduce((sum, row) => sum + row.one, 0),
    municipalities: rows,
  }
}

/** 当たった行 → 1 つ・いくつか・無し（無しなら null＝次の読み方を試す）。 */
function pickedFrom(rows: readonly Row[]): TransitPlace | null {
  const [first, ...others] = rows
  if (first === undefined) return null
  return others.length === 0 ? { kind: 'one', row: first, restJa: null } : { kind: 'many', rows }
}

/** 名前の比べ方（そのまま・終わりの「市」などを省いた形）。 */
type Reader = (name: string) => string
const asIs: Reader = (name) => municipalityKey(name)
const shortened: Reader = (name) => municipalityKey(name).replace(KIND_ENDING, '')

/** 政令指定都市の市の名前（「横浜市」「神奈川県横浜市」）。 */
function cityNamed(key: string, rows: readonly Row[], read: Reader): TransitPlace | null {
  const wards = rows.filter(({ name, prefecture }) => {
    const city = cityOfWard(name)
    return city !== null && [city, `${prefecture}${city}`].some((each) => read(each) === key)
  })
  const [first] = wards
  const city = first === undefined ? null : cityOfWard(first.name)
  return city === null ? null : { kind: 'area', area: areaOf('city', city, wards) }
}

/** 都道府県つきの名前（「高知県土佐清水市」・1 つしか無い）。 */
function labelNamed(key: string, rows: readonly Row[], read: Reader): TransitPlace | null {
  return pickedFrom(rows.filter(({ label }) => read(label) === key))
}

/** まちの名前か、政令指定都市の区の名前だけ（「府中市」「港北区」）。「北区」は東京都にも札幌市にもあるので、一緒に見る。 */
function nameOrWardNamed(key: string, rows: readonly Row[], read: Reader): TransitPlace | null {
  return pickedFrom(
    rows.filter(({ name }) =>
      [name, wardOf(name)].some((each) => each !== null && read(each) === key),
    ),
  )
}

/** 都道府県（「高知県」・`short` なら「埼玉」も）。 */
function prefectureNamed(key: string, rows: readonly Row[], short: boolean): TransitPlace | null {
  const read = (name: string): string =>
    short ? municipalityKey(name).replace(PREFECTURE_ENDING, '') : municipalityKey(name)
  const inside = rows.filter(({ prefecture }) => read(prefecture) === key)
  const [first] = inside
  return first === undefined
    ? null
    : { kind: 'area', area: areaOf('prefecture', first.prefecture, inside) }
}

/** 「東京 23 区」（市区町村としては 23 に分かれている）。 */
const TOKYO_WARDS_JA = '東京 23 区'
const TOKYO_WARDS = /^(東京都?)?(の)?(23区(部|内|全体)?|特別区(部)?|都区部)$/

function tokyoWards(text: string, rows: readonly Row[]): TransitPlace | null {
  if (!TOKYO_WARDS.test(text.replaceAll(' ', ''))) return null
  const wards = rows.filter(({ name, prefecture }) => prefecture === '東京都' && /区$/.test(name))
  return { kind: 'area', area: areaOf('city', TOKYO_WARDS_JA, wards) }
}

/** その名前のまちがあるか（区の名前だけの当たりは数えない）。 */
function isMunicipalityName(key: string, rows: readonly Row[]): boolean {
  return rows.some(({ name }) => wardOf(name) === null && shortened(name) === key)
}

/** まちを並べる言葉（「島田市と藤枝市」）。 */
const JOINER = /^(?:と|や|、|・|,|および)\s*/

/** まちの名前のあとに、別のまちを並べていれば、その全部。 */
function joinedWith(first: Row, restJa: string, rows: readonly Row[]): TransitPlace | null {
  const joiner = JOINER.exec(restJa)
  if (joiner === null) return null
  const next = resolveTransitPlace(restJa.slice(joiner[0].length), rows)
  if (next.kind === 'one') return { kind: 'several', rows: [first, next.row] }
  return next.kind === 'many' || next.kind === 'several'
    ? { kind: 'several', rows: [first, ...next.rows] }
    : null
}

/** まちの名前で始まる言葉（「土佐清水市中浜」）。いちばん長い名前で切り、続きを返す（名前そのものは、先に `exactly` が読む）。 */
function startingWith(text: string, rows: readonly Row[]): TransitPlace | null {
  const names = rows
    .flatMap((row) => [row.label, row.name].map((name) => ({ row, name })))
    .filter(({ name }) => text.startsWith(name))
  const longest = Math.max(...names.map(({ name }) => name.length))
  const found = names.filter(({ name }) => name.length === longest)
  const [first, ...others] = found
  if (first === undefined) return null
  if (others.length > 0) return { kind: 'many', rows: found.map(({ row }) => row) }
  const restJa = text.slice(longest).trim()
  return joinedWith(first.row, restJa, rows) ?? { kind: 'one', row: first.row, restJa }
}

/** 名前の一部だけで当たるときの、聞き返す候補の数の上限（これより多ければ「見つからない」）。 */
const PARTIAL_LIMIT = 8

/** 名前の一部だけが当たるまち。「高岡郡檮原町」のように、郡の付いた名前は、そのまちの名前そのもの。 */
function partlyNamed(text: string, rows: readonly Row[]): TransitPlace | null {
  const found = municipalitiesMatching(text, rows)
  const named = pickedFrom(found.filter((row) => isNamedBy(text, row)))
  if (named !== null) return named
  return found.length === 0 || found.length > PARTIAL_LIMIT ? null : { kind: 'near', rows: found }
}

/** 「横浜市の港北区」→「横浜市港北区」。 */
function withoutLinks(text: string): string {
  return text.replace(/([都道府県市])の(?=.)/g, '$1')
}

/** まちの全部を言う終わり（「島田市内」「静岡県全体」「土佐清水市の中」）。地区の名前（「中」）と取り違えないように、の付く形だけを見る。 */
const WHOLE_ENDING = /(?<=[都道府県市区町村])(?:内|の?(?:全体|全域|全部)|の(?:中|内))$/

/** 名前そのものとしての読み方を、はっきりしたものから順に試す（当たらなければ null）。 */
function exactly(text: string, rows: readonly Row[]): TransitPlace | null {
  const key = municipalityKey(text)
  return (
    tokyoWards(text, rows) ??
    labelNamed(key, rows, asIs) ??
    cityNamed(key, rows, asIs) ??
    nameOrWardNamed(key, rows, asIs) ??
    prefectureNamed(key, rows, false) ??
    cityNamed(key, rows, shortened) ??
    labelNamed(key, rows, shortened) ??
    (isMunicipalityName(key, rows) ? nameOrWardNamed(key, rows, shortened) : null) ??
    prefectureNamed(key, rows, true) ??
    nameOrWardNamed(key, rows, shortened)
  )
}

/**
 * まちの名前 → 1 つのまち・合計・いくつかの候補・見つからない。読み方を、はっきりしたものから順に試す：
 * 都道府県つき → 政令指定都市 → まちか区の名前 → 都道府県 → 終わりの「市」などを省いた形（ここまで `exactly`）→ まちの名前で始まる →
 * 一部だけ。省いた形の「神奈川」は、横浜市神奈川区より先に神奈川県にする（まちの名前にあれば、まちが先：「高知」は高知市）。
 */
export function resolveTransitPlace(asked: string, rows: readonly Row[]): TransitPlace {
  const text = withoutLinks(asked.normalize('NFKC').trim().replace(WHOLE_ENDING, ''))
  if (municipalityKey(text) === '') return NONE
  return exactly(text, rows) ?? startingWith(text, rows) ?? partlyNamed(text, rows) ?? NONE
}

// --- 開いているまちの中で読む ------------------------------------------------------------------

/** 開いているまちと、その 1 路線だけの地区の名前。 */
export type OpenTown = { readonly row: Row; readonly districtsJa: readonly string[] }

/** 開いているまちを指す言葉（「このまち」「ここ」「うちの市」）。 */
const THIS_TOWN =
  /^(?:ここ|(?:この|当|うちの|いまの|開いている)(?:まち|町|市|区|村|街|自治体|市町村|市区町村))$/

/**
 * 聞かれた名前 → どこのことか。まちを開いていれば、そのまちの中で読む：そのまち自身 → **そのまちの地区** → ほかのまち → そのまちの地区の
 * 一部 → 名前の似たまち。同じ名前のまちがよそにあっても（諫早市の小川町と、埼玉県小川町）、地区が先——よそのまちは、
 * 都道府県を付ければ聞ける。
 */
export function resolveAskedPlace(
  asked: string,
  rows: readonly Row[],
  open: OpenTown | null,
): TransitPlace {
  const place = resolveTransitPlace(asked, rows)
  if (open === null) return place
  const text = asked.normalize('NFKC').trim()
  const inside = (restJa: string | null): TransitPlace => ({ kind: 'one', row: open.row, restJa })
  const hasDistrict = (matches: (nameJa: string, part: string) => boolean): boolean =>
    open.districtsJa.some((nameJa) => matches(nameJa, text))
  if (THIS_TOWN.test(text) || isNamedBy(text, open.row)) return inside(null)
  if (hasDistrict(isDistrictName)) return inside(text)
  if (place.kind !== 'near' && place.kind !== 'none') return place
  return hasDistrict(districtNamed) ? inside(text) : place
}

/** まちの呼び方：同じ名前のまちがほかに無ければ名前だけ、あれば都道府県を付ける（「府中市」→「東京都府中市」）。 */
export function callNameOf(
  { name, label }: Pick<Row, 'name' | 'label'>,
  rows: readonly Row[],
): string {
  const same = rows.filter((row) => row.name === name || wardOf(row.name) === name).length
  return same > 1 ? label : name
}

/** まちの名前として読む呼び方（文の中から探すとき。「市」などの付いたものだけ——「島田さん」を島田市にしない）。 */
function spokenNames({ label, name, prefecture }: Row): string[] {
  const [city, ward] = [cityOfWard(name), wardOf(name)]
  return [
    label,
    name,
    prefecture,
    ...(city === null ? [] : [city, `${prefecture}${city}`]),
    ...(ward === null ? [] : [ward]),
  ]
}

/**
 * 文の中に、そのまちの名前があるか。ひらがなで始まる名前（いの町・あま市）は、前の言葉の続きのことがあるので（「1 万人くら**いの町**」）、
 * 助詞か、ひらがなではない字のあとだけを読む。
 */
function hasName(text: string, name: string): boolean {
  const at = text.indexOf(name)
  if (at < 0) return false
  const before = text.charAt(at - 1)
  return !/^[ぁ-ん]/.test(name) || /^$|[^ぁ-ん]|[はがのをにでとも]/.test(before)
}

/** 文の中に出てくるまちの名前の全部（長い順・同じ長さなら先に出てくる順）。長い名前の一部（「静岡県島田市」の「島田市」）は数えない。 */
export function placeNamesIn(sentence: string, rows: readonly Row[]): string[] {
  const text = withoutLinks(sentence.normalize('NFKC'))
  const found = [...new Set(rows.flatMap(spokenNames))]
    .filter((name) => hasName(text, name))
    .sort((a, b) => b.length - a.length || text.indexOf(a) - text.indexOf(b))
  return found.reduce<{ names: string[]; rest: string }>(
    ({ names, rest }, name) =>
      rest.includes(name)
        ? { names: [...names, name], rest: rest.replaceAll(name, '／') }
        : { names, rest },
    { names: [], rest: text },
  ).names
}

/** 文の中に出てくる、いちばん長いまちの名前（同じ長さなら先に出てくるもの）。無ければ null。 */
export function placeNameIn(sentence: string, rows: readonly Row[]): string | null {
  return placeNamesIn(sentence, rows)[0] ?? null
}

/** 文の中に出てくる都道府県（「うちは愛知なんですが」）。人の名前（「山口さん」）や、ほかの名前の一部（「東京都」の「京都」）は読まない。 */
export function prefectureIn(sentence: string, rows: readonly Row[]): string | null {
  const text = sentence.normalize('NFKC')
  const names = [...new Set(rows.map(({ prefecture }) => prefecture))]
  const spoken = names.find((name) => {
    const short = name.replace(PREFECTURE_ENDING, '')
    return new RegExp(`(?<![一-龠])${short}(?:[都府県](?![一-龠])|(?![一-龠さ]))`).test(text)
  })
  return spoken ?? null
}

/** 名前だけの質問（「大阪は？」「浜松だと？」）の、名前のうしろの言葉。 */
const AFTER_NAME = /(?:は|って|だと|では|なら|の場合は?|も)?[?!。、\s]*$/
/** 文の終わりに添えた、名前だけの質問（「…の順に出して。大阪は？」）。 */
const LAST_NAME = /[。?!\n]\s*([^。?!、\s]{2,8}?)(?:は|だと|なら|の場合は?)[?!。\s]*$/

/**
 * 質問に出てくるまちの名前。文の中では「市」などの付いた名前だけを読み（「島田さん」を島田市にしない）、名前だけの質問では、省いた
 * 名前（「大阪は？」。終わりの文だけでもよい）も読む。名前の一部だけが当たるもの（「東町は？」と玉東町）は、まちの名前とみない。無ければ
 * null。
 */
export function namedPlaceIn(question: string, rows: readonly Row[]): string | null {
  const spoken = placeNameIn(question, rows)
  if (spoken !== null) return spoken
  const text = question.normalize('NFKC').trim()
  const name = LAST_NAME.exec(text)?.[1] ?? text.replace(AFTER_NAME, '')
  const { kind } = resolveTransitPlace(name, rows)
  return kind === 'none' || kind === 'near' ? null : name
}

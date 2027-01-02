/**
 * バスが 1 路線だけの地区を絞る条件（純関数・2027-01-01・PR-4・`docs/transit_data.md` §12）。
 *
 * 本数・日曜・路線は、地区 × 路線の行ごとに見る——場所によって違う路線が来る地区では、条件に合う路線の来る所に住む人だけを足す。
 * 地区の名前・人の数・75 歳以上・洪水は、足したあとの地区で見る。人の数と割合は、表に出る数（四捨五入したもの）で比べる——「50% 以上」で
 * 絞って、表に「50%」とある地区（49.6%）が抜けないように。
 */

import { type TransitMunicipalityRow } from '@/db/transit'
import { townKey } from '@/domain/towns/key'
import { formatNumber } from '@/shared/format'
import { type DistrictConditions, type DistrictQuery, type TransitDistrict } from '@/shared/transit'
import { tripCount } from './numbers'

const PERCENT = 100

type Row = TransitMunicipalityRow['districts'][number]

/** 地区の名前そのものか（丁目は省いてもよい：「豊島」と「豊島五丁目」）。 */
const BLOCK_ENDING = /[一二三四五六七八九十]+丁目$/
export function isDistrictName(nameJa: string, asked: string): boolean {
  const [name, key] = [townKey(nameJa), townKey(asked)]
  return name === key || name.replace(BLOCK_ENDING, '') === key
}

/**
 * 「この言葉で**始まる**名前の地区だけ」の印（`?district=^飯田`）。ふつうは名前の一部でも当てるので、「飯田」で「八本松町飯田」も出る。旧町村の名前で
 * 聞かれて、どの地区のことかが決まっているとき（`town-districts.ts`）は、よその町が入らないように、始まりで当てる。
 */
const STARTS_WITH = '^'
export function startingWith(nameJa: string): string {
  return `${STARTS_WITH}${nameJa}`
}

/** 聞かれた名前を、言葉と、始まりで当てるかに分ける。 */
type NamePart = { readonly textJa: string; readonly isStart: boolean }
function partOf(asked: string): NamePart {
  const isStart = asked.startsWith(STARTS_WITH)
  return { textJa: isStart ? asked.slice(STARTS_WITH.length) : asked, isStart }
}

/** 聞かれた名前の言葉（印は外す）。 */
export function spokenName(asked: string): string {
  return partOf(asked).textJa
}

/**
 * 地区の名前の一部が当たるか。住所を探すときと同じそろえ方をする——データの名前は「豊島五丁目」「大字中浜」で、聞く人は「豊島５丁目」
 * 「中浜」と書く。**1 字の言葉は、その名前の地区だけ**（「山のほう」を、切山のことにしない）。
 */
export function districtNamed(nameJa: string, asked: string): boolean {
  const { textJa, isStart } = partOf(asked)
  const key = townKey(textJa)
  if (isStart) return key !== '' && townKey(nameJa).startsWith(key)
  return key.length > 1 ? townKey(nameJa).includes(key) : isDistrictName(nameJa, textJa)
}

/** 本数か日曜で絞っているか（時刻表が要る）。 */
function needsTimetable({ maxTrips, minTrips, sunday }: DistrictConditions): boolean {
  return maxTrips !== undefined || minTrips !== undefined || sunday !== undefined
}

/** 本数と日曜の条件に合うか。時刻表が無くて比べられなければ null。 */
export function tripsMatch(row: Row, conditions: DistrictConditions): boolean | null {
  if (!needsTimetable(conditions)) return true
  const { weekday, sunday } = row
  if (weekday === null || sunday === null) return null
  const { maxTrips = Infinity, minTrips = 0, sunday: asked } = conditions
  const isWithin = weekday <= maxTrips && weekday >= minTrips
  return isWithin && (asked === undefined || (asked === 'none') === (sunday === 0))
}

/** 足したあとの地区の条件に合うか。 */
export function districtMatches(
  { nameJa, people, over75, people2050, flood }: TransitDistrict,
  conditions: DistrictConditions,
): boolean {
  const { districts, minPeople, maxPeople, minOver75, maxFuture } = conditions
  return (
    (districts === undefined || districts.some((part) => districtNamed(nameJa, part))) &&
    people >= (minPeople ?? 0) &&
    people <= (maxPeople ?? Infinity) &&
    Math.round(over75.share * PERCENT) >= (minOver75 ?? 0) &&
    people2050 <= (maxFuture ?? Infinity) &&
    (conditions.flood !== true || flood > 0)
  )
}

/** 数の条件の言い方。言われていなければ空。 */
function boundJa(value: number | undefined, words: (count: string) => string): string[] {
  return value === undefined ? [] : [words(formatNumber(value, 'int'))]
}

/** 本数の条件の言い方（「平日の本数が片道 5 本以下」）。 */
function tripsJa(trips: number | undefined, bound: '以下' | '以上'): string[] {
  return trips === undefined ? [] : [`平日の本数が片道 ${tripCount(trips)} 本${bound}`]
}

/** 文に並べる名前の数の上限（AI が、地域の呼び名を 39 の地区の名前に直したことがある）。 */
const NAMES_SHOWN = 6

/** 名前を並べる（「「中浜」「松尾」」。多ければ「…など 39」）。 */
export function namesSaidJa(names: readonly string[], joiner = '', max = NAMES_SHOWN): string {
  const shown = names.slice(0, max).map((each) => `「${spokenName(each)}」`)
  const rest = names.length > max ? `など ${names.length} のどれか` : ''
  return `${shown.join(joiner)}${rest}`
}

/** 旧町村の地区の、名前の始まりを並べる（27 になる旧町村もある。知らない名前が多いので、少なめに）。 */
const STARTS_SHOWN = 4
export function startsSaidJa(starts: readonly string[], joiner: string): string {
  return namesSaidJa(starts, joiner, STARTS_SHOWN)
}

/** 聞かれた名前を、名前の一部で当てるものと、始まりで当てるものに分けて並べる（無ければ空の文字）。 */
function namesByKind(asked: readonly string[], joiner: string): readonly [string, string] {
  const starts = asked.filter((each) => partOf(each).isStart)
  const partly = asked.filter((each) => !partOf(each).isStart)
  return [namesSaidJa(partly, joiner), startsSaidJa(starts, joiner)]
}

/** どの名前の地区か（「名前に「中浜」か「松尾」の付く」・「名前が「田原」か「伊手」で始まる」）。 */
export function namedDistrictsJa(asked: readonly string[]): string {
  const [partly, starts] = namesByKind(asked, 'か')
  if (starts === '') return `名前に${partly}の付く`
  return partly === '' ? `名前が${starts}で始まる` : `名前に${partly}が付くか、${starts}で始まる`
}

/** 地区の名前の条件の言い方。 */
function districtNamesJa(asked: readonly string[]): string {
  const [partly, starts] = namesByKind(asked, '')
  if (starts === '') return `地区の名前が${partly}`
  return `地区の名前が${partly === '' ? '' : `${partly}か、`}${starts}で始まる`
}

/** 名前の条件の言い方。 */
function namesJa({ districts, line }: DistrictConditions): string[] {
  return [
    ...(districts === undefined ? [] : [districtNamesJa(districts)]),
    ...(line === undefined ? [] : [`「${line}」が来る`]),
  ]
}

/** 条件の言い方（1 つずつ）。 */
function wordsOf(conditions: DistrictConditions): string[] {
  const { minPeople, maxPeople, maxTrips, minTrips, minOver75, maxFuture } = conditions
  const { sunday, flood } = conditions
  return [
    ...namesJa(conditions),
    ...boundJa(minPeople, (count) => `${count} 人以上が住む`),
    ...boundJa(maxPeople, (count) => `${count} 人以下が住む`),
    ...tripsJa(maxTrips, '以下'),
    ...tripsJa(minTrips, '以上'),
    ...(minOver75 === undefined ? [] : [`75 歳以上が ${minOver75}% 以上`]),
    ...boundJa(maxFuture, (count) => `2050 年の推計が ${count} 人以下`),
    ...(sunday === undefined ? [] : [sunday === 'none' ? '日曜に 1 本も来ない' : '日曜も来る']),
    ...(flood === true ? ['洪水の浸水想定区域に住む人がいる'] : []),
  ]
}

/** 条件の言い方（「平日の本数が片道 5 本以下・日曜に 1 本も来ない」）。絞っていなければ null。 */
export function conditionsJa(conditions: DistrictConditions): string | null {
  const words = wordsOf(conditions)
  return words.length === 0 ? null : words.join('・')
}

/** まちの全部の地区ではなく、一部を聞いているか（条件・数のどちらか）。 */
export function isNarrowed(query: DistrictQuery): boolean {
  return conditionsJa(query) !== null || query.limit !== undefined
}

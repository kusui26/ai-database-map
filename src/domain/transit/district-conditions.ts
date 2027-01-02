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
 * 地区の名前の一部が当たるか。住所を探すときと同じそろえ方をする——データの名前は「豊島五丁目」「大字中浜」で、聞く人は「豊島５丁目」
 * 「中浜」と書く。**1 字の言葉は、その名前の地区だけ**（「山のほう」を、切山のことにしない）。
 */
export function districtNamed(nameJa: string, part: string): boolean {
  const key = townKey(part)
  return key.length > 1 ? townKey(nameJa).includes(key) : isDistrictName(nameJa, part)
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
export function namesSaidJa(names: readonly string[], joiner = ''): string {
  const shown = names.slice(0, NAMES_SHOWN).map((each) => `「${each}」`)
  const rest = names.length > NAMES_SHOWN ? `など ${names.length} のどれか` : ''
  return `${shown.join(joiner)}${rest}`
}

/** 名前の条件の言い方。 */
function namesJa({ districts, line }: DistrictConditions): string[] {
  return [
    ...(districts === undefined ? [] : [`地区の名前が${namesSaidJa(districts)}`]),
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

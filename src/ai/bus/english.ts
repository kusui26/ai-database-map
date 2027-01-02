/**
 * 英語の質問で、AI の文を出せないときの、サーバの英語の文（2027-01-01・PR-4）。
 *
 * ふだんは AI が英語で答える（数字は同じように照らす）。合わなかったときと、AI が止まっているときに、これを出す。まちの名前は日本語のまま。
 */

import { formatNumber } from '@/shared/format'
import {
  TRANSIT_FUTURE_YEAR,
  type TransitMunicipality,
  type TransitNation,
  type TransitPeople,
} from '@/shared/transit'

const MILLION = 1_000_000
const count = (people: number): string => formatNumber(people, 'int')

/** 「28%」「1% 未満」→ 英語（「less than 1%」）。 */
function shareEn({ shareJa }: TransitPeople): string {
  if (shareJa.endsWith('未満')) return 'less than 1%'
  return shareJa.endsWith('以上') ? 'more than 99%' : shareJa
}

const PLACE_EN =
  'places that are more than 1 km from a train station and where only one bus route comes within 500 m'
const NOT_RIDERS_EN = 'These are the people who live there, not bus passengers.'

/** 先の年の数を言ったとき、添えること。 */
export const ASSUMPTION_EN =
  'Projections for future years assume that every bus line stays as it is today.'

/** 洪水の数を言ったとき、添えること。 */
export const FLOOD_NOTE_EN =
  'This counts river flooding only (not tsunami, storm surge or landslides), and it does not mean that a place is safe.'

/** まち 1 つの文。 */
export function townEn(municipality: TransitMunicipality): string {
  const { labelJa, oneLine, zeroReason, coverage } = municipality
  if (zeroReason !== null) {
    return `In ${labelJa}, no such places were found. ${shareEn(coverage)} of the people who live there can walk to a station or a regular bus stop.`
  }
  const { people, over75, byYear } = oneLine
  const future = byYear.find(({ year }) => year === TRANSIT_FUTURE_YEAR)?.people ?? 0
  return [
    `In ${labelJa}, ${count(people)} people (${shareEn(oneLine)} of the population) live in ${PLACE_EN}.`,
    `${count(over75.people)} of them (${shareEn(over75)}) are 75 or older.`,
    `The projection for ${TRANSIT_FUTURE_YEAR} is ${count(future)} people.`,
    NOT_RIDERS_EN,
  ].join(' ')
}

/** 全国の文。 */
export function nationEn({ oneLine }: TransitNation): string {
  return `About ${Math.round(oneLine.people / MILLION)} million people in Japan (${shareEn(oneLine)} of the population) live in ${PLACE_EN}. ${NOT_RIDERS_EN}`
}

/** まちが決まらないとき。 */
export const WHICH_PLACE_EN =
  'Which city, town, village or ward do you mean? Please type its name, for example 土佐清水市 or 島田市.'

/** AI の文を出せなかったわけ（はじめの文）。 */
export const BUSY_EN = 'The AI cannot answer right now, so here is what the data shows.'
export const UNSURE_EN = 'I could not answer that exactly, so here is what the data shows.'

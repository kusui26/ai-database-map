/**
 * 名前（地区か路線）で聞かれて、条件に合う地区が 1 つも無いときの文（純関数・2027-01-01・PR-4）。
 *
 * **「見つからない」と「あるが、条件に合わない」を分ける。** 1 つにまとめると、日曜も来る伊太を「日曜に来ない」で聞かれたとき、「伊太は、
 * 1 路線だけの地区の一覧に見つかりません」と、あるものを無いと言った。条件に合わないときは、その地区・路線の、本当の数と本数を言う。
 */

import { type TransitMunicipalityRow } from '@/db/transit'
import { conditionsJa, namesSaidJa, spokenName } from './district-conditions'
import { type ListFacts, type NamedOnly } from './district-sentences'
import { linesAsked } from './line-name'
import { namedLineJa } from './lines'
import { tripsJa } from './numbers'

/** 聞かれた名前（「「中浜」か「松尾」」）。 */
export function eitherJa(asked: readonly string[]): string {
  return namesSaidJa(asked, 'か')
}

/** 名前で聞かれた地区が、一覧に無い。 */
function unlistedDistrict(row: TransitMunicipalityRow, asked: readonly string[]): string[] {
  return [
    `「${asked.map(spokenName).join('・')}」は、${row.label}の、バスが 1 路線だけの地区の一覧に見つかりません。`,
    '駅の近く・2 路線以上のバスが来る・予約制の交通がある・バス停が見つからない、のどれかの所か、地区の名前の書き方が違うのかもしれません。建物や施設のまわりのことは、ふだんの地図でその場所を押してから「ここに来るバスは？」と聞くと分かります。',
  ]
}

/** 路線の名前を並べる（「「湯日線」」「「a」か「b」」）。多ければ、数で言う。 */
const NAMED_LINES_MAX = 3
function linesSaidJa(names: readonly string[]): string {
  return names.length > NAMED_LINES_MAX ? `${names.length} 路線` : eitherJa(names)
}

/** 条件に合わないことの言い方。時刻表が無くて比べられない所があれば、そこは分けて言う。 */
function verdictJa(asked: string, words: string, unknownTrips: number, found: NamedOnly): string {
  const { total, unmatchedLinesJa, unknownLinesJa } = found
  if (unknownTrips === 0) return `${asked}は、${words}には合いません。`
  if (total > 1) {
    return `${asked}に、${words}に合う地区は見つかりませんでした（${unknownTrips} 地区には、本数が分からず、比べられない所があります）。`
  }
  return unmatchedLinesJa.length === 0
    ? `${asked}に来るバスの本数は分からないので、${words}に合うかどうかも分かりません。`
    : `${asked}の、${linesSaidJa(unmatchedLinesJa)}が来る所は、${words}には合いません。${linesSaidJa(unknownLinesJa)}が来る所は、本数が分からないので比べられません。`
}

/** 地区はあるが、ほかの条件に合わない。 */
function unmatchedDistrict({ query, unknownTrips }: ListFacts, found: NamedOnly): string[] {
  const { districts = [], ...rest } = query
  const words = `条件（${conditionsJa(rest) ?? ''}）`
  return [verdictJa(eitherJa(districts), words, unknownTrips, found), ...found.sentencesJa]
}

/** 路線だけが来る地区が無い（路線が来ないのか、来るが 1 路線だけの所が無いのか）。言えるのは、このまちの中のことだけ。 */
function unlistedLine(
  row: TransitMunicipalityRow,
  asked: string,
  lines: TransitMunicipalityRow['lines'],
): string[] {
  return lines.length > 0
    ? [
        `${row.label}に「${asked}」は来ますが、このまちの中に、この路線だけが来る場所は見つかりませんでした。`,
        'このまちの沿線には、どこにも、歩いて行ける駅か、ほかのバスか、予約制の交通があります。',
      ]
    : [`${row.label}に来るバスの中に、「${asked}」という路線は見つかりません。`]
}

/** 路線だけが来る地区はあるが、ほかの条件に合わない。路線が 1 つに決まれば、その本数も言う。 */
function unmatchedLine(
  row: TransitMunicipalityRow,
  { query }: ListFacts,
  { total, matched }: NamedOnly,
  lines: TransitMunicipalityRow['lines'],
): string[] {
  const { line: asked = '', ...rest } = query
  const [line, ...others] = lines
  const count = `${row.label}で、「${asked}」だけが来る地区は ${total} か所（${matched.peopleJa}）あります`
  return [
    `${count}が、条件（${conditionsJa(rest) ?? ''}）に合う地区は見つかりませんでした。`,
    ...(line === undefined || others.length > 0
      ? []
      : [
          `${namedLineJa({ operatorJa: line.operator, nameJa: line.name })}：${tripsJa(line, line.days)}。`,
        ]),
  ]
}

/** 名前で聞かれて、条件に合う地区が無いときの文。 */
export function missingSentences(row: TransitMunicipalityRow, facts: ListFacts): string[] {
  const { query, byName } = facts
  const found = byName !== null && byName.total > 0 ? byName : null
  if (query.districts !== undefined) {
    return found === null ? unlistedDistrict(row, query.districts) : unmatchedDistrict(facts, found)
  }
  const asked = query.line ?? ''
  const lines = linesAsked(row.lines, asked)
  return found === null ? unlistedLine(row, asked, lines) : unmatchedLine(row, facts, found, lines)
}

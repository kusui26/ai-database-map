/**
 * バスが 1 路線だけの地区の一覧を、条件で絞って並べる（2027-01-01・PR-4・`docs/transit_data.md` §12）。
 *
 * 画面の下書き・CSV・AI の道具が同じものを使う。AI は、聞かれたことを条件（`DistrictQuery`）に直すだけで、絞り込みも、合計も、文も、
 * ここが作る。人の数は、足し終えてから 1 回だけ四捨五入する。
 */

import { transitMunicipality, type TransitMunicipalityRow } from '@/db/transit'
import {
  type DistrictQuery,
  TRANSIT_FUTURE_YEAR,
  type TransitDistrict,
  type TransitDistrictList,
} from '@/shared/transit'
import { conditionsJa, districtMatches, tripsMatch } from './district-conditions'
import {
  DISTRICT_ORDER_LABELS_JA,
  districtsInOrder,
  rankedCount,
  usableOrder,
} from './district-order'
import {
  caveatSentences,
  draftSentences,
  type ExactPeople,
  type ListFacts,
  listSentences,
  type NamedOnly,
  type NarrowedDistrict,
  notListedJa,
  reasonJa,
} from './district-sentences'
import { districtsOf } from './districts'
import { linesAsked } from './line-name'
import { shortLineNameJa } from './lines'
import { municipalityNotes, municipalitySources } from './municipality'
import { peopleOf } from './numbers'
import { yearRowOf } from './one-line'
import { futureSentences } from './outlook'
import { odptNoticesJa } from './sources'

type Rows = TransitMunicipalityRow['districts']

/** 条件に出てくる路線の行（路線で絞っていなければ全部）。 */
function rowsOfLine(row: TransitMunicipalityRow, part: string | undefined): Rows {
  if (part === undefined) return row.districts
  const ids = new Set(linesAsked(row.lines, part).map(({ id }) => id))
  return row.districts.filter(({ lineId }) => ids.has(lineId))
}

type Summed = 'people' | 'people2050' | 'flood'

/** 地区に住む人の合計（四捨五入する前の行を足す）。 */
function totalOf(rows: Rows, districts: readonly TransitDistrict[], name: Summed): number {
  const names = new Set(districts.map(({ nameJa }) => nameJa))
  return rows
    .filter(({ district }) => names.has(district))
    .reduce((sum, each) => sum + each[name], 0)
}

/**
 * 地区の全部の人：条件に合う路線の来る所だけを数えた（行の一部だけが残った）地区なら、その数。全部を数えていれば null（外した所に人が
 * ほとんどいなくて、表に出る数が同じときも）。
 */
function wholePeopleOf(all: Rows, { nameJa, people: counted }: TransitDistrict): number | null {
  const whole = all
    .filter(({ district }) => district === nameJa)
    .reduce((sum, { people }) => sum + people, 0)
  return Math.round(whole) === counted ? null : Math.round(whole)
}

/** 条件に合う地区（並べた順）と、その並べ方。 */
function matchingOf(
  row: TransitMunicipalityRow,
  kept: Rows,
  query: DistrictQuery,
): Pick<ListFacts, 'districts' | 'order'> {
  const matching = districtsOf(kept, row.lines).filter((each) => districtMatches(each, query))
  // 洪水の区域の人のいる地区を聞かれたら、区域の中の人の多い順（地区の全部の人の数を、区域の中の数のように言わない）
  const order = usableOrder(query.order ?? (query.flood === true ? 'flood' : undefined), matching)
  const districts: readonly NarrowedDistrict[] = districtsInOrder(matching, order).map((each) => ({
    ...each,
    wholePeople: wholePeopleOf(row.districts, each),
  }))
  return { districts, order }
}

/**
 * 本数か日曜で絞ったとき、時刻表が見つからず、比べられずに外した地区の数（ほかの条件に合うものだけ）。同じ地区のほかの所が条件に合って
 * 一覧に出ている地区（`listed`）は、数えない——「この中には入っていません」と言うため。
 */
function unknownTripsOf(
  row: TransitMunicipalityRow,
  rows: Rows,
  query: DistrictQuery,
  listed: readonly TransitDistrict[],
): number {
  const names = new Set(listed.map(({ nameJa }) => nameJa))
  const unknown = rows.filter((each) => tripsMatch(each, query) === null)
  return districtsOf(unknown, row.lines).filter(
    (each) => !names.has(each.nameJa) && districtMatches(each, query),
  ).length
}

/** 名前だけの条件（地区の名前で聞かれていれば地区、そうでなければ路線）。 */
function namesOnly({ districts, line }: DistrictQuery): DistrictQuery {
  return districts === undefined ? { line } : { districts }
}

/** 行に出てくる路線の、文に書く短い名前。 */
function lineNamesOf({ lines }: TransitMunicipalityRow, rows: Rows): string[] {
  const ids = new Set(rows.map(({ lineId }) => lineId))
  return lines.filter(({ id }) => ids.has(id)).map(({ name }) => shortLineNameJa(name))
}

/** 名前のほかの条件で 1 つも残らなかったとき、名前だけで引き直したもの。名前のほかに条件が無ければ null。 */
function byNameOf(row: TransitMunicipalityRow, query: DistrictQuery): NamedOnly | null {
  const only = namesOnly(query)
  const words = conditionsJa(only)
  if (words === null || words === conditionsJa(query)) return null
  const facts = factsOf(row, only)
  const names = new Set(facts.districts.map(({ nameJa }) => nameJa))
  const rows = row.districts.filter(({ district }) => names.has(district))
  const linesWhere = (match: boolean | null): string[] =>
    lineNamesOf(
      row,
      rows.filter((each) => tripsMatch(each, query) === match),
    )
  return {
    ...{ total: facts.total, matched: facts.matched, sentencesJa: listSentences(row, facts) },
    ...{ unmatchedLinesJa: linesWhere(false), unknownLinesJa: linesWhere(null) },
  }
}

/** 地区に住む人（四捨五入する前・条件に合う行だけを足す）。 */
function peopleIn(kept: Rows, districts: readonly TransitDistrict[]): ExactPeople {
  const sum = (name: Summed): number => totalOf(kept, districts, name)
  return { people: sum('people'), people2050: sum('people2050'), flood: sum('flood') }
}

/** 合う所に住む人（四捨五入する前）。絞っていなければ、まちの札と同じ数（地区の行を足し直すと、四捨五入の境で 1 人ずれるまちがある）。 */
function exactOf(
  row: TransitMunicipalityRow,
  kept: Rows,
  districts: readonly TransitDistrict[],
  narrowed: boolean,
): ExactPeople {
  const exact = peopleIn(kept, districts)
  if (narrowed) return exact
  const { people: people2050 } = yearRowOf(row.oneByYear, TRANSIT_FUTURE_YEAR)
  return { ...exact, people: row.byClass.one, people2050 }
}

/** 数を決めて頼まれたとき（`limit`）の、はじめからの地区（順番の言えるものだけ）。全部なら null。 */
function shownOf(
  row: TransitMunicipalityRow,
  kept: Rows,
  { districts, order }: Pick<ListFacts, 'districts' | 'order'>,
  limit: number | undefined,
): ListFacts['shown'] {
  if (limit === undefined) return null
  const shown = districts.slice(0, Math.min(limit, rankedCount(order, districts)))
  if (shown.length === districts.length) return null
  const exact = peopleIn(kept, shown)
  return { count: shown.length, exact, people: peopleOf(exact.people, row.byClass.one) }
}

/** 条件に合う地区のまとめ（文を作るのにも使う）。 */
function factsOf(row: TransitMunicipalityRow, query: DistrictQuery): ListFacts {
  const rows = rowsOfLine(row, query.line)
  const kept = rows.filter((each) => tripsMatch(each, query) === true)
  const { districts, order } = matchingOf(row, kept, query)
  const words = conditionsJa(query)
  const exact = exactOf(row, kept, districts, words !== null)
  return {
    ...{ query, districts, order, exact, conditionsJa: words },
    total: districts.length,
    matched: peopleOf(exact.people, row.byClass.one),
    shown: shownOf(row, kept, { districts, order }, query.limit),
    unknownTrips: unknownTripsOf(row, rows, query, districts),
    byName: districts.length > 0 ? null : byNameOf(row, query),
  }
}

/** 一覧につける文。 */
function textsOf(
  row: TransitMunicipalityRow,
  facts: ListFacts,
): Pick<TransitDistrictList, 'summaryJa' | 'caveatsJa' | 'draftJa' | 'futureJa' | 'notListedJa'> {
  const [summaryJa, caveatsJa] = [listSentences(row, facts), caveatSentences(facts)]
  return {
    summaryJa,
    // 名前で聞かれて条件に合わないときは、別の言い方で言っている（1 路線だけの地区が無いまちなら、言うことが無い）
    caveatsJa: caveatsJa.filter((each) => summaryJa.includes(each)),
    draftJa: draftSentences(row, facts),
    futureJa: futureSentences(row, facts),
    notListedJa: notListedJa(row),
  }
}

/** DB の行と条件 → 一覧（純関数）。 */
export function districtListOf(
  row: TransitMunicipalityRow,
  query: DistrictQuery = {},
): TransitDistrictList {
  const facts = factsOf(row, query)
  const { conditionsJa: words, order, total, matched, shown, unknownTrips, districts } = facts
  return {
    ...{ code: row.code, nameJa: row.name, labelJa: row.label },
    ...{ conditionsJa: words, order, orderJa: DISTRICT_ORDER_LABELS_JA[order] },
    ...{ total, matched, unknownTrips, shown: shown?.people ?? null },
    ...textsOf(row, facts),
    timetablesTakenOn: row.takenOn,
    notesJa: municipalityNotes(row),
    noticesJa: odptNoticesJa(row.takenOn),
    sources: municipalitySources(row),
    districts: districts
      .slice(0, shown?.count)
      .map((each) => ({ ...each, reasonJa: reasonJa(each) })),
  }
}

/** まちの地区の一覧（DB を読む）。知らないコードは null。 */
export async function loadDistrictList(
  code: string,
  query: DistrictQuery = {},
): Promise<TransitDistrictList | null> {
  const row = await transitMunicipality(code)
  return row === null ? null : districtListOf(row, query)
}

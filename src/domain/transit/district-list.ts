/**
 * バスが 1 路線だけの地区の一覧を、条件で絞って並べる（2027-01-01・PR-4・`docs/transit_data.md` §12）。
 *
 * 画面の下書き・CSV・AI の道具が同じものを使う。AI は、聞かれたことを条件（`DistrictQuery`）に直すだけで、絞り込みも、合計も、文も、
 * ここが作る。人の数は、足し終えてから 1 回だけ四捨五入する。
 */

import { transitMunicipality, type TransitMunicipalityRow } from '@/db/transit'
import {
  type DistrictQuery,
  type TransitDistrict,
  type TransitDistrictList,
} from '@/shared/transit'
import { conditionsJa, districtMatches, lineNamed, tripsMatch } from './district-conditions'
import { DISTRICT_ORDER_LABELS_JA, districtsInOrder } from './district-order'
import {
  draftSentences,
  type ListFacts,
  listSentences,
  notListedJa,
  reasonJa,
} from './district-sentences'
import { districtsOf } from './districts'
import { municipalityNotes, municipalitySources } from './municipality'
import { peopleOf } from './numbers'
import { odptNoticesJa } from './sources'

type Rows = TransitMunicipalityRow['districts']

/** 条件に出てくる路線の行（路線で絞っていなければ全部）。 */
function rowsOfLine(row: TransitMunicipalityRow, part: string | undefined): Rows {
  if (part === undefined) return row.districts
  const ids = new Set(row.lines.filter((line) => lineNamed(line, part)).map(({ id }) => id))
  return row.districts.filter(({ lineId }) => ids.has(lineId))
}

/** 地区に住む人の合計（四捨五入する前の行を足す）。 */
function totalOf(
  rows: Rows,
  districts: readonly TransitDistrict[],
  name: 'people' | 'flood',
): number {
  const names = new Set(districts.map(({ nameJa }) => nameJa))
  return rows
    .filter(({ district }) => names.has(district))
    .reduce((sum, each) => sum + each[name], 0)
}

/** 本数か日曜で絞ったとき、時刻表が見つからず、比べられずに外した地区の数（ほかの条件に合うものだけ）。 */
function unknownTripsOf(row: TransitMunicipalityRow, rows: Rows, query: DistrictQuery): number {
  const unknown = rows.filter((each) => tripsMatch(each, query) === null)
  return districtsOf(unknown, row.lines).filter((each) => districtMatches(each, query)).length
}

/** 条件に合う地区のまとめ（文を作るのにも使う）。 */
function factsOf(row: TransitMunicipalityRow, query: DistrictQuery): ListFacts {
  const rows = rowsOfLine(row, query.line)
  const kept = rows.filter((each) => tripsMatch(each, query) === true)
  const order = query.order ?? 'people'
  const districts = districtsInOrder(
    districtsOf(kept, row.lines).filter((each) => districtMatches(each, query)),
    order,
  )
  const shown = districts.slice(0, query.limit)
  const share = (some: readonly TransitDistrict[]) =>
    peopleOf(totalOf(kept, some, 'people'), row.byClass.one)
  const words = conditionsJa(query)
  return {
    ...{ query, order, districts, conditionsJa: words },
    total: districts.length,
    // 絞っていなければ、まちの札と同じ数（地区の行を足し直すと、四捨五入の境で 1 人ずれるまちがある）
    matched: words === null ? peopleOf(row.byClass.one, row.byClass.one) : share(districts),
    shown: shown.length < districts.length ? { count: shown.length, people: share(shown) } : null,
    unknownTrips: unknownTripsOf(row, rows, query),
    floodPeople: totalOf(kept, districts, 'flood'),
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
    timetablesTakenOn: row.takenOn,
    summaryJa: listSentences(row, facts),
    draftJa: draftSentences(row, facts),
    notListedJa: notListedJa(row),
    notesJa: municipalityNotes(row),
    noticesJa: odptNoticesJa(row.takenOn),
    sources: municipalitySources(row),
    districts: districts
      .slice(0, query.limit)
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

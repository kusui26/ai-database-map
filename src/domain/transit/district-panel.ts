/**
 * バスが 1 路線だけの地区の一覧 → 画面の表（`busDistricts` パネル・純関数・2027-01-01・PR-4）。
 *
 * 会話の中に出すので、行は途中まで（全部は CSV と印刷で取れる）。値も言い方も、一覧（`district-list.ts`）のものをそのまま使う。
 */

import { type BusDistrictsPanel } from '@/shared/protocol'
import {
  type DistrictOrder,
  type DistrictQuery,
  type ListedDistrict,
  type TransitDistrictList,
} from '@/shared/transit'
import { districtQueryString } from '@/shared/transit-query'
import { CHOICE_JA, listCountJa, partlyJa } from './district-sentences'
import { shortLineNameJa } from './lines'

/** 会話の中の表に載せる地区の数の上限（いちばん多いまちは 416 地区）。 */
export const PANEL_ROWS_MAX = 60

/** 75 歳以上の欄：ふつうは割合だけ。人数の多い順で頼まれたら、人数も（並んだわけが分かるように）。 */
function over75Ja({ over75 }: ListedDistrict, order: DistrictOrder): string {
  return order === 'over75People' ? `${over75.peopleJa}（${over75.shareJa}）` : over75.shareJa
}

function rowOf(district: ListedDistrict, order: DistrictOrder): BusDistrictsPanel['rows'][number] {
  const { nameJa, people, areaKm2, lines, weekdayTripsJa, reasonJa, lon, lat } = district
  const { wholePeople } = district
  return {
    ...{ nameJa, people, areaKm2, weekdayTripsJa, reasonJa, lon, lat },
    over75Ja: over75Ja(district, order),
    linesJa: lines.map((line) => shortLineNameJa(line.nameJa)),
    ...{ wholePeople, partlyJa: partlyJa(district) },
  }
}

/** 表の下の断り。下書きの文は短いので、数えた範囲の断り（本数の分からない地区など）も、ここに書く（印刷にも出る）。 */
function notesOf({ notListedJa, caveatsJa }: TransitDistrictList, draft: boolean): string[] {
  return [
    ...(draft ? caveatsJa : []),
    ...(notListedJa === null ? [] : [notListedJa]),
    ...(draft ? [CHOICE_JA] : []),
  ]
}

/** 一覧の表。`draft` は、国の調査の下調べ用に頼まれた候補の下書き。 */
export function districtsPanel(
  list: TransitDistrictList,
  query: DistrictQuery,
  draft: boolean,
): BusDistrictsPanel {
  const { code, nameJa, conditionsJa, order, orderJa, total, districts } = list
  return {
    type: 'busDistricts',
    title: draft ? `${nameJa}：候補の一覧（下書き）` : `${nameJa}：バスが 1 路線だけの地区`,
    draft,
    ...{ code, nameJa, conditionsJa, orderJa, total },
    countJa: listCountJa(list),
    listed: districts.length,
    rows: districts.slice(0, PANEL_ROWS_MAX).map((each) => rowOf(each, order)),
    notesJa: notesOf(list, draft),
    queryString: districtQueryString(query),
    size: 'compact',
  }
}

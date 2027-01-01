/**
 * バスが 1 路線だけの地区の一覧 → 画面の表（`busDistricts` パネル・純関数・2027-01-01・PR-4）。
 *
 * 会話の中に出すので、行は途中まで（全部は CSV と印刷で取れる）。値も言い方も、一覧（`district-list.ts`）のものをそのまま使う。
 */

import { type BusDistrictsPanel } from '@/shared/protocol'
import { type DistrictQuery, type ListedDistrict, type TransitDistrictList } from '@/shared/transit'
import { districtQueryString } from '@/shared/transit-query'
import { CHOICE_JA, listCountJa, partlyJa } from './district-sentences'
import { shortLineNameJa } from './lines'

/** 会話の中の表に載せる地区の数の上限（いちばん多いまちは 416 地区）。 */
export const PANEL_ROWS_MAX = 60

function rowOf(district: ListedDistrict): BusDistrictsPanel['rows'][number] {
  const { nameJa, people, over75, areaKm2, lines, weekdayTripsJa, reasonJa, lon, lat } = district
  const { wholePeople } = district
  return {
    ...{ nameJa, people, areaKm2, weekdayTripsJa, reasonJa, lon, lat },
    over75Ja: over75.shareJa,
    linesJa: lines.map((line) => shortLineNameJa(line.nameJa)),
    ...{ wholePeople, partlyJa: partlyJa(district) },
  }
}

/** 一覧の表。`draft` は、国の調査の下調べ用に頼まれた候補の下書き。 */
export function districtsPanel(
  list: TransitDistrictList,
  query: DistrictQuery,
  draft: boolean,
): BusDistrictsPanel {
  const { code, nameJa, conditionsJa, orderJa, total, notListedJa, districts } = list
  return {
    type: 'busDistricts',
    title: draft ? `${nameJa}：候補の一覧（下書き）` : `${nameJa}：バスが 1 路線だけの地区`,
    draft,
    ...{ code, nameJa, conditionsJa, orderJa, total },
    countJa: listCountJa(list),
    listed: districts.length,
    rows: districts.slice(0, PANEL_ROWS_MAX).map(rowOf),
    notesJa: [...(notListedJa === null ? [] : [notListedJa]), ...(draft ? [CHOICE_JA] : [])],
    queryString: districtQueryString(query),
    size: 'compact',
  }
}

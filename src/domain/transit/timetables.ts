/**
 * バスが 1 路線だけの場所：使った時刻表の一覧（2026-12-31・`docs/transit_data.md` §2）。
 *
 * 時刻表を公開している事業者の全部を、許諾・出典・取った日時とともに出す（許諾の義務で、感謝でもある）。
 * 停留所の一覧は出さない。
 */

import { transitOverview, transitTimetables, type TransitTimetableRow } from '@/db/transit'
import { jstDateTimeJa, JST_OFFSET_MS, parseIso } from '@/shared/time'
import { type TransitTimetable, type TransitTimetables } from '@/shared/transit'
import { ODPT_NOTICES_JA } from './sources'

const CATALOGS_JA: Readonly<Record<TransitTimetableRow['source'], string>> = {
  odpt: '公共交通オープンデータセンター',
  repo: 'GTFS データリポジトリ',
  site: '市町村や会社のサイト',
  flex: '公共交通オープンデータセンター',
}

/** 取った日時（日本時間・「2026年12月27日 14:06」）。 */
function takenAtJa(fetchedAt: string): string {
  const epochMs = parseIso(fetchedAt)
  if (epochMs === null) throw new Error(`取った日時が読めない: ${fetchedAt}`)
  return `${new Date(epochMs + JST_OFFSET_MS).getUTCFullYear()}年${jstDateTimeJa(epochMs)}`
}

function timetableOf(row: TransitTimetableRow): TransitTimetable {
  return {
    operatorJa: row.operator,
    nameJa: row.name,
    catalogJa: CATALOGS_JA[row.source],
    license: row.license,
    licenseUrl: row.licenseUrl,
    pageUrl: row.creditUrl ?? row.page,
    takenAtJa: takenAtJa(row.fetchedAt),
    validTo: row.validTo,
    bookedOnly: row.bookedOnly,
  }
}

/** 許諾ごとの数（多い順）。 */
function licensesOf(rows: readonly TransitTimetableRow[]): TransitTimetables['licenses'] {
  const urls = new Map(rows.map((row) => [row.license, row.licenseUrl]))
  return [...urls]
    .map(([license, url]) => ({
      license,
      url,
      count: rows.filter((row) => row.license === license).length,
    }))
    .sort((a, b) => b.count - a.count || a.license.localeCompare(b.license))
}

/** DB の行 → 一覧（純関数）。 */
export function timetablesOf(
  rows: readonly TransitTimetableRow[],
  takenOn: string,
): TransitTimetables {
  return {
    timetablesTakenOn: takenOn,
    total: rows.length,
    licenses: licensesOf(rows),
    noticesJa: [...ODPT_NOTICES_JA],
    timetables: rows.map(timetableOf),
  }
}

/** 使った時刻表の一覧（DB を読む）。まだデータが入っていなければ null。 */
export async function loadTransitTimetables(): Promise<TransitTimetables | null> {
  const [rows, overview] = await Promise.all([transitTimetables(), transitOverview()])
  return overview === null ? null : timetablesOf(rows, overview.takenOn)
}

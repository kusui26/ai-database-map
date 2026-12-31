/**
 * 検索欄の一覧の行（純関数・2026-12-25・`docs/261001_fix_user_feedback_ui.md` §6.9.3）。
 *
 * 行は、駅が上・町丁目が下（バスの画面では、その上に市区町村・2026-12-31）。行の値は、いま選ばれている行（強調して見せ、Enter で
 * 開く行）を指す文字。
 */

import { type NamedMunicipality } from '@/domain/transit/municipality-match'
import { type StationSummary } from '@/shared/api'
import { type Town } from '@/shared/town'

export type PlaceRows = {
  readonly stations: readonly StationSummary[]
  readonly towns: readonly Town[]
}

export const NO_ROWS: PlaceRows = { stations: [], towns: [] }

/** 駅の行の値。 */
export function stationRow({ grp }: StationSummary): string {
  return `station:${grp}`
}

/** 町丁目の行の値。 */
export function townRow({ code }: Town): string {
  return `town:${code}`
}

/** 市区町村の行の値（バスの画面だけ）。 */
export function municipalityRow({ code }: Pick<NamedMunicipality, 'code'>): string {
  return `municipality:${code}`
}

/** いちばん上の行の値（行が無ければ空）。 */
export function firstRow(
  { stations, towns }: PlaceRows,
  municipalities: readonly Pick<NamedMunicipality, 'code'>[] = [],
): string {
  const rows = [
    ...municipalities.map(municipalityRow),
    ...stations.map(stationRow),
    ...towns.map(townRow),
  ]
  return rows[0] ?? ''
}

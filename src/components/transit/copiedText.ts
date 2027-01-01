/**
 * チャットの地区の表の「コピー」で写す文字（純関数・2027-01-01・PR-4）：1 行目は見出し、タブ区切り。表計算ソフトにも、メールにも貼れる。
 *
 * 写すのは、表に届いている地区まで（`PANEL_ROWS_MAX`）。まちの地区がそれより多ければ、最後の行でそう言う——貼った先で、全部のように
 * 読まれないように。
 */

import { type BusDistrictsPanel } from '@/shared/protocol'

type Row = BusDistrictsPanel['rows'][number]

const DRAFT_HEADERS = ['地区', '人口', '面積（km²）', 'わけ'] as const
const LIST_HEADERS = ['地区', '人', '来る路線', '75歳以上', '平日（片道）'] as const

function draftCells({ nameJa, people, areaKm2, reasonJa }: Row): readonly (string | number)[] {
  return [nameJa, people, areaKm2, reasonJa]
}

function listCells(row: Row): readonly (string | number)[] {
  return [row.nameJa, row.people, row.linesJa.join('／'), row.over75Ja, row.weekdayTripsJa]
}

/** 表が途中までのときの、最後の行。 */
function restLines({ rows, total, orderJa }: BusDistrictsPanel): readonly string[] {
  return total > rows.length
    ? [`（${orderJa}に ${rows.length} 地区まで。${total} 地区の全部は CSV にあります）`]
    : []
}

export function copiedText(panel: BusDistrictsPanel): string {
  const { draft, rows } = panel
  const table = [
    draft ? DRAFT_HEADERS : LIST_HEADERS,
    ...rows.map((row) => (draft ? draftCells(row) : listCells(row))),
  ]
  return [...table.map((cells) => cells.join('\t')), ...restLines(panel)].join('\n')
}

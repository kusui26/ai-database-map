/**
 * チャットの地区の表の「コピー」で写す文字（純関数・2027-01-01・PR-4）：1 行目は見出し、タブ区切り。表計算ソフトにも、メールにも貼れる。
 *
 * 写すのは、表に届いている地区まで（`PANEL_ROWS_MAX`）。頼まれた一覧がそれより長いとき・「5 地区だけ」と頼まれた一覧のときは、最後の行で
 * そう言う——貼った先で、まちの全部のように読まれないように。地区の一部の人だけを数えた行があれば、その断りの列を足す。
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

/** 下書き（断りは「わけ」に入っている）。 */
function draftTable(rows: readonly Row[]): readonly (readonly (string | number)[])[] {
  return [DRAFT_HEADERS, ...rows.map(draftCells)]
}

/** 一覧。地区の一部の人だけを数えた行があれば、断りの列を足す。 */
function listTable(rows: readonly Row[]): readonly (readonly (string | number)[])[] {
  const partly = rows.some(({ partlyJa }) => partlyJa !== null)
  return partly
    ? [[...LIST_HEADERS, '注意'], ...rows.map((row) => [...listCells(row), row.partlyJa ?? ''])]
    : [LIST_HEADERS, ...rows.map(listCells)]
}

/** 表が途中まで・一部だけのときの、最後の行。 */
function restLines({ rows, listed, total, orderJa }: BusDistrictsPanel): readonly string[] {
  if (listed > rows.length) {
    return [`（${orderJa}に ${rows.length} 地区まで。${listed} 地区の全部は CSV にあります）`]
  }
  return listed < total ? [`（${total} 地区のうち、${orderJa}に ${listed} 地区）`] : []
}

export function copiedText(panel: BusDistrictsPanel): string {
  const table = panel.draft ? draftTable(panel.rows) : listTable(panel.rows)
  return [...table.map((cells) => cells.join('\t')), ...restLines(panel)].join('\n')
}

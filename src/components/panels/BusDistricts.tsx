'use client'

/**
 * busDistricts Panel のレンダラ：バスが 1 路線だけの地区の表（2027-01-01・PR-4・`docs/transit_data.md` §12.5）。
 *
 * 会話の中に出す。形は 2 つ：
 * - 下書き（`draft`）：国の一覧表にもある人口と面積。「わけ」は、行の下に横いっぱいで添える（列にすると、携帯で 1 地区が 4 段になった）
 * - 地区を聞かれたときの一覧：来る路線・人・75 歳以上・平日の本数（まちの札の一覧と同じ列）
 *
 * はじめは少しだけ見せ、押すと全部。表の中身・条件・合計は、サーバが作ったものをそのまま出す。
 */

import { type ReactNode, useState } from 'react'
import { BusDistrictActions } from '@/components/transit/BusDistrictActions'
import { TripsText } from '@/components/transit/TripsText'
import { useDistrictFocus } from '@/components/transit/useDistrictFocus'
import { cn } from '@/lib/utils'
import { formatNumber } from '@/shared/format'
import { type BusDistrictsPanel } from '@/shared/protocol'
import { PHRASE_WRAP_CLASS } from './phraseWrap'

/** はじめに見せる地区の数。 */
const FIRST_ROWS = 8

type Row = BusDistrictsPanel['rows'][number]
type TableProps = {
  readonly rows: readonly Row[]
  /** 地区を地図で見る（バスの画面でなければ null）。 */
  readonly onFocus: ((row: Row) => void) | null
}

const NUMBER = 'py-1.5 text-right tabular-nums'
const HEADER = 'py-1 font-medium'
const NAME = 'pr-1 text-left font-medium text-slate-900'

/** 地区の名前。バスの画面では、押すと地図がそこへ寄る。 */
function DistrictName({ row, onFocus }: { row: Row; onFocus: TableProps['onFocus'] }) {
  if (onFocus === null) return row.nameJa
  return (
    <button
      type="button"
      onClick={() => onFocus(row)}
      title={`${row.nameJa}を地図で見る`}
      className="text-left underline-offset-2 hover:text-indigo-700 hover:underline"
    >
      {row.nameJa}
    </button>
  )
}

/**
 * 列の幅（`null` は残り全部）と見出し。表の中は、文節ではなく字ごとに折り返す——長い地区の名前（「作木町香淀字熊見，香淀，下郷」）が、
 * 文節のままでは狭い列からはみ出した。
 */
function TableFrame({
  widths,
  headers,
  children,
}: {
  widths: readonly (string | null)[]
  headers: readonly { readonly nameJa: string; readonly right: boolean }[]
  children: ReactNode
}) {
  return (
    <table className="w-full table-fixed text-xs break-words [word-break:normal]">
      <colgroup>
        {widths.map((width, index) => (
          <col key={index} className={width ?? undefined} />
        ))}
      </colgroup>
      <thead>
        <tr className="border-b border-slate-200 text-slate-500">
          {headers.map(({ nameJa, right }) => (
            <th key={nameJa} scope="col" className={cn(HEADER, right ? 'text-right' : 'text-left')}>
              {nameJa}
            </th>
          ))}
        </tr>
      </thead>
      {children}
    </table>
  )
}

const DRAFT_HEADERS = [
  { nameJa: '地区とわけ', right: false },
  { nameJa: '人口', right: true },
  { nameJa: '面積', right: true },
] as const

type RowProps = { readonly row: Row; readonly onFocus: TableProps['onFocus'] }

/** 下書きの 1 地区（2 段：名前・人口・面積と、その下のわけ）。 */
function DraftRow({ row, onFocus }: RowProps) {
  return (
    <tbody className="border-b border-slate-100">
      <tr className="align-baseline">
        <th scope="rowgroup" className={cn(NAME, 'pt-1.5 pb-0')}>
          <DistrictName row={row} onFocus={onFocus} />
        </th>
        <td className={cn(NUMBER, 'pb-0 font-semibold text-slate-900')}>
          {formatNumber(row.people, 'int')}
        </td>
        <td className={cn(NUMBER, 'pb-0 text-slate-700')}>{row.areaKm2} km²</td>
      </tr>
      <tr>
        <td
          colSpan={DRAFT_HEADERS.length}
          className={cn('pt-0.5 pb-1.5 text-[11px] text-slate-600', PHRASE_WRAP_CLASS)}
        >
          {row.reasonJa}
        </td>
      </tr>
    </tbody>
  )
}

/** 候補の下書き。 */
function DraftTable({ rows, onFocus }: TableProps) {
  return (
    <TableFrame widths={[null, 'w-14', 'w-18']} headers={DRAFT_HEADERS}>
      {rows.map((row) => (
        <DraftRow key={row.nameJa} row={row} onFocus={onFocus} />
      ))}
    </TableFrame>
  )
}

const LIST_HEADERS = [
  { nameJa: '地区', right: false },
  { nameJa: '来る路線', right: false },
  { nameJa: '人', right: true },
  { nameJa: '75歳〜', right: true },
  { nameJa: '平日', right: true },
] as const

/**
 * 一覧の 1 地区。地区の一部の人だけを数えた行は、名前の下に地区の全部の人を添える（「5,562 人のうち」・となりの札の人の数と違って見える
 * ため。わけは、表の上の文が言う）。
 */
function ListRow({ row, onFocus }: RowProps) {
  return (
    <tr className="border-b border-slate-100 align-top">
      <th scope="row" className={cn(NAME, 'py-1.5')}>
        <DistrictName row={row} onFocus={onFocus} />
        {row.wholePeople !== null && (
          <span className="block text-[10px] leading-3.5 font-normal text-slate-500">
            {formatNumber(row.wholePeople, 'int')} 人のうち
          </span>
        )}
      </th>
      <td className="py-1.5 pr-1 text-slate-700">
        <ul>
          {row.linesJa.map((lineJa, index) => (
            <li key={index}>{lineJa}</li>
          ))}
        </ul>
      </td>
      <td className={cn(NUMBER, 'font-semibold text-slate-900')}>
        {formatNumber(row.people, 'int')}
      </td>
      <td className={cn(NUMBER, 'text-slate-700')}>{row.over75Ja}</td>
      <td className={cn(NUMBER, 'pl-2 text-slate-700')}>
        <TripsText textJa={row.weekdayTripsJa} />
      </td>
    </tr>
  )
}

/**
 * 地区の一覧。平日の列は、いちばん長い「分からない」が入る幅（まちの札の一覧と同じ）。75 歳以上の列は、割合（「46%」）なら狭く、人数
 * （「1,168 人」・人数の多い順で頼まれたとき）なら広く。
 */
function ListTable({ rows, onFocus }: TableProps) {
  const over75Width = rows.some(({ over75Ja }) => over75Ja.endsWith('人')) ? 'w-15' : 'w-12'
  return (
    <TableFrame widths={['w-[26%]', null, 'w-12', over75Width, 'w-17']} headers={LIST_HEADERS}>
      <tbody>
        {rows.map((row) => (
          <ListRow key={row.nameJa} row={row} onFocus={onFocus} />
        ))}
      </tbody>
    </TableFrame>
  )
}

/** 見出し・条件・合計と、コピー・CSV・印刷。 */
function Heading({ panel }: { panel: BusDistrictsPanel }) {
  const { title, conditionsJa, countJa } = panel
  return (
    <div className="mb-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="min-w-0 text-sm font-semibold text-slate-900">{title}</h3>
        <BusDistrictActions panel={panel} />
      </div>
      {conditionsJa !== null && (
        <p className="mt-0.5 text-xs text-slate-700">
          <span className="mr-1 rounded bg-orange-50 px-1 py-0.5 font-medium text-[#b3400a]">
            条件
          </span>
          {conditionsJa}
        </p>
      )}
      <p className="mt-0.5 text-[11px] text-slate-500">{countJa}</p>
    </div>
  )
}

/** はじめの数行と全部の、切り替え。 */
function ShowAll({ all, count, onToggle }: { all: boolean; count: number; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={all}
      className="mt-2 w-full rounded-lg bg-slate-50 py-1.5 text-xs font-medium text-indigo-700 ring-1 ring-slate-200 transition-colors hover:bg-indigo-50"
    >
      {all ? `はじめの ${FIRST_ROWS} 地区だけにする` : `${count} 地区を見る`}
    </button>
  )
}

export function BusDistricts({ panel }: { panel: BusDistrictsPanel }) {
  const [all, setAll] = useState(false)
  const focus = useDistrictFocus(panel.code)
  const { rows, listed, notesJa, draft } = panel
  const DistrictRows = draft ? DraftTable : ListTable
  const beyond = listed - rows.length
  return (
    <section className={PHRASE_WRAP_CLASS}>
      <Heading panel={panel} />
      <DistrictRows rows={all ? rows : rows.slice(0, FIRST_ROWS)} onFocus={focus} />
      {rows.length > FIRST_ROWS && (
        <ShowAll all={all} count={rows.length} onToggle={() => setAll(!all)} />
      )}
      <div className="mt-1.5 space-y-0.5 text-[11px] leading-relaxed text-slate-500 empty:hidden">
        {all && beyond > 0 && <p>残りの {beyond} 地区は、CSV にあります。</p>}
        {notesJa.map((noteJa) => (
          <p key={noteJa}>{noteJa}</p>
        ))}
      </div>
    </section>
  )
}

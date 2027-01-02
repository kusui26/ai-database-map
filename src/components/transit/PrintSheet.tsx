'use client'

/**
 * まちの一覧の印刷（A4・2026-12-31・PR-3）：いま見えている地図・人の数・内訳・地区の全部・数え方と出典を 1 つの紙にまとめる。
 * 会議の資料に、そのまま添えられるように。画面には出さず、印刷のあいだだけ文書の末尾に置く（`main` は紙に出さない）。
 *
 * チャットの答えの一覧（条件で絞ったもの・候補の下書き・2027-01-01・PR-4）も同じ紙に出す。下書きには、話し合いで書き込む欄を付ける。
 */

import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { dateJa } from '@/domain/transit/numbers'
import { districtsInOrder } from '@/domain/transit/district-order'
import { listCountJa, type ToldDistrict } from '@/domain/transit/district-sentences'
import { shortLineNameJa } from '@/domain/transit/lines'
import { cn } from '@/lib/utils'
import { formatNumber } from '@/shared/format'
import {
  type DistrictOrder,
  type TransitDistrictList,
  type TransitMunicipality,
} from '@/shared/transit'
import { type MapImage } from '@/stores/mapStore'
import { ClassBand, classesOnMap } from './ClassBand'
import { NOT_ABOLITION_JA } from './NationFigures'
import { TransitNotesBody } from './TransitNotes'

/** 紙の大きさと余白・紙に出さないもの。印刷しているあいだだけ効く。 */
const PAGE_CSS = `
@page { size: A4 portrait; margin: 12mm; }
@media print {
  html, body { height: auto; background: #fff; }
  body > main { display: none; }
  .transit-print { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
  .transit-print thead { display: table-header-group; }
  .transit-print tr, .transit-print figure { break-inside: avoid; }
  .transit-print h2, .transit-print h3 { break-after: avoid; }
}
@media screen { .transit-print { display: none; } }
`

const NUMBER_CELL = 'py-1 pl-3 text-right whitespace-nowrap'
const AREA_DECIMALS = 2

function DistrictRow({ district, memo }: { district: ToldDistrict; memo: boolean }) {
  const { nameJa, lines, people, over75, people2050, flood, areaKm2, weekdayTripsJa } = district
  const { wholePeople = null } = district
  return (
    <tr className="border-b border-slate-200 align-top">
      <td className="py-1 pr-2 font-medium">{nameJa}</td>
      <td className="py-1 pr-2">
        {lines.map((line) => `${line.operatorJa} ${shortLineNameJa(line.nameJa)}`).join('／')}
      </td>
      <td className={cn(NUMBER_CELL, 'font-semibold')}>
        {formatNumber(people, 'int')}
        {wholePeople !== null && (
          <span className="block text-[7pt] font-normal text-slate-600">
            {formatNumber(wholePeople, 'int')} 人のうち
          </span>
        )}
      </td>
      <td className={NUMBER_CELL}>{over75.shareJa}</td>
      <td className={NUMBER_CELL}>{formatNumber(people2050, 'int')}</td>
      <td className={NUMBER_CELL}>{formatNumber(flood, 'int')}</td>
      <td className={NUMBER_CELL}>{areaKm2.toFixed(AREA_DECIMALS)}</td>
      <td className={NUMBER_CELL}>{weekdayTripsJa}</td>
      {memo && <td className="border-l border-slate-200" />}
    </tr>
  )
}

/** 一覧の題（下書き・条件で絞ったもの・まちの全部）。 */
function listTitleJa(count: number, narrowed: PrintJob['narrowed']): string {
  if (narrowed === undefined) return `バスが 1 路線だけの地区（${count} 地区）`
  const { draft, list } = narrowed
  const title = draft ? '候補の一覧（下書き）' : 'バスが 1 路線だけの地区'
  const conditions = list.conditionsJa === null ? '' : `・条件：${list.conditionsJa}`
  return `${title}：${listCountJa(list)}${conditions}`
}

function DistrictsOnPaper({
  districts,
  narrowed,
}: {
  districts: readonly ToldDistrict[]
  narrowed: PrintJob['narrowed']
}) {
  const memo = narrowed?.draft === true
  const headers = ['人', '75 歳以上', '2050 年', '洪水*', 'km²**', '平日（片道）']
  return (
    <section>
      <h2 className="text-[11pt] font-bold">{listTitleJa(districts.length, narrowed)}</h2>
      <table className="mt-1 w-full text-[8pt] tabular-nums">
        <thead>
          <tr className="border-b border-slate-400 text-slate-600">
            <th className="py-1 text-left font-medium">地区</th>
            <th className="py-1 text-left font-medium">来る路線</th>
            {headers.map((nameJa) => (
              <th key={nameJa} className={cn(NUMBER_CELL, 'font-medium')}>
                {nameJa}
              </th>
            ))}
            {memo && <th className="w-[24%] py-1 pl-3 text-left font-medium">メモ</th>}
          </tr>
        </thead>
        <tbody>
          {districts.map((district) => (
            <DistrictRow key={district.nameJa} district={district} memo={memo} />
          ))}
        </tbody>
      </table>
      <p className="mt-1 text-[7.5pt] text-slate-600">
        * 洪水の浸水想定区域（想定最大規模）に住む人。** 人の住む 250m のマスの面積の合計。
      </p>
    </section>
  )
}

function Heading({ municipality }: { municipality: TransitMunicipality }) {
  const { labelJa, populationJa, summaryJa, timetablesTakenOn } = municipality
  return (
    <header>
      <p className="text-[8pt] text-slate-600">
        AI Database Map（{window.location.href}）・時刻表は {dateJa(timetablesTakenOn)}に取得
      </p>
      <h1 className="mt-1 text-[16pt] font-bold">
        {labelJa}：バスが 1 路線だけの場所{' '}
        <span className="text-[10pt] font-normal text-slate-600">人口 {populationJa}</span>
      </h1>
      <p className="mt-1 text-[10.5pt] leading-relaxed">
        {summaryJa.join('')}
        {NOT_ABOLITION_JA}
      </p>
    </header>
  )
}

export type PrintJob = {
  readonly image: MapImage | null
  readonly order: DistrictOrder
  /** チャットの答えの一覧（条件で絞ったもの・候補の下書き）。無ければ、まちの全部。 */
  readonly narrowed?: {
    readonly list: TransitDistrictList
    readonly draft: boolean
    /** 表の下の断り。 */
    readonly notesJa: readonly string[]
  }
}

/** 表の下の断り。数えた範囲の断り（本数の分からない地区など）は、画面では答えの文にあるので、紙ではここに書く。 */
function notesUnder(narrowed: PrintJob['narrowed']): readonly string[] {
  return narrowed === undefined
    ? []
    : [...new Set([...narrowed.list.caveatsJa, ...narrowed.notesJa])]
}

export function PrintSheet({
  municipality,
  job,
  onDone,
}: {
  municipality: TransitMunicipality
  job: PrintJob
  onDone: () => void
}) {
  const imageRef = useRef<HTMLImageElement | null>(null)
  useEffect(() => {
    let cancelled = false
    window.addEventListener('afterprint', onDone)
    // 地図の絵が読めてから印刷を開く（読めなくても、一覧だけで開く）。
    const decoded = imageRef.current?.decode() ?? Promise.resolve()
    decoded
      .catch(() => undefined)
      .then(() => {
        if (!cancelled) window.print()
      })
    return () => {
      cancelled = true
      window.removeEventListener('afterprint', onDone)
    }
  }, [onDone])
  const { coverage, official, fewStopsJa } = municipality
  const { narrowed, order } = job
  const districts = narrowed?.list.districts ?? districtsInOrder(municipality.districts, order)
  return createPortal(
    <div className="transit-print space-y-3 text-[9pt] text-slate-900">
      <style>{PAGE_CSS}</style>
      <Heading municipality={municipality} />
      {fewStopsJa !== null && <p className="font-semibold">{fewStopsJa}</p>}
      {job.image !== null && (
        <figure>
          {/* data URL の絵なので、next/image の最適化は要らない。 */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            ref={imageRef}
            src={job.image.url}
            alt={`${municipality.nameJa}の地図`}
            className="mx-auto max-h-[110mm] max-w-full border border-slate-300"
          />
          <figcaption className="text-[7.5pt] text-slate-600">
            地図：国土地理院最適化ベクトルタイルに、AI Database Map
            が集計した結果を重ねた。色の見方は下の内訳のとおり。
          </figcaption>
        </figure>
      )}
      <ClassBand classes={classesOnMap(municipality)} coverage={coverage} />
      {districts.length > 0 && <DistrictsOnPaper districts={districts} narrowed={narrowed} />}
      {notesUnder(narrowed).map((noteJa) => (
        <p key={noteJa}>{noteJa}</p>
      ))}
      {official?.listed === true && <p>{official.textJa}</p>}
      <div className="border-t border-slate-300 pt-2 text-[7.5pt] text-slate-600">
        <TransitNotesBody data={municipality} />
      </div>
    </div>,
    document.body,
  )
}

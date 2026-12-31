/**
 * バスが 1 路線だけの地区の一覧（地区 × 来る路線・2026-12-31・PR-3）。1 つの地区は 1 行で、場所によって違う路線が来る地区は路線を並べる。
 *
 * 見出しを押すと並べ替える（人の多い順・75 歳以上の割合の高い順・平日の本数の少ない順）。地区の名前を押すと、地図がそこへ寄る。
 */

import { type ReactNode } from 'react'
import { type DistrictOrder } from '@/domain/transit/district-order'
import { shortLineNameJa } from '@/domain/transit/lines'
import { cn } from '@/lib/utils'
import { formatNumber } from '@/shared/format'
import { type TransitDistrict } from '@/shared/transit'

/** 一覧の会社がどれも同じなら、その名前（行ごとに繰り返さない）。 */
export function onlyOperatorOf(districts: readonly TransitDistrict[]): string | null {
  const names = new Set(districts.flatMap(({ lines }) => lines.map((line) => line.operatorJa)))
  const [first] = names
  return names.size === 1 && first !== undefined ? first : null
}

function OrderHeader({
  order,
  current,
  onOrder,
  hintJa,
  children,
}: {
  order: DistrictOrder
  current: DistrictOrder
  onOrder: (order: DistrictOrder) => void
  hintJa: string
  children: ReactNode
}) {
  const chosen = order === current
  return (
    <th
      scope="col"
      aria-sort={chosen ? (order === 'trips' ? 'ascending' : 'descending') : 'none'}
      className="py-1 pl-1 text-right font-medium"
    >
      <button
        type="button"
        onClick={() => onOrder(order)}
        title={`${hintJa}に並べる`}
        className={cn(
          'rounded px-0.5 whitespace-nowrap transition-colors hover:text-slate-900',
          chosen ? 'font-semibold text-slate-900' : 'text-slate-500',
        )}
      >
        {children}
        <span aria-hidden className={cn('ml-0.5', chosen ? 'text-orange-600' : 'text-slate-300')}>
          {order === 'trips' ? '▲' : '▼'}
        </span>
      </button>
    </th>
  )
}

/** 来る路線（場所によって違うときは並べる）。 */
function Lines({
  lines,
  withOperator,
}: {
  lines: TransitDistrict['lines']
  withOperator: boolean
}) {
  return (
    <ul>
      {lines.map(({ id, operatorJa, nameJa }) => (
        <li key={id} title={`${operatorJa} ${nameJa}`}>
          {shortLineNameJa(nameJa)}
          {withOperator && (
            <span className="line-clamp-2 text-[10px] leading-3.5 text-slate-500">
              {operatorJa}
            </span>
          )}
        </li>
      ))}
    </ul>
  )
}

/** 平日の本数（「9 本／5 本」「週 2 日・8 本」は、区切りで折り返す）。 */
function Trips({ textJa }: { textJa: string }) {
  return (
    <>
      {textJa.split(/(?<=[／・])/).map((part) => (
        <span key={part} className="inline-block">
          {part}
        </span>
      ))}
    </>
  )
}

export function DistrictTable({
  districts,
  order,
  onOrder,
  selected,
  onSelect,
}: {
  districts: readonly TransitDistrict[]
  order: DistrictOrder
  onOrder: (order: DistrictOrder) => void
  /** 地図で印を付けている地区の名前。 */
  selected: string | null
  onSelect: (district: TransitDistrict) => void
}) {
  const withOperator = onlyOperatorOf(districts) === null
  const sort = { current: order, onOrder }
  return (
    <table className="w-full table-fixed text-xs">
      <colgroup>
        <col className="w-[24%]" />
        <col />
        <col className="w-12" />
        <col className="w-14" />
        <col className="w-17" />
      </colgroup>
      <thead>
        <tr className="border-b border-slate-200 text-slate-500">
          <th scope="col" className="py-1 text-left font-medium">
            地区
          </th>
          <th scope="col" className="py-1 text-left font-medium">
            来る路線
          </th>
          <OrderHeader {...sort} order="people" hintJa="人の多い順">
            人
          </OrderHeader>
          <OrderHeader {...sort} order="over75" hintJa="75 歳以上の割合の高い順">
            75歳〜
          </OrderHeader>
          <OrderHeader {...sort} order="trips" hintJa="平日の本数の少ない順">
            平日
          </OrderHeader>
        </tr>
      </thead>
      <tbody>
        {districts.map((district) => (
          <tr
            key={district.nameJa}
            className={cn(
              'border-b border-slate-100 align-top',
              district.nameJa === selected && 'bg-indigo-50',
            )}
          >
            <th scope="row" className="py-1.5 pr-1 text-left font-medium text-slate-900">
              <button
                type="button"
                onClick={() => onSelect(district)}
                title={`${district.nameJa}を地図で見る`}
                className="text-left underline-offset-2 hover:text-indigo-700 hover:underline"
              >
                {district.nameJa}
              </button>
            </th>
            <td className="py-1.5 pr-1 break-words text-slate-700">
              <Lines lines={district.lines} withOperator={withOperator} />
            </td>
            <td className="py-1.5 text-right font-semibold text-slate-900 tabular-nums">
              {formatNumber(district.people, 'int')}
            </td>
            <td className="py-1.5 text-right text-slate-700 tabular-nums">
              {district.over75.shareJa}
            </td>
            <td className="py-1.5 pl-2 text-right text-slate-700 tabular-nums">
              <Trips textJa={district.weekdayTripsJa} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

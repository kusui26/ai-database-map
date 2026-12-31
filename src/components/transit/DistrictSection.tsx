'use client'

/**
 * まちの札の、地区の一覧の段（2026-12-31・PR-3）：見出し・CSV・印刷・並べ替えられる表・「すべて見る」。
 * 地区の名前を押すと、地図がその地区へ寄る。
 */

import { useCallback, useState } from 'react'
import {
  DISTRICT_ORDER_LABELS_JA,
  type DistrictOrder,
  districtsInOrder,
} from '@/domain/transit/district-order'
import { type TransitDistrict, type TransitMunicipality } from '@/shared/transit'
import { useMapStore } from '@/stores/mapStore'
import { DistrictTable, onlyOperatorOf } from './DistrictTable'
import { PrintSheet, type PrintJob } from './PrintSheet'

/** はじめに見せる地区の数。 */
const FIRST_DISTRICTS = 8

/** CSV と印刷（印刷は、携帯では出さない）。 */
function Actions({
  municipality,
  order,
}: {
  municipality: TransitMunicipality
  order: DistrictOrder
}) {
  const [printing, setPrinting] = useState<PrintJob | null>(null)
  const finish = useCallback(() => setPrinting(null), [])
  const capture = useMapStore((state) => state.captureTransitMap)
  return (
    <p className="flex shrink-0 gap-3 text-xs font-medium text-indigo-700">
      <a
        href={`/api/transit/municipalities/${municipality.code}/districts.csv`}
        download
        className="underline-offset-2 hover:underline"
      >
        CSV
      </a>
      <button
        type="button"
        onClick={() => setPrinting({ image: capture?.() ?? null, order })}
        className="underline-offset-2 hover:underline max-sm:hidden"
      >
        印刷
      </button>
      {printing !== null && (
        <PrintSheet municipality={municipality} job={printing} onDone={finish} />
      )}
    </p>
  )
}

/** 見出しと、いまの並べ方（会社が 1 つだけなら、その名前も）。 */
function Heading({
  count,
  operator,
  order,
}: {
  count: number
  operator: string | null
  order: DistrictOrder
}) {
  return (
    <div>
      <h3 className="text-sm font-semibold text-slate-900">バスが 1 路線だけの地区（{count}）</h3>
      <p className="text-[11px] text-slate-500">
        {DISTRICT_ORDER_LABELS_JA[order]}
        {operator !== null && `・運行はどれも${operator}`}
      </p>
    </div>
  )
}

/** 表の下の「すべて見る」（はじめの数より多いまちだけ）。 */
function ShowAll({ count, all, onToggle }: { count: number; all: boolean; onToggle: () => void }) {
  if (count <= FIRST_DISTRICTS) return null
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={all}
      className="mt-2 w-full rounded-lg bg-slate-50 py-1.5 text-xs font-medium text-indigo-700 ring-1 ring-slate-200 transition-colors hover:bg-indigo-50"
    >
      {all ? `はじめの ${FIRST_DISTRICTS} 地区だけにする` : `${count} 地区をすべて見る`}
    </button>
  )
}

export function DistrictSection({
  municipality,
  onShowMap,
}: {
  municipality: TransitMunicipality
  /** 地図を見せる（携帯の、広げた引き出しをたたむ）。 */
  onShowMap: () => void
}) {
  const { districts } = municipality
  const [order, setOrder] = useState<DistrictOrder>('people')
  const [all, setAll] = useState(false)
  const focus = useMapStore((state) => state.transitFocus)
  const setFocus = useMapStore((state) => state.setTransitFocus)
  // 会社が 1 つだけかは、見せている行ではなく一覧の全部で決める（はじめの 8 地区だけが同じ会社のまちで、名前が消えないように）。
  const operator = onlyOperatorOf(districts)
  const select = ({ nameJa, lon, lat }: TransitDistrict): void => {
    setFocus({ nameJa, lon, lat })
    onShowMap()
  }
  return (
    <section>
      <div className="mb-1 flex items-baseline justify-between gap-2">
        <Heading count={districts.length} operator={operator} order={order} />
        <Actions municipality={municipality} order={order} />
      </div>
      <DistrictTable
        districts={districtsInOrder(districts, order).slice(0, all ? undefined : FIRST_DISTRICTS)}
        withOperator={operator === null}
        order={order}
        onOrder={setOrder}
        selected={focus?.nameJa ?? null}
        onSelect={select}
      />
      <ShowAll count={districts.length} all={all} onToggle={() => setAll(!all)} />
    </section>
  )
}

'use client'

/**
 * 全国の札（`/bus`・2026-12-31・PR-3）：問いと数 → 自分のまちで見る → 地図の色 → 出典。操作しなくても意味が分かり、次にすることが
 * 1 つ（まちを選ぶ）に決まるように並べる。
 */

import Link from 'next/link'
import { SHARE_STEPS } from '@/shared/transit-map'
import { type TransitNation } from '@/shared/transit'
import { PHRASE_WRAP_CLASS } from '@/components/panels/phraseWrap'
import { messageJaOf } from '@/lib/fetch-json'
import { cn } from '@/lib/utils'
import { MunicipalitySearch } from './MunicipalitySearch'
import { NationFigures } from './NationFigures'
import { TransitNotes } from './TransitNotes'
import { type Loaded } from './useTransitData'

/** 地図の色の見方（携帯は地図の上に出す・`MapLegend`）。 */
function ShareLegend() {
  return (
    <section className="max-sm:hidden">
      <h2 className="text-xs font-semibold text-slate-700">
        地図の色：四角に住む人のうち、1 路線だけの場所の人の割合
      </h2>
      <ul className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-600">
        {SHARE_STEPS.map(({ labelJa, color }) => (
          <li key={labelJa} className="flex items-center gap-1.5">
            <span aria-hidden className="size-3 rounded-[3px]" style={{ background: color }} />
            {labelJa}
          </li>
        ))}
      </ul>
    </section>
  )
}

export function NationCard({
  nation,
  searching,
  onOpen,
  onSearchFocus,
}: {
  nation: Loaded<TransitNation>
  /** まちを探している（携帯は、候補がキーボードの上に出るように、欄より上のものを引っ込める）。 */
  searching: boolean
  onOpen: (code: string) => void
  onSearchFocus: () => void
}) {
  const { data, error } = nation
  const trips = data?.oneLine.trips ?? null
  return (
    <div className="flex flex-col gap-3">
      <div className={cn(searching && 'max-sm:hidden')}>
        <NationFigures
          nation={data}
          errorJa={
            error === undefined ? null : messageJaOf(error, '全国の数を取得できませんでした。')
          }
        />
      </div>
      {/* 携帯は、開いてすぐ「自分のまちで見る」が見えるように、本数の 1 行をその下に回す。 */}
      {trips !== null && (
        <p className={cn('text-sm text-slate-700 max-sm:order-1', PHRASE_WRAP_CLASS)}>
          {trips.shortJa}
        </p>
      )}
      <MunicipalitySearch onOpen={onOpen} onFocus={onSearchFocus} />
      <ShareLegend />
      {data !== undefined && (
        <div className="max-sm:order-1">
          <TransitNotes data={data} />
        </div>
      )}
      <p className="text-right text-xs max-sm:order-1">
        <Link
          href="/"
          prefetch={false}
          className="font-medium text-indigo-700 underline-offset-2 hover:underline"
        >
          駅のまわりの人口・地価・災害リスクを見る →
        </Link>
      </p>
    </div>
  )
}

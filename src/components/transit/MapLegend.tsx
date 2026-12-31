/**
 * 携帯の、地図の上の凡例（2026-12-31・PR-3）。携帯では札の中の凡例が画面の下に隠れるので、色の見方だけを地図の上に置く
 * （広い画面は札の中に見えているので出さない）。
 *
 * - 全国：左上（日本海の上・何も無い所）に縦に並べる
 * - まち：ヘッダのすぐ下に 1〜2 段の帯。地図はこの帯の下へ寄せる（`data-transit-strip` を `MapView` が測る）
 */

import { TRANSIT_CLASSES } from '@/shared/transit'
import { SHARE_STEPS } from '@/shared/transit-map'

const BOX =
  'pointer-events-none absolute z-10 rounded-lg bg-white/90 text-[11px] text-slate-700 sm:hidden'

/** 凡例の並び：見てほしい順（1 路線だけが先頭）。 */
const STRIP_ORDER = ['one', 'many', 'booked', 'none', 'rail'] as const

function Swatch({ color }: { color: string }) {
  return (
    <span
      aria-hidden
      className="size-2.5 shrink-0 rounded-[3px] ring-1 ring-slate-900/10"
      style={{ background: color }}
    />
  )
}

export function NationMapLegend() {
  return (
    <div className={`${BOX} top-18 left-3 px-2 py-1.5`}>
      <p className="font-semibold">
        <span className="block">1 路線だけの場所に</span>
        <span className="block">住む人の割合</span>
      </p>
      <ul className="mt-0.5">
        {[...SHARE_STEPS].reverse().map(({ labelJa, color }) => (
          <li key={labelJa} className="flex items-center gap-1.5">
            <Swatch color={color} />
            {labelJa}
          </li>
        ))}
      </ul>
    </div>
  )
}

export function MunicipalityMapLegend() {
  const classes = STRIP_ORDER.flatMap((id) => TRANSIT_CLASSES.filter((each) => each.id === id))
  return (
    <ul
      data-transit-strip
      className={`${BOX} inset-x-3 top-17 flex flex-wrap justify-center gap-x-2.5 px-1.5 py-1`}
    >
      {classes.map(({ id, shortJa, color }) => (
        <li key={id} className="flex items-center gap-1 whitespace-nowrap">
          <Swatch color={color} />
          {shortJa}
        </li>
      ))}
    </ul>
  )
}

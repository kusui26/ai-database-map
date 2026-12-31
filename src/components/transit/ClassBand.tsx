/**
 * まちの人の内訳：歩いて行ける公共交通の 5 つの分け方の帯と、地図の色の凡例を兼ねた一覧（2026-12-31・PR-3）。
 * 名前・決まり・色・数の書き方は共通 API のもの。
 */

import {
  type TransitClassPeople,
  type TransitMunicipality,
  type TransitPeople,
} from '@/shared/transit'

/** 帯の中で、人のいる区分が消えないための最小の幅（px）。 */
const MIN_SEGMENT_PX = 3

/** まちの地図に出ている分け方だけ（1 つも無い分け方は、凡例にも「0 人」とも書かない——公開データに無いだけのことがある）。 */
export function classesOnMap({ classes, cells }: TransitMunicipality): TransitClassPeople[] {
  return classes.filter(({ id }) => cells[id].length > 0)
}

export function ClassBand({
  classes,
  coverage,
}: {
  classes: readonly TransitClassPeople[]
  coverage: TransitPeople
}) {
  const present = classes.filter(({ people }) => people > 0)
  return (
    <section>
      <h3 className="text-sm font-semibold text-slate-900">
        まちの人を、歩いて行ける公共交通で分けると
      </h3>
      <div aria-hidden className="mt-1.5 flex h-4 w-full gap-0.5 overflow-hidden rounded">
        {present.map(({ id, share, color }) => (
          <div key={id} style={{ flex: `${share} 0 ${MIN_SEGMENT_PX}px`, background: color }} />
        ))}
      </div>
      <ul className="mt-2 space-y-1 text-xs text-slate-700">
        {classes.map(({ id, labelJa, descriptionJa, color, peopleJa, shareJa }) => (
          <li key={id} title={descriptionJa} className="flex items-center gap-1.5">
            <span
              aria-hidden
              className="size-3 shrink-0 rounded-[3px] ring-1 ring-slate-900/10"
              style={{ background: color }}
            />
            <span className="min-w-0 flex-1">{labelJa}</span>
            <span className="tabular-nums">{peopleJa}</span>
            <span className="w-14 text-right text-slate-500 tabular-nums">{shareJa}</span>
          </li>
        ))}
      </ul>
      <p className="mt-1.5 text-xs text-slate-600">
        駅まで 1km か、定時のバス停まで 500m に住む人は{' '}
        <b className="font-semibold text-slate-900">{coverage.shareJa}</b>（交通カバー率）
      </p>
    </section>
  )
}

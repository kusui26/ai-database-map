/**
 * 全国の札の上の部分：問いと、答えの数（2026-12-31・PR-3）。ページを作るときにサーバでも描く（`BusSkeleton`）ので、状態を持たない。
 */

import { PHRASE_WRAP_CLASS } from '@/components/panels/phraseWrap'
import { cn } from '@/lib/utils'
import { type TransitNation } from '@/shared/transit'

/** 見出しの問い（2 行に分けて見せる）。 */
export const BUS_QUESTION_JA = [
  '駅は遠く、バスは 1 路線だけ。',
  'そこに、何人が暮らしている？',
] as const
/** 数のすぐ下に、いつも添える断り。 */
export const NOT_ABOLITION_JA = '廃止の予定という意味ではありません。'

function Figures({ nation }: { nation: TransitNation }) {
  const { peopleJa, shareJa } = nation.oneLine
  return (
    <>
      <p className="mt-1 text-4xl leading-tight font-bold tracking-tight text-slate-900 sm:text-[2.5rem]">
        {peopleJa}
      </p>
      <p className="mt-0.5 text-[13px] leading-relaxed text-slate-700 sm:text-sm">
        駅まで 1km より遠く、歩いて行けるバスが 1 路線だけの場所に住む人（全国・人口の {shareJa}）。
        {NOT_ABOLITION_JA}
      </p>
    </>
  )
}

export function NationFigures({
  nation,
  errorJa,
}: {
  nation: TransitNation | undefined
  errorJa: string | null
}) {
  return (
    <section className={PHRASE_WRAP_CLASS}>
      <h1 className="text-lg leading-snug font-bold text-slate-900">
        {BUS_QUESTION_JA.map((line) => (
          <span key={line} className="block">
            {line}
          </span>
        ))}
      </h1>
      {nation === undefined ? (
        <p className={cn('mt-2 text-sm', errorJa === null ? 'text-slate-500' : 'text-red-700')}>
          {errorJa ?? '数えています…'}
        </p>
      ) : (
        <Figures nation={nation} />
      )}
    </section>
  )
}

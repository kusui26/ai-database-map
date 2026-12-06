/**
 * チャットの最初の画面（会話がまだ無いとき）：ひとこと＋できること 4 つのボタン＋説明用ページへの入口
 * （`docs/261128_fix_PLAN_app_description.md` §6.3・PR-2）。
 *
 * 以前はここに「駅周辺のデータ（乗降客数、人口…）について質問してください。」の 1 文と、例のチップ 4 つ
 * （`SuggestionChips` の最初の候補）があった——どちらも主語がデータで、何ができるかが無かった（計画 §2.1）。
 * 言葉はガイド（`src/shared/guide.ts`）から読む。画面の文字は前より増やさない（`tests/ui.first-screen.smoke.py` が測る）。
 */

import Link from 'next/link'
import { cn } from '@/lib/utils'
import { appGuide } from '@/shared/guide'
import { PHRASE_WRAP_CLASS } from '@/components/panels/phraseWrap'
import { JobButtons } from './JobButtons'

export function GuideWelcome({
  onPick,
  disabled,
}: {
  onPick: (question: string) => void
  disabled: boolean
}) {
  const { tagline } = appGuide
  return (
    <section
      aria-label="このアプリでできること"
      className={cn('space-y-3 px-1', PHRASE_WRAP_CLASS)}
    >
      <p className="text-sm leading-relaxed text-slate-600">
        <span className="block text-[15px] font-semibold text-slate-900">{tagline.useJa}</span>
        {tagline.whatJa}
      </p>
      <JobButtons onPick={onPick} disabled={disabled} />
      <p className="text-right text-xs">
        {/* 先読みしない：地図アプリを開くたびに、押されないかもしれないページを取りに行かない（RSC 5 件・2026-12 実測）。 */}
        <Link
          href="/about"
          prefetch={false}
          className="text-indigo-600 underline-offset-2 hover:text-indigo-700 hover:underline"
        >
          このアプリについて →
        </Link>
      </p>
    </section>
  )
}

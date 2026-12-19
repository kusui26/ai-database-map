/**
 * チャットの最初の画面（会話がまだ無いとき）：ひとこと＋できること 4 つのボタン＋説明用ページへの入口
 * （`docs/261128_fix_PLAN_app_description.md` §6.3・PR-2）。
 *
 * 以前はここに「駅周辺のデータ（乗降客数、人口…）について質問してください。」の 1 文と、例のチップ 4 つ
 * （`SuggestionChips` の最初の候補）があった——どちらも主語がデータで、何ができるかが無かった（計画 §2.1）。
 * 言葉はガイド（`src/shared/guide.ts`）から読む。画面の文字は前より増やさない（`tests/ui.first-screen.smoke.py` が測る）。
 *
 * 駅・地点を選んだまま開いたとき（広い画面で駅を選ぶ・携帯で AI が駅を選んだあと・地点を選ぶ）も、この画面が出る。そのときの
 * ボタンは、選んでいるものについて聞く（2026-12-19・`docs/261219_user_feedback_chat_station_bug.md` §6・`JobButtons`）。
 */

import Link from 'next/link'
import { cn } from '@/lib/utils'
import { appGuide } from '@/shared/guide'
import { type SelectionSubject } from '@/shared/selection-subject'
import { PHRASE_WRAP_CLASS } from '@/components/panels/phraseWrap'
import { JobButtons } from './JobButtons'

export function GuideWelcome({
  onPick,
  disabled,
  subject,
}: {
  onPick: (question: string) => void
  disabled: boolean
  /** 地図でいま選んでいるもの（チャットが地図の選択から決める）。 */
  subject: SelectionSubject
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
      <JobButtons onPick={onPick} disabled={disabled} subject={subject} />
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

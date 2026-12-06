/**
 * できること 4 つのボタン（2 列）。押すと、そのできることの代表の例の質問を聞く（`primaryExample`）。
 * チャットの最初の画面（`GuideWelcome`）と携帯の初回の案内（`GuideHint`）が使う（`docs/261128_fix_PLAN_app_description.md` §6.3）。
 *
 * ボタンの文字はできることの名前だけ（画面の文字を増やさない）。聞く質問は `title` に入れる——押す前に
 * 何を聞くかが分かり（読み上げにも届く）、押せば会話にそのまま出る。
 */

import { cn } from '@/lib/utils'
import { appGuide, primaryExample } from '@/shared/guide'
import { PHRASE_BALANCE_CLASS } from '@/components/panels/phraseWrap'
import { JobIcon } from './JobIcon'

export function JobButtons({
  onPick,
  disabled = false,
}: {
  onPick: (question: string) => void
  disabled?: boolean
}) {
  return (
    <ul className="grid grid-cols-2 gap-2">
      {appGuide.jobs.map((job) => {
        const question = primaryExample(job).questionJa
        return (
          <li key={job.id}>
            <button
              type="button"
              onClick={() => onPick(question)}
              disabled={disabled}
              title={`「${question}」と聞く`}
              className="flex h-full w-full items-center gap-1.5 rounded-xl bg-white px-2 py-2 text-left text-[13px] leading-snug font-medium text-slate-700 ring-1 ring-slate-200 transition-colors enabled:hover:bg-indigo-50 enabled:hover:text-indigo-800 enabled:hover:ring-indigo-200 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span className="grid size-6 shrink-0 place-items-center rounded-md bg-indigo-50 text-indigo-600">
                <JobIcon icon={job.icon} />
              </span>
              <span className={cn('min-w-0', PHRASE_BALANCE_CLASS)}>{job.nameJa}</span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}

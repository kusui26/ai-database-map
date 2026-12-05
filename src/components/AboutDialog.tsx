'use client'

/**
 * About / データ出典ダイアログ（P7a）。冒頭は使い方ガイドのひとこととできること 4 つ（`src/shared/guide.ts`・
 * `docs/261128_fix_PLAN_app_description.md` §6.2）と、説明用ページ `/about` への入口。その下が出典の一覧
 * （`DataSourceSections`・説明用ページと同じもの）と地図クレジット。
 *
 * 説明の文はここに書かない——ガイドから読む（説明用ページ・メタ情報・AI と言葉をそろえる）。
 * 駅周辺のプロフィールとエリアの要約は、画面では出典を 1 行に畳む（`docs/261110_fix_PLAN.md` §2.3）——全件はここにある。
 */

import * as Dialog from '@radix-ui/react-dialog'
import { appGuide } from '@/shared/guide'
import { cn } from '@/lib/utils'
import { DataSourceSections } from './about/DataSourceSections'
import { PHRASE_WRAP_CLASS } from './panels/phraseWrap'

const JOB_NAMES_JA = appGuide.jobs.map((job) => job.nameJa).join('・')

export function AboutDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-slate-900/40 backdrop-blur-sm" />
        <Dialog.Content
          className="fixed top-1/2 left-1/2 z-50 flex max-h-[86vh] w-[calc(100vw-2rem)] max-w-2xl -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl bg-white shadow-2xl focus:outline-none"
          aria-describedby={undefined}
        >
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
            <Dialog.Title className="font-semibold text-slate-900">
              このアプリ・データ出典
            </Dialog.Title>
            <Dialog.Close
              aria-label="閉じる"
              className="rounded-lg p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700"
            >
              <svg
                viewBox="0 0 24 24"
                className="size-5"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
              </svg>
            </Dialog.Close>
          </div>

          <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-4 text-sm text-slate-700">
            {/* 日本語は文節で折り返す（「公的なデー｜タ」と語の途中で割れていた・説明用ページと同じ）。 */}
            <section className={cn('space-y-2', PHRASE_WRAP_CLASS)}>
              <p>
                <span className="font-semibold text-slate-900">{appGuide.tagline.useJa}</span>
                {appGuide.tagline.whatJa}
              </p>
              <p className="text-slate-600">できること：{JOB_NAMES_JA}</p>
              <p>
                <a
                  href="/about"
                  className="text-indigo-600 underline underline-offset-2 hover:text-indigo-700"
                >
                  できることと使い方を詳しく見る →
                </a>
              </p>
              <p className="text-slate-500">
                数値は各公的統計の二次加工であり、原典の定義・年次・集計単位に依存します。母数が小さい・一部の運営会社しかデータが無いなど、注意すべき値には
                ⚠ を付しています。
              </p>
              <p>
                <a
                  href="/ai"
                  className="text-indigo-600 underline underline-offset-2 hover:text-indigo-700"
                >
                  あなたの Claude（Claude Code / Claude.ai）からこのデータを使う →
                </a>
              </p>
            </section>

            <DataSourceSections />
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

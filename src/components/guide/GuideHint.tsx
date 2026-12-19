'use client'

/**
 * 携帯の初回の案内：地図の下に、ひとことの短い形＋できること 4 つのボタン＋×（`docs/261128_fix_PLAN_app_description.md`
 * §6.3・D-5）。出す・覚えるの決まりは `hint.ts`。
 *
 * - ボタンは、そのできることの代表の質問をチャットで聞く（チャットを開いて送る・`chatStore.askInChat`）。駅・地点を選んで
 *   いる間と、この訪問で一度選んだあとは出ないので、ボタンはいつも例を聞く（`docs/261219_user_feedback_chat_station_bug.md` §6）
 * - 置き場は道具のボタン（FAB）と地図の出典・拡大縮小の**上**（下から 7rem）。出典（利用条件）を隠さない
 * - 記憶を読むまでは出さない（覚えている人に、一瞬も出さない）
 */

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { cn } from '@/lib/utils'
import { appGuide } from '@/shared/guide'
import { browserStorage } from '@/lib/browser-storage'
import { useIsDesktop } from '@/hooks/useIsDesktop'
import { useChatStore } from '@/stores/chatStore'
import { PHRASE_WRAP_CLASS } from '@/components/panels/phraseWrap'
import { JobButtons } from './JobButtons'
import {
  guideHintVisible,
  nextSelectedThisVisit,
  readGuideHintDone,
  rememberGuideHintDone,
} from './hint'

/** 済んだかどうか（この端末の記憶とこの訪問）と、済ませる手続き。記憶は描いたあとに 1 回だけ読む。 */
function useGuideHintDone(): readonly [boolean, () => void] {
  const [done, setDone] = useState(true)
  useEffect(() => {
    setDone(readGuideHintDone(browserStorage()))
  }, [])
  const finish = useCallback(() => {
    setDone(true)
    rememberGuideHintDone(browserStorage())
  }, [])
  return [done, finish]
}

/**
 * この訪問で駅か地点を選んだか。一度選べば、閉じても true のまま（`hint.ts` の `nextSelectedThisVisit`）。
 * この部品の中だけに持ち、ブラウザには覚えない——再読み込み・次の訪問では false から始まる。
 */
function useSelectedThisVisit(stationSelected: boolean, pointSelected: boolean): boolean {
  const [selected, setSelected] = useState(false)
  useEffect(() => {
    setSelected((previous) => nextSelectedThisVisit(previous, { stationSelected, pointSelected }))
  }, [stationSelected, pointSelected])
  return selected
}

function CloseIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="size-4"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden
    >
      <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
    </svg>
  )
}

export function GuideHint({
  stationSelected,
  pointSelected,
  figureOpen,
  coloring,
  locating,
  warning,
}: {
  stationSelected: boolean
  pointSelected: boolean
  figureOpen: boolean
  coloring: boolean
  locating: boolean
  warning: boolean
}) {
  const phone = !useIsDesktop()
  const chatOpen = useChatStore((state) => state.open)
  const askInChat = useChatStore((state) => state.askInChat)
  const [done, finish] = useGuideHintDone()
  const selectedThisVisit = useSelectedThisVisit(stationSelected, pointSelected)

  // AI のチャットを開いたら（✦・「試す」・このボタン）、案内の役目は済んだ——チャットの最初の画面が同じ中身を出す。
  useEffect(() => {
    if (phone && chatOpen && !done) finish()
  }, [phone, chatOpen, done, finish])

  const state = {
    phone,
    done,
    selectedThisVisit,
    chatOpen,
    stationSelected,
    pointSelected,
    figureOpen,
    coloring,
    locating,
    warning,
  }
  if (!guideHintVisible(state)) return null
  return (
    <aside
      aria-label="このアプリでできること"
      className={cn(
        'absolute inset-x-3 bottom-28 z-10 space-y-2.5 rounded-2xl bg-white/95 p-3 shadow-2xl ring-1 ring-slate-200 backdrop-blur',
        PHRASE_WRAP_CLASS,
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <p className="pt-0.5 text-sm font-semibold text-slate-900">{appGuide.tagline.shortJa}</p>
        <button
          type="button"
          onClick={finish}
          aria-label="案内を閉じる"
          className="-mt-1 -mr-1 shrink-0 rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600"
        >
          <CloseIcon />
        </button>
      </div>
      <JobButtons
        onPick={(question) => {
          finish()
          askInChat(question)
        }}
      />
      <p className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs text-slate-500">
        <span>右上の ✦ AI から、ほかのことも聞けます</span>
        {/* 先読みしない（`GuideWelcome.tsx` と同じ理由）。 */}
        <Link
          href="/about"
          prefetch={false}
          className="text-indigo-600 underline-offset-2 hover:text-indigo-700 hover:underline"
        >
          このアプリについて →
        </Link>
      </p>
    </aside>
  )
}

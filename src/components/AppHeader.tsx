'use client'

import { useEffect } from 'react'
import dynamic from 'next/dynamic'
import { cn } from '@/lib/utils'
import { useChatStore } from '@/stores/chatStore'
import { useUiStore } from '@/stores/uiStore'
import { HazardAlertBanner } from './hazard/HazardAlertBanner'
import { HazardControl } from './hazard/HazardControl'
import { RadiusControl } from './RadiusControl'
import { PlaceSearch } from './search/PlaceSearch'
import { SparkleIcon } from './chat/SparkleIcon'
import { useBusScreen } from './transit/useBusScreen'
import { useBusUrlState } from './transit/useBusUrlState'

// About は初回オープンまで読み込まない（初期バンドルから外す）。
// `loading` を渡して自前の Suspense 境界を作る。渡さないと初回の取得中に
// `page.tsx` の fallback まで遡り、アプリ全体が「地図を読み込み中…」に差し替わる
// （実測 3/3 回・約 340ms／docs/260804_loading_map.md §2）。
const AboutDialog = dynamic(() => import('./AboutDialog').then((m) => m.AboutDialog), {
  loading: () => null,
})

function InfoIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="size-4"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5" strokeLinecap="round" />
      <path d="M12 7.75h.01" strokeLinecap="round" />
    </svg>
  )
}

/**
 * ✦AI トグル（チャット開閉）。⌘K / Ctrl+K でも開閉。
 *
 * 携帯でも「AI」の文字を出す（2026-12・`docs/261128_fix_PLAN_app_description.md` §6.3）。以前は記号だけで、押すと何が出るかの
 * 手がかりが無かった。計画の文案「AI に聞く」は携帯のヘッダの 2 段目に入らない（半径の切り替えがさらに隠れる・320〜390px で実測）
 * ので「AI」の 2 文字にし、携帯の初回の案内（`guide/GuideHint.tsx`）で「✦ AI から、ほかのことも聞けます」と言う。
 */
function ChatToggle() {
  const open = useChatStore((state) => state.open)
  const toggle = useChatStore((state) => state.toggle)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        toggle()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [toggle])

  return (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={open}
      aria-label="AI チャットを開閉（⌘K）"
      title="AI チャット（⌘K）"
      className={cn(
        'inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-2.5 text-sm font-medium shadow-lg ring-1 backdrop-blur transition-colors',
        open
          ? 'bg-indigo-600 text-white ring-indigo-600'
          : 'bg-white/90 text-slate-700 ring-slate-200 hover:bg-white',
      )}
    >
      <SparkleIcon />
      <span>AI</span>
    </button>
  )
}

/** 浮遊ヘッダ：ロゴ・About・駅名検索・半径セグメント・災害レイヤ・AI。モバイルは縦積み（375px でも崩れない）。 */
export function AppHeader() {
  // About は地図の出典ピルの ⓘ からも開く（`uiStore`）ので、ここの状態にしない。
  const aboutOpen = useUiStore((state) => state.aboutOpen)
  const aboutSeen = useUiStore((state) => state.aboutSeen)
  const openAbout = useUiStore((state) => state.openAbout)
  const setAboutOpen = useUiStore((state) => state.setAboutOpen)
  // 半径は駅か地点のまわりの範囲。バスの画面では、駅か地点を選ぶか駅の色分けを出すまで使わないので出さない（携帯は 1 段に収まり、
  // 地図が広くなる）。
  const { active: busOpen } = useBusUrlState()
  const { selecting, resting } = useBusScreen()
  const showRadius = !busOpen || selecting || resting
  return (
    // z-30＝浮遊パネル（z-20）より前。駅名検索の候補がチャット/駅詳細に隠れないようにする
    // （重なり順の一覧は `MapShell.tsx`）。
    // data-map-header：地図が寄せるときに下端を測る（携帯のよく行く場所の引き出しで、円をヘッダの下へ置く・`MapView`）。
    <header data-map-header className="pointer-events-none absolute inset-x-0 top-0 z-30 p-3">
      {/* 警戒バナーはヘッダの**一番上**。平時は何も描かない（§7.4）。 */}
      <HazardAlertBanner />
      <div
        className={cn(
          'pointer-events-auto flex gap-2 sm:flex-row sm:items-start',
          showRadius ? 'flex-col' : 'flex-row',
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <div className="flex shrink-0 items-center gap-2 rounded-xl bg-white/90 px-3 py-2.5 shadow-lg ring-1 ring-slate-200 backdrop-blur">
            <span className="size-2 rounded-full bg-indigo-600" aria-hidden />
            <span className="hidden text-sm font-semibold text-slate-900 sm:inline">
              AI Database Map
            </span>
            <button
              type="button"
              onClick={openAbout}
              aria-label="このアプリ・データ出典について"
              title="このアプリ・データ出典について"
              className="-mr-1 rounded-md p-0.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700"
            >
              <InfoIcon />
            </button>
          </div>
          <div className="min-w-0 flex-1 sm:max-w-xs">
            <PlaceSearch />
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2 sm:ml-auto">
          {showRadius && (
            <div className="overflow-x-auto">
              <RadiusControl />
            </div>
          )}
          {/* 災害レイヤ。ドロワーは header（position: absolute）の直下に開くので、
              ボタンがここにある限りブレークポイントごとの位置指定が要らない。 */}
          <HazardControl />
          <ChatToggle />
        </div>
      </div>
      {aboutSeen && <AboutDialog open={aboutOpen} onOpenChange={setAboutOpen} />}
    </header>
  )
}

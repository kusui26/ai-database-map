'use client'

/**
 * 駅詳細パネル（骨格＋乗降タブ）。デスクトップ＝右ドロワー／モバイル＝vaul ボトムシート。
 * ?grp 選択で開き、閉じると ?grp をクリア。カード＋タブは Protocol の Panel を PanelStack で描画する。
 * タブは**概要**（駅周辺のプロフィール・2026-10-09 B4）・乗降・人口・地価・所得・売上・バス・事業所・
 * 従業者・**災害**の 10 個（並びは `DETAIL_TABS`）。
 * 半径依存タブは集計半径セレクタを表示。
 *
 * ヘッダは駅カードと「よく行く場所にする」（2026-12-12・不動産 PR-4・`docs/261210_user_feedback_real_estate.md` §5.1）。
 * 携帯は同じ行に「✦ AI に聞く」も置く（駅は選んだままチャットを開く・2026-12-20・`docs/261219_user_feedback_chat_station_bug.md`
 * §8.2・PR-3）。以前は災害のバッジ（「もし起きたら」の 1 行と限界の 1 文）を添え、災害タブへの入口にしていたが、外した（2026-11-11・
 * `docs/261110_fix_PLAN.md` §5）。災害は末尾のタブで見る。
 *
 * 選んだタブは URL（`?tab`）とこの端末に覚え、**駅を替えても、閉じて開き直しても保つ**
 * （`useDetailTab.ts`・`docs/261001_fix_user_feedback_ui.md` §2）。
 */

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { Drawer } from 'vaul'
import { type Panel } from '@/shared/protocol'
import { type StationDetail } from '@/shared/api'
import {
  type Category,
  type DetailTab,
  CATEGORY_LABELS_JA,
  DETAIL_TAB_LABELS_JA,
  DETAIL_TABS,
  PANEL_WIDTH_CSS,
  RADII_M,
  RADIUS_LABELS,
} from '@/shared/constants'
import {
  busPanels,
  employeePanels,
  establishmentPanels,
  incomePanels,
  landPricePanels,
  paxTrendPanel,
  populationPanels,
  salesPanels,
  stationCardPanel,
} from '@/domain/stations/panels'
import { condoPanels } from '@/domain/stations/condo'
import { isRadiusDependentCategory } from '@/domain/metrics'
import { useMapUrlState } from '@/components/map/useMapUrlState'
import { useStationDetail } from '@/components/detail/useStationDetail'
import { useDetailTab } from '@/components/detail/useDetailTab'
import { useIsDesktop } from '@/hooks/useIsDesktop'
import { PanelRenderer, PanelStack } from '@/components/panels/PanelRenderer'
import { StationHazardTab } from '@/components/hazard/StationHazardTab'
import { StationOverviewTab } from '@/components/detail/StationOverviewTab'
import { type HazardTarget } from '@/components/hazard/useHazardPoint'
import { OriginButton } from '@/components/coloring/OriginButton'
import { AskAiButton } from '@/components/detail/AskAiButton'
import { TAB_FADE_WIDTH_PX, tabStripScrollLeft } from '@/lib/tab-strip'
import { cn } from '@/lib/utils'
import { messageJaOf } from '@/lib/fetch-json'

/**
 * 災害タブが見る地点（駅の代表点 1 点）。照会は**災害タブを開いたときだけ**起きる——
 * 駅を選ぶたびには引かない（浸水ナビの分間の枠を、見ない駅のぶんまで使わない・261110 §5.2）。
 */
function hazardTargetOf(detail: StationDetail): HazardTarget {
  return { lon: detail.station.lon, lat: detail.station.lat, placeJa: detail.station.label }
}

/** タブごとの本文パネル（選択半径で再計算）。パネルの組み立てはドメイン層が持つ。 */
function tabPanels(detail: StationDetail, tab: Category, radiusM: number): Panel[] {
  switch (tab) {
    case 'passenger':
      return [paxTrendPanel(detail)]
    case 'population':
      return populationPanels(detail, radiusM)
    case 'income':
      return incomePanels(detail, radiusM)
    case 'sales':
      return salesPanels(detail, radiusM)
    case 'land_price':
      return landPricePanels(detail, radiusM)
    case 'condo':
      return condoPanels(detail)
    case 'bus':
      return busPanels(detail, radiusM)
    case 'establishment':
      return establishmentPanels(detail, radiusM)
    case 'employee':
      return employeePanels(detail, radiusM)
    default:
      return []
  }
}

/** 詳細内の集計半径セレクタ（?r 同期）。半径依存タブでのみ表示。 */
function DrawerRadiusControl({
  radiusM,
  onChange,
}: {
  radiusM: number
  onChange: (radiusM: number) => void
}) {
  return (
    <div className="mb-3 flex items-center gap-2">
      <span className="shrink-0 text-xs font-medium text-slate-400">集計半径</span>
      <div className="flex gap-0.5 overflow-x-auto rounded-lg bg-slate-100 p-0.5">
        {RADII_M.map((radius) => (
          <button
            key={radius}
            type="button"
            onClick={() => onChange(radius)}
            className={cn(
              'shrink-0 rounded-md px-2 py-1 text-xs font-medium tabular-nums transition-colors',
              radius === radiusM
                ? 'bg-white text-indigo-700 shadow-sm'
                : 'text-slate-500 hover:text-slate-700',
            )}
          >
            {RADIUS_LABELS[radius]}
          </button>
        ))}
      </div>
    </div>
  )
}

function CloseButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="閉じる"
      className="shrink-0 rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600"
    >
      <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
      </svg>
    </button>
  )
}

/**
 * 選んだタブを帯の中に出す。**選んだタブが見えないままだと壊れて見える**——
 * 後ろのタブ（広い画面ではバスから右、携帯では売上から右。災害は末尾）は既定では帯の外かフェードの下にあるので、
 * 覚えていたタブや AI の焦点（`?tab`）でそこが選ばれたときに要る。
 * 既に見えているときは動かさない（幾何と境界は `src/lib/tab-strip.ts`）。
 */
function useRevealTab(
  value: DetailTab,
  stripRef: RefObject<HTMLDivElement | null>,
  tabRefs: RefObject<Map<DetailTab, HTMLButtonElement>>,
) {
  useEffect(() => {
    const strip = stripRef.current
    const tab = tabRefs.current.get(value)
    if (strip === null || tab === undefined) return
    strip.scrollTo({ left: tabStripScrollLeft(strip, tab), behavior: 'smooth' })
  }, [value, stripRef, tabRefs])
}

function DetailTabs({ value, onChange }: { value: DetailTab; onChange: (tab: DetailTab) => void }) {
  const stripRef = useRef<HTMLDivElement>(null)
  const tabRefs = useRef(new Map<DetailTab, HTMLButtonElement>())
  const [atEnd, setAtEnd] = useState(false)

  // 10 タブで帯は 628px になり、420px のパネルからはみ出して後ろのタブが隠れる。
  // 右端にフェードを出して「まだ続く」ことを示し、**右端まで送ったら消す**（無い続きを示唆しない）。
  const syncFade = useCallback(() => {
    const strip = stripRef.current
    if (strip === null) return
    setAtEnd(strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 1)
  }, [])

  useEffect(() => {
    syncFade() // 初期表示と、画面幅が変わって可視幅が変わったとき
    window.addEventListener('resize', syncFade)
    return () => window.removeEventListener('resize', syncFade)
  }, [syncFade])

  useRevealTab(value, stripRef, tabRefs)

  return (
    <div className="relative border-b border-slate-100">
      {/* `relative`＝タブの `offsetLeft` を**この帯を基準に**測るため（`tabStripScrollLeft`）。 */}
      <div ref={stripRef} onScroll={syncFade} className="relative flex gap-1 overflow-x-auto px-2">
        {DETAIL_TABS.map((tab) => (
          <button
            key={tab}
            type="button"
            ref={(node) => {
              if (node !== null) tabRefs.current.set(tab, node)
            }}
            onClick={() => onChange(tab)}
            className={cn(
              'shrink-0 border-b-2 px-3 py-2.5 text-sm font-medium transition-colors',
              value === tab
                ? 'border-indigo-600 text-indigo-700'
                : 'border-transparent text-slate-500 hover:text-slate-700',
            )}
          >
            {DETAIL_TAB_LABELS_JA[tab]}
          </button>
        ))}
      </div>
      {!atEnd && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-y-0 right-0 bg-gradient-to-l from-white to-transparent"
          style={{ width: TAB_FADE_WIDTH_PX }}
        />
      )}
    </div>
  )
}

/** 指標タブの本文（半径セレクタ＋パネル束）。 */
function MetricTabContent({
  detail,
  tab,
  radiusM,
  onRadius,
}: {
  detail: StationDetail
  tab: Category
  radiusM: number
  onRadius: (radiusM: number) => void
}) {
  const panels = tabPanels(detail, tab, radiusM)
  return (
    <div>
      {isRadiusDependentCategory(tab) && (
        <DrawerRadiusControl radiusM={radiusM} onChange={onRadius} />
      )}
      {panels.length === 0 ? (
        <div className="rounded-xl bg-slate-50 p-8 text-center text-sm text-slate-400">
          この駅は「{CATEGORY_LABELS_JA[tab]}」のデータがありません。
        </div>
      ) : (
        <PanelStack panels={panels} />
      )}
    </div>
  )
}

/**
 * タブの本文。**概要と災害は指標ではない**ので、カタログを通さず別の器に渡す
 * （`docs/260828_fix_flood.md` §4.1）。ここで分けておくと、指標側の型が `Category` のまま保てる。
 * 概要（駅周辺のプロフィール）は位置が半径で変わるので、指標のタブと同じ半径のセレクタを置く。
 */
function TabContent({
  detail,
  tab,
  radiusM,
  onRadius,
}: {
  detail: StationDetail
  tab: DetailTab
  radiusM: number
  onRadius: (radiusM: number) => void
}) {
  if (tab === 'hazard') return <StationHazardTab target={hazardTargetOf(detail)} />
  if (tab === 'overview') {
    return (
      <div>
        <DrawerRadiusControl radiusM={radiusM} onChange={onRadius} />
        <StationOverviewTab grp={detail.station.grp} radiusM={radiusM} />
      </div>
    )
  }
  return <MetricTabContent detail={detail} tab={tab} radiusM={radiusM} onRadius={onRadius} />
}

type BodyProps = {
  detail: StationDetail | undefined
  isLoading: boolean
  error: Error | undefined
  tab: DetailTab
  onTab: (tab: DetailTab) => void
  radiusM: number
  onRadius: (radiusM: number) => void
  onClose: () => void
  /** 「✦ AI に聞く」を出すか（携帯だけ。広い画面はチャットが左に開いていて、駅を選んだまま聞ける）。 */
  showAskAi: boolean
}

/**
 * 見出しの下のボタンの行：「よく行く場所にする」と、携帯は「✦ AI に聞く」（261219 §8.2）。1 行に並べて見出しを伸ばさない
 * （320px でも収まる・`tests/ui.first-screen.smoke.py` で測る）。字が大きい端末で収まらなければ折り返す——隣の × に重ねない。
 */
function HeaderActions({ grp, showAskAi }: { grp: string; showAskAi: boolean }) {
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <OriginButton grp={grp} />
      {showAskAi && <AskAiButton />}
    </div>
  )
}

/** 詳細パネルの中身（ドロワー／シート共通）。ヘッダ＝駅カード、以下にタブと本文。 */
function DetailBody({
  detail,
  isLoading,
  error,
  tab,
  onTab,
  radiusM,
  onRadius,
  onClose,
  showAskAi,
}: BodyProps) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex items-start justify-between gap-2 border-b border-slate-100 px-4 pt-4 pb-3">
        <div className="min-w-0 flex-1">
          {/* ⚠ ヘッダには伸びるもの・その場で開くものを置かない——スクロールしないので、伸ばすと下が切れる
              （`tests/panel-layout.test.ts`）。 */}
          {detail !== undefined ? (
            <>
              <PanelRenderer panel={stationCardPanel(detail)} />
              <HeaderActions grp={detail.station.grp} showAskAi={showAskAi} />
            </>
          ) : (
            <p className="py-2 text-sm text-slate-400">{isLoading ? '読み込み中…' : '駅を選択'}</p>
          )}
        </div>
        <CloseButton onClick={onClose} />
      </header>

      <DetailTabs value={tab} onChange={onTab} />

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {error !== undefined ? (
          <div className="rounded-xl bg-amber-50 p-4 text-sm text-amber-700 ring-1 ring-amber-200">
            {messageJaOf(error, '詳細を取得できませんでした。時間をおいて再度お試しください。')}
          </div>
        ) : detail === undefined ? (
          <div className="grid h-40 place-items-center text-sm text-slate-400">読み込み中…</div>
        ) : (
          <TabContent detail={detail} tab={tab} radiusM={radiusM} onRadius={onRadius} />
        )}
      </div>
    </div>
  )
}

export function StationDetailPanel() {
  const { grp, setGrp, radiusM, setRadiusM, sheetClosed } = useMapUrlState()
  const isDesktop = useIsDesktop()
  const { detail, isLoading, error } = useStationDetail(grp)
  // 駅を替えても戻さない。チャットの焦点（聞いたタブ）も、このタブとして URL に書かれる。
  const [tab, setTab] = useDetailTab()

  const open = grp !== null
  const close = useCallback(() => {
    void setGrp(null)
  }, [setGrp])

  const body = (
    <DetailBody
      detail={detail}
      isLoading={isLoading}
      error={error}
      tab={tab}
      onTab={setTab}
      radiusM={radiusM}
      onRadius={(radius) => void setRadiusM(radius)}
      onClose={close}
      showAskAi={!isDesktop}
    />
  )

  if (isDesktop) {
    return (
      <aside
        // 閉じている間はフォーカスを内部へ入れない（body は閉じアニメのため残すが tab/a11y 順から外す）。
        inert={!open}
        aria-hidden={!open}
        // 幅は AI チャットと共通の定数から（260804）。カテゴリのタブ帯（404px）が
        // 既定でスライドしないだけの幅を確保する。狭い画面では min() で縮む。
        style={{ width: PANEL_WIDTH_CSS }}
        className={cn(
          // z-20＝浮遊パネルの段。ヘッダ（z-30）の駅名検索の候補が前に出る（`MapShell.tsx`）。
          // bottom-9＝下端に地図の出典の帯を空ける（MAP_ATTRIBUTION_STRIP_PX・チャットと同値）。
          'pointer-events-auto absolute top-20 right-3 bottom-9 z-20 flex flex-col overflow-hidden rounded-2xl bg-white shadow-2xl ring-1 ring-slate-200 transition-[transform,opacity] duration-300 ease-out',
          open ? 'translate-x-0 opacity-100' : 'pointer-events-none translate-x-[120%] opacity-0',
        )}
      >
        {open || detail !== undefined ? body : null}
      </aside>
    )
  }

  // 携帯：チャットを開いている間に AI が選んだ駅は、シートを閉じたままにする（`?sheet=closed`）。
  // 回答を覆わないため。駅詳細は会話の中に出ていて、⤢ や地図・駅名を押すとシートが開く（A4）。
  return (
    <Drawer.Root
      open={open && !sheetClosed}
      onOpenChange={(next) => {
        if (!next) close()
      }}
    >
      <Drawer.Portal>
        <Drawer.Overlay className="fixed inset-0 z-40 bg-slate-900/30" />
        <Drawer.Content className="fixed inset-x-0 bottom-0 z-40 flex max-h-[86vh] flex-col rounded-t-2xl bg-white outline-none">
          <div className="mx-auto mt-3 mb-1 h-1.5 w-10 shrink-0 rounded-full bg-slate-300" />
          <Drawer.Title className="sr-only">{detail?.station.stationName ?? '駅詳細'}</Drawer.Title>
          {body}
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  )
}

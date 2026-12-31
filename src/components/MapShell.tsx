'use client'

import { useEffect, useState, type ReactNode } from 'react'
import dynamic from 'next/dynamic'
import { useChatStore } from '@/stores/chatStore'
import { useGeoStore } from '@/stores/geoStore'
import { useMapStore } from '@/stores/mapStore'
import { useCurrentPosition } from '@/hooks/useCurrentPosition'
import { useOfflineHazardCache } from '@/hooks/useOfflineHazardCache'
import { useMapUrlState } from './map/useMapUrlState'
import { useHazardUrlState } from './map/useHazardUrlState'
import { useColoringUrlState } from './map/useColoringUrlState'
import { useFigureUrl } from './figure/useFigureUrl'
import { useAlertTarget, useHazardAlerts } from './hazard/useHazardAlerts'
import { useWarningMode } from './hazard/useWarningMode'
import { useTryLink } from './chat/useTryLink'
import { GuideHint } from './guide/GuideHint'
import { useBusUrlState } from './transit/useBusUrlState'
import { isWarningMode } from '@/domain/hazard/warning-mode'
import { AppHeader } from './AppHeader'
import { Fab } from './Fab'
import { OfflineBanner } from './OfflineBanner'

// MapLibre は window 依存＋大きいため、SSR 無効の別チャンクで client 限定ロード
// （メインバンドルに載せるとハイドレーションを阻害し TBT/LCP が悪化する）。
const MapView = dynamic(() => import('./map/MapView').then((mod) => mod.MapView), {
  ssr: false,
  loading: () => (
    <div className="grid h-full place-items-center text-sm text-slate-400">地図を読み込み中…</div>
  ),
})

// 駅詳細（PanelRenderer 経由で Chart.js を含む）は初期クリティカルバンドルから外す。
const StationDetailPanel = dynamic(
  () => import('./detail/StationDetailPanel').then((mod) => mod.StationDetailPanel),
  { ssr: false },
)

// 現在地（vaul のシートと地点の取得を含む）は、現在地ボタンを押すまで読み込まない。
const CurrentPositionPanel = dynamic(
  () => import('./hazard/CurrentPositionPanel').then((mod) => mod.CurrentPositionPanel),
  { ssr: false },
)

// 地図で選んだ地点のカード（災害のパネルと近くの駅の取得を含む）は、地点を選ぶまで読み込まない。
const PointCard = dynamic(() => import('./point/PointCard').then((mod) => mod.PointCard), {
  ssr: false,
})

// チャット（Step2・@ai-sdk/react を含む）は初回オープンまで読み込まない。
const ChatPanel = dynamic(() => import('./chat/ChatPanel').then((mod) => mod.ChatPanel), {
  ssr: false,
})
const PromotionHost = dynamic(
  () => import('./chat/PromotionHost').then((mod) => mod.PromotionHost),
  { ssr: false },
)
// キャンバス（回答の図）は、図が出るまで読み込まない＝初期表示は地図のまま（260802）。
const ChatCanvas = dynamic(() => import('./canvas/ChatCanvas').then((mod) => mod.ChatCanvas), {
  ssr: false,
})
// 駅の色分け（凡例と取得・B5c）は、URL に色分けの条件（`?color`）があるときだけ読み込む。
const ColoringHost = dynamic(
  () => import('./coloring/ColoringHost').then((mod) => mod.ColoringHost),
  { ssr: false },
)

/**
 * アプリシェル：全面地図＋浮遊ヘッダ（ロゴ・検索・半径・✦AI）＋左下 FAB＋左チャット＋キャンバス。
 * `children` は、ページごとに足すもの（バスの画面 `/bus` の札と取得・2026-12-31）。ふだんの地図（`/`）は何も渡さない。
 */
export function MapShell({ children }: { children?: ReactNode }) {
  const chatOpen = useChatStore((state) => state.open)
  const setChatOpen = useChatStore((state) => state.setOpen)
  const { grp, point } = useMapUrlState()
  const { coloring } = useColoringUrlState()
  const { figure } = useFigureUrl()
  const { active: busOpen } = useBusUrlState()
  const [chatSeen, setChatSeen] = useState(false)
  const [pointSeen, setPointSeen] = useState(false)
  // 駅詳細と図の表示先（キャンバス／モーダル）は「何も出さない状態」でも重い依存
  // （Chart.js・メトリクスカタログ）を連れてくる。初回に必要になるまでマウントしない
  // ＝初期表示で読み込まない（260803・§4-③）。
  // 一度出したら以後は保持する（閉じるアニメーションと内部状態を壊さない）。
  const [detailSeen, setDetailSeen] = useState(false)
  const [figureSeen, setFigureSeen] = useState(false)
  // 現在地の監視は**アプリ全体で 1 本だけ**。ここで回し、地図もカードも geoStore から読む。
  useCurrentPosition()
  // 警戒モード（§7.4）：レベル3相当以上なら、まだ何も選ばれていないときに限り
  // 「いまの危険度＋想定区域」を出す。バナー（`AppHeader`）とは SWR のキャッシュを共有する。
  const { layerKeys, setLayerKeys } = useHazardUrlState()
  const alertTarget = useAlertTarget()
  const { alerts } = useHazardAlerts(alertTarget)
  // バスの画面では、色分けの上に災害の面を自動で重ねない（バナーは出す）。
  useWarningMode({ alerts: busOpen ? undefined : alerts, layerKeys, setLayerKeys })
  const warning = alerts !== undefined && isWarningMode(alerts.alertLevel)
  // オフラインで効かせるには**オフラインになる前に**落としておくしかない（§8.3）。
  // 現在地に加えて、**警戒中に見ている場所**も落とす——これから通信が切れる側だから。
  useOfflineHazardCache(
    useGeoStore((state) => state.position),
    warning ? alertTarget : null,
  )
  const geoActive = useGeoStore((state) => state.active)
  const [geoSeen, setGeoSeen] = useState(false)

  // 初回ロード時、デスクトップ幅ならチャットを既定オープン（P8d 案B）。
  // モバイルは既定クローズ＝地図の初見を優先し、ChatPanel の遅延ロードを維持（mobile LCP に影響なし）。
  // バスの画面は、日本の全体と札だけで始める（チャットは ✦AI で開く）。ふだんの地図で頼んだ移動・ハイライト・現在地は持ち込まない。
  const clearMapRequests = useMapStore((state) => state.clearMapRequests)
  const stopGeo = useGeoStore((state) => state.stop)
  useEffect(() => {
    if (!busOpen) {
      if (window.matchMedia('(min-width: 640px)').matches) setChatOpen(true)
      return
    }
    setChatOpen(false)
    clearMapRequests()
    stopGeo()
  }, [setChatOpen, busOpen, clearMapRequests, stopGeo])
  // 説明用ページの「試す」（`/?try=`）から来たら、その例の質問をチャットで聞く（携帯でもチャットを開く）。
  useTryLink()

  useEffect(() => {
    if (chatOpen) setChatSeen(true)
  }, [chatOpen])

  useEffect(() => {
    if (grp !== null) setDetailSeen(true)
  }, [grp])

  useEffect(() => {
    if (point !== null) setPointSeen(true)
  }, [point])

  // 図（URL の `?fig`）が開いたら入れ物を読み込む。FAB・チャット・共有リンクのどれから開いても同じ。
  useEffect(() => {
    if (figure !== null) setFigureSeen(true)
  }, [figure])

  useEffect(() => {
    if (geoActive) setGeoSeen(true)
  }, [geoActive])

  // 重なり順（この main の直下は同じ重なり文脈にいるので、ここで一覧にしておく）:
  //   z-10  地図の付随物（FAB・ホバーツールチップ・色分けの凡例）
  //   z-20  浮遊パネル（AI チャット・駅詳細・キャンバス）
  //   z-30  ヘッダと通信断バナー ← 駅名検索の候補がパネルの前に出る必要がある
  //   z-40  モーダルのオーバーレイ／z-50 モーダル本体（Radix・Vaul の portal）
  // ヘッダは `z-30` で重なり文脈を作るため、中の候補リストは何を指定してもヘッダより
  // 前には出られない。したがって「候補を前に出す」＝ヘッダ自体をパネルより上げる、が正解。
  return (
    <main className="relative h-dvh w-screen overflow-hidden bg-slate-50">
      <MapView />
      <AppHeader />
      <OfflineBanner />
      <Fab />
      {/* 携帯の初回の案内（ほかに何か開いているとき・この訪問で駅か地点を選んだあとは出さない・`guide/hint.ts`）。
          バスの画面は、下に自分の札がある。 */}
      {!busOpen && (
        <GuideHint
          stationSelected={grp !== null}
          pointSelected={point !== null}
          figureOpen={figure !== null}
          coloring={coloring !== null}
          locating={geoActive}
          warning={warning}
        />
      )}
      {children}
      {coloring !== null && <ColoringHost />}
      {geoSeen && <CurrentPositionPanel />}
      {detailSeen && <StationDetailPanel />}
      {pointSeen && <PointCard />}
      {chatSeen && <ChatPanel />}
      {figureSeen && <PromotionHost />}
      {figureSeen && <ChatCanvas />}
    </main>
  )
}

'use client'

/**
 * GUI Chat Protocol の mapActions を地図へ適用する（P8b・ProtocolRenderer の地図側）。
 * selectStation は URL（?grp&r）へ＝ドロワーも開く（地図で選んだ地点 `?pt` は外れる・駅と地点は同時に選ばない）。
 * highlight/flyTo は地図ストア経由。clearOverlays は選択（駅・地点）とハイライトを消す。クリックUIと同じ状態経路を通す。
 *
 * ハザードの 2 つ（`docs/260824_flood.md` §6.4）もここで受ける。
 * - `setHazardLayers` … **`?hz` に書く**＝レイヤ制御のトグルと同じ経路。共有リンクにも残る
 * - `showPoint` … 駅ではない地点の印。水害は「その一点の話」なので駅選択とは別系統（§7.1）
 * - `highlightPoints` … **行き先**の印（避難先・§8.5）。起点（`showPoint`）とは別の印にする
 *
 * 駅の色分け（`colorStations`・2026-10-11 B5c）は **`?color&colorIn` に書く**＝凡例の ✕ と同じ経路で、共有リンクにも残る。
 * 上限（`max`・2026-12-12・不動産 PR-4）があれば `?colorMax` にも書く。
 * 回答が色分けを送らなければ前の色分けは残り（ハザードと同じ）、`clearOverlays` は色分けも消す。
 *
 * URL を書く操作の履歴は、その回答の約束に従う（`answerHistory.ts`）——最初に書くなら push、
 * 送り直しは replace、回答の途中で「戻る／進む」を押されたら書かない（2026-10-02）。
 *
 * バスの地図でまちを開く操作（`showMunicipality`・2027-01-01・PR-4）は **`?m` に書く**。1 つの地区の答えなら、そのまちが開いてから
 * 地区へ寄せる（`mapStore.requestTransitFocus`）。バスの画面でなければ何もしない（答えの下のリンクから開ける）。答えを待つあいだに、利用者が
 * ほかのまちへ移っていたら、開かない（`answerTown.ts`）。
 *
 * 携帯でチャットを開いているときの `selectStation` は、駅を選ぶが詳細のシートは開かない
 * （`?sheet=closed`）。シートがチャットを覆って回答が読めなくなるため。駅詳細は会話の中に出す（A4）。
 */

import { useCallback } from 'react'
import { type ColorStationsAction, type MapAction, type MapResponse } from '@/shared/protocol'
import { type StationColoring } from '@/shared/area-summary'
import { useIsDesktop } from '@/hooks/useIsDesktop'
import { useHazardUrlState } from '@/components/map/useHazardUrlState'
import { useColoringUrlState } from '@/components/map/useColoringUrlState'
import { useMapUrlState } from '@/components/map/useMapUrlState'
import { openTownInUrl, useBusUrlState } from '@/components/transit/useBusUrlState'
import { useChatStore } from '@/stores/chatStore'
import { useMapStore } from '@/stores/mapStore'
import { type AnswerHistory } from './answerHistory'
import { type AnswerTown } from './answerTown'

/** 地点を指したときのズーム（250m メッシュ 1 枚が画面に収まるくらい）。 */
const POINT_ZOOM = 15

/** 色分けの操作 → 色分けの条件（指標が null＝消す。上限は送られたときだけ・2026-12-12・不動産 PR-4）。 */
export function coloringOfAction(action: ColorStationsAction): StationColoring | null {
  if (action.metricKey === null) return null
  const base = { metricKey: action.metricKey, areas: action.areas }
  return action.max === undefined ? base : { ...base, max: action.max }
}

/** URL を書く操作（ほかは地図ストアだけを動かす）。 */
const URL_ACTION_TYPES: ReadonlySet<MapAction['type']> = new Set([
  'selectStation',
  'setHazardLayers',
  'colorStations',
  'clearOverlays',
  'showMunicipality',
])

/** この応答が URL を書くか（書くときだけ、その回答の履歴の約束を使う）。 */
export function writesUrl(response: MapResponse): boolean {
  return response.mapActions.some((action) => URL_ACTION_TYPES.has(action.type))
}

/** 応答の地図操作を当てる。URL を書く操作は、その回答の履歴の約束に、まちを開く操作は、その回答のまちの約束に従う。 */
export type MapActionsApplier = (
  response: MapResponse,
  answerHistory: AnswerHistory,
  answerTown: AnswerTown,
) => void

export function useApplyMapActions(): MapActionsApplier {
  const { setGrp, setPoint, setRadiusM, keepSheetClosed } = useMapUrlState()
  const isDesktop = useIsDesktop()
  const chatOpen = useChatStore((state) => state.open)
  // 携帯でチャットのシートが開いている＝駅詳細のシートを開くと回答を覆う。
  const sheetWouldCoverChat = !isDesktop && chatOpen
  const { setLayerKeys, setOpacity } = useHazardUrlState()
  const { setColoring } = useColoringUrlState()
  const setHighlightedGrps = useMapStore((state) => state.setHighlightedGrps)
  const setMarkedPoint = useMapStore((state) => state.setMarkedPoint)
  const setHighlightedPoints = useMapStore((state) => state.setHighlightedPoints)
  const requestFlyTo = useMapStore((state) => state.requestFlyTo)
  const { openMunicipality } = useBusUrlState()
  const requestTransitFocus = useMapStore((state) => state.requestTransitFocus)

  return useCallback(
    (response: MapResponse, answerHistory: AnswerHistory, answerTown: AnswerTown) => {
      const history = writesUrl(response) ? answerHistory.take() : null
      // 駅選択がある場合、駅への flyTo は選択が担う（重複 flyTo を避ける）。
      const hasSelect = response.mapActions.some((action) => action.type === 'selectStation')
      for (const action of response.mapActions) {
        switch (action.type) {
          case 'selectStation':
            if (history === null) break
            void setGrp(action.grp, { history })
            if (action.radiusM !== undefined) void setRadiusM(action.radiusM, { history })
            if (sheetWouldCoverChat) void keepSheetClosed({ history })
            break
          case 'highlightStations':
            setHighlightedGrps(action.grps)
            break
          case 'flyTo':
            if (!hasSelect) requestFlyTo({ lon: action.lon, lat: action.lat, zoom: action.zoom })
            break
          case 'setHazardLayers':
            if (history === null) break
            setLayerKeys(action.layers, history)
            if (action.opacity !== undefined) setOpacity(action.opacity, history)
            break
          case 'showPoint':
            setMarkedPoint({ lon: action.lon, lat: action.lat, labelJa: action.labelJa ?? null })
            // 駅選択があるときはそちらの flyTo に任せる（二重のカメラ操作を避ける）。
            if (!hasSelect) requestFlyTo({ lon: action.lon, lat: action.lat, zoom: POINT_ZOOM })
            break
          case 'highlightPoints':
            setHighlightedPoints(action.points)
            break
          case 'showMunicipality': {
            const openTown = openTownInUrl()
            if (history === null || openTown === undefined) break
            if (!answerTown.mayOpen(openTown, action.code)) break
            openMunicipality(action.code, history)
            if (action.districtJa !== null) {
              requestTransitFocus({ code: action.code, districtJa: action.districtJa })
            }
            break
          }
          case 'colorStations':
            if (history === null) break
            setColoring(coloringOfAction(action), history)
            break
          case 'clearOverlays':
            if (history !== null) {
              void setGrp(null, { history })
              // 地図で選んだ地点も「選択」なので一緒に外す（駅と同じ・2026-12・②-2）。
              setPoint(null, { history })
              setColoring(null, history)
            }
            setHighlightedGrps([])
            setMarkedPoint(null)
            setHighlightedPoints([])
            break
        }
      }
    },
    [
      setGrp,
      setPoint,
      setRadiusM,
      keepSheetClosed,
      sheetWouldCoverChat,
      setLayerKeys,
      setOpacity,
      setColoring,
      setHighlightedGrps,
      setMarkedPoint,
      setHighlightedPoints,
      requestFlyTo,
      openMunicipality,
      requestTransitFocus,
    ],
  )
}

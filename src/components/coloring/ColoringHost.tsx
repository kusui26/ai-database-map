'use client'

/**
 * 駅の色分けの入れ物（2026-10-11 B5c・`docs/261001_fix_user_feedback_ui.md` §6.12.6）。
 *
 * URL の条件（`?color&colorIn&colorMax`）で共通 API（`GET /api/stations/classes`）を引き、
 * ①地図に描く印と同心円をストアへ渡し（描くのは `MapView`）、②凡例を地図の右下に出す。
 * URL に `color` があるときだけ読み込む（`MapShell`）——初期表示に凡例と取得の部品を載せない。
 *
 * 取得し直している間（指標を替えた直後）と取得に失敗したときは、地図に印を描かない（凡例と食い違う色を残さない）。
 *
 * 広い画面でエリアの図の列を開いていて、凡例が列の右に入らない幅なら（駅詳細も開いた 1440px など）凡例を出さない
 * （2026-10-15 B5e）——重ねると列の下に隠れる。そのときは列のエリアの要約が同じ凡例を出す。判定は `legendPlacement.ts`
 * の 1 か所（列の要約も同じものを読む）。地図の印はそのまま描く。
 *
 * **よく行く場所**（2026-12-12・不動産 PR-4・`docs/261210_user_feedback_real_estate.md` §5）：エリアが「起点の駅から N m」1 つだけ
 * のときは、凡例の代わりに札（`OriginCard`）を出す——半径と上限を替え、近い順の先頭を見て、一覧を開く。携帯は下の引き出し
 * （チャットと地点のカードを開いている間は出さない・`originPlacement.ts`）。
 */

import { useEffect } from 'react'
import { coloredStations } from '@/domain/style/coloring'
import { originOf, withMax, withOriginRadius, type ColoringOrigin } from '@/domain/style/origin'
import { type StationColoring } from '@/shared/area-summary'
import { useIsDesktop } from '@/hooks/useIsDesktop'
import { messageJaOf } from '@/lib/fetch-json'
import { useChatStore } from '@/stores/chatStore'
import { useMapStore } from '@/stores/mapStore'
import { useColoringUrlState } from '@/components/map/useColoringUrlState'
import { useMapUrlState } from '@/components/map/useMapUrlState'
import { useFigureUrl } from '@/components/figure/useFigureUrl'
import { ColoringLegend } from './ColoringLegend'
import { RIGHT_WITH_DETAIL_PX, useMapLegendHiddenByColumn } from './legendPlacement'
import { type OriginCardProps } from './OriginCard'
import { OriginPanel, OriginSheet } from './OriginFrames'
import { ORIGIN_CARD_BOTTOM_PX, originSheetShown, useOriginCardFit } from './originPlacement'
import { nearListFigure, useNearList, type NearListQuery } from './useNearList'
import { useStationClasses, type StationClassesState } from './useStationClasses'

/** 札の近い順の条件（よく行く場所の色分けのときだけ）。 */
function nearQueryOf(
  coloring: StationColoring | null,
  origin: ColoringOrigin | null,
): NearListQuery | null {
  if (coloring === null || origin === null) return null
  return { metricKey: coloring.metricKey, ...origin, max: coloring.max ?? null }
}

/** 地図に描く印と同心円をストアへ渡す（取得し直している間・失敗したときは描かない）。 */
function useMapColoring(coloring: StationColoring | null, state: StationClassesState): void {
  const setStationColoring = useMapStore((store) => store.setStationColoring)
  const { classes, error } = state
  useEffect(() => {
    if (coloring === null) {
      setStationColoring(null)
      return
    }
    const shown = classes === undefined || error !== undefined ? null : classes
    setStationColoring({
      areasKey: JSON.stringify(coloring.areas),
      stations: shown === null ? [] : coloredStations(shown),
      rings: shown?.rings ?? [],
    })
  }, [coloring, classes, error, setStationColoring])
  // 色分けを消すと（URL から外れて）この入れ物ごと外れる。地図の印もいっしょに消す。
  useEffect(() => () => setStationColoring(null), [setStationColoring])
}

/** 札（広い画面は右下・携帯は下の引き出し）。出す場所が無ければ何も出さない。 */
function OriginHost({ props }: { props: OriginCardProps }) {
  const isDesktop = useIsDesktop()
  const chatOpen = useChatStore((state) => state.open)
  const { grp, point } = useMapUrlState()
  // 右の枠：駅詳細か、地図で選んだ地点のカード（地図の寄せ方〈`MapView`〉と同じ数え方）。
  const drawerOpen = isDesktop && (grp !== null || point !== null)
  const fit = useOriginCardFit(chatOpen, drawerOpen)
  if (!isDesktop) {
    const shown = originSheetShown({ isDesktop, origin: true, chatOpen, pointOpen: point !== null })
    return shown ? <OriginSheet props={props} /> : null
  }
  if (fit === 'none') return null
  // FAB の行の上に置く（チャットや駅詳細を開くと FAB の行が右へ寄り、札の下に入る・`originPlacement.ts`）。
  return (
    <div
      className="absolute right-3 z-10 transition-[right] duration-300"
      style={{
        bottom: ORIGIN_CARD_BOTTOM_PX,
        ...(drawerOpen ? { right: RIGHT_WITH_DETAIL_PX } : {}),
      }}
    >
      <OriginPanel props={props} fit={fit} />
    </div>
  )
}

export function ColoringHost() {
  const { coloring, setColoring } = useColoringUrlState()
  const state = useStationClasses(coloring)
  const { classes, stale, isLoading, error } = state
  const isDesktop = useIsDesktop()
  const { grp, setGrp } = useMapUrlState()
  const { openFigure } = useFigureUrl()
  const hiddenByColumn = useMapLegendHiddenByColumn()
  const origin = originOf(coloring)
  const nearQuery = nearQueryOf(coloring, origin)
  const near = useNearList(nearQuery)
  useMapColoring(coloring, state)

  if (coloring === null || hiddenByColumn) return null
  const errorJa = error === undefined ? null : messageJaOf(error, '色分けを取得できませんでした')
  if (origin !== null && nearQuery !== null) {
    const props: OriginCardProps = {
      origin,
      max: coloring.max ?? null,
      classes,
      stale,
      isLoading,
      errorJa,
      near,
      actions: {
        onRadius: (withinM) => setColoring(withOriginRadius(coloring, withinM)),
        onMax: (max) => setColoring(withMax(coloring, max)),
        onClose: () => setColoring(null),
        onSelectStation: (selected) => setGrp(selected),
        onOpenList: () => openFigure(nearListFigure(nearQuery)),
      },
    }
    return <OriginHost props={props} />
  }
  // 広い画面で駅詳細が開いていれば、その左に置く（ドロワーの裏に隠さない）。
  const drawerOpen = isDesktop && grp !== null
  return (
    <div
      className="absolute right-2.5 bottom-[5.5rem] z-10 transition-[right] duration-300 sm:right-3 sm:bottom-11"
      style={drawerOpen ? { right: RIGHT_WITH_DETAIL_PX } : undefined}
    >
      <ColoringLegend
        classes={classes}
        isLoading={isLoading}
        errorJa={errorJa}
        initiallyOpen={isDesktop}
        onClose={() => setColoring(null)}
      />
    </div>
  )
}

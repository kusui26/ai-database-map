'use client'

/**
 * バスの画面（`/bus`）の入れ物（2026-12-31・PR-3）。`/bus` のページだけが `MapShell` に渡す——ふだんの地図には載せない。
 *
 * URL（`?m=`）のまちを共通 API で引き、①地図に描くものをストアへ渡し（描くのは `map/useTransitMap.ts`）、②札を出す。駅か地点を
 * 選んでいるあいだは、同じ場所に駅詳細・地点のカードが出るので札を隠す（まちの色分けは残す・全国の図は隠して、ふだんの地図にする）。
 * 携帯では、チャットを開いているあいだも隠す（下のシートと重なる）。
 */

import { useEffect, useMemo, useState } from 'react'
import { useIsDesktop } from '@/hooks/useIsDesktop'
import { messageJaOf } from '@/lib/fetch-json'
import { appGuide } from '@/shared/guide'
import { type TransitMunicipality, type TransitNation } from '@/shared/transit'
import { useChatStore } from '@/stores/chatStore'
import { useMapStore, type MapTransitView } from '@/stores/mapStore'
import { useMapUrlState } from '@/components/map/useMapUrlState'
import { MunicipalityMapLegend, NationMapLegend } from './MapLegend'
import { MunicipalityBody } from './MunicipalityCard'
import { MunicipalityHeader } from './MunicipalityHeader'
import { MunicipalitySearch } from './MunicipalitySearch'
import { NationCard } from './NationCard'
import { BUS_QUESTION_JA } from './NationFigures'
import { TransitFrame } from './TransitFrame'
import { useBusUrlState } from './useBusUrlState'
import { useTransitMunicipality, useTransitNation, type Loaded } from './useTransitData'

const NATION_VIEW: MapTransitView = { kind: 'nation' }

/** まちの地図に描くもの（まだ届いていなければ undefined）。同じまちのあいだは同じ物を返す——地図は、替わったときに寄せ直す。 */
function useTownView(municipality: TransitMunicipality | undefined): MapTransitView | undefined {
  return useMemo(() => {
    if (municipality === undefined) return undefined
    const { code, cells, bounds, districts } = municipality
    return { kind: 'municipality', code, cells, bounds, districts }
  }, [municipality])
}

/** 地図へ渡す。まだ届いていなければ（`undefined`）前の絵のまま待ち、前の絵も無ければ何も描かない。画面を離れたら消す。 */
function useMapView(view: MapTransitView | null | undefined): void {
  const setTransitView = useMapStore((state) => state.setTransitView)
  useEffect(() => {
    if (view !== undefined) setTransitView(view)
    else if (useMapStore.getState().transitView === null) setTransitView({ kind: 'waiting' })
  }, [view, setTransitView])
  useEffect(() => () => setTransitView(null), [setTransitView])
}

/** 題（ブラウザのタブと履歴）に、選んでいるまちの名前を出す。 */
function useTitle(nameJa: string | null): void {
  useEffect(() => {
    const page = nameJa === null ? BUS_QUESTION_JA.join('') : `${nameJa}：バスが 1 路線だけの場所`
    document.title = `${page} | ${appGuide.appName}`
  }, [nameJa])
}

/** まちの札。 */
function MunicipalityPanel({
  municipality,
  onOpen,
  onClose,
}: {
  municipality: Loaded<TransitMunicipality>
  onOpen: (code: string) => void
  onClose: () => void
}) {
  const [searching, setSearching] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const { data, error } = municipality
  return (
    <TransitFrame
      labelJa="バスが 1 路線だけの場所（まち）"
      expanded={expanded}
      onExpand={setExpanded}
      header={
        <MunicipalityHeader
          municipality={data}
          failed={error !== undefined}
          searching={searching}
          onSearch={() => setSearching(!searching)}
          onClose={onClose}
        />
      }
    >
      <div className="space-y-4 pt-1">
        {searching && (
          <MunicipalitySearch
            autoFocus
            onOpen={(code) => {
              setSearching(false)
              onOpen(code)
            }}
            onFocus={() => setExpanded(true)}
          />
        )}
        {error !== undefined && (
          <p className="rounded-xl bg-red-50 p-3 text-sm text-red-700">
            {messageJaOf(error, 'まちの数を取得できませんでした。')}
          </p>
        )}
        {data === undefined && error === undefined && (
          <div aria-hidden className="h-72 animate-pulse rounded-xl bg-slate-100" />
        )}
        {data !== undefined && (
          <MunicipalityBody municipality={data} onShowMap={() => setExpanded(false)} />
        )}
      </div>
    </TransitFrame>
  )
}

function NationPanel({
  nation,
  onOpen,
}: {
  nation: Loaded<TransitNation>
  onOpen: (code: string) => void
}) {
  const [expanded, setExpanded] = useState(false)
  // 探し終わりは、引き出しをたたんだとき（欄から指が離れただけで戻すと、押そうとした候補が動く）。
  const [searching, setSearching] = useState(false)
  const expand = (next: boolean): void => {
    setExpanded(next)
    if (!next) setSearching(false)
  }
  return (
    <TransitFrame labelJa="バスが 1 路線だけの場所（全国）" expanded={expanded} onExpand={expand}>
      <NationCard
        nation={nation}
        searching={searching}
        onOpen={onOpen}
        onSearchFocus={() => {
          setExpanded(true)
          setSearching(true)
        }}
      />
    </TransitFrame>
  )
}

export function TransitHost({ initialNation }: { initialNation: TransitNation | null }) {
  const { code, openMunicipality, openNation } = useBusUrlState()
  const { grp, point } = useMapUrlState()
  const isDesktop = useIsDesktop()
  const chatOpen = useChatStore((state) => state.open)
  const nation = useTransitNation(initialNation)
  const municipality = useTransitMunicipality(code)
  const selecting = grp !== null || point !== null
  const townView = useTownView(municipality.data)
  // 全国の図は、駅か地点を選んでいるあいだは隠して、ふだんの地図にする。まちの色分けは残す。開けなかったまちの代わりは、全国の図。
  const nationView = selecting ? null : NATION_VIEW
  const failed = municipality.error !== undefined
  useMapView(code === null || failed ? nationView : townView)
  useTitle(code === null ? null : (municipality.data?.nameJa ?? null))

  if (selecting || (!isDesktop && chatOpen)) return null
  if (code === null) {
    return (
      <>
        <NationMapLegend />
        <NationPanel nation={nation} onOpen={openMunicipality} />
      </>
    )
  }
  return (
    <>
      <MunicipalityMapLegend />
      <MunicipalityPanel
        // まちが替わったら、並べ替え・「すべて見る」・送った位置をはじめからにする。
        key={code}
        municipality={municipality}
        onOpen={openMunicipality}
        onClose={openNation}
      />
    </>
  )
}

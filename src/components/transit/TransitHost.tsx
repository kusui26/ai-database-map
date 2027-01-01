'use client'

/**
 * バスの画面（`/bus`）の入れ物（2026-12-31・PR-3）。`/bus` のページだけが `MapShell` に渡す——ふだんの地図には載せない。
 *
 * URL（`?m=`）のまちを共通 API で引き、①地図に描くものをストアへ渡し（描くのは `map/useTransitMap.ts`）、②札を出す（出すかどうかは
 * `useBusScreen.ts`）。
 */

import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { messageJaOf } from '@/lib/fetch-json'
import { appGuide } from '@/shared/guide'
import { type TransitMunicipality, type TransitNation } from '@/shared/transit'
import { useMapStore, type MapTransitView } from '@/stores/mapStore'
import { MunicipalityMapLegend, NationMapLegend } from './MapLegend'
import { MunicipalityBody } from './MunicipalityCard'
import { MunicipalityHeader } from './MunicipalityHeader'
import { MunicipalitySearch } from './MunicipalitySearch'
import { NationCard } from './NationCard'
import { BUS_QUESTION_JA } from './NationFigures'
import { TransitFrame } from './TransitFrame'
import { useBusScreen } from './useBusScreen'
import { useBusUrlState } from './useBusUrlState'
import { useTransitMunicipality, useTransitNation, type Loaded } from './useTransitData'

const NATION_VIEW: MapTransitView = { kind: 'nation' }

/** まちの地図に描くもの（まだ届いていなければ undefined）。同じまちのあいだは同じ物を返す——地図は、替わったときに寄せ直す。 */
function useTownView(municipality: TransitMunicipality | undefined): MapTransitView | undefined {
  return useMemo(() => {
    if (municipality === undefined) return undefined
    const { code, nameJa, cells, bounds, districts } = municipality
    return { kind: 'municipality', code, nameJa, cells, bounds, districts }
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

/**
 * チャットが頼んだ地区へ寄せる。そのまちの値が届いて、地図に描いてからにする（描くと、選んでいた地区は外れるため、`useMapView` のあとに
 * 呼ぶ）。頼みは 1 回で捨てる——開いたままのまちを読み直しても、もう一度寄せない。
 */
function useRequestedFocus(municipality: TransitMunicipality | undefined): void {
  const request = useMapStore((state) => state.transitFocusRequest)
  const requestFocus = useMapStore((state) => state.requestTransitFocus)
  const setFocus = useMapStore((state) => state.setTransitFocus)
  useEffect(() => {
    if (request === null || municipality?.code !== request.code) return
    const found = municipality.districts.find(({ nameJa }) => nameJa === request.districtJa)
    if (found !== undefined) {
      const { nameJa, lon, lat } = found
      setFocus({ nameJa, lon, lat })
    }
    requestFocus(null)
  }, [request, municipality, setFocus, requestFocus])
}

/** 題（ブラウザのタブと履歴）に、選んでいるまちの名前を出す。 */
function useTitle(nameJa: string | null): void {
  useEffect(() => {
    const page = nameJa === null ? BUS_QUESTION_JA.join('') : `${nameJa}：バスが 1 路線だけの場所`
    document.title = `${page} | ${appGuide.appName}`
  }, [nameJa])
}

/**
 * まちを開いた・閉じたら、フォーカスを新しい札へ移す（返り値を札に付ける）。前の札ごと消えると、キーボードで使う人は画面のはじめからに
 * なるため。地図やヘッダの検索欄から開いたときは、そこに残す。
 */
function useCardFocus(code: string | null): RefObject<HTMLElement | null> {
  const card = useRef<HTMLElement>(null)
  const shown = useRef(code)
  useEffect(() => {
    if (shown.current === code) return
    shown.current = code
    if (document.activeElement === document.body) card.current?.focus({ preventScroll: true })
  }, [code])
  return card
}

/** まちの札。 */
function MunicipalityPanel({
  frameRef,
  municipality,
  onOpen,
  onClose,
}: {
  frameRef: RefObject<HTMLElement | null>
  municipality: Loaded<TransitMunicipality>
  onOpen: (code: string) => void
  onClose: () => void
}) {
  const [searching, setSearching] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const { data, error } = municipality
  const failed = data === undefined && error !== undefined
  return (
    <TransitFrame
      labelJa="バスが 1 路線だけの場所（まち）"
      frameRef={frameRef}
      expanded={expanded}
      onExpand={setExpanded}
      header={
        <MunicipalityHeader
          municipality={data}
          failed={failed}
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
        {failed && (
          <p className="rounded-xl bg-red-50 p-3 text-sm text-red-700">
            {messageJaOf(error, 'まちの数を取得できませんでした。')}
          </p>
        )}
        {data === undefined && !failed && (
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
  frameRef,
  nation,
  onOpen,
}: {
  frameRef: RefObject<HTMLElement | null>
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
    <TransitFrame
      labelJa="バスが 1 路線だけの場所（全国）"
      frameRef={frameRef}
      expanded={expanded}
      onExpand={expand}
    >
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
  const { selecting, resting, cardShown } = useBusScreen()
  const nation = useTransitNation(initialNation)
  const municipality = useTransitMunicipality(code)
  const townView = useTownView(municipality.data)
  // 全国の図は、駅か地点を選んでいるあいだは隠して、ふだんの地図にする。まちの色分けは残す。開けなかったまちの代わりは、全国の図。
  const nationView = selecting ? null : NATION_VIEW
  // 前に読めたまちの読み直しだけが失敗したときは、持っている値のまま出す。
  const failed = municipality.error !== undefined && municipality.data === undefined
  const view = code === null || failed ? nationView : townView
  useMapView(resting ? null : view)
  useRequestedFocus(code === null ? undefined : municipality.data)
  useTitle(code === null ? null : (municipality.data?.nameJa ?? null))
  const frameRef = useCardFocus(code)

  if (!cardShown) return null
  if (code === null) {
    return (
      <>
        <NationMapLegend />
        <NationPanel frameRef={frameRef} nation={nation} onOpen={openMunicipality} />
      </>
    )
  }
  return (
    <>
      {failed ? <NationMapLegend /> : <MunicipalityMapLegend />}
      <MunicipalityPanel
        // まちが替わったら、並べ替え・「すべて見る」・送った位置をはじめからにする。
        key={code}
        frameRef={frameRef}
        municipality={municipality}
        onOpen={openMunicipality}
        onClose={openNation}
      />
    </>
  )
}

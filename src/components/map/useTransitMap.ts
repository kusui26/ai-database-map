'use client'

/**
 * バスの地図（`/bus`）を描く（2026-12-31・PR-3）。何を描くかはストアの `transitView`（バスの画面の入れ物が書く）、レイヤの作りは
 * `transitSource.ts`、形は `transitFeatures.ts`。ここは「いつ・どこへ寄せて」だけを持つ。
 *
 * 背景の地図のスタイルが読めたらすぐ描く（駅の一覧〈約 1.3MB〉を待たない＝開いてすぐ全国の図が見える）。駅の印だけ、一覧が届いてから足す。
 */

import { useEffect, useRef, type RefObject } from 'react'
import type maplibregl from 'maplibre-gl'
import { useMapStore, type MapTransitView, type TransitFocus } from '@/stores/mapStore'
import { type TransitBounds } from '@/shared/transit'
import { type TransitPlaces } from '@/shared/transit-map'
import { FIT_DURATION_MS, fitBoundsInView } from './camera'
import { captureInsets, captureMap } from './capture'
import { type StationCoord } from './coloringSource'
import { transitPadding, type FlyPadding, type OpenPanels } from './padding'
import { loadPlaces } from './transitData'
import {
  cellFeatures,
  districtFeatures,
  placeFeatures,
  runningStationFeatures,
} from './transitFeatures'
import { addTransitPointer } from './transitPointer'
import { addTransitLayers, setTransitData, showTransitScope, TRANSIT_SOURCE } from './transitSource'
import { drawSquares } from './transitSquares'

/** 全国の範囲（北海道から沖縄本島まで）。 */
export const NATION_BOUNDS: TransitBounds = [127.4, 26.0, 145.9, 45.6]
/** 地図を作ったときの位置（札の大きさに合わせて置き直すまでの、はじめの一瞬）。 */
export const NATION_CENTER: [number, number] = [137.5, 37.2]
export const NATION_START_ZOOM = 4
/** 小さな画面でも全国が収まるように、バスの画面だけ、ふだんより引けるようにする。 */
export const TRANSIT_MIN_ZOOM = 2
/** 小さなまちでも寄りすぎない（マスのまわりの道路が見える）。 */
const FIT_MAX_ZOOM = 13.5
/** 地区へ寄せるときのズーム。 */
const DISTRICT_ZOOM = 14

type TransitMapParams = {
  readonly mapRef: RefObject<maplibregl.Map | null>
  /** 背景の地図のスタイルが読めた（レイヤを足せる）。 */
  readonly styled: boolean
  /** 駅の一覧が届いた。 */
  readonly ready: boolean
  readonly coordsRef: RefObject<ReadonlyMap<string, StationCoord>>
  /** いま開いているパネル（安定した関数を渡す）。 */
  readonly openPanels: () => OpenPanels
  readonly justPicked: () => boolean
  /** 駅か地点を選んでいるか（そのあいだは、寄せるのをそちらに任せる）。 */
  readonly selecting: () => boolean
  readonly openMunicipality: (code: string) => void
  readonly openStation: (grp: string) => void
}

/** 描いているあいだに使う地図（使えなければ null）。 */
function usableMap({ mapRef, styled }: Pick<TransitMapParams, 'mapRef' | 'styled'>) {
  return styled ? mapRef.current : null
}

function paddingOf(map: maplibregl.Map, openPanels: () => OpenPanels): FlyPadding {
  const { clientWidth, clientHeight } = map.getContainer()
  return transitPadding(openPanels(), clientWidth, clientHeight)
}

/** 全国か、まちの範囲へ寄せる。 */
function fitTo(
  map: maplibregl.Map,
  bounds: TransitBounds,
  padding: FlyPadding,
  durationMs: number,
) {
  const [west, south, east, north] = bounds
  const corners: [[number, number], [number, number]] = [
    [west, south],
    [east, north],
  ]
  fitBoundsInView(map, corners, padding, FIT_MAX_ZOOM, durationMs)
}

/** まちのマスと地区の名前（全国なら空にする）。 */
function drawMunicipality(map: maplibregl.Map, view: MapTransitView): void {
  const town = view.kind === 'municipality' ? view : null
  setTransitData(map, TRANSIT_SOURCE.cells, town === null ? null : cellFeatures(town.cells))
  setTransitData(
    map,
    TRANSIT_SOURCE.districts,
    town === null ? null : districtFeatures(town.districts),
  )
}

/** 出すレイヤ（全国・まち・ふだんの地図）。ふだんの駅の印は一覧が届いてから足されるので、`ready` でもう一度見る。 */
function useScope(params: TransitMapParams, view: MapTransitView | null): void {
  const { mapRef, styled, ready } = params
  const scope = view?.kind ?? null
  useEffect(() => {
    const map = usableMap({ mapRef, styled })
    if (map === null) return
    if (scope !== null) addTransitLayers(map)
    showTransitScope(map, scope)
  }, [mapRef, styled, ready, scope])
}

/** 中身を描いて、そこへ寄せる。開いてはじめの 1 回は、動かさずに置く。駅か地点を選んでいれば、選んだ所へ寄せる動きを上書きしない。 */
function useView(params: TransitMapParams, view: MapTransitView | null): void {
  const { mapRef, styled, openPanels, selecting } = params
  const placedRef = useRef(false)
  useEffect(() => {
    const map = usableMap({ mapRef, styled })
    if (map === null || view === null || view.kind === 'waiting') return
    drawMunicipality(map, view)
    const durationMs = placedRef.current ? FIT_DURATION_MS : 0
    placedRef.current = true
    if (selecting()) return
    const bounds = view.kind === 'municipality' ? view.bounds : NATION_BOUNDS
    fitTo(map, bounds, paddingOf(map, openPanels), durationMs)
  }, [mapRef, styled, openPanels, selecting, view])
}

/** 全国の四角。 */
function useSquares({ mapRef, styled }: TransitMapParams, nation: boolean): void {
  useEffect(() => {
    const map = usableMap({ mapRef, styled })
    if (map === null || !nation) return
    return drawSquares(map)
  }, [mapRef, styled, nation])
}

/** まちの名前（全国の地図）と、いま列車の来る駅（まちの地図）。 */
function useNames(
  { mapRef, styled, ready, coordsRef }: TransitMapParams,
  open: boolean,
  placesRef: RefObject<TransitPlaces | null>,
): void {
  useEffect(() => {
    const map = usableMap({ mapRef, styled })
    if (map === null || !open) return
    let stopped = false
    const draw = (places: TransitPlaces): void => {
      if (stopped) return
      placesRef.current = places
      const closed = new Set(places.closedStations)
      setTransitData(map, TRANSIT_SOURCE.places, placeFeatures(places))
      setTransitData(
        map,
        TRANSIT_SOURCE.stations,
        runningStationFeatures(coordsRef.current, closed),
      )
    }
    loadPlaces()
      .then(draw)
      .catch((error: unknown) => console.error('まちの名前を地図に描けませんでした', error))
    return () => {
      stopped = true
    }
  }, [mapRef, styled, ready, coordsRef, open, placesRef])
}

/** 地区の印（輪）。 */
function drawFocus(map: maplibregl.Map, focus: TransitFocus | null): void {
  const features = focus === null ? [] : districtFeatures([{ ...focus, people: 0 }]).features
  setTransitData(map, TRANSIT_SOURCE.focus, { type: 'FeatureCollection', features })
}

/** 一覧で選んだ地区へ寄せて、印を付ける。 */
function useFocus({ mapRef, styled, openPanels }: TransitMapParams): void {
  const focus = useMapStore((state) => state.transitFocus)
  useEffect(() => {
    const map = usableMap({ mapRef, styled })
    if (map === null) return
    drawFocus(map, focus)
    if (focus === null) return
    map.easeTo({
      center: [focus.lon, focus.lat],
      zoom: Math.max(map.getZoom(), DISTRICT_ZOOM),
      padding: paddingOf(map, openPanels),
      duration: FIT_DURATION_MS,
    })
  }, [mapRef, styled, openPanels, focus])
}

/** 指す・押す。 */
function usePointer(
  params: TransitMapParams,
  open: boolean,
  placesRef: RefObject<TransitPlaces | null>,
): void {
  const { mapRef, styled } = params
  const hover = useMapStore((state) => state.setHovered)
  const latest = useRef(params)
  latest.current = params
  useEffect(() => {
    const map = usableMap({ mapRef, styled })
    if (map === null || !open) return
    const actions = {
      places: () => placesRef.current,
      hover,
      open: (code: string) => latest.current.openMunicipality(code),
      openStation: (grp: string) => latest.current.openStation(grp),
      justPicked: () => latest.current.justPicked(),
    }
    return addTransitPointer(map, actions, window.matchMedia('(hover: hover)').matches)
  }, [mapRef, styled, open, placesRef, hover])
}

/** 印刷に添える絵の写し方を、ストアに置く（札のボタンが呼ぶ）。 */
function useCapture({ mapRef, styled, openPanels }: TransitMapParams, open: boolean): void {
  const setCapture = useMapStore((state) => state.setCaptureTransitMap)
  useEffect(() => {
    const map = usableMap({ mapRef, styled })
    if (map === null || !open) return
    setCapture(() => captureMap(map, captureInsets(paddingOf(map, openPanels))))
    return () => setCapture(null)
  }, [mapRef, styled, open, openPanels, setCapture])
}

export function useTransitMap(params: TransitMapParams): void {
  const view = useMapStore((state) => state.transitView)
  const placesRef = useRef<TransitPlaces | null>(null)
  const open = view !== null
  useScope(params, view)
  useSquares(params, view?.kind === 'nation')
  useView(params, view)
  useNames(params, open, placesRef)
  useFocus(params)
  usePointer(params, open, placesRef)
  useCapture(params, view?.kind === 'municipality')
}

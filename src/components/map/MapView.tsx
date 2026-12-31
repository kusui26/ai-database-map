'use client'

/**
 * 全国 9,273 駅の地図（MapLibre）。
 * ベースは地理院 最適化ベクトルタイル（淡色・出典表示）。全駅 GeoJSON を 1 回取得し、
 * クラスタ（z<10）→ circle（乗降客数の平方根スケール）→ ラベル（z≥12）で描画。
 * クリックで選択（flyTo＋ハイライト＋半径サークル）、状態は URL（?grp&r）に同期。
 * 駅の色分け（`?color&colorIn`・B5c）は凡例の入れ物が引いた結果をストアから受けて描く（`coloringSource.ts`）。
 * 右クリック（PC）・長押し（携帯）で地点を選ぶ（`?pt`・ピン・2026-12・`docs/261128_fix_PLAN_app_description.md` §7.2 ②-2）。
 * バスの画面（`/bus`）では、全国から始めて、バスの地図を重ねる（`useTransitMap.ts`・2026-12-31・PR-3）。
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { FeatureCollection } from 'geojson'
import maplibregl from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import { ACCENT_COLOR } from '@/shared/constants'
import { circlePolygon } from '@/shared/geo'
import { formatMapPoint, roundMapPoint, samePlace, type MapPoint } from '@/shared/map-point'
import { type Viewport } from '@/shared/viewport'
import { type HoverInfo, useMapStore } from '@/stores/mapStore'
import { useChatStore } from '@/stores/chatStore'
import { useGeoStore } from '@/stores/geoStore'
import { useUiStore } from '@/stores/uiStore'
import { useIsDesktop } from '@/hooks/useIsDesktop'
import { addAttributionControl } from './attribution'
import { HoverTooltip } from './HoverTooltip'
import { addCurrentPositionLayers, syncCurrentPosition } from './currentPositionSource'
import { syncHazardLayers } from './hazardSource'
import { addPointMarkerLayers, syncPointMarker } from './pointMarkerSource'
import { addEvacuationPointLayers, syncEvacuationPoints } from './evacuationPointsSource'
import {
  addColoringLayer,
  COLORING_LAYER_ID,
  coloringFeatures,
  syncColoring,
} from './coloringSource'
import {
  addOriginLabelLayer,
  addOriginMarkLayer,
  addRingLabelLayer,
  addRingLineLayer,
  syncRings,
} from './ringsSource'
import { ringsBounds } from '@/domain/style/rings'
import { loadStations } from './stationsSource'
import { useHazardUrlState } from './useHazardUrlState'
import { useHazardTileTimes } from '@/hooks/useHazardTileTimes'
import { boundsOf, mapInsets, type MapInsets, visibleCorners } from './visibleBounds'
import { coloringFitNeeded, fitBoundsInView, type ColoringFit } from './camera'
import { flyPadding, pointInView, type OpenPanels } from './padding'
import { addPointPicking, type PointPicking } from './pointPicking'
import { samePointValue } from './selection'
import { syncSelectedPointMarker } from './selectedPointMarker'
import { useAreaColumn } from '@/components/figure/useAreaColumn'
import { useBusScreen } from '@/components/transit/useBusScreen'
import { useBusUrlState } from '@/components/transit/useBusUrlState'
import { originSheetShown, useOriginCardFit } from '@/components/coloring/originPlacement'
import { originOf } from '@/domain/style/origin'
import { useColoringUrlState } from './useColoringUrlState'
import { useMapUrlState } from './useMapUrlState'
import { NATION_CENTER, NATION_START_ZOOM, TRANSIT_MIN_ZOOM, useTransitMap } from './useTransitMap'

const STYLE_URL = process.env.NEXT_PUBLIC_MAP_STYLE_URL ?? '/map/gsi-pale-style.json'
const TOKYO_STATION: [number, number] = [139.767, 35.681]
const EMPTY_FC: FeatureCollection = { type: 'FeatureCollection', features: [] }
const NONE = '__none__'
/** ハイライトした駅へ寄せるときの最大ズーム。 */
const HIGHLIGHT_FIT_MAX_ZOOM = 12
/** 色分けしたエリアへ寄せるときの最大ズーム（駅が数駅でも寄りすぎない）。 */
const COLORING_FIT_MAX_ZOOM = 13
/**
 * URL から開いた地点（再読み込み・戻る・共有リンク）へ寄せるときの最小ズーム。250m メッシュ 1 枚が画面に収まるくらい
 * （現在地・AI が指した地点と同じ）。地図で選んだときは寄せない（見えていれば動かさない）。
 */
const POINT_FOCUS_ZOOM = 15

/**
 * パネルに隠れていない部分の範囲（2026-10-09 B3）。チャットの「このあたり」が、チャット欄・駅詳細の裏の駅を
 * 含まないように（`visibleBounds.ts`）。
 */
function visibleViewport(map: maplibregl.Map, insets: MapInsets): Viewport {
  const { clientWidth, clientHeight } = map.getContainer()
  const corners = visibleCorners(clientWidth, clientHeight, insets)
  return boundsOf(corners.map(([x, y]) => map.unproject([x, y])))
}

/** 浮遊ヘッダ（`AppHeader`）の下端（px）。携帯のよく行く場所の引き出しのとき、円をこの下へ寄せる。測れなければ undefined。 */
function mapHeaderBottomPx(): number | undefined {
  return document.querySelector('[data-map-header]')?.getBoundingClientRect().bottom
}

/** バスの画面で、地図の上をふさぐものの下端（px）：携帯の凡例の帯（`transit/MapLegend`）か、無ければヘッダ。 */
function transitTopPx(): number | undefined {
  const legend = document.querySelector('[data-transit-strip]')?.getBoundingClientRect()
  return legend === undefined || legend.height === 0 ? mapHeaderBottomPx() : legend.bottom
}

/** いま開いているパネルを避ける余白（地図の幅と高さ・ヘッダの下端は寄せるときに測る・`padding.ts`）。 */
function paddingFor(map: maplibregl.Map, open: OpenPanels): maplibregl.PaddingOptions {
  const { clientWidth, clientHeight } = map.getContainer()
  const headerBottomPx = mapHeaderBottomPx()
  const measured = headerBottomPx === undefined ? open : { ...open, headerBottomPx }
  return flyPadding(measured, clientWidth, clientHeight)
}

/**
 * 地図で選んだ地点を見せる。利用者が選んだ地点（`picked`）なら、見えている限り動かさない（拡大もしない）——カードの裏・
 * 画面の端に入ったときだけ、見える所へ寄せる。URL から開いた地点（再読み込み・戻る・共有リンク）は、その地点へ飛んで寄せる。
 */
function revealPoint(
  map: maplibregl.Map,
  point: MapPoint,
  picked: MapPoint | null,
  open: OpenPanels,
): void {
  const padding = paddingFor(map, open)
  const center: [number, number] = [point.lon, point.lat]
  if (!samePointValue(picked, point)) {
    map.flyTo({ center, zoom: Math.max(map.getZoom(), POINT_FOCUS_ZOOM), padding })
    return
  }
  const { x, y } = map.project(center)
  const { clientWidth, clientHeight } = map.getContainer()
  if (!pointInView(x, y, clientWidth, clientHeight, flyPadding(open, clientWidth, clientHeight))) {
    map.easeTo({ center, padding })
  }
}

type Coord = { readonly lon: number; readonly lat: number; readonly name: string }
type SetGrp = (grp: string | null) => void
type PickPoint = (point: MapPoint) => void

function collectCoords(fc: FeatureCollection, into: Map<string, Coord>): void {
  for (const feature of fc.features) {
    if (feature.geometry.type !== 'Point') continue
    const [lon, lat] = feature.geometry.coordinates
    const grp = feature.properties?.grp
    const name = feature.properties?.name
    if (typeof grp === 'string' && typeof lon === 'number' && typeof lat === 'number') {
      into.set(grp, { lon, lat, name: typeof name === 'string' ? name : grp })
    }
  }
}

function addLayers(map: maplibregl.Map): void {
  // 半径サークル（駅の下）
  map.addLayer({
    id: 'radius-fill',
    type: 'fill',
    source: 'radius',
    paint: { 'fill-color': ACCENT_COLOR, 'fill-opacity': 0.08 },
  })
  map.addLayer({
    id: 'radius-line',
    type: 'line',
    source: 'radius',
    paint: { 'line-color': ACCENT_COLOR, 'line-width': 1.5, 'line-opacity': 0.5 },
  })
  // よく行く場所の同心円（駅の点より下・2026-12-12）。
  addRingLineLayer(map)

  // クラスタ（低ズーム）
  map.addLayer({
    id: 'clusters',
    type: 'circle',
    source: 'stations',
    filter: ['has', 'point_count'],
    paint: {
      'circle-color': '#64748b',
      'circle-opacity': 0.85,
      'circle-radius': ['step', ['get', 'point_count'], 12, 50, 16, 200, 22, 1000, 30],
      'circle-stroke-color': '#ffffff',
      'circle-stroke-width': 1.5,
    },
  })
  map.addLayer({
    id: 'cluster-count',
    type: 'symbol',
    source: 'stations',
    filter: ['has', 'point_count'],
    layout: {
      'text-field': ['get', 'point_count_abbreviated'],
      'text-font': ['NotoSansJP-Regular'],
      'text-size': 11,
    },
    paint: { 'text-color': '#ffffff' },
  })

  // 個別駅（乗降客数の平方根スケール）
  map.addLayer({
    id: 'stations-circle',
    type: 'circle',
    source: 'stations',
    filter: ['!', ['has', 'point_count']],
    paint: {
      'circle-color': '#1e293b',
      'circle-opacity': 0.72,
      'circle-radius': [
        'interpolate',
        ['linear'],
        ['sqrt', ['coalesce', ['get', 'pax'], 1]],
        0,
        2.5,
        200,
        5,
        1700,
        18,
      ],
      'circle-stroke-color': '#ffffff',
      'circle-stroke-width': 1,
    },
  })

  // 色分け（`?color&colorIn`・B5c）。ハイライトと同じく非クラスタ源。ハイライトの枠と選択駅はこの上に重なる。
  addColoringLayer(map)
  // よく行く場所の起点の菱形の枠（色分けの点の上・中は抜く＝起点の駅の色も見える・2026-12-12）。
  addOriginMarkLayer(map)
  // 同心円の言い方（「10km」・色の点の上）。
  addRingLabelLayer(map)

  // ハイライト（チャットのランキング上位など・複数駅を枠で示す）。
  // クラスタ源とは別の**非クラスタ源**から描くので、全国（低ズーム＝駅がクラスタに吸収される）でも枠が消えない。
  map.addLayer({
    id: 'stations-highlight',
    type: 'circle',
    source: 'highlight',
    paint: {
      'circle-color': ACCENT_COLOR,
      'circle-opacity': 0.14,
      'circle-radius': 9,
      'circle-stroke-color': ACCENT_COLOR,
      'circle-stroke-width': 2.5,
      'circle-stroke-opacity': 0.95,
    },
  })

  // 選択駅（アクセント色・フィルタで切替）
  map.addLayer({
    id: 'stations-selected',
    type: 'circle',
    source: 'stations',
    filter: ['==', ['get', 'grp'], NONE],
    paint: {
      'circle-color': ACCENT_COLOR,
      'circle-radius': [
        'interpolate',
        ['linear'],
        ['sqrt', ['coalesce', ['get', 'pax'], 1]],
        0,
        5,
        1700,
        20,
      ],
      'circle-stroke-color': '#ffffff',
      'circle-stroke-width': 2,
    },
  })

  // よく行く場所の起点の駅の名前（選択駅の上＝いつも読める）。
  addOriginLabelLayer(map)

  // ラベル（z≥12）
  map.addLayer({
    id: 'stations-label',
    type: 'symbol',
    source: 'stations',
    filter: ['!', ['has', 'point_count']],
    minzoom: 12,
    layout: {
      'text-field': ['get', 'name'],
      'text-font': ['NotoSansJP-Regular'],
      'text-size': 11,
      'text-offset': [0, 1.1],
      'text-anchor': 'top',
      'text-optional': true,
    },
    paint: { 'text-color': '#334155', 'text-halo-color': '#ffffff', 'text-halo-width': 1.5 },
  })

  // 指し示した地点と現在地はいちばん上（ハザードの塗りにも駅名にも隠されない）。
  addPointMarkerLayers(map)
  // 行き先（避難先）は起点の印より下に置く——起点が隠れると「どこから」が読めない。
  addEvacuationPointLayers(map)
  addCurrentPositionLayers(map)
}

/** 駅を指せる層（重なっているときは、いちばん上の駅を指す）。 */
const POINTER_LAYERS = [
  'stations-circle',
  COLORING_LAYER_ID,
  'stations-highlight',
  'stations-selected',
]

/**
 * ホバーに出す駅：色分けの印があればそれ（値と段を持つ）、無ければいちばん上の駅。
 * 色分けの印の上にはハイライトの枠と選択駅が重なるので、上から順に見るだけでは値が出ない。
 */
function hoveredFeature(
  features: readonly maplibregl.MapGeoJSONFeature[] | undefined,
): maplibregl.MapGeoJSONFeature | undefined {
  return features?.find((feature) => feature.layer.id === COLORING_LAYER_ID) ?? features?.[0]
}

function addHandlers(
  map: maplibregl.Map,
  setGrpRef: { current: SetGrp },
  setHoveredRef: { current: (info: HoverInfo | null) => void },
  pickPointRef: { current: PickPoint },
): PointPicking {
  // 右クリック（PC）・長押し（携帯）で地点を選ぶ（`pointPicking.ts`）。長押しの直後の click では駅を選ばない。
  const picking: PointPicking = addPointPicking(map, (point) => pickPointRef.current(point))
  // 層を 1 つの組として受ける（重なった層ごとに同じ駅を何度も選ばない・層の境目でホバーが消えない）。
  map.on('click', POINTER_LAYERS, (e) => {
    if (picking.justPicked()) return
    const grp = e.features?.[0]?.properties?.grp
    if (typeof grp === 'string') void setGrpRef.current(grp)
  })
  map.on('mousemove', POINTER_LAYERS, (e) => {
    map.getCanvas().style.cursor = 'pointer'
    const properties = hoveredFeature(e.features)?.properties
    const name = properties?.name
    const detailJa = properties?.detailJa
    setHoveredRef.current({
      name: typeof name === 'string' ? name : '',
      detailJa: typeof detailJa === 'string' ? detailJa : null,
      x: e.point.x,
      y: e.point.y,
    })
  })
  map.on('mouseleave', POINTER_LAYERS, () => {
    map.getCanvas().style.cursor = ''
    setHoveredRef.current(null)
  })

  map.on('click', 'clusters', (e) => {
    if (picking.justPicked()) return
    const feature = e.features?.[0]
    const clusterId = feature?.properties?.cluster_id
    const source = map.getSource<maplibregl.GeoJSONSource>('stations')
    if (feature === undefined || source === undefined || typeof clusterId !== 'number') return
    void source.getClusterExpansionZoom(clusterId).then((zoom) => {
      if (feature.geometry.type !== 'Point') return
      const lon = feature.geometry.coordinates[0]
      const lat = feature.geometry.coordinates[1]
      if (typeof lon === 'number' && typeof lat === 'number') {
        map.easeTo({ center: [lon, lat], zoom })
      }
    })
  })
  map.on('mouseenter', 'clusters', () => {
    map.getCanvas().style.cursor = 'pointer'
  })
  map.on('mouseleave', 'clusters', () => {
    map.getCanvas().style.cursor = ''
  })
  return picking
}

/** 地図を作ったときの位置：ふだんは東京、バスの画面は全国（開いてすぐ、日本の全体が見える）。 */
function startView(bus: boolean): Pick<maplibregl.MapOptions, 'center' | 'zoom' | 'minZoom'> {
  return bus
    ? { center: NATION_CENTER, zoom: NATION_START_ZOOM, minZoom: TRANSIT_MIN_ZOOM }
    : { center: TOKYO_STATION, zoom: 9, minZoom: 4 }
}

export function MapView() {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const mapRef = useRef<maplibregl.Map | null>(null)
  const coordsRef = useRef<Map<string, Coord>>(new Map())
  // 背景の地図のスタイルが読めた（駅の一覧を待たずに、バスの地図を足せる）。
  const [styled, setStyled] = useState(false)
  // 「地図が使える」は他（重いチャンクの先読みの開始条件）でも要るのでストアに持つ。ふだんの地図とバスの画面（`/bus`）を行き来すると、
  // 前の地図の「使える」が残ったまま新しい地図ができるので、自分の背景が読めるまでは使わない（読む前に触ると MapLibre が落ちる）。
  const mapReady = useMapStore((state) => state.ready)
  const setReady = useMapStore((state) => state.setReady)
  const ready = mapReady && styled
  const pickingRef = useRef<PointPicking | null>(null)

  const { grp, setGrp, point, setPoint, radiusM } = useMapUrlState()
  const { layerKeys: hazardLayerKeys, opacity: hazardOpacity } = useHazardUrlState()
  // キキクルは 10 分ごとに面が変わる。時刻を差し込んだ URL が来るまでは載せない（§7.4）。
  const { urls: hazardTileUrls } = useHazardTileTimes(hazardLayerKeys)
  const currentPosition = useGeoStore((state) => state.position)
  const markedPoint = useMapStore((state) => state.markedPoint)
  const highlightedPoints = useMapStore((state) => state.highlightedPoints)
  const setHovered = useMapStore((state) => state.setHovered)
  const setCenter = useMapStore((state) => state.setCenter)
  const setViewport = useMapStore((state) => state.setViewport)
  const highlightedGrps = useMapStore((state) => state.highlightedGrps)
  const stationColoring = useMapStore((state) => state.stationColoring)
  // 最後に寄せた色分けのエリアと列（同じエリアで指標だけ替えたときに寄せ直さない・列を開いたら寄せ直す）。
  const fittedRef = useRef<ColoringFit | null>(null)
  const flyToReq = useMapStore((state) => state.flyTo)
  const chatOpen = useChatStore((state) => state.open)
  const isDesktop = useIsDesktop()

  // ハンドラから常に最新のセッターを参照するための ref
  const setGrpRef = useRef(setGrp)
  setGrpRef.current = setGrp
  const setHoveredRef = useRef(setHovered)
  setHoveredRef.current = setHovered
  // 地図で選んだ地点（右クリック・長押し）。選んだ値を覚えておき、カメラは「利用者が選んだ地点」と「URL から開いた地点」で
  // 動かし方を変える（`revealPoint`）。
  const pickedRef = useRef<MapPoint | null>(null)
  const pointRef = useRef<MapPoint | null>(point)
  pointRef.current = point
  const pointKey = point === null ? null : formatMapPoint(point)
  const pickPointRef = useRef<PickPoint>(() => {})
  pickPointRef.current = (picked) => {
    pickedRef.current = roundMapPoint(picked)
    setPoint(picked)
  }
  const pointMarkerRef = useRef<maplibregl.Marker | null>(null)

  // flyTo padding は開いているパネル（チャット/ドロワー/エリアの図の列）に依存するが、
  // その変化だけで再 flyTo はしたくないので ref 経由で参照する（地図の幅は寄せるときに測る）。
  // 地点のカードは、広い画面では駅詳細と同じ右の枠に、携帯では地図の下に出る（チャットを開いている間は隠す）。
  const areaColumn = useAreaColumn()
  const areaColumnOpen = areaColumn.open
  const pointOpen = point !== null
  // バスの画面の札は、駅詳細・地点のカードと同じ右の枠に出る（どちらかを開いているあいだは隠れる）。
  const { active: busOpen, openMunicipality } = useBusUrlState()
  const { cardShown: busCardShown } = useBusScreen()
  const busOpenRef = useRef(busOpen)
  const drawerOpen = grp !== null || pointOpen || busCardShown
  // よく行く場所の札：携帯は下の引き出し、広い画面は右下の札（2026-12-12・札と同じ判定・`coloring/originPlacement.ts`）。
  const { coloring } = useColoringUrlState()
  const hasOrigin = originOf(coloring) !== null
  const originSheet = originSheetShown({ isDesktop, origin: hasOrigin, chatOpen, pointOpen })
  const originCardFit = useOriginCardFit(chatOpen, drawerOpen)
  const originPanel = isDesktop && hasOrigin && originCardFit === 'full'
  const openPanels: OpenPanels = {
    isDesktop,
    chatOpen,
    drawerOpen,
    areaColumnOpen,
    bottomSheetOpen: pointOpen && !chatOpen,
    ...(originSheet
      ? { origin: 'sheet' as const }
      : originPanel
        ? { origin: 'panel' as const }
        : {}),
  }
  const openPanelsRef = useRef<OpenPanels>(openPanels)
  openPanelsRef.current = openPanels
  // 表示範囲の報告（moveend）も、開いているパネルを ref で読む（パネルの開閉だけで地図を作り直さない）。
  const insetsRef = useRef<MapInsets>(mapInsets(isDesktop, chatOpen, drawerOpen))
  insetsRef.current = mapInsets(isDesktop, chatOpen, drawerOpen)
  // ハイライト効果内で「選択駅の有無」を参照するための ref（grp 変化で効果を再走させない）。
  const grpRef = useRef(grp)
  grpRef.current = grp

  useEffect(() => {
    const container = containerRef.current
    if (container === null) return

    // 駅データの取得を**地図の生成より先に**始める。以前は load の中で fetch していたため、
    // スタイルとタイルが揃うまで取りに行きもしなかった（260803・§4-②）。
    const stations = loadStations()

    const map = new maplibregl.Map({
      container,
      style: STYLE_URL,
      ...startView(busOpenRef.current),
      maxZoom: 18,
      // 出典は既定のコントロールを使わず、スタイルが読めてから自前で足す（`attribution.ts`・
      // `load` の中）。常時展開（既定はドラッグで畳まれる）・並び順・ⓘ をそこで決める。
      // デスクトップは浮遊 UI が bottom-9 より上に退くので、下端の帯で必ず読める
      // （`MAP_ATTRIBUTION_STRIP_PX`）。モバイルは FAB より上に置く（`globals.css`）。
      attributionControl: false,
    })
    mapRef.current = map
    // 左下の器は**あとから足したものが上に積まれる**（MapLibre は bottom-* の器で先頭に挿す）。
    // スケールを先に足して帯の底に置き、拡大縮小をその上に積む（デスクトップの帯の構成は
    // 「左にスケール・右に出典」・モバイルはスケールを CSS で消す）。
    map.addControl(new maplibregl.ScaleControl({ maxWidth: 120, unit: 'metric' }), 'bottom-left')
    // 拡大縮小は左下（ロゴと重ならない・デスクトップは FAB の上／CSS で余白）
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-left')

    // 待っている間にアンマウントされたら、消えた地図に触らない。
    let disposed = false

    // いま見ている場所（警戒バナーが「この地域に何が出ているか」を引く・§7.4）。
    // **止まってから**報告する——ドラッグ中に流すと、動かすたびに問い合わせが走る。
    // 表示範囲も同じときに報告する（チャットが同じ名前の路線を決める・2026-10-08 L3、「このあたり」・B3）。
    // 範囲はパネルに隠れていない部分だけ（チャット欄・駅詳細の裏の駅を「このあたり」に入れない）。
    const reportCenter = (): void => {
      const center = map.getCenter()
      setCenter({ lon: center.lng, lat: center.lat })
      setViewport(visibleViewport(map, insetsRef.current))
    }
    map.on('moveend', reportCenter)

    map.on('style.load', () => setStyled(true))
    map.on('load', () => {
      // 出典（ベース地図の出典をスタイルから読むので、スタイルが揃ってから）。
      // 駅データの取得を待たない——出典は地図が見えた瞬間から出ているべきもの。
      addAttributionControl(map, () => useUiStore.getState().openAbout())
      void (async () => {
        try {
          const featureCollection: FeatureCollection = await stations
          if (disposed) return
          collectCoords(featureCollection, coordsRef.current)
          map.addSource('stations', {
            type: 'geojson',
            data: featureCollection,
            cluster: true,
            clusterMaxZoom: 9,
            clusterRadius: 48,
          })
          map.addSource('radius', { type: 'geojson', data: EMPTY_FC })
          map.addSource('highlight', { type: 'geojson', data: EMPTY_FC }) // 非クラスタ（ハイライト専用）
          addLayers(map)
          pickingRef.current = addHandlers(map, setGrpRef, setHoveredRef, pickPointRef)
          setReady(true)
          // 初期位置は動かないので `moveend` が来ない。1 回だけ自分で報告する。
          reportCenter()
        } catch (error) {
          // 駅が出ないだけで地図は使える。原因を残して静かに諦める。
          console.error('駅データを地図に追加できませんでした', error)
        }
      })()
    })

    return () => {
      disposed = true
      map.remove()
      mapRef.current = null
      pointMarkerRef.current = null
      pickingRef.current = null
      setStyled(false)
      setReady(false)
    }
  }, [])

  // バスの画面（`/bus`）の地図。
  const openPanelsNow = useCallback((): OpenPanels => {
    const headerBottomPx = transitTopPx()
    const open = openPanelsRef.current
    return headerBottomPx === undefined ? open : { ...open, headerBottomPx }
  }, [])
  const justPicked = useCallback(() => pickingRef.current?.justPicked() ?? false, [])
  const selecting = useCallback(() => grpRef.current !== null || pointRef.current !== null, [])
  useTransitMap({
    mapRef,
    styled,
    ready,
    coordsRef,
    openPanels: openPanelsNow,
    justPicked,
    selecting,
    openMunicipality,
    openStation: setGrp,
  })

  // パネルを開閉したら、地図が動かなくても見えている範囲が変わる（チャットを閉じれば左が見える）。
  useEffect(() => {
    const map = mapRef.current
    if (!ready || map === null) return
    setViewport(visibleViewport(map, mapInsets(isDesktop, chatOpen, drawerOpen)))
  }, [ready, isDesktop, chatOpen, drawerOpen, setViewport])

  // 選択：ハイライト更新＋flyTo
  useEffect(() => {
    const map = mapRef.current
    if (!ready || map === null) return
    map.setFilter('stations-selected', ['==', ['get', 'grp'], grp ?? NONE])
    if (grp !== null) {
      const coord = coordsRef.current.get(grp)
      if (coord !== undefined) {
        map.flyTo({
          center: [coord.lon, coord.lat],
          zoom: Math.max(map.getZoom(), 12),
          padding: paddingFor(map, openPanelsRef.current),
        })
      }
    }
  }, [ready, grp])

  // ハイライト：非クラスタ源に点を流し込み（全国でも枠が見える）＋その範囲へフィット
  useEffect(() => {
    const map = mapRef.current
    if (!ready || map === null) return
    const source = map.getSource<maplibregl.GeoJSONSource>('highlight')
    if (source === undefined) return
    const bounds = new maplibregl.LngLatBounds()
    const features: FeatureCollection['features'] = []
    for (const grp of highlightedGrps) {
      const coord = coordsRef.current.get(grp)
      if (coord === undefined) continue
      features.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [coord.lon, coord.lat] },
        properties: { grp, name: coord.name },
      })
      bounds.extend([coord.lon, coord.lat])
    }
    source.setData({ type: 'FeatureCollection', features })
    // 選択駅がある場合はその flyTo にカメラを任せる（二重のカメラ操作を避ける）。
    if (features.length > 0 && grpRef.current === null) {
      fitBoundsInView(map, bounds, paddingFor(map, openPanelsRef.current), HIGHLIGHT_FIT_MAX_ZOOM)
    }
  }, [ready, highlightedGrps])

  // 色分け：非クラスタ源に色の付いた駅を流し込み（ほかの駅は薄く）、**エリアが替わったときだけ**その範囲へ寄せる。
  // 同じエリアで指標だけ替えたとき（取り直しの間は駅が空になる）は寄せ直さない。消したら（null）次は寄せる。
  // エリアの図の列を開いたときも寄せ直す（⤢ で開くとエリアは同じまま、列が駅を覆う・`coloringFitNeeded`）。
  useEffect(() => {
    const map = mapRef.current
    if (!ready || map === null) return
    if (stationColoring === null) fittedRef.current = null
    const { collection, bounds: stationBounds } = coloringFeatures(
      stationColoring?.stations ?? [],
      coordsRef.current,
    )
    syncColoring(map, collection)
    const rings = stationColoring?.rings ?? []
    syncRings(map, rings)
    // 同心円があれば、いちばん外の円ごと見せる（海の上まで含めて「30km」の円を描き切る）。
    const bounds = ringsBounds(rings) ?? stationBounds
    if (stationColoring === null || bounds === null) return
    // 列の図がこの色分けのエリアを出しているときだけ、列を数える（違えば図が新しい色分けを書いて、そこで寄せる）。
    const columnShowsIt = areaColumn.areasKey === stationColoring.areasKey
    const fit: ColoringFit = { areasKey: stationColoring.areasKey, withColumn: columnShowsIt }
    const needed = coloringFitNeeded(fittedRef.current, fit.areasKey, columnShowsIt)
    fittedRef.current = fit
    if (!needed) return
    // 選択駅がある場合はその flyTo にカメラを任せる（ハイライトと同じ）。
    if (grpRef.current !== null) return
    fitBoundsInView(
      map,
      [
        [bounds[0], bounds[1]],
        [bounds[2], bounds[3]],
      ],
      paddingFor(map, openPanelsRef.current),
      COLORING_FIT_MAX_ZOOM,
    )
  }, [ready, stationColoring, areaColumn.areasKey])

  // 任意 flyTo：チャットの flyTo（駅選択を伴わない移動・seq で再実行）
  useEffect(() => {
    const map = mapRef.current
    if (!ready || map === null || flyToReq === null) return
    map.flyTo({
      center: [flyToReq.lon, flyToReq.lat],
      zoom: flyToReq.zoom ?? Math.max(map.getZoom(), 12),
      padding: paddingFor(map, openPanelsRef.current),
    })
  }, [ready, flyToReq])

  // ハザードレイヤ：?hz / ?hzop に追随してラスタを差し替える。
  // 出典は source の attribution に載せてあるので、MapLibre の出典表示が自動で追随する。
  useEffect(() => {
    const map = mapRef.current
    if (!ready || map === null) return
    syncHazardLayers(map, hazardLayerKeys, hazardOpacity, hazardTileUrls)
  }, [ready, hazardLayerKeys, hazardOpacity, hazardTileUrls])

  // 地図で選んだ地点（`?pt`）：ピンを置き、見える所に出す。地点の値（URL の形）が替わったときだけ——ほかの URL の値
  // （半径など）が替わっただけで、URL から開いた地点へ飛び直さない。
  useEffect(() => {
    const map = mapRef.current
    if (!ready || map === null) return
    const current = pointRef.current
    pointMarkerRef.current = syncSelectedPointMarker(map, pointMarkerRef.current, current)
    if (current !== null) revealPoint(map, current, pickedRef.current, openPanelsRef.current)
  }, [ready, pointKey])

  // チャットが指した地点（showPoint）。駅の選択とは別の操作系（§7.1）。
  // 地図で選んだ地点と同じ場所なら描かない——ピンがもう指している（印を 2 つ重ねない）。
  useEffect(() => {
    const map = mapRef.current
    if (!ready || map === null) return
    syncPointMarker(map, samePlace(markedPoint, pointRef.current) ? null : markedPoint)
  }, [ready, markedPoint, pointKey])

  // 避難先：行き先の印（番号つき）。起点の印とは別レイヤ（§8.5）。
  useEffect(() => {
    const map = mapRef.current
    if (!ready || map === null) return
    syncEvacuationPoints(map, highlightedPoints)
  }, [ready, highlightedPoints])

  // 現在地：ピンと精度円。**精度円を必ず出す**（点だけだと「ここにいる」と誤解させる・§7.6）。
  useEffect(() => {
    const map = mapRef.current
    if (!ready || map === null) return
    syncCurrentPosition(map, currentPosition)
  }, [ready, currentPosition])

  // 半径サークル：選択駅か、地図で選んだ地点（駅と地点は同時に選ばない）＋半径で再描画。地点の円は、地点のカードの
  // 「このまわり」と同じ円（2026-12-09・`docs/261208_PLAN_point_area.md` §6.3）。
  useEffect(() => {
    const map = mapRef.current
    if (!ready || map === null) return
    const source = map.getSource<maplibregl.GeoJSONSource>('radius')
    if (source === undefined) return
    const center = grp === null ? pointRef.current : (coordsRef.current.get(grp) ?? null)
    if (center === null) {
      source.setData(EMPTY_FC)
      return
    }
    source.setData({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: circlePolygon(center.lon, center.lat, radiusM),
          properties: {},
        },
      ],
    })
  }, [ready, grp, pointKey, radiusM])

  // 携帯のバスの画面の札は、下の引き出し。出ているあいだは、地図の出典をその上に置く（`globals.css`）。
  const transitSheet = busCardShown && !isDesktop
  return (
    <div className="absolute inset-0" data-map-sheet={transitSheet ? 'transit' : undefined}>
      {/* 長押しで地点を選ぶので、iOS の長押しのメニュー（呼び出し）を出さない。 */}
      <div
        ref={containerRef}
        className="size-full select-none [-webkit-touch-callout:none]"
        role="application"
        aria-label={`${busOpen ? 'バスの地図' : '駅データの地図'}（ドラッグで移動・ホイールで拡大縮小・右クリックか長押しで地点を選ぶ）`}
      />
      <HoverTooltip />
    </div>
  )
}

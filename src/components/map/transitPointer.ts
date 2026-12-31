'use client'

/**
 * バスの地図を指す・押す（2026-12-31・PR-3）。全国の四角とまちの名前は、指すとまちの名前が出て、押すとそのまちを開く。まちの地図では、
 * マスを指すと分け方の名前、駅を指すと駅の名前が出て、駅を押すと（ふだんの地図と同じく）駅詳細を開く。
 *
 * 指で触る画面では指せない（名前が出ない）うえ、引いた地図では 1 つの四角が指より小さい。押した所へ先に寄り、寄ってから開く。寄るときは、
 * 押した所を指の下から動かさない（真ん中へ運ぶと、札の裏に入ることも、同じ所をもう一度押して別のまちが開くこともある）。
 */

import type maplibregl from 'maplibre-gl'
import { type HoverInfo } from '@/stores/mapStore'
import { TRANSIT_CLASSES } from '@/shared/transit'
import { type TransitPlaces } from '@/shared/transit-map'
import { FIT_DURATION_MS } from './camera'
import { CELL_LAYER_ID, PLACE_LAYER_ID, SQUARE_LAYER_IDS, STATION_LAYER_ID } from './transitSource'

/** 指で触る画面で、まちを開き始めるズームと、それより引いていたときに寄る先のズーム。 */
export const TOUCH_OPEN_ZOOM = 6.5
export const TOUCH_ZOOM_IN = 7.6
/** 押せることの言い方。 */
export const OPEN_HINT_JA = '押すと、まちの地図を開きます'

type Properties = Readonly<Record<string, unknown>>
type HoverText = Pick<HoverInfo, 'name' | 'detailJa'>

/** 四角の割合の書き方（0 でないのに「0%」と書かない・`docs/transit_data.md` §10.2）。 */
function squareShareJa(percent: number): string {
  return percent > 0 && percent < 1 ? '1% 未満' : `${percent}% `
}

/** 指したものの言い方（まちの名前がまだ届いていなければ null）。 */
export function hoverTextOf(
  properties: Properties,
  places: TransitPlaces | null,
): HoverText | null {
  const { code, percent, kind, labelJa } = properties
  if (typeof labelJa === 'string') return { name: labelJa, detailJa: null }
  if (typeof code !== 'string') {
    const found = TRANSIT_CLASSES.find((each) => each.id === kind)
    return found === undefined ? null : { name: found.labelJa, detailJa: null }
  }
  const place = places?.municipalities[code]
  if (place === undefined) return null
  const shareJa =
    typeof percent === 'number'
      ? [`この四角に住む人の ${squareShareJa(percent)}が、1 路線だけの場所`]
      : []
  return { name: `${place[0]}${place[1]}`, detailJa: [...shareJa, OPEN_HINT_JA].join('\n') }
}

/** 押したときにすること：まちを開く。指で触る画面で引いているときは、先に寄る。 */
export function pressActionOf(canHover: boolean, zoom: number): 'open' | 'zoomIn' {
  return canHover || zoom >= TOUCH_OPEN_ZOOM ? 'open' : 'zoomIn'
}

export type PointerActions = {
  readonly places: () => TransitPlaces | null
  readonly hover: (info: HoverInfo | null) => void
  readonly open: (code: string) => void
  readonly openStation: (grp: string) => void
  /** 長押しで地点を選んだ直後か（その指を離した click では、まちを開かない）。 */
  readonly justPicked: () => boolean
}

/** 指す・押すを付ける。返り値を呼ぶと外す。`canHover` は、マウスのように指せる画面か。 */
export function addTransitPointer(
  map: maplibregl.Map,
  actions: PointerActions,
  canHover: boolean,
): () => void {
  const pressable = [...SQUARE_LAYER_IDS, PLACE_LAYER_ID, STATION_LAYER_ID]
  // 駅はマスの上に描くので、重なっている所では駅が先に当たる。
  const all = [...pressable, CELL_LAYER_ID]
  const leave = (): void => {
    map.getCanvas().style.cursor = ''
    actions.hover(null)
  }
  const move = ({ features, point }: maplibregl.MapLayerMouseEvent): void => {
    const properties = features?.[0]?.properties
    if (properties === undefined || !canHover) return
    const text = hoverTextOf(properties, actions.places())
    map.getCanvas().style.cursor = 'code' in properties || 'grp' in properties ? 'pointer' : ''
    actions.hover(text === null ? null : { ...text, x: point.x, y: point.y })
  }
  const press = ({ features, lngLat }: maplibregl.MapLayerMouseEvent): void => {
    if (actions.justPicked()) return
    const properties: Properties = features?.[0]?.properties ?? {}
    const { code, grp } = properties
    leave()
    if (typeof grp === 'string') actions.openStation(grp)
    else if (typeof code !== 'string') return
    else if (pressActionOf(canHover, map.getZoom()) === 'open') actions.open(code)
    else map.easeTo({ zoom: TOUCH_ZOOM_IN, around: lngLat, duration: FIT_DURATION_MS })
  }
  map.on('mousemove', all, move)
  map.on('mouseleave', all, leave)
  map.on('click', pressable, press)
  return () => {
    map.off('mousemove', all, move)
    map.off('mouseleave', all, leave)
    map.off('click', pressable, press)
    leave()
  }
}

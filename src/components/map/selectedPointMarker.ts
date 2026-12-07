'use client'

/**
 * 地図で選んだ地点の印（ピン・2026-12・`docs/261128_fix_PLAN_app_description.md` §7.2 ②-2）。
 *
 * 地図の「落としたピン」の見慣れた形（MapLibre の既定の印・アクセント色）にする。ほかの印とは見た目を分ける——
 * 現在地（青の点と精度の円・測った位置）、AI が指した地点（`pointMarkerSource.ts`・円と名前）、避難先（番号つき）。
 * ピンは**押せない**（`pointer-events: none`）：ピンの上から地図を動かす・駅を押す・もう一度右クリックするのを妨げない。
 */

import maplibregl from 'maplibre-gl'
import { ACCENT_COLOR } from '@/shared/constants'
import { MAP_POINT_LABEL_JA, type MapPoint } from '@/shared/map-point'

/** 印の要素に付ける名前（画面の確かめ・スタイルから引く）。 */
export const SELECTED_POINT_MARKER_CLASS = 'selected-point-marker'

function createMarker(): maplibregl.Marker {
  const marker = new maplibregl.Marker({ color: ACCENT_COLOR, anchor: 'bottom' })
  const element = marker.getElement()
  element.classList.add(SELECTED_POINT_MARKER_CLASS)
  element.style.pointerEvents = 'none'
  element.setAttribute('aria-label', MAP_POINT_LABEL_JA)
  return marker
}

/**
 * 印を地点に合わせる（null＝外す）。返した印を次の呼び出しに渡す（地点が動くたびに作り直さない）。
 */
export function syncSelectedPointMarker(
  map: maplibregl.Map,
  current: maplibregl.Marker | null,
  point: MapPoint | null,
): maplibregl.Marker | null {
  if (point === null) {
    current?.remove()
    return null
  }
  const lngLat: [number, number] = [point.lon, point.lat]
  // 位置を先に持たせてから地図に足す（位置の無い印は、足した時点で描けない）。
  return current === null ? createMarker().setLngLat(lngLat).addTo(map) : current.setLngLat(lngLat)
}

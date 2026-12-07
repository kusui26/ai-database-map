'use client'

/**
 * 地図で地点を選ぶ操作（2026-12・`docs/261128_fix_PLAN_app_description.md` §7.2 ②-2）。
 *
 * - **PC は右クリック**。MapLibre の `contextmenu` は、右ドラッグ（地図を回す）のときは出ず、ボタンを離したときに出る
 *   （Mac・Linux はボタンを押した瞬間にブラウザが出すのを、MapLibre が離すまで待つ・`MapEventHandler`）。
 *   地図が `contextmenu` を聞いていれば、ブラウザの右クリックのメニューも MapLibre が止める
 * - **携帯は長押し**（`longPress.ts`）。携帯のブラウザは長押しでも `contextmenu` を出すことがある（Android の Chrome）ので、
 *   指で触った直後の `contextmenu` は数えない——同じ長押しで 2 回選ぶと、履歴を 2 つ積む
 * - 長押しで選んだ直後の `click`（指を離したときにブラウザが出すことがある）では、駅を選ばない（`justPicked`）——
 *   駅の上を長押ししたら、駅ではなく地点を選んだことになる
 */

import type maplibregl from 'maplibre-gl'
import { type MapPoint } from '@/shared/map-point'
import { LONG_PRESS_MS, pressMove, pressStart, type Press } from './longPress'

/** 指で触ってから、この間に来た `contextmenu` は長押しが出したもの（数えない）。 */
const TOUCH_CONTEXTMENU_WINDOW_MS = 1000
/** 長押しで選んだあと、駅のクリックを無視する間（指を離してからブラウザが click を出すまでより長く）。 */
const CLICK_SUPPRESS_MS = 600

export type PointPicking = {
  /** 長押しで地点を選んだ直後か（その間の click で駅を選ばない）。 */
  readonly justPicked: () => boolean
}

/** 地図の事象の位置 → 地点（世界を何周もした経度は -180〜180 に戻す）。 */
function pointOf(event: { readonly lngLat: maplibregl.LngLat }): MapPoint {
  const { lng, lat } = event.lngLat.wrap()
  return { lon: lng, lat }
}

/** 右クリックと長押しで `onPick` を呼ぶようにする。地図を作ったあとに 1 回だけ呼ぶ。 */
export function addPointPicking(
  map: maplibregl.Map,
  onPick: (point: MapPoint) => void,
): PointPicking {
  let press: Press | null = null
  let pressPoint: MapPoint | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let lastTouchAt = Number.NEGATIVE_INFINITY
  let pickedAt = Number.NEGATIVE_INFINITY

  const cancel = (): void => {
    press = null
    clearTimeout(timer)
  }
  const pickPressed = (): void => {
    if (press === null || pressPoint === null) return
    press = null
    pickedAt = Date.now()
    onPick(pressPoint)
  }

  map.on('contextmenu', (event) => {
    if (Date.now() - lastTouchAt < TOUCH_CONTEXTMENU_WINDOW_MS) return
    onPick(pointOf(event))
  })
  map.on('touchstart', (event) => {
    lastTouchAt = Date.now()
    cancel()
    press = pressStart(event.originalEvent.touches.length, event.point.x, event.point.y)
    if (press === null) return
    pressPoint = pointOf(event)
    timer = setTimeout(pickPressed, LONG_PRESS_MS)
  })
  map.on('touchmove', (event) => {
    press = pressMove(press, event.originalEvent.touches.length, event.point.x, event.point.y)
    if (press === null) clearTimeout(timer)
  })
  map.on('touchend', cancel)
  map.on('touchcancel', cancel)
  // 地図を外したら、待っている長押しも捨てる（外れた画面の状態を書かない）。
  map.on('remove', cancel)

  return { justPicked: () => Date.now() - pickedAt < CLICK_SUPPRESS_MS }
}

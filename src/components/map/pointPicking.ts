'use client'

/**
 * 地図で地点を選ぶ操作（2026-12・`docs/261128_fix_PLAN_app_description.md` §7.2 ②-2）。
 *
 * - **PC は右クリック**。MapLibre の `contextmenu` は、右ドラッグ（地図を回す）のときは出ず、ボタンを離したときに出る
 *   （Mac・Linux はボタンを押した瞬間にブラウザが出すのを、MapLibre が離すまで待つ・`MapEventHandler`）。
 *   地図が `contextmenu` を聞いていれば、ブラウザの右クリックのメニューも MapLibre が止める
 * - **携帯は長押し**（`longPress.ts`）。携帯のブラウザは長押しでも `contextmenu` を出すことがある（Android の Chrome）ので、
 *   指が触れている間と、離してすぐの `contextmenu` は数えない——同じ長押しで 2 回選ぶと、履歴を 2 つ積む。MapLibre 5.24 も、
 *   指で触れたあとは右ボタンの押し下げが来るまで `contextmenu` を地図の事象にしないが、それに頼らない（二重の守り）
 * - 長押しで地点を選んだ指を**離したあと**にブラウザが出す `click` では、駅を選ばない（`justPicked`）——駅の上を長押ししたら、
 *   駅ではなく地点を選んだことになる。以前は「地点を選んでから 600ms」の間の click を捨てていたが、click は指を離したときに
 *   来るので、長く押すほど窓を過ぎた（1.2 秒押すと地点を選んでから約 700ms）。選んだ直後は画面が忙しく（カードの読み込みと
 *   描画）、処理が遅れても過ぎた。離した時刻から数える
 */

import type maplibregl from 'maplibre-gl'
import { type MapPoint } from '@/shared/map-point'
import { LONG_PRESS_MS, pressMove, pressStart, type Press } from './longPress'

/** 指を離してから、この間に来た `contextmenu` は長押しが出したもの（数えない）。触れている間は、いつも数えない。 */
const CONTEXTMENU_AFTER_TOUCH_MS = 1000
/** 長押しで選んだ指を離してから、この間の click は、その長押しが出したもの（駅を選ばない）。 */
const CLICK_AFTER_RELEASE_MS = 800

export type PointPicking = {
  /** 長押しで地点を選んだ指を離した直後か（その間の click で駅を選ばない）。 */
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
  let touching = false
  let releasedAt = Number.NEGATIVE_INFINITY
  let pickedByPress = false
  let pickReleasedAt = Number.NEGATIVE_INFINITY

  const cancel = (): void => {
    press = null
    clearTimeout(timer)
  }
  const pickPressed = (): void => {
    if (press === null || pressPoint === null) return
    press = null
    pickedByPress = true
    onPick(pressPoint)
  }
  const release = (event: maplibregl.MapTouchEvent): void => {
    cancel()
    touching = event.originalEvent.touches.length > 0
    releasedAt = Date.now()
    if (pickedByPress) pickReleasedAt = releasedAt
  }

  map.on('contextmenu', (event) => {
    if (touching || Date.now() - releasedAt < CONTEXTMENU_AFTER_TOUCH_MS) return
    onPick(pointOf(event))
  })
  map.on('touchstart', (event) => {
    cancel()
    touching = true
    pickedByPress = false
    press = pressStart(event.originalEvent.touches.length, event.point.x, event.point.y)
    if (press === null) return
    pressPoint = pointOf(event)
    timer = setTimeout(pickPressed, LONG_PRESS_MS)
  })
  map.on('touchmove', (event) => {
    press = pressMove(press, event.originalEvent.touches.length, event.point.x, event.point.y)
    if (press === null) clearTimeout(timer)
  })
  map.on('touchend', release)
  map.on('touchcancel', release)
  // 地図を外したら、待っている長押しも捨てる（外れた画面の状態を書かない）。
  map.on('remove', cancel)

  return { justPicked: () => Date.now() - pickReleasedAt < CLICK_AFTER_RELEASE_MS }
}

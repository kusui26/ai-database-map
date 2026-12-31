/**
 * いま見えている地図を 1 枚の絵にする（まちの一覧の印刷に添える・2026-12-31・PR-3）。
 *
 * WebGL の絵は、描いたあとブラウザに渡した時点で読めなくなる（`preserveDrawingBuffer` を付けると、ふだんの描画が遅くなる）。
 * そこで、描き直した**同じ処理の中で**写す。パネルの裏は切り落とす。
 */

import type maplibregl from 'maplibre-gl'
import { type MapImage } from '@/stores/mapStore'

/** 切り落とす幅（px・画面の上下左右）。 */
export type CaptureInsets = {
  readonly top: number
  readonly right: number
  readonly bottom: number
  readonly left: number
}

/** 寄せるときの余白より、これだけ外側まで写す（端のマスが紙の縁で切れない・px）。 */
const MARGIN_PX = 24

/** 寄せるときの余白 → 切り落とす幅。 */
export function captureInsets(padding: CaptureInsets): CaptureInsets {
  const inside = (value: number): number => Math.max(0, value - MARGIN_PX)
  return {
    top: inside(padding.top),
    right: inside(padding.right),
    bottom: inside(padding.bottom),
    left: inside(padding.left),
  }
}

/** いま見えている地図の絵。写せなければ null。 */
export function captureMap(map: maplibregl.Map, insets: CaptureInsets): MapImage | null {
  const { clientWidth, clientHeight } = map.getContainer()
  const width = clientWidth - insets.left - insets.right
  const height = clientHeight - insets.top - insets.bottom
  const paper = document.createElement('canvas')
  const context = paper.getContext('2d')
  if (width <= 0 || height <= 0 || context === null) return null
  map.redraw()
  const source = map.getCanvas()
  // 高精細の画面では、地図の絵は画面の px の何倍かで描かれている。
  const ratio = source.width / clientWidth
  paper.width = Math.round(width * ratio)
  paper.height = Math.round(height * ratio)
  context.drawImage(source, -Math.round(insets.left * ratio), -Math.round(insets.top * ratio))
  return { url: paper.toDataURL('image/png'), width, height }
}

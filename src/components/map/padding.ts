/**
 * 寄せるときの余白（純関数・plan_fable §2.4 ルール④ → 2026-10-15 B5e で `MapView.tsx` から切り出し、エリアの図の列を足した）。
 *
 * 開いているパネル（左のチャット・右の駅詳細）の裏に駅を置かないように、その幅を余白にする。広い画面でエリアの図を開いていれば、
 * チャットの右に並ぶ列（`AREA_COLUMN_WIDTH_PX`）も避ける——色分けしたエリアの駅が列の裏に入らない。
 * 列も避けると見える幅が残らないとき（駅詳細も開いた 1128〜1400px）は列を避けない。MapLibre は余白の和が地図より広いと
 * 寄せない（"Map cannot fit within canvas"）ので、寄せられないより列の裏に寄せる方がよい。
 *
 * ランキング・散布のキャンバスは数えない（地図の大半を覆う。閉じると地図が見える・`visibleBounds.ts` と同じ考え）。
 */

import { PANEL_GAP_PX, PANEL_WIDTH_PX } from '@/shared/constants'
import { AREA_COLUMN_WIDTH_PX } from '@/hooks/useIsWide'
import { MIN_VISIBLE_WIDTH_PX } from './visibleBounds'

/** パネルの縁から離す余白（px）。 */
export const BASE_PAD_PX = 64

/**
 * 携帯の地点のカード（地図の下に重ねる・`components/point/PointCard.tsx`）の高さの上限（地図の高さに対する割合）。
 * カードの高さは中身で変わるので、寄せるときは上限ぶんを避ける（ピンがカードの裏に入らない）。
 */
export const POINT_SHEET_HEIGHT_RATIO = 0.45

/** 開いているパネル。 */
export type OpenPanels = {
  readonly isDesktop: boolean
  readonly chatOpen: boolean
  /** 広い画面の右の枠（駅詳細、または地図で選んだ地点のカード）を開いている。 */
  readonly drawerOpen: boolean
  /** 広い画面でエリアの図の列を開いている。 */
  readonly areaColumnOpen: boolean
  /** 携帯で、地図の下に地点のカードを重ねている（2026-12・②-2）。 */
  readonly bottomSheetOpen?: boolean
}

/** 寄せる余白（px・MapLibre の `PaddingOptions` にそのまま渡せる形）。 */
export type FlyPadding = {
  readonly top: number
  readonly bottom: number
  readonly left: number
  readonly right: number
}

/** 開いているパネル幅を避けて、見えている部分の真ん中へ寄せる余白。携帯の地点のカードは、地図の高さから下を避ける。 */
export function flyPadding(open: OpenPanels, mapWidthPx: number, mapHeightPx = 0): FlyPadding {
  const left = BASE_PAD_PX + (open.isDesktop && open.chatOpen ? PANEL_WIDTH_PX : 0)
  const right = BASE_PAD_PX + (open.isDesktop && open.drawerOpen ? PANEL_WIDTH_PX : 0)
  const column = open.areaColumnOpen ? PANEL_GAP_PX + AREA_COLUMN_WIDTH_PX : 0
  const roomy = mapWidthPx - left - column - right >= MIN_VISIBLE_WIDTH_PX
  const sheet =
    !open.isDesktop && open.bottomSheetOpen === true
      ? Math.round(mapHeightPx * POINT_SHEET_HEIGHT_RATIO)
      : 0
  return {
    top: BASE_PAD_PX,
    bottom: BASE_PAD_PX + sheet,
    left: roomy ? left + column : left,
    right,
  }
}

/**
 * 地点の印（ピン）の高さ（px・MapLibre の既定の印）。上に寄りすぎると、ピンがヘッダに隠れる。先が地点で、先から上端までは
 * 約 35px——印の高さ（41px）で見て少し余裕を持たせる（`selectedPointMarker.ts`）。
 */
export const PIN_HEIGHT_PX = 41

/**
 * 見えているかを見るときの、パネル（とカード）の縁からの余白（px）。寄せるときの余白（`BASE_PAD_PX`）より狭い——
 * パネルのすぐ横の点は見えている。64px のままだと、1024px の画面（チャットとカードの間が 160px）では、見えている点を
 * 選んでも毎回地図が動いた。上はヘッダがあるので、寄せるときの余白のまま。
 */
export const VIEW_EDGE_PX = 16

/**
 * 地図で選んだ地点が、パネルに隠れずに見えているか（画面の px・地図の左上が原点）。見えていなければ、見える所へ寄せる。
 * `padding` は寄せるときの余白（`flyPadding`）。左右と下はパネルの縁から `VIEW_EDGE_PX`、上は余白とピンの高さを見る。
 */
export function pointInView(
  x: number,
  y: number,
  mapWidthPx: number,
  mapHeightPx: number,
  padding: FlyPadding,
): boolean {
  const slack = BASE_PAD_PX - VIEW_EDGE_PX
  const insideX = x >= padding.left - slack && x <= mapWidthPx - padding.right + slack
  const insideY = y >= padding.top + PIN_HEIGHT_PX && y <= mapHeightPx - padding.bottom + slack
  return insideX && insideY
}

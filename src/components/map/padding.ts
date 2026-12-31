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

/**
 * よく行く場所（2026-12-12・不動産 PR-4・`docs/261210_user_feedback_real_estate.md` §5.2・§5.3）の札の大きさ。寄せるときに避ける幅・
 * 高さと、札そのものの大きさを同じ値から決める（`components/coloring/OriginFrames.tsx`）。
 *
 * - 広い画面の札の幅（20rem）：地図の右下に置くので、円を寄せるときは右をこの幅だけ空ける
 * - 携帯の引き出しの畳んだ高さ：中身（題・条件・近い順の 2 駅）で約 290px。高さを決めておく（中身が届く前と後で高さが
 *   変わらない＝寄せた円が引き出しの裏に入らない）。小さい画面は地図の高さの 45% まで（地点のカードと同じ割合）
 */
export const ORIGIN_CARD_WIDTH_PX = 320
export const ORIGIN_SHEET_PEEK_MAX_PX = 300
/** 携帯で円を寄せるときの、画面の左右と、ヘッダ・引き出しからの余白（円は画面の幅いっぱいに描く）。 */
export const ORIGIN_SHEET_EDGE_PX = 12

/** 携帯の引き出しの畳んだ高さ（px）。 */
export function originSheetPeekPx(mapHeightPx: number): number {
  return Math.min(ORIGIN_SHEET_PEEK_MAX_PX, Math.round(mapHeightPx * POINT_SHEET_HEIGHT_RATIO))
}

/**
 * バスの画面（`/bus`・2026-12-31・PR-3）の、携帯の引き出しの高さ（地図の高さに対する割合）。中身がいつ届いても高さを変えない——
 * 寄せた地図が、あとから引き出しの裏に入らないように。
 */
export const TRANSIT_SHEET_RATIO = 0.5
/** バスの地図を寄せるときの、画面の端・ヘッダ・札からの余白（px）。日本の全体・まちの全体を大きく見せたいので、ふだんより狭い。 */
export const TRANSIT_EDGE_PX = 16
/** 広い画面で、ヘッダの下と、道具のボタンの行の上に空ける高さ（px）。 */
const TRANSIT_TOP_PX = 84
const TRANSIT_BOTTOM_PX = 84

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
  /** よく行く場所の札（広い画面の右下の札・携帯の下の引き出し・2026-12-12）。 */
  readonly origin?: 'panel' | 'sheet'
  /** 携帯のヘッダ（検索と半径の 2 段）の下端（px）。引き出しのとき、円を寄せる上の端にする。 */
  readonly headerBottomPx?: number
}

/** 寄せる余白（px・MapLibre の `PaddingOptions` にそのまま渡せる形）。 */
export type FlyPadding = {
  readonly top: number
  readonly bottom: number
  readonly left: number
  readonly right: number
}

/**
 * 携帯のよく行く場所の引き出しを出しているときの余白：円を画面の幅いっぱいに、ヘッダの下と引き出しの上の間に置く
 * （ふだんの 64px の余白だと、390px の画面で 60km の円が 262px になり、引き出しとの間が空く・2026-12-12 実測）。
 */
function originSheetPadding(open: OpenPanels, mapHeightPx: number): FlyPadding {
  const top = (open.headerBottomPx ?? BASE_PAD_PX) + ORIGIN_SHEET_EDGE_PX
  const bottom = originSheetPeekPx(mapHeightPx) + ORIGIN_SHEET_EDGE_PX
  return { top, bottom, left: ORIGIN_SHEET_EDGE_PX, right: ORIGIN_SHEET_EDGE_PX }
}

/** 広い画面の右下の札の幅（札を出していて、避けても見える幅が残るときだけ）。 */
function originCardWidth(open: OpenPanels, room: number): number {
  const width = ORIGIN_CARD_WIDTH_PX + PANEL_GAP_PX
  return open.isDesktop && open.origin === 'panel' && room - width >= MIN_VISIBLE_WIDTH_PX
    ? width
    : 0
}

/**
 * 開いているパネル幅を避けて、見えている部分の真ん中へ寄せる余白。携帯の地点のカードは、地図の高さから下を避ける。
 * よく行く場所の札は、広い画面では右の札の幅を、携帯では引き出しとヘッダを避ける（2026-12-12）。
 */
export function flyPadding(open: OpenPanels, mapWidthPx: number, mapHeightPx = 0): FlyPadding {
  if (!open.isDesktop && open.origin === 'sheet') return originSheetPadding(open, mapHeightPx)
  const left = BASE_PAD_PX + (open.isDesktop && open.chatOpen ? PANEL_WIDTH_PX : 0)
  const drawer = BASE_PAD_PX + (open.isDesktop && open.drawerOpen ? PANEL_WIDTH_PX : 0)
  const right = drawer + originCardWidth(open, mapWidthPx - left - drawer)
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
 * バスの地図（全国・まち）を寄せる余白：広い画面は右の札と左のチャット、携帯はヘッダと下の引き出しを避ける。チャットも避けると見える幅が
 * 残らない画面では、チャットは避けない（余白の和が地図より広いと、MapLibre は寄せない・`flyPadding` と同じ）。
 */
export function transitPadding(
  open: Pick<OpenPanels, 'isDesktop' | 'chatOpen' | 'headerBottomPx'>,
  mapWidthPx: number,
  mapHeightPx: number,
): FlyPadding {
  if (!open.isDesktop) {
    return {
      top: (open.headerBottomPx ?? BASE_PAD_PX) + TRANSIT_EDGE_PX / 2,
      bottom: Math.round(mapHeightPx * TRANSIT_SHEET_RATIO) + TRANSIT_EDGE_PX / 2,
      left: TRANSIT_EDGE_PX,
      right: TRANSIT_EDGE_PX,
    }
  }
  const panel = TRANSIT_EDGE_PX + PANEL_GAP_PX + PANEL_WIDTH_PX
  const besideChat = open.chatOpen && mapWidthPx - panel - panel >= MIN_VISIBLE_WIDTH_PX
  return {
    top: TRANSIT_TOP_PX,
    bottom: TRANSIT_BOTTOM_PX,
    left: besideChat ? panel : TRANSIT_EDGE_PX,
    right: panel,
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

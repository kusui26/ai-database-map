'use client'

/**
 * よく行く場所の札を、どこに・どう出すか（2026-12-12・不動産 PR-4・`docs/261210_user_feedback_real_estate.md` §5.2・§5.3）。
 *
 * - 携帯：地図の下の引き出し（地図をふさがない・NN/g の「地図を動かせるボトムシート」）。チャットを開いている間と、地図で地点を
 *   選んでいる間（地点のカードが同じ下の場所に出る）は出さない。地図を寄せるときは引き出しの高さの上限ぶんを避ける——判定は
 *   ここ 1 か所に置き、札（`ColoringHost`）と地図（`MapView`）が同じものを読む（ずれると、円が引き出しの裏に入る）
 * - 広い画面：右下（駅詳細を開いていればその左）。札の横に地図が 400px 残らない幅（チャットを開いた 1024px など）では、1 行に
 *   畳んで始める（押せば開ける・計画 §5.2「重なる幅では札を 1 行にたたむ」）。札そのものが入らない幅では 1 行の札だけ（開けない）。
 *   畳んでも入らない幅（チャットと駅詳細を開いた 1024px など・地図が 150px しか見えない）は出さない
 */

import { useIsDesktop } from '@/hooks/useIsDesktop'
import {
  FAB_ROW_HEIGHT_PX,
  MAP_ATTRIBUTION_STRIP_PX,
  PANEL_GAP_PX,
  PANEL_WIDTH_PX,
} from '@/shared/constants'
import { ORIGIN_CARD_WIDTH_PX } from '@/components/map/padding'
import { RIGHT_WITH_DETAIL_PX } from './legendPlacement'

/** 1 行に畳んだ札がまだ読める幅（札の幅〈`ORIGIN_CARD_WIDTH_PX`〉は地図の余白と同じ値・`map/padding.ts`）。 */
export const ORIGIN_CARD_MIN_WIDTH_PX = 200
/** 札の横に残したい地図の幅（これより狭くなる幅では、札を畳んで始める＝円の真ん中を札で覆わない）。 */
export const ORIGIN_MAP_BESIDE_CARD_PX = 400

/**
 * 広い画面の札の下端（画面の下から px）：出典の帯と FAB の行の上。チャットか駅詳細を開くと FAB の行が右へ寄り、札の下に入る
 * （1024px でチャットを開くと「散布図」「エリア」が札の裏に隠れた・2026-12-12 実測）。エリアの図の列と同じく、FAB の行の上で止める。
 */
export const ORIGIN_CARD_BOTTOM_PX = MAP_ATTRIBUTION_STRIP_PX + FAB_ROW_HEIGHT_PX + PANEL_GAP_PX
/** 浮遊パネルの上端（ヘッダの下・駅詳細の `top-20` と同じ）。札の高さの上限に使う。 */
const PANEL_TOP_PX = 80
/** 広い画面の札の高さの上限（ヘッダの下から FAB の行の上まで）。 */
export const ORIGIN_CARD_MAX_HEIGHT = `calc(100dvh - ${PANEL_TOP_PX + ORIGIN_CARD_BOTTOM_PX + PANEL_GAP_PX}px)`

/** 携帯の引き出しを出すかの材料。 */
export type OriginSheetInput = {
  readonly isDesktop: boolean
  /** 色分けが起点の駅から N m（よく行く場所）か。 */
  readonly origin: boolean
  readonly chatOpen: boolean
  /** 地図で選んだ地点のカードを出しているか（携帯では同じ下の場所）。 */
  readonly pointOpen: boolean
}

/** 携帯で引き出しを出すか。 */
export function originSheetShown(input: OriginSheetInput): boolean {
  return !input.isDesktop && input.origin && !input.chatOpen && !input.pointOpen
}

/** 広い画面で、札の左右に要る幅（左のチャットと余白・右の駅詳細か余白）。 */
function sideWidthPx(chatOpen: boolean, drawerOpen: boolean): number {
  const left = (chatOpen ? PANEL_GAP_PX + PANEL_WIDTH_PX : 0) + PANEL_GAP_PX
  const right = drawerOpen ? RIGHT_WITH_DETAIL_PX : PANEL_GAP_PX
  return left + right
}

/**
 * 広い画面の札の出し方：開いて始める（`full`）・畳んで始める（`narrow`・押せば開ける）・1 行だけ（`collapsed`・開けない）・出さない。
 */
export type OriginCardFit = 'full' | 'narrow' | 'collapsed' | 'none'

/** 札の出し方（画面の幅と、開いているチャット・駅詳細から）。 */
export function useOriginCardFit(chatOpen: boolean, drawerOpen: boolean): OriginCardFit {
  const sides = sideWidthPx(chatOpen, drawerOpen)
  const roomy = useIsDesktop(sides + ORIGIN_CARD_WIDTH_PX + ORIGIN_MAP_BESIDE_CARD_PX)
  const fits = useIsDesktop(sides + ORIGIN_CARD_WIDTH_PX)
  const collapsed = useIsDesktop(sides + ORIGIN_CARD_MIN_WIDTH_PX)
  if (roomy) return 'full'
  if (fits) return 'narrow'
  return collapsed ? 'collapsed' : 'none'
}

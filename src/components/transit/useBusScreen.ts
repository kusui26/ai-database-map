'use client'

/**
 * バスの画面（`/bus`）で、いま札を出しているか（2026-12-31・PR-3）。札と同じ場所を使うほかの部品（地図の余白・左下のボタン・ヘッダの半径）も、
 * 同じ答えを見る——場所ごとに判定を書くと、札が無いのに右を空けたり、札の裏に入ったりする。
 */

import { useIsDesktop } from '@/hooks/useIsDesktop'
import { useColoringUrlState } from '@/components/map/useColoringUrlState'
import { useMapUrlState } from '@/components/map/useMapUrlState'
import { useChatStore } from '@/stores/chatStore'
import { useBusUrlState } from './useBusUrlState'

/** いま開いているもの。 */
export type OpenThings = {
  /** バスの画面を開いている。 */
  readonly active: boolean
  readonly stationOrPoint: boolean
  /** 駅の色分け（`?color`）。 */
  readonly coloring: boolean
  readonly chatOpen: boolean
  readonly isDesktop: boolean
}

export type BusScreen = {
  /** 駅か地点を選んでいる。札の場所に、駅詳細か地点のカードが出る（まちの地図は残す）。 */
  readonly selecting: boolean
  /** 駅の色分けを出しているので、バスの地図と札を休んでいる（色の意味が 2 とおりになり、凡例も重なる）。消すと戻る。 */
  readonly resting: boolean
  /** 札を出している（携帯では、チャットを開いているあいだも隠す）。 */
  readonly cardShown: boolean
}

/** 開いているもの → バスの画面の様子（純関数）。 */
export function busScreenOf(open: OpenThings): BusScreen {
  const { active, isDesktop, chatOpen } = open
  const selecting = active && open.stationOrPoint
  const resting = active && open.coloring
  const underChat = !isDesktop && chatOpen
  return { selecting, resting, cardShown: active && !selecting && !resting && !underChat }
}

export function useBusScreen(): BusScreen {
  const { active } = useBusUrlState()
  const { grp, point } = useMapUrlState()
  const { coloring } = useColoringUrlState()
  const chatOpen = useChatStore((state) => state.open)
  const isDesktop = useIsDesktop()
  return busScreenOf({
    active,
    stationOrPoint: grp !== null || point !== null,
    coloring: coloring !== null,
    chatOpen,
    isDesktop,
  })
}

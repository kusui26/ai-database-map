'use client'

/**
 * 携帯のチャット（下のシート）を半分に下げて、地図を見せる（2027-01-01・PR-4）。答えの表の地区を押したとき、シートが地図を覆ったままだと、
 * 何も起きていないように見えるため。会話は残る（閉じると消える）。広い画面では地図が見えているので、何もしない。
 *
 * シートの位置は `ChatPanel.tsx` の `PhoneChatSheet` が持ち、下げ方だけをここから渡す。
 */

import { createContext, useContext } from 'react'

export const LowerSheetContext = createContext<() => void>(() => undefined)

export function useLowerSheet(): () => void {
  return useContext(LowerSheetContext)
}

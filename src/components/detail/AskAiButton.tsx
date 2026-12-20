'use client'

/**
 * 携帯の駅のシートの「✦ AI に聞く」（2026-12-20・`docs/261219_user_feedback_chat_station_bug.md` §8.2・D-4・PR-3）。
 *
 * 携帯の駅のシートには覆いがあり、開いている間はヘッダの「✦ AI」を押せない。閉じると駅の選択も外れるので、選んだ駅に
 * ついて AI に聞くには、駅名を打つしかなかった。押すと**駅は選んだまま**シートを閉じ（AI の答えで駅が選ばれたときと同じ
 * `?sheet=closed`）、チャットを開く。質問は送らない——開いたチャットは「現在の対象：◯◯駅」と「この駅の…」のボタンを出す。
 *
 * シートを閉じる印は履歴に積む（push）。**戻る 1 回で、シートが開いた状態に戻る**——チャットの開閉は URL に無いので、
 * チャットは開いたまま、シートの下になる（会話の ⤢ で駅の詳細を開いたときと同じ形）。
 * 広い画面には出さない（チャットが左に開いていて、駅を選んだまま聞ける・`StationDetailPanel.tsx`）。
 */

import { useMapUrlState } from '@/components/map/useMapUrlState'
import { SparkleIcon } from '@/components/chat/SparkleIcon'
import { useChatStore } from '@/stores/chatStore'

/** ボタンの言葉。携帯の 320px でも「よく行く場所にする」と 1 行に並ぶ長さで、これより長くしない（計画 §8.2・§14）。 */
export const ASK_AI_JA = 'AI に聞く'

export function AskAiButton() {
  const { keepSheetClosed } = useMapUrlState()
  const openChat = useChatStore((state) => state.setOpen)
  const onClick = (): void => {
    keepSheetClosed({ history: 'push' })
    openChat(true)
  }
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-xs font-semibold whitespace-nowrap text-slate-800 ring-1 ring-slate-300 transition-colors hover:bg-slate-50"
    >
      <SparkleIcon className="size-3 text-indigo-600" />
      {ASK_AI_JA}
    </button>
  )
}

/**
 * AI の印 ✦。ヘッダの「✦ AI」・チャットの見出し・携帯の駅のシートの「✦ AI に聞く」が同じ絵を使う——押すと AI のチャットへ
 * 行く所に添え、同じ印で「AI のことだ」と分かるようにする（2026-12-20・`docs/261219_user_feedback_chat_station_bug.md` §8.2）。
 * フックを使わないので、サーバでも描ける。大きさの既定は 16px（`className` で替える）。
 */

import { cn } from '@/lib/utils'

export function SparkleIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={cn('size-4', className)} fill="currentColor" aria-hidden>
      <path d="M12 2l1.9 5.1L19 9l-5.1 1.9L12 16l-1.9-5.1L5 9l5.1-1.9L12 2Z" />
      <path d="M19 14l.9 2.1L22 17l-2.1.9L19 20l-.9-2.1L16 17l2.1-.9L19 14Z" />
    </svg>
  )
}

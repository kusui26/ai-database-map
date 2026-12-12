/**
 * よく行く場所の起点の印（地図と同じ、中を抜いた黒い菱形の枠・`components/map/ringsSource.ts`・色は `domain/style/rings.ts`）。札の題・「よく行く場所にする」の
 * ボタンに添える（2026-12-12・不動産 PR-4）。札の部品を連れてこないよう、印だけをここに置く。
 */

import { ORIGIN_FILL } from '@/domain/style/rings'
import { cn } from '@/lib/utils'

export function OriginDiamond({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 20 20" aria-hidden className={cn('size-3.5 shrink-0', className)}>
      <path d="M10 2.5 17.5 10 10 17.5 2.5 10Z" fill="none" stroke={ORIGIN_FILL} strokeWidth="3" />
    </svg>
  )
}

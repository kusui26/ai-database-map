/**
 * できること 4 つの絵（説明用ページ・チャットの最初の画面・携帯の初回の案内が同じ絵を使う）。
 * 形の名前はガイド（`src/shared/guide.ts` の `icon`）が持ち、線はここが持つ。フックを使わないので、サーバでも描ける。
 */

import { type GuideIcon } from '@/shared/guide'

const ICON_PATHS: Readonly<Record<GuideIcon, readonly string[]>> = {
  bars: ['M6 20v-7', 'M12 20V5', 'M18 20v-11'],
  filter: ['M4 7h16', 'M7 12h10', 'M10 17h4'],
  waves: [
    'M2 9c2 0 2-2 4-2s2 2 4 2 2-2 4-2 2 2 4 2 2-2 4-2',
    'M2 15c2 0 2-2 4-2s2 2 4 2 2-2 4-2 2 2 4 2 2-2 4-2',
  ],
  trend: ['M4 17l5-5 4 3 7-7', 'M15 8h5v5'],
}

export function JobIcon({ icon }: { icon: GuideIcon }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className="size-4"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {ICON_PATHS[icon].map((path) => (
        <path key={path} d={path} />
      ))}
    </svg>
  )
}

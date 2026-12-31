import type { Metadata } from 'next'
import { Suspense } from 'react'
import { preload } from 'react-dom'
import { MapShell } from '@/components/MapShell'
import { BusSkeleton } from '@/components/transit/BusSkeleton'
import { BUS_QUESTION_JA } from '@/components/transit/NationFigures'
import { TransitHost } from '@/components/transit/TransitHost'
import { loadTransitNation } from '@/domain/transit/nation'
import { type TransitNation } from '@/shared/transit'
import { SQUARE_LEVELS } from '@/shared/transit-map'

/**
 * `/bus`——バスが 1 路線だけの場所の地図（全国 → まち・2026-12-31・PR-3・`docs/transit_data.md` §11）。
 *
 * 別のアプリではなく、同じ地図に色分けを開いた状態。全国の数はページを作るときに読み、はじめの HTML に入れる（1 時間ごとに作り直す）。
 */
export const revalidate = 3600

const TITLE = BUS_QUESTION_JA.join('')
const DESCRIPTION =
  '駅まで 1km より遠く、歩いて行けるバスが 1 路線だけの場所に、何人が住んでいるか。全国の市区町村ごとに、地図と地区の一覧で見られます。時刻表のオープンデータと国の統計から数えています。'

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: '/bus' },
  openGraph: {
    type: 'website',
    locale: 'ja_JP',
    url: '/bus',
    title: TITLE,
    description: DESCRIPTION,
  },
}

/** 全国の数。読めなければ null（画面が開いてから、もう一度読む）。 */
async function nationOrNull(): Promise<TransitNation | null> {
  try {
    return await loadTransitNation()
  } catch (error) {
    console.error('/bus：全国の数を読めませんでした', error)
    return null
  }
}

/** はじめに描く全国の四角を、画面の部品より先に取り始める（部品が届いてから取ると、往復 1 回ぶん遅れる）。 */
function preloadSquares(): void {
  const [coarsest] = SQUARE_LEVELS
  if (coarsest !== undefined) preload(coarsest.path, { as: 'fetch', crossOrigin: 'anonymous' })
}

export default async function BusPage() {
  preloadSquares()
  const nation = await nationOrNull()
  return (
    <Suspense fallback={<BusSkeleton nation={nation} />}>
      <MapShell>
        <TransitHost initialNation={nation} />
      </MapShell>
    </Suspense>
  )
}

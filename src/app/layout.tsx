import type { Metadata, Viewport } from 'next'
import type { ReactNode } from 'react'
import { NuqsAdapter } from 'nuqs/adapters/next/app'
import { SwrProvider } from '@/components/SwrProvider'
import { appGuide } from '@/shared/guide'
import './globals.css'

// 題と説明文は使い方ガイドから（説明用ページ・About・AI と同じ言葉・`docs/261128_fix_PLAN_app_description.md` §6.6）。
const TITLE = appGuide.titleJa
const DESCRIPTION = appGuide.descriptionJa

// OG/canonical の基点。本番は NEXT_PUBLIC_SITE_URL、Vercel は本番URL、無ければ localhost。
const SITE_URL =
  process.env.NEXT_PUBLIC_SITE_URL ??
  (process.env.VERCEL_PROJECT_PRODUCTION_URL
    ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
    : 'http://localhost:3000')

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: TITLE,
    template: `%s | ${appGuide.appName}`,
  },
  description: DESCRIPTION,
  applicationName: appGuide.appName,
  keywords: [
    'オープンデータ',
    '駅',
    '乗降客数',
    '人口',
    '地価',
    'バス',
    '商圏分析',
    'GIS',
    '地図',
    'MapLibre',
  ],
  authors: [{ name: 'AI Database Map' }],
  robots: { index: true, follow: true },
  openGraph: {
    type: 'website',
    locale: 'ja_JP',
    siteName: appGuide.appName,
    title: TITLE,
    description: DESCRIPTION,
  },
  twitter: {
    card: 'summary_large_image',
    title: appGuide.appName,
    description: DESCRIPTION,
  },
}

export const viewport: Viewport = {
  themeColor: '#4f46e5',
  colorScheme: 'light',
  width: 'device-width',
  initialScale: 1,
  // 地図アプリだが a11y のためズームは禁止しない（maximumScale を制限しない）
}

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="ja">
      <body className="min-h-full bg-slate-50 text-slate-900 antialiased">
        {/* 地図タイル（地理院）への接続を先行（LCP 短縮）。React が head へ巻き上げる。 */}
        <link rel="preconnect" href="https://cyberjapandata.gsi.go.jp" crossOrigin="anonymous" />
        <NuqsAdapter>
          <SwrProvider>{children}</SwrProvider>
        </NuqsAdapter>
      </body>
    </html>
  )
}

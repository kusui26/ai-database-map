/**
 * 説明用ページ `/about`——このアプリで何ができるか（`docs/261128_fix_PLAN_app_description.md` §6.1・PR-1）。
 *
 * 言葉はすべて使い方ガイド（`src/shared/guide.ts`）から読み、ここには書かない（About・メタ情報・AI と言葉をそろえる）。
 * 並びは説明の型（計画 §4.1）：ひとこと → できること 4 つ（例の質問つき）→ こんな検討の材料に → 入っていないもの → 使い方 →
 * データ。サーバで描く静的なページで（検索と SNS に出る・軽い）、**携帯で 2 画面以内**（出典の一覧は畳む）。
 *
 * 例の質問の「試す」は `/?try=<id>` で地図アプリを開き、その質問をチャットで聞く（`components/chat/useTryLink.ts`）。
 */

import type { Metadata } from 'next'
import Link from 'next/link'
import { DataSourceSections } from '@/components/about/DataSourceSections'
import { PHRASE_WRAP_CLASS } from '@/components/panels/phraseWrap'
import { cn } from '@/lib/utils'
import { appGuide, tryHref, type GuideExample, type GuideIcon, type GuideJob } from '@/shared/guide'

export const metadata: Metadata = {
  title: 'このアプリについて',
  description: appGuide.descriptionJa,
  alternates: { canonical: '/about' },
  openGraph: {
    type: 'article',
    locale: 'ja_JP',
    url: '/about',
    title: appGuide.titleJa,
    description: appGuide.descriptionJa,
  },
}

/** できることの絵（線の path）。形の名前はガイドが持ち、線はここが持つ。 */
const ICON_PATHS: Readonly<Record<GuideIcon, readonly string[]>> = {
  bars: ['M6 20v-7', 'M12 20V5', 'M18 20v-11'],
  filter: ['M4 7h16', 'M7 12h10', 'M10 17h4'],
  waves: [
    'M2 9c2 0 2-2 4-2s2 2 4 2 2-2 4-2 2 2 4 2 2-2 4-2',
    'M2 15c2 0 2-2 4-2s2 2 4 2 2-2 4-2 2 2 4 2 2-2 4-2',
  ],
  trend: ['M4 17l5-5 4 3 7-7', 'M15 8h5v5'],
}

function JobIcon({ icon }: { icon: GuideIcon }) {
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

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2 sm:space-y-3">
      <h2 className="text-lg font-semibold text-slate-900">{title}</h2>
      {children}
    </section>
  )
}

/** 例の質問を、地図アプリのチャットで聞くリンク（`/?try=<id>`）。読み上げにも質問の文がそのまま届く。 */
function TryLink({ example }: { example: GuideExample }) {
  return (
    <Link
      href={tryHref(example.id)}
      prefetch={false}
      className="flex items-start justify-between gap-3 rounded-xl bg-slate-50 px-3 py-1.5 text-sm text-slate-700 ring-1 ring-slate-200 transition-colors hover:bg-indigo-50 hover:text-indigo-800 hover:ring-indigo-200 sm:py-2"
    >
      <span>「{example.questionJa}」</span>
      <span className="shrink-0 text-xs leading-5 font-medium text-indigo-600">試す →</span>
    </Link>
  )
}

/** できること 1 つ。携帯は区切り線の一覧、広い画面は 2 列のカード。 */
function JobItem({ job }: { job: GuideJob }) {
  return (
    <li className="space-y-1.5 py-3 first:pt-0 sm:space-y-2 sm:rounded-2xl sm:border sm:border-slate-200 sm:p-4 sm:first:pt-4">
      <h3 className="flex items-center gap-2 font-semibold text-slate-900">
        <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-indigo-50 text-indigo-600">
          <JobIcon icon={job.icon} />
        </span>
        {job.nameJa}
      </h3>
      <p className="text-sm text-slate-600">{job.learnsJa}</p>
      <ul className="space-y-1.5">
        {job.examples.map((example) => (
          <li key={example.id}>
            <TryLink example={example} />
          </li>
        ))}
      </ul>
    </li>
  )
}

/** 名前と説明の短い一覧（使われ方・入っていないもの）。1 項目 1 段落で、名前を太字にする。 */
function NamedList({ items }: { items: readonly { name: string; detail: string }[] }) {
  return (
    <ul className="space-y-1.5 text-sm text-slate-600 sm:space-y-2">
      {items.map((item) => (
        <li key={item.name}>
          <span className="font-medium text-slate-900">{item.name}</span>
          {'：'}
          {item.detail}
        </li>
      ))}
    </ul>
  )
}

export default function AboutPage() {
  const { tagline, jobs, scenes, limits, howToStart, data } = appGuide
  return (
    // 日本語は文節で折り返す（「警｜報」「比べ｜て」と語の途中で割れていた・2026-12 の実測）。
    <main
      className={cn(
        'mx-auto max-w-3xl space-y-5 px-4 py-6 sm:space-y-8 sm:py-10',
        PHRASE_WRAP_CLASS,
      )}
    >
      <header className="space-y-2 sm:space-y-3">
        <h1 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          <span className="size-2 rounded-full bg-indigo-600" aria-hidden />
          {appGuide.appName}
        </h1>
        <p className="text-xl leading-snug font-bold text-slate-900 sm:text-2xl">{tagline.useJa}</p>
        <p className="text-sm text-slate-600 sm:text-base">{tagline.whatJa}</p>
        <p>
          <Link
            href="/"
            className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-medium text-white shadow-lg transition-colors hover:bg-indigo-700 sm:py-2.5"
          >
            地図を開く
          </Link>
        </p>
      </header>

      <Section title="できること">
        <ul className="divide-y divide-slate-200 sm:grid sm:grid-cols-2 sm:gap-3 sm:divide-y-0">
          {jobs.map((job) => (
            <JobItem key={job.id} job={job} />
          ))}
        </ul>
      </Section>

      <Section title="こんな検討の材料に">
        <NamedList
          items={scenes.map((scene) => ({ name: scene.nameJa, detail: scene.detailJa }))}
        />
      </Section>

      <Section title="入っていないもの・できないこと">
        <NamedList
          items={limits.map((limit) => ({ name: limit.titleJa, detail: limit.detailJa }))}
        />
      </Section>

      <Section title="使い方">
        <ol className="flex flex-col gap-1 text-sm text-slate-600 sm:flex-row sm:flex-wrap sm:gap-x-5">
          {howToStart.stepsJa.map((step, index) => (
            <li key={step} className="flex items-start gap-2">
              <span className="grid size-5 shrink-0 place-items-center rounded-full bg-indigo-600 text-xs font-medium text-white">
                {index + 1}
              </span>
              {step}
            </li>
          ))}
        </ol>
      </Section>

      <Section title="データ">
        <p className="text-sm text-slate-600">{data.leadJa}</p>
        <p className="text-sm text-slate-600">
          <span className="font-medium text-slate-900">駅のまわりの指標</span>
          {'：'}
          {data.topicsJa.join('・')}
        </p>
        <details className="group rounded-xl border border-slate-200 text-sm text-slate-700">
          <summary className="cursor-pointer px-3 py-2 font-medium text-slate-900">
            出典の一覧
          </summary>
          <div className="space-y-5 border-t border-slate-100 px-3 py-3">
            <DataSourceSections />
          </div>
        </details>
      </Section>

      <footer className="space-y-2 border-t border-slate-200 pt-4 text-sm sm:pt-6">
        <p className="flex flex-wrap gap-x-4 gap-y-1">
          <Link href="/" className="text-indigo-600 underline underline-offset-2">
            地図アプリを開く
          </Link>
          <Link href="/ai" className="text-indigo-600 underline underline-offset-2">
            あなたの Claude から使う
          </Link>
          <a
            href="https://github.com/kusui26/AI-Database-Map"
            target="_blank"
            rel="noopener noreferrer"
            className="text-indigo-600 underline underline-offset-2"
          >
            GitHub
          </a>
        </p>
      </footer>
    </main>
  )
}

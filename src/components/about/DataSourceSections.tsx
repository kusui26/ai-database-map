/**
 * データの出典の一覧（About〔ⓘ〕と説明用ページ `/about` が同じものを描く・2026-12 に About から切り出した）。
 *
 * 駅の指標（`dataSources()`）・エリアの値（`areaDataSources()`・2026-11-11）・災害データ（`hazardDataSources()`）は
 * **手で書かない**——レイヤや API・区域の指標を足したら自動で増える。出典の表示は利用条件なので、増えないと
 * 「使っているのに出典が無い」状態が生まれる。⚠ は商用制限のある出典。
 *
 * フックを使わない部品なので、About（クライアント）でも説明用ページ（サーバで描く）でも同じものが描ける。
 */

import { dataSources } from '@/domain/sources'
import { areaDataSources } from '@/domain/area-summary/sources'
import { hazardDataSources } from '@/domain/hazard/sources'
import { LINE_SOURCE } from '@/shared/constants'
import { TOWN_SOURCE } from '@/shared/town'
import { cn } from '@/lib/utils'

const LINK_CLASS = 'text-indigo-600 underline underline-offset-2 hover:text-indigo-700'

/** 出典の文の中の URL（全角の括弧・句点の手前まで）。 */
const URL_IN_TEXT = /(https:\/\/[^\s（）、。]+)/

/**
 * 出典の文（URL はリンクにする）。不動産情報ライブラリはトップページへのリンクが条件で、出典の文が URL を持つ
 * （2026-12-10・`docs/261210_user_feedback_real_estate.md` §2.3）。リンクの字は URL そのもの——直前の名前と合わせて、
 * どこへのリンクかが分かる。
 */
function SourceText({ text }: { text: string }) {
  return text.split(URL_IN_TEXT).map((part, index) =>
    URL_IN_TEXT.test(part) ? (
      <a
        key={`${index}-${part}`}
        href={part}
        target="_blank"
        rel="noopener noreferrer"
        className={LINK_CLASS}
      >
        {part}
      </a>
    ) : (
      part
    ),
  )
}

export function DataSourceSections() {
  const sources = dataSources()
  const areaSources = areaDataSources()
  const hazardSources = hazardDataSources()
  return (
    <>
      <section className="space-y-2">
        <h3 className="font-semibold text-slate-900">データ出典</h3>
        <p className="text-xs text-slate-500">
          {/* 「国土数値情報 利用約款」の空白は**意図したもの**——カタログの license が
              355 件すべてこの表記（`src/shared/catalog/catalog.json`）。改行で空白に
              なっていたのを `{' '}` に置き換えただけで、画面の表示は変わらない。
              直接の空白だと prettier がそこで折り返し、意図が消える。 */}
          下表は指標カタログから自動生成しています。多くは出典明記で商用利用可（政府統計・国土数値情報{' '}
          利用約款）ですが、
          <span className="font-medium text-amber-700">⚠</span>{' '}
          の付いた出典は商用利用に制限があります。ご利用の際は各原典の利用規約をご確認ください。
        </p>
        <ul className="space-y-2">
          {sources.map((s) => (
            <li
              key={s.source}
              className={cn(
                'rounded-xl border p-3',
                s.nonCommercial
                  ? 'border-amber-200 bg-amber-50'
                  : 'border-slate-200 bg-slate-50/60',
              )}
            >
              <div className="flex items-start justify-between gap-3">
                <span className="font-medium text-slate-900">
                  {s.nonCommercial && <span aria-hidden>⚠ </span>}
                  <SourceText text={s.source} />
                </span>
                <span className="shrink-0 text-xs text-slate-500 tabular-nums">
                  {s.metricCount} 指標
                </span>
              </div>
              <div className="mt-1.5 flex flex-wrap gap-1">
                {s.categoryLabels.map((label) => (
                  <span
                    key={label}
                    className="rounded-full bg-white px-2 py-0.5 text-xs text-slate-600 ring-1 ring-slate-200"
                  >
                    {label}
                  </span>
                ))}
              </div>
              <p
                className={cn(
                  'mt-1.5 text-xs',
                  s.nonCommercial ? 'text-amber-700' : 'text-slate-500',
                )}
              >
                {s.license}
              </p>
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-2">
        <h3 className="font-semibold text-slate-900">エリア（市区町村・沿線）の値の出典</h3>
        <p className="text-xs text-slate-500">
          エリアの要約の「エリア全体の値」に使う出典です。区域の指標のカタログから自動生成しています。駅の周りの値の出典は、上の表にあります。
        </p>
        <ul className="space-y-2">
          {areaSources.map((s) => (
            <li
              key={`${s.source}-${s.license}`}
              className="rounded-xl border border-slate-200 bg-slate-50/60 p-3"
            >
              <span className="font-medium text-slate-900">{s.source}</span>
              <div className="mt-1.5 flex flex-wrap gap-1">
                {[...s.scopesJa, ...s.usedForJa].map((label) => (
                  <span
                    key={label}
                    className="rounded-full bg-white px-2 py-0.5 text-xs text-slate-600 ring-1 ring-slate-200"
                  >
                    {label}
                  </span>
                ))}
              </div>
              <p className="mt-1.5 text-xs text-slate-500">{s.license}</p>
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-2">
        <h3 className="font-semibold text-slate-900">災害データの出典</h3>
        <p className="text-xs text-slate-500">
          ハザード・カタログと、参照している API から自動生成しています。
          <span className="font-medium">
            この地図は災害リスクの目安を示すもので、実際の避難は市町村が発表する避難情報に従ってください。
          </span>
        </p>
        <ul className="space-y-2">
          {hazardSources.map((s) => (
            <li
              key={`${s.source}-${s.license}`}
              className="rounded-xl border border-slate-200 bg-slate-50/60 p-3"
            >
              <span className="font-medium text-slate-900">{s.source}</span>
              <div className="mt-1.5 flex flex-wrap gap-1">
                {s.usedForJa.map((label) => (
                  <span
                    key={label}
                    className="rounded-full bg-white px-2 py-0.5 text-xs text-slate-600 ring-1 ring-slate-200"
                  >
                    {label}
                  </span>
                ))}
              </div>
              {s.license !== null && <p className="mt-1.5 text-xs text-slate-500">{s.license}</p>}
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-1">
        <h3 className="font-semibold text-slate-900">路線</h3>
        <p className="text-xs text-slate-500">
          路線（JR山手線・東京メトロ東西線など、利用者が呼ぶ路線）と駅の対応：{' '}
          <a
            href={LINE_SOURCE.url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-indigo-600 underline underline-offset-2 hover:text-indigo-700"
          >
            {LINE_SOURCE.nameJa}
          </a>
          （{LINE_SOURCE.versionJa}を加工して使用）。
        </p>
      </section>

      {/* 住所（町丁目）の検索と代表点（2026-12-09・261208 §9.4・PR-5）。位置参照情報利用約款の書き方（「位置参照情報
          国土交通省」・整備年・ファイル・加工した者）と、サイトの利用規約（PDL1.0：出典の URL・加工したこと）の両方を満たす。 */}
      <section className="space-y-1">
        <h3 className="font-semibold text-slate-900">住所（町丁目）</h3>
        <p className="text-xs text-slate-500">
          検索欄の町丁目と代表点：{TOWN_SOURCE.creditJa}（
          <a
            href={TOWN_SOURCE.url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-indigo-600 underline underline-offset-2 hover:text-indigo-700"
          >
            {TOWN_SOURCE.serviceJa}
          </a>
          ）{TOWN_SOURCE.versionJa}をもとに {TOWN_SOURCE.editedJa}。{TOWN_SOURCE.licenseJa}。
          {`2025年の人口を割り振るときに、新しい町の場所の手がかりにも使いました（${TOWN_SOURCE.streetVersionJa}も）。`}
        </p>
      </section>

      <section className="space-y-1">
        <h3 className="font-semibold text-slate-900">地図</h3>
        <p className="text-xs text-slate-500">
          地図：{' '}
          <a
            href="https://www.gsi.go.jp/"
            target="_blank"
            rel="noopener noreferrer"
            className="text-indigo-600 underline underline-offset-2 hover:text-indigo-700"
          >
            国土地理院 最適化ベクトルタイル
          </a>
          （淡色）。
        </p>
      </section>
    </>
  )
}

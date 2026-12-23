/**
 * 2025 年の人口の断りを**描いた HTML**で確かめる（2026-12-23・`docs/261222_PLAN_population_2025_update.md` §7.2・§13）。
 *
 * 見ること：エリアの図・駅の概要・地点のカードは値のすぐ下に 1 行（無い値には出さない・値より先に読ませない）。About は、2025 年の人口を
 * 割り振るのに使ったデータ（新しい町の場所の手がかりにした位置参照情報の 2 ファイル）を名乗る。見え方は実ブラウザのスモークが見る。
 */

import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DataSourceSections } from '@/components/about/DataSourceSections'
import { AreaSummary } from '@/components/panels/AreaSummary'
import { StationProfile } from '@/components/panels/StationProfile'
import { buildStationProfile } from '@/domain/profile/build'
import { rankedKeys, resolveProfileSections } from '@/domain/profile/items'
import { stationProfilePanel } from '@/domain/profile/panel'
import { TOWN_SOURCE } from '@/shared/town'
import { panelFixture } from './fixtures/panels'
import { HAZARD, rank, ranksFor, VALUES_1KM, YOKOHAMA } from './fixtures/profile'

const MADE_HOW = '2025年は国勢調査の小地域の人口を当サイトで割り振った値です。'

/** 文字だけ（React が差し込む注釈とタグを落とす）。 */
function textOf(html: string): string {
  return html.replace(/<!-- -->/gu, '').replace(/<[^>]+>/gu, '')
}

describe('エリアの図の値の下の 1 行', () => {
  const panel = panelFixture('areaSummary')
  if (panel.type !== 'areaSummary') throw new Error('見本が違う')
  const [card] = panel.areas
  const [future] = card?.totals ?? []
  if (card === undefined || future === undefined) throw new Error('見本が空')
  const population = {
    ...future,
    id: 'population' as const,
    labelJa: '人口',
    headlineJa: '770,020 人（2025年）・2020→2025年で +1.3%',
    noteJa: MADE_HOW,
  }

  it('断りのある系統だけ、値の文のすぐ後ろに 1 回', () => {
    const areas = [{ ...card, totals: [population, future] }]
    const text = textOf(
      renderToStaticMarkup(createElement(AreaSummary, { panel: { ...panel, areas } })),
    )
    expect(text).toContain(`${population.headlineJa}${MADE_HOW}`)
    expect(text.split(MADE_HOW)).toHaveLength(2)
  })

  it('断りの無いエリア（市・都道府県の公表値）には出ない', () => {
    const text = textOf(renderToStaticMarkup(createElement(AreaSummary, { panel })))
    expect(text).toContain(future.headlineJa)
    expect(text).not.toContain('割り振った')
  })
})

describe('駅の概要の値の下の 1 行', () => {
  /** 概要の「人口」の行の文字（値・⚠・位置・断り）。 */
  function populationRow(extra: Readonly<Record<string, number>>): string {
    const sections = resolveProfileSections(1000)
    const profile = buildStationProfile({
      station: YOKOHAMA,
      radiusM: 1000,
      sections,
      values: new Map(Object.entries({ ...VALUES_1KM, ...extra })),
      ranks: ranksFor(rankedKeys(sections), rank(66, 348, [37, 137])),
      area: '横浜市',
      hazard: HAZARD,
    })
    const html = renderToStaticMarkup(
      createElement(StationProfile, { panel: stationProfilePanel(profile) }),
    )
    const row = html.split('<li').find((item) => textOf(`<li${item}`).startsWith('人口2025年'))
    if (row === undefined) throw new Error('人口の行が無い')
    return textOf(`<li${row}`)
  }

  it('値 → 位置 → 断りの順で 1 回。参考値の印のある駅だけ、数字に ⚠ と参考値の理由', () => {
    const plain = populationRow({})
    expect(plain.startsWith('人口2025年45,597 人')).toBe(true)
    expect(plain.endsWith(MADE_HOW)).toBe(true)
    expect(plain).not.toContain('⚠')
    const flagged = populationRow({ pop_pooled_2025_1km: 1 })
    expect(flagged).toContain('45,597 人 ⚠')
    expect(
      flagged.endsWith(`${MADE_HOW}この駅の周りは町の番号や区切りが変わったため、参考値です。`),
    ).toBe(true)
  })
})

describe('地点のカードの値の下の 1 行', () => {
  it('要約の断り（作り方・推計の土台）を値のすぐ下に描く（画面で文を作らない）', () => {
    // カードは画面の状態を使うので node では描けない。値の欄の中で断りを出すことをソースで固定する（見え方はスモーク）
    const source = readFileSync('src/components/point/PointCard.tsx', 'utf-8')
    const value = source.slice(source.indexOf('{line.valueJa}'), source.indexOf('</dd>'))
    expect(value).toContain('{line.noteJa !== null && (')
    expect(value).toContain('{line.noteJa}')
    expect(source).not.toContain('割り振った値です')
  })
})

describe('About の出典', () => {
  const text = textOf(renderToStaticMarkup(createElement(DataSourceSections)))

  it('2025 年の人口の出典（小地域集計と、割り振りの土台のメッシュ統計）を載せる', () => {
    expect(text).toContain(
      '総務省 令和7年国勢調査 小地域集計（基本単位区）と国勢調査 地域メッシュ統計（e-Stat）をもとに AI Database Map が作成',
    )
  })

  it('割り振りの手がかりにも使った位置参照情報は、町丁目と街区の 2 ファイルとも名乗る', () => {
    expect(text).toContain(TOWN_SOURCE.versionJa)
    expect(text).toContain(
      `。2025年の人口を割り振るときに、新しい町の場所の手がかりにも使いました（${TOWN_SOURCE.streetVersionJa}も）。`,
    )
  })
})

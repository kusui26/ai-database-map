/** 折れ線のツールチップの文（`components/panels/lineTooltip.ts`・2026-12-23）。canvas に描く字は画面から読めないので、ここで見る。 */

import { describe, expect, it } from 'vitest'
import {
  type LineTooltipItem,
  lineTooltipLabel,
  TOOLTIP_LINE_CHARS,
} from '@/components/panels/lineTooltip'
import { buildStationDetail } from '@/domain/stations/presenter'
import { populationPanels } from '@/domain/stations/panels'
import { type TrendChartPanel } from '@/shared/protocol'
import { trendXs } from '@/shared/trend-stack'
import { KOSUGI_STATION, KOSUGI_VALUES_1KM } from './fixtures/age-structure'

/** 補足のある 1 点だけの図（値は 6,430 万円）。 */
function panelWithNote(note: string | undefined): TrendChartPanel {
  const point = note === undefined ? { x: 2026, y: 6430 } : { x: 2026, y: 6430, note }
  return {
    type: 'trendChart',
    title: '見本',
    unit: '万円',
    format: 'int',
    series: [{ label: '今の値', points: [{ x: 2025, y: 6000 }, point] }],
    stats: [],
    category: 'condo',
    flags: [],
    placement: 'inline',
    size: 'full',
  }
}

const item = (over: Partial<LineTooltipItem> = {}): LineTooltipItem => ({
  dataset: { label: '今の値' },
  parsed: { y: 6430 },
  datasetIndex: 0,
  dataIndex: 1,
  ...over,
})

describe('lineTooltipLabel', () => {
  it('補足の無い点は 1 行（系列名: 値＋単位）・値の無い点は「—」', () => {
    expect(lineTooltipLabel(item(), panelWithNote(undefined), [2025, 2026])).toBe(
      '今の値: 6,430 万円',
    )
    expect(
      lineTooltipLabel(item({ parsed: { y: null } }), panelWithNote(undefined), [2025, 2026]),
    ).toBe('今の値: —')
  })

  it('短い補足は同じ行に括弧で（中古マンションの件数と平均築年数は今までどおり 1 行）', () => {
    const condo = panelWithNote('76件・平均築25.3年')
    expect(lineTooltipLabel(item(), condo, [2025, 2026])).toBe(
      '今の値: 6,430 万円（76件・平均築25.3年）',
    )
    // 補足の無い隣の年には付かない
    expect(lineTooltipLabel(item({ dataIndex: 0, parsed: { y: 6000 } }), condo, [2025, 2026])).toBe(
      '今の値: 6,000 万円',
    )
  })

  it(`境目：${TOOLTIP_LINE_CHARS} 字までは同じ行・1 字でも超えたら値の下の行から`, () => {
    const exact = 'あ'.repeat(TOOLTIP_LINE_CHARS)
    expect(lineTooltipLabel(item(), panelWithNote(exact), [2025, 2026])).toBe(
      `今の値: 6,430 万円（${exact}）`,
    )
    const longer = lineTooltipLabel(item(), panelWithNote(`${exact}い`), [2025, 2026])
    expect(longer).toEqual(['今の値: 6,430 万円', `（${exact}い`, '）'])
  })

  it('人口の推移の 2025 年：実績の値の下に作り方が 2 行・推計の値には付かない（年で点を探す＝系列ごとに年が違っても外さない）', () => {
    const values = new Map(Object.entries({ ...KOSUGI_VALUES_1KM, pop_2025_1km: 78961 }))
    const [chart] = populationPanels(buildStationDetail(KOSUGI_STATION, values), 1000)
    if (chart?.type !== 'trendChart') throw new Error('推移の図が無い')
    const labels = trendXs(chart)
    const at2025 = labels.indexOf(2025)
    const labelOf = (datasetIndex: number, y: number) =>
      lineTooltipLabel(
        {
          dataset: { label: chart.series[datasetIndex]?.label },
          parsed: { y },
          datasetIndex,
          dataIndex: at2025,
        },
        chart,
        labels,
      )
    expect(labelOf(0, 78961)).toEqual([
      '実績: 78,961 人',
      '（2025年は国勢調査の小地域の人口を',
      '当サイトで割り振った値です）',
    ])
    expect(labelOf(1, 73458)).toBe('R6推計: 73,458 人')
  })
})

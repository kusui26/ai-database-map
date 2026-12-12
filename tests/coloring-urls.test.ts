/**
 * 色分けの条件の受け渡し（2026-12-12・不動産 PR-4・計画書 261210 §5.7・§6）。
 *
 * - 共通 API の URL：上限は指定したときだけ `max`（エリアは `area` を繰り返す）
 * - AI の回答の色分け（`colorStations`）→ 色分けの条件：上限は送られたときだけ（古い回答は今までどおり）
 * - 上限だけを替えたときは、前の色分けを出したまま待つ——その「同じ条件か」は指標とエリアだけで比べる
 */

import { describe, expect, it } from 'vitest'
import { coloringScopeKey, stationClassesUrl } from '@/components/coloring/useStationClasses'
import { coloringOfAction } from '@/components/chat/useApplyMapActions'

const AREA = 'near:大手町#1@30000'

describe('共通 API の URL', () => {
  it('上限を指定したときだけ max を付ける', () => {
    const withMax = new URL(
      stationClassesUrl({ metricKey: 'condo70', areas: [AREA], max: 6000 }),
      'https://example.test',
    )
    expect(withMax.pathname).toBe('/api/stations/classes')
    expect([...withMax.searchParams]).toEqual([
      ['metric', 'condo70'],
      ['area', AREA],
      ['max', '6000'],
    ])
    expect(stationClassesUrl({ metricKey: 'condo70', areas: [AREA] })).not.toContain('max=')
  })

  it('上限 0 も付ける（0 は正しい上限）・小数もそのまま', () => {
    expect(stationClassesUrl({ metricKey: 'condo70_gr_5y', areas: [AREA], max: 0 })).toContain(
      'max=0',
    )
    expect(stationClassesUrl({ metricKey: 'condo70', areas: [AREA], max: 5500.5 })).toContain(
      'max=5500.5',
    )
  })
})

describe('AI の回答の色分け → 色分けの条件', () => {
  it('上限は送られたときだけ（古い回答は今までどおり上限なし）', () => {
    expect(
      coloringOfAction({ type: 'colorStations', metricKey: 'condo70', areas: [AREA], max: 6000 }),
    ).toEqual({ metricKey: 'condo70', areas: [AREA], max: 6000 })
    const plain = coloringOfAction({ type: 'colorStations', metricKey: 'condo70', areas: [AREA] })
    expect(plain).toEqual({ metricKey: 'condo70', areas: [AREA] })
    expect(plain).not.toHaveProperty('max')
  })

  it('指標が null は色分けを消す', () => {
    expect(coloringOfAction({ type: 'colorStations', metricKey: null, areas: [] })).toBeNull()
  })
})

describe('上限を除いた条件（前の色分けを出したまま待つか）', () => {
  it('上限だけが違えば同じ・指標かエリアが違えば違う', () => {
    const base = coloringScopeKey({ metricKey: 'condo70', areas: [AREA], max: 6000 })
    expect(coloringScopeKey({ metricKey: 'condo70', areas: [AREA], max: 5500 })).toBe(base)
    expect(coloringScopeKey({ metricKey: 'condo70', areas: [AREA] })).toBe(base)
    expect(coloringScopeKey({ metricKey: 'pop_2020_1km', areas: [AREA] })).not.toBe(base)
    expect(coloringScopeKey({ metricKey: 'condo70', areas: ['near:大手町#1@20000'] })).not.toBe(
      base,
    )
  })
})

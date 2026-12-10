import { describe, expect, it } from 'vitest'
import { entries } from '@/shared/catalog'
import { dataSources } from '@/domain/sources'

describe('dataSources（出典表）', () => {
  const sources = dataSources()

  it('受け入れ基準の出典コードを網羅（S12/国勢調査/L01/P11/P36/経済センサス）', () => {
    const blob = sources.map((s) => s.source).join('\n')
    for (const code of ['S12', '国勢調査', 'L01', 'P11', 'P36', '経済センサス']) {
      expect(blob).toContain(code)
    }
  })

  it('各出典は網羅カテゴリ・ラベル・指標数・ライセンス文言を持つ', () => {
    expect(sources.length).toBeGreaterThanOrEqual(6)
    for (const s of sources) {
      expect(s.categories.length).toBeGreaterThan(0)
      expect(s.categoryLabels.length).toBe(s.categories.length)
      expect(s.metricCount).toBeGreaterThan(0)
      expect(s.license.length).toBeGreaterThan(0)
    }
  })

  it('中古マンション（2026-12-10）：出典は 1 枚（110 指標・分類は中古マンション・トップページの URL・商用制限なし）', () => {
    const condo = sources.filter((s) => s.source.includes('不動産情報ライブラリ'))
    expect(condo).toHaveLength(1)
    expect(condo[0]?.categories).toEqual(['condo'])
    expect(condo[0]?.categoryLabels).toEqual(['中古マンション'])
    expect(condo[0]?.metricCount).toBe(entries.filter((e) => e.category === 'condo').length)
    expect(condo[0]?.source).toContain('https://www.reinfolib.mlit.go.jp/')
    expect(condo[0]?.nonCommercial).toBe(false)
  })

  it('商用制限のある出典（バス2010 の分母）を nonCommercial=true で示す', () => {
    const nonCommercial = sources.filter((s) => s.nonCommercial)
    expect(nonCommercial.length).toBeGreaterThanOrEqual(1)
    expect(nonCommercial.some((s) => /P11|バス/.test(s.source))).toBe(true)
  })

  it('指標数の総和は全 entries に一致（漏れなく分類）', () => {
    const total = sources.reduce((sum, s) => sum + s.metricCount, 0)
    expect(total).toBe(entries.length)
  })
})

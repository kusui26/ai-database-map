/**
 * 年を持たない値の「いつの値か」（2026-12-13）。年（year）の無い指標は 5 ファミリ（コロナ前後の増減率 rate_covid と、
 * バス停の数 3 つ・増減率 1 つ）。以前は、言い方を作る 3 か所が年の欄から言おうとして、それぞれ違う形で外していた：
 * ①指標の誤りの案内に「利用できる年: 2023→2024・null」「2010→null」、②カタログの要約の年から黙って落ちる
 * （バス停は `years: []`）、③期間の言い方がコロナ前後の増減率とバス停の増減率まで「現行」。いまは 3 か所とも
 * `periodOf`（カタログの periodJa か年）から作る。画面の指標の選択肢（variantLabel）は前と同じ。
 */
import { describe, expect, it } from 'vitest'
import { requireEntry, rankableEntries, type CatalogEntry } from '@/shared/catalog'
import { periodOf, variantLabel, withoutYearLabels } from '@/domain/metrics'
import { resolveMetricKey } from '@/ai/metric-resolver'
import { baseMetricDetail, categoryDigests } from '@/ai/catalog-digest'
import { resolveStationStats, stationStatOf } from '@/domain/area-summary/stations'

const UNDATED_FAMILIES = ['pax_rate', 'bus_n', 'bus_n_local', 'bus_n_hw', 'bus_gr'] as const

function familyOf(baseMetric: string): readonly CatalogEntry[] {
  return rankableEntries.filter((entry) => entry.baseMetric === baseMetric)
}

/** どの年にも無い年で引いたときの案内（失敗しなければ null）。 */
function hintForMissingYear(baseMetric: string): string | null {
  const resolution = resolveMetricKey({ metric: baseMetric, year: 1900 })
  return resolution.ok ? null : resolution.hint
}

describe('いつの値か（periodOf）', () => {
  it('年の無い値：コロナ前後の増減率はカタログの言い方・バス停は現行・バス停の増減率は 2010→現行', () => {
    expect(periodOf(requireEntry('rate_covid'))).toBe('原則2019→2024年')
    expect(periodOf(requireEntry('bus_n_1km'))).toBe('現行')
    expect(periodOf(requireEntry('bus_n_local_500m'))).toBe('現行')
    expect(periodOf(requireEntry('bus_n_hw_20km'))).toBe('現行')
    expect(periodOf(requireEntry('bus_gr_1km'))).toBe('2010→現行')
  })

  it('どの項目も、年の欄の null や undefined を言わない', () => {
    for (const entry of rankableEntries) {
      expect(periodOf(entry), entry.key).not.toMatch(/null|undefined/u)
    }
  })
})

describe('年を持たない値の言い方（withoutYearLabels）', () => {
  it('年でも選べるファミリはキーを添え、年を持たないファミリは言い方だけ', () => {
    expect(withoutYearLabels(familyOf('pax_rate'))).toEqual(['rate_covid（原則2019→2024年）'])
    expect(withoutYearLabels(familyOf('bus_n'))).toEqual(['現行'])
    expect(withoutYearLabels(familyOf('bus_gr'))).toEqual(['2010→現行'])
  })

  it('年を持つ値だけのファミリは空', () => {
    expect(withoutYearLabels(familyOf('pop'))).toEqual([])
    expect(withoutYearLabels(familyOf('pax'))).toEqual([])
    expect(withoutYearLabels([])).toEqual([])
  })
})

describe('指標の誤りの案内（resolveMetricKey の hint）', () => {
  it('コロナ前後の増減率を年と取り違えても、null と書かず、キーで指定することを言う', () => {
    expect(hintForMissingYear('pax_rate')).toBe(
      '利用できる年: 2023→2024。年を持たない値（年を付けずにキーで指定）: rate_covid（原則2019→2024年）',
    )
  })

  it('バス停の数・増減率は「年を持たない値」だけを言う（利用できる年の欄を作らない）', () => {
    expect(hintForMissingYear('bus_n')).toBe('年を持たない値（年を付けずにキーで指定）: 現行')
    expect(hintForMissingYear('bus_gr')).toBe('年を持たない値（年を付けずにキーで指定）: 2010→現行')
  })

  it('年を持つファミリの案内は以前と同じ形（利用できる年だけ）', () => {
    expect(hintForMissingYear('pop15_64_gr_pred')).toBe(
      '利用できる年: 2020→2030・2020→2040・2020→2050',
    )
  })

  it('どのファミリでも、案内に null・undefined・空の欄が出ない', () => {
    const families = [...new Set(rankableEntries.map((entry) => entry.baseMetric))]
    for (const family of families) {
      const hint = hintForMissingYear(family)
      if (hint === null) continue
      expect(hint, family).not.toMatch(/null|undefined|: 。|: $/u)
      expect(hint.length, family).toBeGreaterThan(0)
    }
  })
})

describe('カタログの要約（withoutYear）', () => {
  it('年を持たない値のあるファミリだけに付き、要約と詳細で同じ', () => {
    const withLabels = categoryDigests()
      .flatMap((digest) => digest.baseMetrics)
      .filter((base) => base.withoutYear !== undefined)
      .map((base) => base.baseMetric)
    expect(withLabels.sort()).toEqual([...UNDATED_FAMILIES].sort())
    expect(baseMetricDetail('pax_rate').withoutYear).toEqual(['rate_covid（原則2019→2024年）'])
    expect(baseMetricDetail('bus_gr').withoutYear).toEqual(['2010→現行'])
    expect(baseMetricDetail('pop')).not.toHaveProperty('withoutYear')
  })
})

describe('エリアの要約の駅の分布（色分けの指標を足したとき）', () => {
  it('コロナ前後の増減率・バス停の増減率の期間は「現行」と言わない（画面と道具の返り値で同じ）', () => {
    const periodOfExtra = (key: string): string | undefined => {
      const extra = resolveStationStats(1000, requireEntry(key)).at(-1)
      return extra === undefined ? undefined : stationStatOf(extra, undefined, 0, 1000).periodJa
    }
    expect(periodOfExtra('rate_covid')).toBe('原則2019→2024年')
    expect(periodOfExtra('bus_gr_1km')).toBe('2010→現行')
    expect(periodOfExtra('bus_n_1km')).toBe('現行')
  })
})

describe('画面の指標の選択肢（variantLabel）は前と同じ', () => {
  it('年の無い値は指標名のまま（rate_covid が言い方を持っても、選択肢は変えない）', () => {
    for (const family of UNDATED_FAMILIES) {
      for (const entry of familyOf(family).filter((each) => each.year === null)) {
        expect(variantLabel(entry), entry.key).toBe(entry.labelJa)
      }
    }
    expect(variantLabel(requireEntry('rate_covid'))).toBe('乗降客数 コロナ前後増減率')
    expect(variantLabel(requireEntry('rate_yoy'))).toBe('2023→2024')
  })
})

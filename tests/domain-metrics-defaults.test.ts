/**
 * 既定の図の期間が、どこでも同じか（2026-12-24・`docs/261222_PLAN_population_2025_update.md` D-3・PR-3）。
 *
 * ランキングと散布の既定は定数（`domain/metrics`）、地図の色分けの既定と AI が年を省いたときの期間はカタログから決まる。2025 年の人口を
 * 入れた PR-2 では、色分けと AI だけが 2020→2025 年になり、ランキングと散布は前の 5 年のまま残った——同じ「人口の増減」が、開く場所で
 * 違う期間になる。次の国勢調査が入ったら、ここで落ちる。
 */

import { describe, expect, it } from 'vitest'
import { resolveMetricKey } from '@/ai/metric-resolver'
import { DEFAULT_RANKING_KEY, DEFAULT_SCATTER_X } from '@/domain/metrics'
import { openingMetricKey } from '@/domain/metrics/at-radius'
import { defaultColorEntry } from '@/domain/style/color-metric'
import { requireEntry } from '@/shared/catalog'
import { RADII_M } from '@/shared/constants'

/** AI が半径だけを渡した（年を省いた）人口の増減率の key。 */
function aiDefaultKey(radiusM: number): string {
  const resolved = resolveMetricKey({ metric: 'pop_gr', radiusM })
  if (!resolved.ok) throw new Error(resolved.error)
  return resolved.key
}

describe('人口の増減の既定の期間', () => {
  it('ランキング・散布の既定は 2020→2025 年', () => {
    for (const key of [DEFAULT_RANKING_KEY, DEFAULT_SCATTER_X]) {
      const { baseMetric, yearBase, year } = requireEntry(key)
      expect([baseMetric, yearBase, year]).toEqual(['pop_gr', 2020, 2025])
    }
  })

  it('地図のどの半径でも、ランキング・散布・色分け・AI の既定が同じ指標になる', () => {
    for (const radiusM of RADII_M) {
      const expected = aiDefaultKey(radiusM)
      expect(openingMetricKey(null, DEFAULT_RANKING_KEY, radiusM)).toBe(expected)
      expect(openingMetricKey(null, DEFAULT_SCATTER_X, radiusM)).toBe(expected)
      expect(defaultColorEntry(radiusM)?.key).toBe(expected)
    }
  })
})

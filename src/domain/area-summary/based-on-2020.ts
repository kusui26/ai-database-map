/**
 * ドメイン：2020 年の人口を土台にする値（将来推計人口・年齢）を、2020 年に人のいなかった範囲で出さない決まり（純関数・2026-12-23・
 * `docs/261222_PLAN_population_2025_update.md` §18）。
 *
 * R6 の推計と年齢の統計は、2020 年に人の住んでいた区画だけにある。2020 年より後に人が住んだ所（選手村だった晴海の街区・避難指示の
 * 解けた双葉など）の円では、足した値が 0 になる——人がいなくなるという推計ではなく、値が無いだけ。「2050年 0 人」と言わずに外し、
 * 出せない値として理由を言う。
 */

import { type AreaMetric, getAreaMetric, isAreaAgeBase } from '@/shared/area-catalog'

/** 2020 年の人口を土台にする系統（名前・土台の指標・どの指標が入るか）。 */
type BasedSystem = {
  readonly labelJa: string
  readonly baseKey: string
  readonly covers: (metric: AreaMetric) => boolean
}

const BASED_SYSTEMS: readonly BasedSystem[] = [
  {
    labelJa: '将来推計人口',
    baseKey: 'pop_pred_2024_2020',
    covers: (metric) => metric.baseMetric === 'pop_pred',
  },
  { labelJa: '年齢', baseKey: 'pop_2020', covers: (metric) => isAreaAgeBase(metric.baseMetric) },
]

/** 土台の 2020 年が 0 人の系統（値を出さない）。 */
function systemsWithoutBase(values: ReadonlyMap<string, number>): readonly BasedSystem[] {
  return BASED_SYSTEMS.filter((system) => (values.get(system.baseKey) ?? 0) === 0)
}

/** 土台の 2020 年に人のいる系統の値だけ（ほかの系統の値はそのまま）。 */
export function valuesWithBase(values: ReadonlyMap<string, number>): ReadonlyMap<string, number> {
  const without = systemsWithoutBase(values)
  if (without.length === 0) return values
  return new Map(
    [...values].filter(([key]) => {
      const metric = getAreaMetric(key)
      return metric === undefined || !without.some((system) => system.covers(metric))
    }),
  )
}

/** 土台の無い系統を出さない理由（「将来推計人口と年齢（…）は無い。」）。どちらもあれば空。 */
export function withoutBaseJa(values: ReadonlyMap<string, number>): readonly string[] {
  const labels = systemsWithoutBase(values).map((system) => system.labelJa)
  return labels.length === 0
    ? []
    : [`${labels.join('と')}（2020 年に人の住んでいた区画だけにある統計）は無い。`]
}

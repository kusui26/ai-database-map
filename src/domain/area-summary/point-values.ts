/**
 * ドメイン：地点から N m の円の値（DB の関数 `point_mesh_values` の実数）を、**駅の値と同じ決まり**で整数にする
 * （純関数・2026-12-09・`docs/261208_PLAN_point_area.md` §4.3・§5）。
 *
 * 駅の値（ノートブックと `pipeline/build_station_age.py`）は numpy で整数にした。地点も同じ決まりにしないと、駅の代表点で数えた
 * 地点の値が駅の値とずれる（`pipeline/point_mesh_parity.py` と同じ決まり。本番の全駅の照合で 99.976% が 1 人単位で一致）：
 *
 * - 総数（人口・推計・事業所・従業者）：**偶数への丸め**（numpy の `rint`。2.5 → 2・3.5 → 4）。JavaScript の `Math.round` は
 *   2.5 → 3 で、0.5 人の境目で駅の値と 1 人ずれる
 * - 年齢 4 区分：年ごとに、区分を年齢の順（0〜14 → 15〜64 → 65〜74 → 75 歳以上）に積んだ累積を偶数への丸めで整数にし、差を取る
 *   （`pipeline/age_integers.cumulative_round`。区分の和 ＝ 区分の実数の和の丸め・どの区分も 0 以上）
 *
 * 値の key は区域の指標の key（`pop_2025`・`pop15_64_pred_2024_2050` …）。メッシュの按分で作る区域の指標（沿線と同じ 52）が
 * 1 つでも欠けていれば DB の関数と食い違っている——黙って欠けた要約を作らず、欠けた key を返す（呼び手が DB の誤りにする）。
 */

import {
  AREA_AGE_BASES,
  areaCatalog,
  areaMetricsOf,
  isAreaAgeBase,
  type AreaMetric,
} from '@/shared/area-catalog'

/** 丸めの境目（ちょうど半分）。 */
const HALF = 0.5

/** DB の関数の返り値（区画の数と、区域の指標の key → 実数）。 */
export type PointMeshInput = {
  /** 円にかかる 250m の区画（国勢調査・R6）の数。 */
  readonly cells250: number
  /** 円にかかる 500m の区画（経済センサス）の数。 */
  readonly cells500: number
  readonly values: ReadonlyMap<string, number>
}

/** 地点から N m の円の値（整数）と、円にかかる区画の数。 */
export type PointCircle = {
  /** 区域の指標の key → 駅の値と同じ決まりで整数にした値（メッシュの按分で作る 52 指標）。 */
  readonly values: ReadonlyMap<string, number>
  /**
   * 円にかかる人の住む区画（2020 年までの国勢調査・R6 の 250m）の数。0 なら推計・年齢は無い。2020 年より後に人が住んだ所の区画は
   * 数えない——そこは 2025 年の人口だけがある（`build.ts` の `hasResidents`）。
   */
  readonly residentialCells: number
  /** 円にかかる事業所のある区画（経済センサスの 500m）の数。0 なら事業所・従業者を出さない。 */
  readonly businessCells: number
}

export type PointCircleResult =
  | { readonly ok: true; readonly circle: PointCircle }
  | { readonly ok: false; readonly missingKeys: readonly string[] }

/** 偶数への丸め（numpy の `rint`・駅の値と同じ）。ちょうど半分だけ偶数の側へ、ほかは近い整数へ。 */
export function roundHalfEven(value: number): number {
  const floor = Math.floor(value)
  const fraction = value - floor
  if (fraction > HALF) return floor + 1
  if (fraction < HALF) return floor
  return floor % 2 === 0 ? floor : floor + 1
}

/** 区分を順に積んだ累積を偶数への丸めで整数にし、差を取る（区分の和 ＝ 実数の和の丸め・どの区分も 0 以上）。 */
export function cumulativeRound(values: readonly number[]): number[] {
  const sums = values.reduce<number[]>((acc, value) => [...acc, (acc.at(-1) ?? 0) + value], [])
  const rounded = sums.map(roundHalfEven)
  return rounded.map((sum, index) => sum - (rounded[index - 1] ?? 0))
}

/** メッシュの按分で作る区域の指標（沿線と同じ 52・地点の円で数える）。 */
const MESH_METRICS: readonly AreaMetric[] = areaCatalog.metrics.filter(
  (metric) => metric.sources.line !== null,
)
/** 総数の指標（年齢の 4 区分を除く）。 */
const TOTAL_METRICS: readonly AreaMetric[] = MESH_METRICS.filter(
  (metric) => !isAreaAgeBase(metric.baseMetric),
)

/** 年齢の年ごとの 4 区分の key（年齢の順・カタログに 4 つそろう年だけ）。 */
function ageKeysByYear(): readonly (readonly string[])[] {
  const ageMetrics = MESH_METRICS.filter((metric) => isAreaAgeBase(metric.baseMetric))
  const years = [...new Set(ageMetrics.map((metric) => metric.year))]
  return years.flatMap((year) => {
    const keys = AREA_AGE_BASES.map(
      (base) => areaMetricsOf(base).find((metric) => metric.year === year)?.key,
    )
    return keys.every((key): key is string => key !== undefined) ? [keys] : []
  })
}

const AGE_KEYS_BY_YEAR = ageKeysByYear()

/** その年の 4 区分の整数（区分の実数が 1 つでも無ければ空）。 */
function ageIntegers(
  keys: readonly string[],
  values: ReadonlyMap<string, number>,
): [string, number][] {
  const floats = keys.map((key) => values.get(key))
  if (!floats.every((value): value is number => value !== undefined)) return []
  const counts = cumulativeRound(floats)
  return keys.map((key, index) => [key, counts[index] ?? 0])
}

/** DB の関数の実数 → 地点の円の値（駅の値と同じ決まりの整数）。欠けた key があれば、それを返す。 */
export function pointCircleOf(input: PointMeshInput): PointCircleResult {
  const missingKeys = MESH_METRICS.map((metric) => metric.key).filter(
    (key) => !input.values.has(key),
  )
  if (missingKeys.length > 0) return { ok: false, missingKeys }
  const totals = TOTAL_METRICS.map((metric): [string, number] => [
    metric.key,
    roundHalfEven(input.values.get(metric.key) ?? 0),
  ])
  const ages = AGE_KEYS_BY_YEAR.flatMap((keys) => ageIntegers(keys, input.values))
  return {
    ok: true,
    circle: {
      values: new Map([...totals, ...ages]),
      residentialCells: input.cells250,
      businessCells: input.cells500,
    },
  }
}

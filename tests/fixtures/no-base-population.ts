/**
 * 将来推計のもとの国勢調査の年に、人のいなかった駅・少なかった駅の見本（2026-12-24・`docs/261222_PLAN_population_2025_update.md` §20）。
 * 数は本番の値の表のまま（推計と年齢の年は間引いた）。推計の無い版 × 半径には、推計の行が無い（年齢の表には 0 で入っている）。2026-12-26 までは
 * 推計も 0 で入っていた（`storedAsZero`・§21）。
 */

import { type StationRow } from '@/shared/api'
import { type AgeProfileRow } from '@/db/queries'

export type StationSample = {
  readonly station: StationRow
  readonly radiusM: number
  readonly values: ReadonlyMap<string, number>
  readonly ageRows: readonly AgeProfileRow[]
}

function stationOf(name: string, prefecture: string): StationRow {
  return {
    grp: `${name}#0`,
    stationName: name,
    label: name,
    searchLabel: `${name}（${prefecture}）`,
    prefecture,
    municipality: null,
    lon: 141,
    lat: 37.4,
    nOp: 1,
    operators: '東日本旅客鉄道',
    paxLatest: null,
    lpNearUse: null,
    levelComplete: true,
  }
}

/** 年 → 4 区分の人数（2025 年からは推計）。国勢調査の年の年齢不詳（図の注意に使う）は 0 にしてある。 */
function ageRows(radiusM: number, byYear: Readonly<Record<number, number[]>>): AgeProfileRow[] {
  return Object.entries(byYear).map(([year, counts]) => ({
    radiusM,
    year: Number(year),
    projected: Number(year) >= 2025,
    counts,
    unknown: Number(year) >= 2025 ? null : 0,
  }))
}

/** 人数の列（「pop」「pop_pred_2024」…）と年 → 値の表の行。 */
function rowsOf(
  prefix: string,
  suffix: string,
  byYear: Readonly<Record<number, number>>,
): readonly (readonly [string, number])[] {
  return Object.entries(byYear).map(([year, value]) => [`${prefix}_${year}_${suffix}`, value])
}

/** 双葉 1km圏：2015・2020 年は避難で 0 人、2025 年は 194 人（参考値）。R6 も H30 も推計が無い。 */
export const FUTABA_1KM: StationSample = {
  station: stationOf('双葉', '福島県'),
  radiusM: 1000,
  values: new Map([
    ...rowsOf('pop', '1km', { 1995: 3612, 2010: 3008, 2015: 0, 2020: 0, 2025: 194 }),
    ['pop_lowbase_2020_1km', 1],
    ['pop_pooled_2025_1km', 1],
    ['pop15_64_2020_1km', 0],
  ]),
  ageRows: ageRows(1000, {
    2015: [0, 0, 0, 0],
    2020: [0, 0, 0, 0],
    2025: [0, 0, 0, 0],
    2050: [0, 0, 0, 0],
  }),
}

/** 浪江 10km圏：2015 年は避難で 8 人（H30 推計は無い）、2020 年は 5,470 人（R6 推計はある）。 */
export const NAMIE_10KM: StationSample = {
  station: stationOf('浪江', '福島県'),
  radiusM: 10_000,
  values: new Map([
    ...rowsOf('pop', '10km', { 1995: 48092, 2010: 43060, 2015: 8, 2020: 5470, 2025: 6492 }),
    ...rowsOf('pop_pred_2024', '10km', { 2020: 5301, 2025: 4770, 2050: 2497, 2070: 1268 }),
    ['pop_gr_pred_2024_2050_10km', -54.4],
    ['pop_lowbase_2020_10km', 0],
    ['pop15_64_2020_10km', 2910],
  ]),
  ageRows: ageRows(10_000, {
    2015: [0, 3, 3, 2],
    2020: [201, 2910, 1197, 1162],
    2025: [197, 2258, 1056, 1259],
    2050: [124, 906, 403, 1064],
  }),
}

/** 押角 1km圏：2015 年は 3 人（H30 推計はある）、2020 年は 0 人（R6 推計は無い）、2025 年は 1 人。 */
export const OSHIKADO_1KM: StationSample = {
  station: stationOf('押角', '岩手県'),
  radiusM: 1000,
  values: new Map([
    ...rowsOf('pop', '1km', { 2010: 2, 2015: 3, 2020: 0, 2025: 1 }),
    ...rowsOf('pop_pred_2018', '1km', { 2015: 3, 2020: 3, 2050: 2 }),
    ['pop_lowbase_2020_1km', 1],
    ['pop15_64_2020_1km', 0],
  ]),
  // 2015 年には人がいたが、もとの 2020 年が 0 人
  ageRows: ageRows(1000, {
    2015: [0, 2, 0, 1],
    2020: [0, 0, 0, 0],
    2025: [0, 0, 0, 0],
    2050: [0, 0, 0, 0],
  }),
}

/** 推計の無い版の推計が 0 で（H30 推計の誤差は −100 で）入っていた、2026-12-26 までの値の表の行。 */
export function storedAsZero(sample: StationSample): StationSample {
  const zeros: ReadonlyMap<StationSample, readonly (readonly [string, number])[]> = new Map([
    [
      FUTABA_1KM,
      [
        ...rowsOf('pop_pred_2024', '1km', { 2020: 0, 2025: 0, 2050: 0, 2070: 0 }),
        ...rowsOf('pop_pred_2018', '1km', { 2015: 0, 2020: 0, 2050: 0 }),
      ],
    ],
    [
      NAMIE_10KM,
      [
        ...rowsOf('pop_pred_2018', '10km', { 2015: 0, 2020: 0, 2050: 0 }),
        ['pop_err_2020_pred_2018_10km', -100] as const,
      ],
    ],
    [OSHIKADO_1KM, rowsOf('pop_pred_2024', '1km', { 2020: 0, 2025: 0, 2050: 0, 2070: 0 })],
  ])
  return { ...sample, values: new Map([...sample.values, ...(zeros.get(sample) ?? [])]) }
}

/** 土合 1km圏：2020 年に 2 人いて、R6 推計では 2025 年から 0 人になる（本物の 0 人）。 */
export const DOAI_1KM: StationSample = {
  station: stationOf('土合', '群馬県'),
  radiusM: 1000,
  values: new Map([
    ...rowsOf('pop', '1km', { 2010: 4, 2015: 2, 2020: 2, 2025: 2 }),
    ...rowsOf('pop_pred_2024', '1km', { 2020: 2, 2025: 0, 2050: 0, 2070: 0 }),
    ...rowsOf('pop_pred_2018', '1km', { 2015: 2, 2020: 2, 2050: 0 }),
    ['pop_err_2020_pred_2018_1km', 0],
    ['pop_gr_pred_2024_2050_1km', -100],
    ['pop_lowbase_2020_1km', 1],
    ['pop15_64_2020_1km', 1],
  ]),
  ageRows: ageRows(1000, {
    2015: [0, 1, 1, 0],
    2020: [0, 1, 1, 0],
    2025: [0, 0, 0, 0],
    2050: [0, 0, 0, 0],
  }),
}

/** 安比高原 1km圏：2020 年は 5 人で推計は 2050年 0 人。2025 年には 406 人いる（もとの年から大きく動いた駅）。 */
export const APPI_1KM: StationSample = {
  station: stationOf('安比高原', '岩手県'),
  radiusM: 1000,
  values: new Map([
    ...rowsOf('pop', '1km', { 1995: 32, 2010: 1, 2015: 6, 2020: 5, 2025: 406 }),
    ...rowsOf('pop_pred_2024', '1km', { 2020: 5, 2025: 5, 2050: 0, 2070: 0 }),
    ...rowsOf('pop_pred_2018', '1km', { 2015: 4, 2020: 4, 2050: 0 }),
    ['pop_err_2020_pred_2018_1km', -20],
    ['pop_gr_pred_2024_2050_1km', -100],
    ['pop_lowbase_2020_1km', 1],
    ['pop15_64_2020_1km', 3],
  ]),
  ageRows: ageRows(1000, {
    2015: [2, 2, 1, 1],
    2020: [1, 3, 0, 1],
    2025: [1, 3, 0, 1],
    2050: [0, 0, 0, 0],
  }),
}

/** 渋谷 1km圏：2020 年の人数が、国勢調査（31,640 人）と推計の版（29,681 人）で違い、2050 年（31,127 人）への向きが逆になる。 */
export const SHIBUYA_1KM: StationSample = {
  station: stationOf('渋谷', '東京都'),
  radiusM: 1000,
  values: new Map([
    ...rowsOf('pop', '1km', { 2015: 29514, 2020: 31640, 2025: 31869 }),
    ...rowsOf('pop_pred_2024', '1km', { 2020: 29681, 2025: 29691, 2050: 31127, 2070: 29562 }),
    ['pop_gr_pred_2024_2050_1km', -1.6],
    ['pop_lowbase_2020_1km', 0],
  ]),
  ageRows: [],
}

/** 堺筋本町 1km圏：増える推計（2050年 49,390 人）が、2025 年の人口（56,058 人）より少ない（向きの食い違う駅）。 */
export const SAKAISUJI_1KM: StationSample = {
  station: stationOf('堺筋本町', '大阪府'),
  radiusM: 1000,
  values: new Map([
    ...rowsOf('pop', '1km', { 2015: 36348, 2020: 44752, 2025: 56058 }),
    ...rowsOf('pop_pred_2024', '1km', { 2020: 45895, 2025: 51179, 2050: 49390, 2070: 42260 }),
    ['pop_gr_pred_2024_2050_1km', 10.4],
    ['pop_lowbase_2020_1km', 0],
  ]),
  ageRows: [],
}

/**
 * もとの国勢調査の年に人のいなかった駅の、将来推計と年齢別の人口（`src/domain/stations/projection-base.ts`・2026-12-24・
 * `docs/261222_PLAN_population_2025_update.md` §20）。
 *
 * もとの年に人がいなければ「推計が無い」、人がいて 0 人になるなら本物の推計。前者を「0 人」と言わず、後者は消さないことを、実際の 4 駅の値で見る。
 * 推計は版（R6・H30）ごとにもとの年が違う（2020 年・2015 年）。推計の無い駅の行は、2026-12-26 に DB から消した（前は 0 で入っていた・§21）。
 */

import { describe, expect, it } from 'vitest'
import { stationDetailSchema, type MetricSeries } from '@/shared/api'
import { requireEntry } from '@/shared/catalog'
import { panelSchema, type Panel, type TrendChartPanel } from '@/shared/protocol'
import { summarizePanels } from '@/ai/assemble'
import { FUTURE_BASE_NOTE_JA, futureBaseNoteJa } from '@/domain/area-summary/totals'
import { populationPanels } from '@/domain/stations/panels'
import { buildStationDetail } from '@/domain/stations/presenter'
import {
  ageRadiiWithBase,
  isWithoutProjection,
  projectionBaseEntryOf,
  projectionBaseNoteJa,
  seriesWithBase,
} from '@/domain/stations/projection-base'
import {
  APPI_1KM,
  DOAI_1KM,
  FUTABA_1KM,
  NAMIE_10KM,
  OSHIKADO_1KM,
  SAKAISUJI_1KM,
  SHIBUYA_1KM,
  storedAsZero,
  type StationSample,
} from './fixtures/no-base-population'

const detailOf = ({ station, values, ageRows }: StationSample) =>
  buildStationDetail(station, values, ageRows)
const panelsOf = (sample: StationSample): Panel[] =>
  populationPanels(detailOf(sample), sample.radiusM)

/** 人口の推移の図（人口タブの 1 枚目）。 */
function trendOf(sample: StationSample): TrendChartPanel {
  const [trend] = panelsOf(sample)
  if (trend?.type !== 'trendChart') throw new Error('人口の推移の図がありません')
  return trend
}

const titlesOf = (sample: StationSample): readonly string[] =>
  panelsOf(sample).flatMap((panel) => (panel.type === 'trendChart' ? [panel.title] : []))
const linesOf = (sample: StationSample): readonly string[] =>
  trendOf(sample).series.map(({ label }) => label)
const flagsOf = (sample: StationSample): readonly string[] =>
  trendOf(sample).flags.map(({ label }) => label)

const NO_PROJECTION =
  '将来推計人口と、2020年以降の年齢別の人口は無い（2020年に人が住んでいなかったため）'
/** 2025 年の人口が推計と食い違う駅の断り（区域・地点の値の下の 1 行と同じ文。図には前の版の線もあるので、版の名前を付ける）。 */
const NOT_REFLECTED = `R6推計：${FUTURE_BASE_NOTE_JA.replace(/。$/, '')}`

describe('2020 年に人のいなかった駅（双葉・1km圏）', () => {
  it('推計の線も年齢の図も出さず、実績だけの図だと題で言う', () => {
    expect(titlesOf(FUTABA_1KM)).toEqual(['人口の推移（実績・1km圏）'])
    expect(linesOf(FUTABA_1KM)).toEqual(['実績'])
    const last = trendOf(FUTABA_1KM).series[0]?.points.at(-1)
    expect(last).toMatchObject({ x: 2025, y: 194 })
    for (const panel of panelsOf(FUTABA_1KM)) expect(() => panelSchema.parse(panel)).not.toThrow()
  })

  it('無い理由を 1 行で言う（注意の色にはしない）。参考値の注意は前のまま先に出す', () => {
    expect(flagsOf(FUTABA_1KM)).toEqual([
      '2025年の人口：この駅の周りは町の番号や区切りが変わったため、参考値です',
      NO_PROJECTION,
    ])
    expect(trendOf(FUTABA_1KM).flags.map(({ level }) => level)).toEqual(['warn', 'info'])
  })

  it('AI に渡す要約にも、0 人の推計が無く、無い理由がある', () => {
    const text = summarizePanels(panelsOf(FUTABA_1KM))
    expect(text).toContain('→ 2025年 194')
    expect(text).toContain(NO_PROJECTION)
    expect(text).not.toMatch(/2050年|推計人口: |年齢別の人口（/)
  })

  it('API の応答にも、0 人の推計と年齢を載せない（スキーマに合う形のまま）', () => {
    const detail = detailOf(FUTABA_1KM)
    expect(detail.series.map(({ baseMetric }) => baseMetric)).not.toContain('pop_pred')
    expect(detail.ageStructure).toBeNull()
    expect(() => stationDetailSchema.parse(detail)).not.toThrow()
  })
})

describe('推計の行が無くても、0 で入っていても、駅の詳細は同じ（DB とアプリのどちらを先に出してもよい・§21）', () => {
  it.each([FUTABA_1KM, NAMIE_10KM, OSHIKADO_1KM])('$station.label', (sample) => {
    const zeros = storedAsZero(sample)
    expect(zeros.values.size).toBeGreaterThan(sample.values.size)
    expect(detailOf(sample)).toEqual(detailOf(zeros))
    expect(panelsOf(sample)).toEqual(panelsOf(zeros))
  })
})

describe('推計の版ごとに、もとの年が違う', () => {
  it('H30 のもとの 2015 年に人のいなかった駅（浪江・10km圏）：R6 だけを出し、「-100% 乖離」と言わない', () => {
    expect(titlesOf(NAMIE_10KM)).toEqual([
      '人口の推移（実績・将来推計・10km圏）',
      '年齢別の人口（10km圏）',
    ])
    expect(linesOf(NAMIE_10KM)).toEqual(['実績', 'R6推計'])
    expect(flagsOf(NAMIE_10KM)).toEqual([])
    expect(detailOf(NAMIE_10KM).series.map(({ baseMetric }) => baseMetric)).not.toContain('pop_err')
  })

  it('R6 のもとの 2020 年に人のいなかった駅（押角・1km圏）：前の版の H30 だけを、今の推計のように出さない', () => {
    expect(titlesOf(OSHIKADO_1KM)).toEqual(['人口の推移（実績・1km圏）'])
    expect(linesOf(OSHIKADO_1KM)).toEqual(['実績'])
    expect(flagsOf(OSHIKADO_1KM)).toEqual([NO_PROJECTION])
    // H30 には推計があるので、API の値としては残る
    const kept = detailOf(OSHIKADO_1KM).series.filter(({ baseMetric }) => baseMetric === 'pop_pred')
    expect(kept.map(({ vintage }) => vintage)).toEqual([2018])
  })
})

describe('もとの年に人がいれば、0 人という推計も出す（土合・1km圏：2 人 → 0 人）', () => {
  it('R6 も H30 も年齢もそのまま。「無い」とは言わない', () => {
    expect(titlesOf(DOAI_1KM)).toEqual([
      '人口の推移（実績・将来推計・1km圏）',
      '年齢別の人口（1km圏）',
    ])
    expect(linesOf(DOAI_1KM)).toEqual(['実績', 'R6推計', 'H30推計'])
    expect(trendOf(DOAI_1KM).series[1]?.points.map(({ y }) => y)).toEqual([2, 0, 0, 0])
    expect(flagsOf(DOAI_1KM)).not.toContain(NO_PROJECTION)
    expect(flagsOf(DOAI_1KM)).toContain('H30推計は2020年実績を +0.0% 乖離')
  })
})

describe('推計が 2025 年の人口を反映していないという断り（区域・地点と同じ決まり）', () => {
  it('もとの 2020 年から大きく動いた駅（安比高原 1km圏：5 人 → 406 人・推計は 0 人）と、向きの食い違う駅（堺筋本町・渋谷）で言う', () => {
    expect(NOT_REFLECTED).toBe(
      'R6推計：2020年の人口をもとにした推計で、2025年の人口は反映していません',
    )
    for (const sample of [APPI_1KM, SAKAISUJI_1KM, SHIBUYA_1KM]) {
      const flag = trendOf(sample).flags.find(({ label }) => label === NOT_REFLECTED)
      expect(flag?.level, sample.station.label).toBe('info')
    }
    expect(summarizePanels(panelsOf(APPI_1KM))).toContain(NOT_REFLECTED)
  })

  it('食い違わない駅（浪江・土合）と、推計の無い駅（双葉）では言わない', () => {
    for (const sample of [NAMIE_10KM, DOAI_1KM, FUTABA_1KM]) {
      expect(flagsOf(sample), sample.station.label).not.toContain(NOT_REFLECTED)
    }
  })

  const noteOf = (base: number, actual: number | null, future: number) =>
    futureBaseNoteJa({ base, actual, future })

  it('向きの食い違い：増える推計が今より少ない・減る推計が今より多い（同じ人数なら食い違わない）', () => {
    expect(noteOf(1000, 1020, 1010)).toBe(FUTURE_BASE_NOTE_JA)
    expect(noteOf(1000, 980, 990)).toBe(FUTURE_BASE_NOTE_JA)
    expect(noteOf(1000, 1010, 1010)).toBeNull()
    expect(noteOf(1000, 1020, 1000)).toBeNull()
    expect(noteOf(1000, null, 2000)).toBeNull()
  })

  it('大きく動いた：1.5 倍以上か 3 分の 2 以下（珠洲市：12,929 人 → 8,459 人・推計は 5,083 人）なら、向きがそろっていても言う', () => {
    expect(noteOf(12_929, 8459, 5083)).toBe(FUTURE_BASE_NOTE_JA)
    expect(noteOf(1000, 1500, 2000)).toBe(FUTURE_BASE_NOTE_JA)
    expect(noteOf(1000, 1499, 2000)).toBeNull()
    expect(noteOf(1500, 1000, 500)).toBe(FUTURE_BASE_NOTE_JA)
    expect(noteOf(1500, 1001, 500)).toBeNull()
  })

  it('大きく動いた：1 割以上で、推計の 30 年ぶんの動きを 5 年で超えたときも言う（名古屋市中区：推計はほぼ横ばいなのに +15.5%）', () => {
    expect(noteOf(93_100, 107_571, 92_444)).toBe(FUTURE_BASE_NOTE_JA)
    // ちょうど 1 割・1 割に満たない
    expect(noteOf(1000, 1100, 1000)).toBe(FUTURE_BASE_NOTE_JA)
    expect(noteOf(1000, 1099, 1000)).toBeNull()
    expect(noteOf(1000, 900, 1000)).toBe(FUTURE_BASE_NOTE_JA)
    // 推計の見込む動きのほうが大きければ、まだ推計の途中（ふつうに減っている所）
    expect(noteOf(1000, 850, 600)).toBeNull()
    expect(noteOf(1000, 1200, 800)).toBeNull()
    expect(noteOf(1000, 1200, 801)).toBe(FUTURE_BASE_NOTE_JA)
  })

  it('駅では、国勢調査の 2020 年から見て食い違うときも言う（画面に 2020 年の人数が 2 つある）', () => {
    // 版の 2020 年 1,000 人からは減る推計（950 人）で食い違わないが、国勢調査の 900 人からは増えて、2025 年の 980 人より少ない
    const detail = buildStationDetail(
      DOAI_1KM.station,
      new Map([
        ['pop_2020_1km', 900],
        ['pop_2025_1km', 980],
        ['pop_pred_2024_2020_1km', 1000],
        ['pop_pred_2024_2050_1km', 950],
      ]),
    )
    expect(noteOf(1000, 980, 950)).toBeNull()
    expect(projectionBaseNoteJa(detail, 1000)).toBe(FUTURE_BASE_NOTE_JA)
  })
})

describe('isWithoutProjection（もとの 2020 年に人のいなかった半径）', () => {
  it('2020 年の人数が 0 人の半径だけ。人のいた半径・2020 年の人数が分からない半径は、無いと言い切らない', () => {
    expect(isWithoutProjection(detailOf(FUTABA_1KM), 1000)).toBe(true)
    expect(isWithoutProjection(detailOf(OSHIKADO_1KM), 1000)).toBe(true)
    expect(isWithoutProjection(detailOf(DOAI_1KM), 1000)).toBe(false)
    expect(isWithoutProjection(detailOf(FUTABA_1KM), 5000)).toBe(false)
  })
})

describe('列ごとの、もとの年の列（データセットの注記が使う）', () => {
  it('将来推計人口と H30 推計の誤差は、版 × 半径のいちばん古い年。ほかの指標には無い', () => {
    const baseOf = (key: string) => projectionBaseEntryOf(requireEntry(key))?.key ?? null
    expect(baseOf('pop_pred_2024_2050_1km')).toBe('pop_pred_2024_2020_1km')
    expect(baseOf('pop_pred_2024_2020_500m')).toBe('pop_pred_2024_2020_500m')
    expect(baseOf('pop_pred_2018_2050_20km')).toBe('pop_pred_2018_2015_20km')
    expect(baseOf('pop_err_2020_pred_2018_10km')).toBe('pop_pred_2018_2015_10km')
    for (const key of ['pop_2020_1km', 'pop_gr_pred_2024_2050_1km', 'lp_med_2026_1km']) {
      expect(baseOf(key), key).toBeNull()
    }
  })
})

describe('半径ごとに見る', () => {
  it('推計は、同じ版・同じ半径の線だけを外す（ほかの半径・ほかの指標は残す）', () => {
    const merged = buildStationDetail(
      FUTABA_1KM.station,
      new Map([...FUTABA_1KM.values, ...NAMIE_10KM.values]),
      [...FUTABA_1KM.ageRows, ...NAMIE_10KM.ageRows],
    )
    const shown = merged.series
      .filter(({ baseMetric }) => baseMetric === 'pop_pred' || baseMetric === 'pop')
      .map(({ baseMetric, vintage, radiusM }) => `${baseMetric}/${vintage}/${radiusM}`)
    expect([...shown].sort()).toEqual(['pop/null/1000', 'pop/null/10000', 'pop_pred/2024/10000'])
    expect(merged.ageStructure?.radii.map(({ radiusM }) => radiusM)).toEqual([10_000])
  })

  it('外すのは、その版の人数と誤差だけ（同じ版・半径の、ほかの指標は残す）', () => {
    const seriesOf = (baseMetric: string, value: number | null): MetricSeries => ({
      baseMetric,
      labelJa: baseMetric,
      unit: '人',
      format: 'int',
      category: 'population_forecast',
      kind: 'level',
      radiusM: 1000,
      vintage: 2024,
      points: [
        {
          year: 2020,
          yearBase: null,
          key: `${baseMetric}_2024_2020_1km`,
          value,
          formatted: `${value}`,
          flagged: false,
        },
      ],
    })
    for (const missing of [null, 0]) {
      const all = ['pop_pred', 'pop_err', 'pop15_64_gr_pred'].map((name) => seriesOf(name, missing))
      expect(seriesWithBase(all).map(({ baseMetric }) => baseMetric)).toEqual(['pop15_64_gr_pred'])
    }
  })

  it('2020 年の人数が分からない駅（値が無い）では、推計が「無い」と言い切らない', () => {
    const detail = buildStationDetail(OSHIKADO_1KM.station, new Map([['pop_2010_1km', 2]]))
    const [trend] = populationPanels(detail, 1000)
    expect(trend?.type === 'trendChart' && trend.flags).toEqual([])
  })

  it('何も外さないときは、並びも中身も変えない', () => {
    const { series, ageStructure } = detailOf(DOAI_1KM)
    expect(seriesWithBase(series)).toEqual(series)
    expect(ageRadiiWithBase(ageStructure?.radii ?? [])).toEqual(ageStructure?.radii)
  })

  it('年齢は、国勢調査の最後の年（2020 年）で決める：2015 年だけ人のいた半径・国勢調査の年の無い半径は外す', () => {
    const year = (at: number, projected: boolean, counts: number[]) => ({
      year: at,
      projected,
      counts,
      unknown: projected ? null : 0,
    })
    const radii = [
      { radiusM: 500, years: [year(2015, false, [1, 2, 0, 0]), year(2020, false, [0, 0, 0, 0])] },
      { radiusM: 1000, years: [year(2020, false, [0, 0, 0, 1]), year(2050, true, [0, 0, 0, 0])] },
      { radiusM: 2000, years: [year(2050, true, [1, 1, 1, 1])] },
    ]
    expect(ageRadiiWithBase(radii).map(({ radiusM }) => radiusM)).toEqual([1000])
  })
})

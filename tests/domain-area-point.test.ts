/**
 * エリアの要約の「地点から N m」（2026-12-09・`docs/261208_PLAN_point_area.md` §5・PR-2）——整数にする決まり（`point-values.ts`）と
 * 組み立て（`build.ts`・`notes.ts`・`compare.ts`）。
 *
 * 見ること：
 * - 偶数への丸め（numpy の rint と同じ。`Math.round` と違って 2.5 → 2）と、年齢の累積の丸め（和 ＝ 実数の和の丸め・どの区分も 0 以上）
 * - **関数の返り値（固定データ 10 地点）を、Python の決まり（駅の値と照合した決まり）と 1 人も違わない整数にする**
 * - 区域の指標が欠けた返り値は、欠けた key を返す（黙って欠けた要約を作らない）
 * - 要約：名前（題には緯度・経度）・種類・面積・作り方（地点の円の値）・出典・見出し（53,560 人・+5.6%・高齢化率 17.7% → 27.6%）、
 *   人の住む区画が無い円（羽田空港 300m：事業所・従業者だけ）・どちらも無い円（海の上）
 * - 2025 年の人口は割り振って作った値なので、値のすぐ下と、比べるときの注記でそう断る（2026-12-23・261222 PR-2）
 * - 2020 年より後に人が住んだ所（晴海 500m）：人口だけを出し、推計と年齢は「0 人」と言わずに無い理由を言う。その外側（晴海 700m）は、
 *   「2020年比」の向きが 2025 年の人口と食い違うので、推計の値の下で土台が 2020 年だと断る
 * - 注記：地点だけなら地点の注記（「市区町村は公表値」と言わない）、行政区域と比べれば両方
 * - 比べる：地点と市も 2025 年でそろう。地点に占める割合は付けない
 * - 駅の絞り込みは地点の座標と半径・色分けの名前は「選んだ地点から 1km」
 */

import { describe, expect, it } from 'vitest'
import { AREA_AGE_BASES, areaCatalog, isAreaAgeBase } from '@/shared/area-catalog'
import { entries } from '@/shared/catalog'
import { areaSummaryResponseSchema, type AreaSummary } from '@/shared/area-summary'
import { type RadiusM } from '@/shared/constants'
import { defaultColorEntry } from '@/domain/style/color-metric'
import { coloringAreaLabelJa } from '@/domain/style/rows'
import { resolveStationStats } from '@/domain/area-summary/stations'
import {
  AGE_NOTE_JA,
  AREA_TOTALS_NOTE_JA,
  POINT_TOTALS_NOTE_JA,
  POPULATION_YEAR_NOTE_JA,
  PROJECTION_NOTE_JA,
  stationsNote,
} from '@/domain/area-summary/notes'
import {
  buildAreaSummaryResponse,
  MESH_UNAVAILABLE_JA,
  POINT_NO_BUSINESS_JA,
  POINT_NO_RESIDENTS_JA,
  POINT_NO_STATIONS_JA,
  POINT_NOT_COUNTED_JA,
  pointNameWithPlaceJa,
  type AreaSummaryParts,
} from '@/domain/area-summary/build'
import {
  cumulativeRound,
  pointCircleOf,
  roundHalfEven,
  type PointCircle,
} from '@/domain/area-summary/point-values'
import { stationFilterOf, type ResolvedArea } from '@/domain/area-summary/resolve'
import {
  POINT_CARD_EMPTY_JA,
  pointAroundTitleJa,
  pointCardAround,
} from '@/domain/area-summary/point-card'
import { FUTURE_BASE_NOTE_JA } from '@/domain/area-summary/totals'
import { TOWN_SOURCE } from '@/shared/town'
import { POINT_MESH_CASES, type PointMeshCase } from './fixtures/point-mesh'
import { TAKEBASHI, TAKEBASHI_5KM, YOKOHAMA_ROWS } from './fixtures/area-summary'

const RADIUS: RadiusM = 1000
const STATS = resolveStationStats(RADIUS, defaultColorEntry(RADIUS))
/** メッシュの按分で作る区域の指標（沿線と同じ 52）。 */
const MESH_KEYS = areaCatalog.metrics
  .filter((metric) => metric.sources.line !== null)
  .map((metric) => metric.key)

function caseOf(name: string): PointMeshCase {
  const found = POINT_MESH_CASES.find((each) => each.name.startsWith(name))
  if (found === undefined) throw new Error(`固定データに無い: ${name}`)
  return found
}

function circleOf(each: PointMeshCase): PointCircle {
  const result = pointCircleOf({
    cells250: each.cells250,
    cells500: each.cells500,
    values: new Map(Object.entries(each.values)),
  })
  if (!result.ok) throw new Error(`欠けた key: ${result.missingKeys.join(', ')}`)
  return result.circle
}

function pointArea(each: PointMeshCase): ResolvedArea {
  return {
    type: 'point',
    ref: `point:${each.lon},${each.lat}@${each.radiusM}`,
    point: { lon: each.lon, lat: each.lat },
    withinM: each.radiusM,
    town: null,
  }
}

function parts(area: ResolvedArea, overrides: Partial<AreaSummaryParts> = {}): AreaSummaryParts {
  return {
    area,
    stationCount: 0,
    statRows: [],
    line: null,
    circle: null,
    point: null,
    ...overrides,
  }
}

/** 割り振って作った 2025 年の人口の断り（カタログの文）。 */
const PROVISIONAL_JA = '2025年は国勢調査の小地域の人口を当サイトで割り振った値です。'

/** 円の中の駅の数（既定は駅のある円。駅の無い円の言い方は別の試験で見る）。 */
const POINT_STATIONS = 3

function pointParts(each: PointMeshCase, stationCount = POINT_STATIONS): AreaSummaryParts {
  return parts(pointArea(each), { point: circleOf(each), stationCount })
}

function summaryOf(...items: readonly AreaSummaryParts[]) {
  return areaSummaryResponseSchema.parse(buildAreaSummaryResponse(items, STATS, RADIUS, null))
}

function totalOf(summary: AreaSummary | undefined, id: string) {
  return summary?.totals.find((total) => total.id === id)
}

function yokohama(): ResolvedArea {
  const row = YOKOHAMA_ROWS[0]
  if (row === undefined) throw new Error('固定データが空')
  return { type: 'admin', ref: row.key, row, children: YOKOHAMA_ROWS.slice(1) }
}

describe('偶数への丸め（numpy の rint と同じ）', () => {
  it.each([
    [0.5, 0],
    [1.5, 2],
    [2.5, 2],
    [3.5, 4],
    [2.4999999999, 2],
    [2.5000000001, 3],
    [0, 0],
    [50731.74319546976, 50732],
    [12_345_678.5, 12_345_678],
    [12_345_679.5, 12_345_680],
  ])('%s → %s', (value, expected) => {
    expect(roundHalfEven(value)).toBe(expected)
  })

  it('Math.round（半分は上へ）とは 0.5 の境目で違う', () => {
    expect(Math.round(2.5)).toBe(3)
    expect(roundHalfEven(2.5)).toBe(2)
  })
})

describe('年齢の累積の丸め（区分の和 ＝ 実数の和の丸め）', () => {
  it('0.4 人ずつの 4 区分 → 0・1・0・1（和 2 ＝ 1.6 の丸め）', () => {
    expect(cumulativeRound([0.4, 0.4, 0.4, 0.4])).toEqual([0, 1, 0, 1])
  })

  it('でたらめな 4 区分 300 組：和は実数の和の丸め・どの区分も 0 以上・元の実数との差は 1 人以下', () => {
    const random = (seed: number): number => ((seed * 9301 + 49297) % 233280) / 233280
    const rows = Array.from({ length: 300 }, (_, row) =>
      [0, 1, 2, 3].map((band) => random(row * 4 + band + 1) * 5000),
    )
    for (const values of rows) {
      const counts = cumulativeRound(values)
      const sum = values.reduce((total, value) => total + value, 0)
      expect(counts.reduce((total, count) => total + count, 0)).toBe(roundHalfEven(sum))
      expect(counts.every((count) => count >= 0)).toBe(true)
      expect(
        Math.max(...counts.map((count, index) => Math.abs(count - (values[index] ?? 0)))),
      ).toBeLessThanOrEqual(1)
    }
  })
})

describe('関数の返り値を、Python の決まりと 1 人も違わない整数にする（固定データ 10 地点）', () => {
  it.each(POINT_MESH_CASES.map((each) => [each.name, each] as const))('%s', (_name, each) => {
    const circle = circleOf(each)
    expect([...circle.values.keys()].sort()).toEqual([...MESH_KEYS].sort())
    for (const [key, value] of circle.values)
      expect([key, value]).toEqual([key, each.expected[key]])
    expect([circle.residentialCells, circle.businessCells]).toEqual([each.cells250, each.cells500])
  })

  it('年齢の 4 区分の和は人口・推計の総数と同じ（2020 年と 2050 年・どの地点も）', () => {
    for (const each of POINT_MESH_CASES) {
      const circle = circleOf(each)
      const bands = (suffix: string): number =>
        ['pop0_14', 'pop15_64', 'pop65_74', 'pop75'].reduce(
          (sum, base) => sum + (circle.values.get(`${base}_${suffix}`) ?? Number.NaN),
          0,
        )
      expect(bands('2020')).toBe(circle.values.get('pop_2020'))
      expect(bands('pred_2024_2050')).toBe(circle.values.get('pop_pred_2024_2050'))
    }
  })

  it('総数のちょうど 0.5 人は偶数の側へ（固定データにちょうどの値は無いので、作り例で）', () => {
    const values = new Map(Object.entries(caseOf('#225').values))
    values.set('pop_2020', 50_732.5)
    values.set('pop_2025', 53_560.5)
    values.set('emp_n_2021', 14_183.5)
    const result = pointCircleOf({ cells250: 1, cells500: 1, values })
    expect(
      result.ok &&
        ['pop_2020', 'pop_2025', 'emp_n_2021'].map((key) => result.circle.values.get(key)),
    ).toEqual([50_732, 53_560, 14_184])
  })

  it('年齢は 0〜14 歳から順に積む（逆に積むと整数が変わる作り例：0.6・0.6・0.2・0.2 → 1・0・0・1）', () => {
    const values = new Map(Object.entries(caseOf('#225').values))
    const keys = ['pop0_14_2020', 'pop15_64_2020', 'pop65_74_2020', 'pop75_2020']
    keys.forEach((key, index) => values.set(key, [0.6, 0.6, 0.2, 0.2][index] ?? 0))
    const result = pointCircleOf({ cells250: 1, cells500: 1, values })
    expect(result.ok && keys.map((key) => result.circle.values.get(key))).toEqual([1, 0, 0, 1])
  })

  it('区域の指標が 1 つでも欠けた返り値は、欠けた key を返す（DB と食い違っている）', () => {
    const each = caseOf('#225')
    const values = new Map(Object.entries(each.values))
    values.delete('pop15_64_pred_2024_2050')
    values.delete('emp_n_2021')
    expect(pointCircleOf({ cells250: 1, cells500: 1, values })).toEqual({
      ok: false,
      missingKeys: ['emp_n_2021', 'pop15_64_pred_2024_2050'].sort(
        (a, b) => MESH_KEYS.indexOf(a) - MESH_KEYS.indexOf(b),
      ),
    })
  })

  it('2025 年の人口が無い返り値（migration を当てる前の DB）は、欠けたと言う（黙って 2020 年までの要約を作らない）', () => {
    const values = new Map(Object.entries(caseOf('#225').values))
    values.delete('pop_2025')
    expect(pointCircleOf({ cells250: 1, cells500: 1, values })).toEqual({
      ok: false,
      missingKeys: ['pop_2025'],
    })
  })

  it('年齢不詳（age_unknown_*）は区域の指標ではないので値に入れない（関数は返すが要約は使わない）', () => {
    const each = caseOf('#225')
    expect(Object.keys(each.values).filter((key) => key.startsWith('age_unknown'))).toHaveLength(2)
    const circle = circleOf(each)
    expect([...circle.values.keys()].filter((key) => key.startsWith('age_unknown'))).toEqual([])
  })

  it('年齢の 4 区分は年齢の順（0〜14 → 15〜64 → 65〜74 → 75 歳以上）に積む（順を替えると整数が変わりうる）', () => {
    expect(AREA_AGE_BASES).toEqual(['pop0_14', 'pop15_64', 'pop65_74', 'pop75'])
    const ageBases = areaCatalog.metrics
      .filter((metric) => isAreaAgeBase(metric.baseMetric))
      .map((metric) => metric.baseMetric)
    expect([...new Set(ageBases)]).toEqual([...AREA_AGE_BASES])
  })
})

describe('地点から N m の要約', () => {
  it('名前・種類・面積・作り方（地点の円の値）と見出し（#225 の評価の地点・1km）', () => {
    const response = summaryOf(pointParts(caseOf('#225')))
    const area = response.areas[0]
    expect(area).toMatchObject({
      ref: 'point:139.642,35.55@1000',
      kind: 'point',
      kindJa: '地点から 1km の円',
      nameJa: '選んだ地点から 1km',
      labelJa: '選んだ地点から 1km',
      parent: null,
      areaKm2: 3.14,
      breakdown: null,
      unavailableJa: [MESH_UNAVAILABLE_JA],
    })
    expect(area?.totals.map((total) => [total.id, total.method, total.methodJa])).toEqual(
      [
        'population',
        'populationFuture',
        'workingAge',
        'agingRate',
        'establishments',
        'employees',
      ].map((id) => [id, 'pointRadius', '地点の円の値（メッシュの按分）']),
    )
    expect(totalOf(area, 'population')?.headlineJa).toBe(
      '53,560 人（2025年）・2020→2025年で +5.6%（2015→2020年は +8.0%）',
    )
    expect(area?.totals.map((total) => total.noteJa)).toEqual([
      PROVISIONAL_JA,
      ...Array.from({ length: 5 }, () => null),
    ])
    expect(totalOf(area, 'populationFuture')?.headlineJa).toBe(
      '2050年 54,378 人（推計・2020年比 +8.8%）',
    )
    expect(totalOf(area, 'populationFuture')?.peak).toEqual({
      year: 2045,
      value: 54500,
      valueJa: '54,500 人',
    })
    expect(totalOf(area, 'populationFuture')?.accuracy).toBeNull()
    expect(totalOf(area, 'agingRate')?.headlineJa).toBe('17.7%（2020年）→ 27.6%（2050年・推計）')
    expect(totalOf(area, 'workingAge')?.headlineJa).toBe(
      '35,479 人（2020年）→ 2050年 33,568 人（推計・2020年比 -5.4%）',
    )
    expect(totalOf(area, 'employees')?.lead).toEqual({
      year: 2021,
      value: 14184,
      valueJa: '14,184 人',
    })
  })

  it('2025 年にはじめて人が住んだ円（新しい住宅地）は、増減率を作らずに人数だけ言う', () => {
    const each = caseOf('#225')
    const values = { ...each.values, pop_2015: 0, pop_2020: 0, pop_2025: 812.4 }
    const area = summaryOf(pointParts({ ...each, values })).areas[0]
    expect(totalOf(area, 'population')?.headlineJa).toBe('812 人（2025年）')
    expect(totalOf(area, 'population')?.noteJa).toBe(PROVISIONAL_JA)
  })

  it('出典は駅の値と同じメッシュ（国勢調査・2025 年の割り振り・R6・経済センサス）', () => {
    const sources = summaryOf(pointParts(caseOf('#225'))).sources.map((each) => each.source)
    expect(sources).toEqual(
      expect.arrayContaining([
        '総務省 国勢調査 地域メッシュ統計（e-Stat）',
        '総務省 令和7年国勢調査 小地域集計（基本単位区）と国勢調査 地域メッシュ統計（e-Stat）をもとに AI Database Map が作成',
        '国土数値情報 将来推計人口メッシュ（国土交通省 国土政策局・R6/H30推計）',
        '経済センサス‑活動調査 地域メッシュ統計（総務省・経済産業省／e-Stat）',
      ]),
    )
  })

  it('6 段でない半径（旭川 800m）も区域の値を出す（地点はその場で数える）', () => {
    const area = summaryOf(pointParts(caseOf('旭川'))).areas[0]
    expect(area?.kindJa).toBe('地点から 800m の円')
    expect(area?.areaKm2).toBe(2.01)
    expect(totalOf(area, 'population')?.lead).toMatchObject({
      year: 2025,
      value: caseOf('旭川').expected['pop_2025'],
    })
  })

  it('人の住む区画が無い円（羽田空港 300m）：人口・推計・年齢は出さず理由を言い、事業所・従業者は出す', () => {
    const area = summaryOf(pointParts(caseOf('羽田空港'))).areas[0]
    expect(area?.totals.map((total) => total.id)).toEqual(['establishments', 'employees'])
    expect(totalOf(area, 'employees')?.lead.valueJa).toBe('8,358 人')
    expect(area?.unavailableJa).toEqual([POINT_NO_RESIDENTS_JA])
  })

  it('区画が無い円（海の上 20km）：区域の値を出さず、0 人と言わずに理由を言う', () => {
    const response = summaryOf(pointParts(caseOf('潮岬の南の海')))
    expect(response.areas[0]?.totals).toEqual([])
    expect(response.areas[0]?.unavailableJa).toEqual([POINT_NO_RESIDENTS_JA, POINT_NO_BUSINESS_JA])
    expect(response.notesJa).not.toContain(POINT_TOTALS_NOTE_JA)
  })

  it('円の中に駅が無い地点は、分布が空で、そう言う（地点だけ・行政区域などは前のまま）', () => {
    const area = summaryOf(pointParts(caseOf('潮岬の南の海'), 0)).areas[0]
    expect(area?.stations.stats).toEqual([])
    expect(area?.unavailableJa).toEqual([
      POINT_NO_RESIDENTS_JA,
      POINT_NO_BUSINESS_JA,
      POINT_NO_STATIONS_JA,
    ])
    const town = summaryOf(parts(yokohama(), { stationCount: 0 })).areas[0]
    expect(town?.unavailableJa).not.toContain(POINT_NO_STATIONS_JA)
  })

  describe('2020 年より後に人が住んだ所（晴海・東京 2020 大会の選手村だった街区）', () => {
    const newTown = summaryOf(pointParts(caseOf('晴海（2020 年より後'))).areas[0]
    const around = summaryOf(pointParts(caseOf('晴海の外側'))).areas[0]

    it('500m：人口は 2025 年の 6,279 人。推計と年齢は出さず、「0 人」と言わずに無い理由を言う', () => {
      // 2020 年までの国勢調査か R6 の区画は 0（関数は 2025 年にだけ人のいる区画を数えない）
      expect(caseOf('晴海（2020 年より後').cells250).toBe(0)
      expect(newTown?.totals.map((total) => total.id)).toEqual([
        'population',
        'establishments',
        'employees',
      ])
      const population = totalOf(newTown, 'population')
      // 2020 年が 0 人なので増減は言えない（「+∞%」「—」も書かない）
      expect(population?.headlineJa).toBe('6,279 人（2025年）')
      expect(population?.points.map((point) => point.value)).toEqual([0, 0, 6279])
      expect(newTown?.unavailableJa).toEqual([
        MESH_UNAVAILABLE_JA,
        '将来推計人口と年齢（2020 年に人の住んでいた区画だけにある統計）は無い。',
      ])
      expect(JSON.stringify(newTown?.totals)).not.toMatch(/2050年 0 人|（2020年）→ 2050年/)
    })

    it('500m のカード：人口の 1 行だけ（「人の住む区画はありません」とも「2050年 0 人」とも言わない）', () => {
      if (newTown === undefined) throw new Error('要約が空')
      const card = pointCardAround(newTown)
      expect(card.lines.map((line) => [line.labelJa, line.valueJa, line.noteJa])).toEqual([
        ['人口', '6,279 人（2025年）', PROVISIONAL_JA],
      ])
      expect(card.emptyJa).toBeNull()
    })

    it('700m：2050 年の推計は「2020年比 +42.0%」なのに 2025 年の人口よりずっと少ない → 推計の土台が 2020 年だと断る', () => {
      expect(totalOf(around, 'population')?.lead.value).toBe(9093)
      const future = totalOf(around, 'populationFuture')
      expect(future?.headlineJa).toBe('2050年 994 人（推計・2020年比 +42.0%）')
      expect(future?.noteJa).toBe(
        '2020年の人口をもとにした推計で、2025年の人口は反映していません。',
      )
      if (around === undefined) throw new Error('要約が空')
      expect(
        pointCardAround(around).lines.find((line) => line.id === 'populationFuture')?.noteJa,
      ).toBe(FUTURE_BASE_NOTE_JA)
    })

    it('ふつうの街（日吉）・減る所（旭川）では、推計の断りを出さない（向きがそろっている）', () => {
      for (const name of ['#225', '日吉本町三丁目', '旭川', '波照間島', '東京駅']) {
        const area = summaryOf(pointParts(caseOf(name))).areas[0]
        expect(totalOf(area, 'populationFuture')?.noteJa, name).toBeNull()
        expect(area?.unavailableJa.join(''), name).not.toContain('2020 年に人の住んでいた区画')
      }
    })

    it('比べる：推計の無い地点は「—」。断りは、どのエリアのことかを添える', () => {
      const response = summaryOf(
        pointParts(caseOf('晴海の外側')),
        parts(yokohama()),
        pointParts(caseOf('晴海（2020 年より後')),
      )
      const rowOf = (label: string) =>
        response.comparison?.rows.find((row) => row.labelJa === label)?.cells
      expect(rowOf('人口（2025年）')).toEqual(['9,093 人', '3,750,952 人', '6,279 人'])
      expect(rowOf('将来推計人口（2050年）')).toEqual(['994 人', '3,537,253 人', '—'])
      expect(rowOf('生産年齢人口（2020年）')?.[2]).toBe('—')
      const notes = response.comparison?.notesJa ?? []
      expect(notes).toContain(`選んだ地点から 700m・選んだ地点から 500m：${PROVISIONAL_JA}`)
      expect(notes).toContain(`選んだ地点から 700m：${FUTURE_BASE_NOTE_JA}`)
    })
  })

  it('人口が 1 人に満たない円（関空 500m）は 1 人（数えた区画があるので 0 人も言える）', () => {
    const area = summaryOf(pointParts(caseOf('関西国際空港'))).areas[0]
    expect(totalOf(area, 'population')?.lead.value).toBe(1)
    expect(area?.unavailableJa).toEqual([MESH_UNAVAILABLE_JA])
  })

  it('円の値を数えていない材料（point が null）は、値を出さずにそう言う', () => {
    const area = summaryOf(parts(pointArea(caseOf('#225')), { stationCount: POINT_STATIONS }))
      .areas[0]
    expect(area?.totals).toEqual([])
    expect(area?.unavailableJa).toEqual([POINT_NOT_COUNTED_JA])
  })

  it('同じ半径の 2 つの地点を比べるときだけ、名前と題に緯度・経度を添える（札・題・見出しを長くしない）', () => {
    const response = summaryOf(pointParts(caseOf('#225')), pointParts(caseOf('日吉本町三丁目')))
    const names = [
      '選んだ地点から 1km（北緯 35.55・東経 139.642）',
      '選んだ地点から 1km（北緯 35.54986・東経 139.6375）',
    ]
    expect(response.areas.map((area) => [area.nameJa, area.labelJa])).toEqual(
      names.map((name) => [name, name]),
    )
    expect(response.comparison?.names).toEqual(names)
    expect(pointNameWithPlaceJa({ lon: 139.63750000001, lat: 35.549862 }, 1000)).toBe(
      '選んだ地点から 1km（北緯 35.54986・東経 139.6375）',
    )
  })

  it('半径の違う 2 つの地点・地点と市は、名前で分かれるので緯度・経度を添えない', () => {
    const near = caseOf('#225')
    const wide = { ...caseOf('旭川'), radiusM: 800 }
    const response = summaryOf(pointParts(near), pointParts(wide))
    expect(response.areas.map((area) => area.labelJa)).toEqual([
      '選んだ地点から 1km',
      '選んだ地点から 800m',
    ])
    expect(summaryOf(parts(yokohama()), pointParts(near)).comparison?.names).toEqual([
      '神奈川県横浜市',
      '選んだ地点から 1km',
    ])
  })
})

describe('町丁目の代表点から N m の要約（town:コード@m・2026-12-09・261208 §9・PR-5）', () => {
  /** 日吉本町三丁目の代表点（位置参照情報の点を小数 5 桁に丸めた点）から 1km。値は同じ点の地点の円と同じ。 */
  const HONCHO3 = caseOf('日吉本町三丁目')

  function townArea(
    nameJa = '日吉本町三丁目',
    municipalityJa = '横浜市港北区',
    code = '141090030003',
  ): ResolvedArea {
    return {
      type: 'point',
      ref: `town:${code}@${HONCHO3.radiusM}`,
      point: { lon: HONCHO3.lon, lat: HONCHO3.lat },
      withinM: HONCHO3.radiusM,
      town: { nameJa, municipalityJa },
    }
  }

  function townParts(area: ResolvedArea = townArea()): AreaSummaryParts {
    return parts(area, { point: circleOf(HONCHO3), stationCount: POINT_STATIONS })
  }

  it('名前は「日吉本町三丁目の代表点から 1km」・種類は「町丁目の代表点から 1km の円」。値は同じ点の地点の円と同じ', () => {
    const town = summaryOf(townParts()).areas[0]
    const point = summaryOf(pointParts(HONCHO3)).areas[0]
    expect(town).toMatchObject({
      ref: 'town:141090030003@1000',
      kind: 'point',
      kindJa: '町丁目の代表点から 1km の円',
      nameJa: '日吉本町三丁目の代表点から 1km',
      labelJa: '日吉本町三丁目の代表点から 1km',
    })
    expect(town?.totals).toEqual(point?.totals)
    expect(totalOf(town, 'population')?.headlineJa).toBe(
      '53,927 人（2025年）・2020→2025年で +5.2%（2015→2020年は +4.4%）',
    )
  })

  it('出典に位置参照情報（国土交通省）を足す（出典の表の形：source と license だけ）。地点の円には足さない', () => {
    const sources = summaryOf(townParts()).sources
    expect(sources.filter((each) => each.source.includes('位置参照情報'))).toEqual([
      { source: TOWN_SOURCE.source, license: TOWN_SOURCE.license },
    ])
    expect(TOWN_SOURCE.source.startsWith('位置参照情報 国土交通省')).toBe(true)
    expect(sources.map((each) => each.source)).toEqual(
      expect.arrayContaining(['総務省 国勢調査 地域メッシュ統計（e-Stat）']),
    )
    const point = summaryOf(pointParts(HONCHO3)).sources
    expect(point.some((each) => each.source.includes('位置参照情報'))).toBe(false)
  })

  it('同じ名前の町丁目を比べるときは市区町村を添える（緯度・経度ではなく）', () => {
    const yokohama = townArea('本町一丁目', '横浜市中区', '141040001001')
    const nagoya = townArea('本町一丁目', '名古屋市中区', '231060001001')
    const response = summaryOf(townParts(yokohama), townParts(nagoya))
    const names = [
      '本町一丁目（横浜市中区）の代表点から 1km',
      '本町一丁目（名古屋市中区）の代表点から 1km',
    ]
    expect(response.areas.map((area) => [area.nameJa, area.labelJa])).toEqual(
      names.map((name) => [name, name]),
    )
    expect(response.comparison?.names).toEqual(names)
  })

  it('名前の違う町丁目・町丁目と同じ点の地点は、名前で分かれるのでそのまま', () => {
    const tsunashima = townArea('綱島西一丁目', '横浜市港北区', '141090011001')
    expect(summaryOf(townParts(), townParts(tsunashima)).areas.map((area) => area.nameJa)).toEqual([
      '日吉本町三丁目の代表点から 1km',
      '綱島西一丁目の代表点から 1km',
    ])
    expect(summaryOf(townParts(), pointParts(HONCHO3)).areas.map((area) => area.nameJa)).toEqual([
      '日吉本町三丁目の代表点から 1km',
      '選んだ地点から 1km',
    ])
  })

  it('駅の絞り込みは代表点の座標と半径・色分けの名前は「日吉本町三丁目の代表点から 1km」', () => {
    const area = townArea()
    expect(stationFilterOf(area)).toEqual({
      near: { lon: 139.6375, lat: 35.54986, radiusM: 1000 },
    })
    expect(coloringAreaLabelJa(area)).toBe('日吉本町三丁目の代表点から 1km')
  })
})

describe('注記（地点の値の注記は、地点があるときだけ）', () => {
  it('どの注記にも「2025 年は無い」「2020 年まで」と書いていない（人口は全部のエリアが 2025 年まで）', () => {
    // 文をそのまま固定する（言葉の一部だけを見ると、「2025 年は無い…割り振った値は載せていない」でも通ってしまう）
    expect(POPULATION_YEAR_NOTE_JA).toBe(
      '人口の実績は 2025 年の国勢調査まで。市区町村・都道府県は公表値、沿線と駅の周りの 2025 年は、国勢調査の小地域の人口を当サイトで割り振った値（2025 年のメッシュは未公表）。',
    )
    expect(
      POINT_TOTALS_NOTE_JA.endsWith(
        '人口の 2025 年は、国勢調査の小地域の人口を当サイトで割り振った値（2025 年のメッシュは未公表）。',
      ),
    ).toBe(true)
    for (const note of [AREA_TOTALS_NOTE_JA, POINT_TOTALS_NOTE_JA, stationsNote(RADIUS)]) {
      expect(note).not.toMatch(/2020 年まで|年は無い/)
    }
    // 注意だけの ⚠（2025 年の人口の参考値）は除いていないので、「⚠ の値は除いた」とは言わない
    expect(stationsNote(RADIUS)).toContain('母数が小さいなどで不安定な値は除いて数えた')
    expect(stationsNote(RADIUS)).not.toContain('⚠')
    // 国のメッシュに置き換えてカタログの断りを外したら、この 2 つの文も外す（計画書 261222 §9.2）
    expect(entries.some((entry) => entry.provisionalJa !== null)).toBe(true)
  })

  it('地点だけ：地点の注記（市区町村の公表値・沿線の年の注記は付けない）', () => {
    expect(summaryOf(pointParts(caseOf('#225'))).notesJa).toEqual([
      POINT_TOTALS_NOTE_JA,
      PROJECTION_NOTE_JA,
      AGE_NOTE_JA,
      stationsNote(RADIUS),
    ])
  })

  it('地点と市：両方の注記と年の注記', () => {
    const notes = summaryOf(parts(yokohama()), pointParts(caseOf('#225'))).notesJa
    expect(notes.slice(0, 4)).toEqual([
      AREA_TOTALS_NOTE_JA,
      POINT_TOTALS_NOTE_JA,
      PROJECTION_NOTE_JA,
      POPULATION_YEAR_NOTE_JA,
    ])
  })

  it('地点の無い要約（市・駅から N m）は地点の注記を付けず、前と同じ順', () => {
    const near: ResolvedArea = {
      type: 'near',
      ref: 'near:竹橋#0@5000',
      origin: TAKEBASHI,
      withinM: 5000,
    }
    const circle = new Map(
      Object.entries(TAKEBASHI_5KM).map(([key, value]): [string, number] => [
        key.replace('_5km', ''),
        value,
      ]),
    )
    const notes = summaryOf(parts(yokohama()), parts(near, { circle })).notesJa
    expect(notes).not.toContain(POINT_TOTALS_NOTE_JA)
    expect(notes.slice(0, 3)).toEqual([
      AREA_TOTALS_NOTE_JA,
      PROJECTION_NOTE_JA,
      POPULATION_YEAR_NOTE_JA,
    ])
  })
})

describe('比べる（地点と市）', () => {
  it('どちらも 2025 年で比べる。割り振って作ったのは地点の値だと断る・地点に占める割合の行は付けない', () => {
    const comparison = summaryOf(parts(yokohama()), pointParts(caseOf('#225'))).comparison
    expect(comparison?.notesJa[0]).toBe(`選んだ地点から 1km：${PROVISIONAL_JA}`)
    expect(comparison?.rows.some((row) => row.labelJa.includes('占める割合'))).toBe(false)
    expect(comparison?.rows.find((row) => row.labelJa === '人口（2025年）')?.cells).toEqual([
      '3,750,952 人',
      '53,560 人',
    ])
    expect(comparison?.rows.find((row) => row.labelJa === '区域の値の作り方')?.cells).toEqual([
      '公表値',
      '地点の円の値（メッシュの按分）',
    ])
  })

  it('市と駅から N m も同じ（断りは駅の円に付く）', () => {
    const near: ResolvedArea = {
      type: 'near',
      ref: 'near:竹橋#0@5000',
      origin: TAKEBASHI,
      withinM: 5000,
    }
    const circle = new Map(
      Object.entries(TAKEBASHI_5KM).map(([key, value]): [string, number] => [
        key.replace('_5km', ''),
        value,
      ]),
    )
    const comparison = summaryOf(parts(yokohama()), parts(near, { circle })).comparison
    expect(comparison?.notesJa[0]).toBe(`竹橋から 5km：${PROVISIONAL_JA}`)
  })
})

describe('駅の絞り込みと色分けの名前', () => {
  it('地点の座標と半径で絞る（駅から N m と同じ述語）・色分けの名前は「選んだ地点から 1km」', () => {
    const area = pointArea(caseOf('#225'))
    expect(stationFilterOf(area)).toEqual({ near: { lon: 139.642, lat: 35.55, radiusM: 1000 } })
    expect(coloringAreaLabelJa(area)).toBe('選んだ地点から 1km')
  })
})

describe('地点のカードの「このまわり」（point-card・2026-12-09・PR-3）', () => {
  it('3 行まで：人口・高齢化率・将来の人口。値の文は要約の見出しのまま。作り方の断りは人口の値の下だけ', () => {
    const area = summaryOf(pointParts(caseOf('#225'))).areas[0]
    if (area === undefined) throw new Error('要約が空')
    expect(pointCardAround(area)).toEqual({
      lines: [
        {
          id: 'population',
          labelJa: '人口',
          valueJa: '53,560 人（2025年）・2020→2025年で +5.6%（2015→2020年は +8.0%）',
          noteJa: PROVISIONAL_JA,
        },
        {
          id: 'agingRate',
          labelJa: '高齢化率',
          valueJa: '17.7%（2020年）→ 27.6%（2050年・推計）',
          noteJa: null,
        },
        {
          id: 'populationFuture',
          labelJa: '将来の人口',
          valueJa: '2050年 54,378 人（推計・2020年比 +8.8%）',
          noteJa: null,
        },
      ],
      emptyJa: null,
    })
    for (const line of pointCardAround(area).lines) {
      expect(line.valueJa).toBe(area.totals.find((total) => total.id === line.id)?.headlineJa)
    }
  })

  it('人の住む区画が無い円（羽田空港 300m・海の上）は、値の代わりに 1 文（0 人と言わない）', () => {
    for (const name of ['羽田空港', '潮岬の南の海']) {
      const area = summaryOf(pointParts(caseOf(name))).areas[0]
      if (area === undefined) throw new Error('要約が空')
      expect(pointCardAround(area)).toEqual({ lines: [], emptyJa: POINT_CARD_EMPTY_JA })
    }
  })

  it('段の題はヘッダの半径（「このまわり（1km）」・6 段のどれでも）', () => {
    expect(pointAroundTitleJa(1000)).toBe('このまわり（1km）')
    expect(pointAroundTitleJa(500)).toBe('このまわり（500m）')
    expect(pointAroundTitleJa(20000)).toBe('このまわり（20km）')
  })
})

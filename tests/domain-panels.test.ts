import { describe, expect, it } from 'vitest'
import { type StationRow } from '@/shared/api'
import { buildStationDetail } from '@/domain/stations/presenter'
import {
  busPanels,
  employeePanels,
  establishmentPanels,
  formatPaxLatest,
  incomePanels,
  landPricePanels,
  passengerPanels,
  paxTrendPanel,
  populationPanels,
  salesPanels,
  stationCardPanel,
} from '@/domain/stations/panels'
import { entries } from '@/shared/catalog'
import { panelSchema } from '@/shared/protocol'
import { CATEGORY_COLORS } from '@/shared/constants'
import { KOSUGI_1KM, KOSUGI_STATION, KOSUGI_VALUES_1KM, ageRowsOf } from './fixtures/age-structure'

const station: StationRow = {
  grp: '東京#0',
  stationName: '東京',
  label: '東京',
  searchLabel: '東京（東京都）',
  prefecture: '東京都',
  municipality: '千代田区',
  lon: 139.767,
  lat: 35.681,
  nOp: 3,
  operators: '東日本旅客鉄道・東京地下鉄・東海旅客鉄道',
  paxLatest: 1262604,
  lpNearUse: '商業地',
  levelComplete: false,
}

const values = new Map<string, number>([
  ['pax_2011', 920144],
  ['pax_2020', 1000000],
  ['pax_2024', 1262604],
  ['rate_yoy', 7.3],
  ['rate_covid', -5.7],
  ['flag_yoy', 0],
  ['flag_covid', 1], // コロナ前後比の信頼性フラグが立つ
])

const detail = buildStationDetail(station, values)

describe('passengerPanels', () => {
  it('カード → 推移チャートの順で Panel[] を返す（UI/AI 同一配列）', () => {
    expect(passengerPanels(detail).map((panel) => panel.type)).toEqual([
      'stationCard',
      'trendChart',
    ])
  })

  it('駅カード：具体的な社名・最新乗降客・時系列欠損バッジ', () => {
    const card = stationCardPanel(detail)
    expect(card.stationName).toBe('東京')
    expect(card.prefecture).toBe('東京都')
    expect(card.operators).toBe('東日本旅客鉄道・東京地下鉄・東海旅客鉄道') // P5d の社名
    expect(card.paxLatest).toBe(1262604)
    expect(card.badges).toEqual([{ label: '乗降 時系列に欠損あり', level: 'warn' }])
  })

  it('社名欠損時は延べ社数にフォールバック、n_op も null なら null', () => {
    const withCount = stationCardPanel(buildStationDetail({ ...station, operators: null }, values))
    expect(withCount.operators).toBe('延べ3社')
    const noneCard = stationCardPanel(
      buildStationDetail({ ...station, nOp: null, operators: null, levelComplete: true }, values),
    )
    expect(noneCard.operators).toBeNull()
    expect(noneCard.badges).toEqual([])
  })

  it('推移チャート：年昇順の点・カテゴリ色・前年比/コロナ比 KPI（フラグ解決）', () => {
    const chart = paxTrendPanel(detail)
    expect(chart.title).toBe('乗降客数の推移')
    expect(chart.unit).toBe('人/日')
    expect(chart.format).toBe('int')
    expect(chart.series[0]?.color).toBe(CATEGORY_COLORS.passenger)
    expect(chart.series[0]?.points.map((point) => point.x)).toEqual([2011, 2020, 2024])
    expect(chart.series[0]?.points.at(-1)?.y).toBe(1262604)
    expect(chart.stats).toEqual([
      { label: '前年比', value: '+7.3%', flagged: false }, // flag_yoy = 0
      { label: 'コロナ前後比', value: '-5.7%', flagged: true }, // flag_covid = 1
    ])
  })

  it('生成した Panel はすべて Protocol スキーマに合致する', () => {
    for (const panel of passengerPanels(detail, 'compact')) {
      expect(() => panelSchema.parse(panel)).not.toThrow()
      expect(panel.size).toBe('compact')
    }
  })

  it('formatPaxLatest：int・人/日、欠損は em dash', () => {
    expect(formatPaxLatest(1262604)).toBe('1,262,604 人/日')
    expect(formatPaxLatest(null)).toBe('—')
  })
})

const popValues = new Map<string, number>([
  // 実績（pop）: 1km と 500m
  ['pop_2015_1km', 5000],
  ['pop_2020_1km', 6000],
  ['pop_2015_500m', 100],
  ['pop_2020_500m', 120],
  // R6推計（v2024）@1km
  ['pop_pred_2024_2020_1km', 5900],
  ['pop_pred_2024_2025_1km', 6100],
  // H30推計（v2018）@1km
  ['pop_pred_2018_2020_1km', 6500],
  ['pop_pred_2018_2025_1km', 6700],
  // 増減率：1km は非フラグ、500m は lowbase フラグ
  ['pop_gr_2020_2015_1km', 20],
  ['pop_lowbase_2015_1km', 0],
  ['pop_gr_2020_2015_500m', 20],
  ['pop_lowbase_2015_500m', 1],
  // H30 推計誤差（2020）@1km
  ['pop_err_2020_pred_2018_1km', 47.1],
  ['pop_lowbase_2020_1km', 0],
  // 秘匿メッシュ割合 @500m
  ['pop_2020_500m_hidden_ratio', 0.218],
])
const popDetail = buildStationDetail(station, popValues)

describe('populationPanels', () => {
  it('重ねチャート → 増減率ミニ表の順で返す', () => {
    expect(populationPanels(popDetail, 1000).map((panel) => panel.type)).toEqual([
      'trendChart',
      'statTable',
    ])
  })

  it('重ねチャート：実績（実線）＋R6/H30 推計（破線）の3系列', () => {
    const [chart] = populationPanels(popDetail, 1000)
    const trend = chart?.type === 'trendChart' ? chart : undefined
    expect(trend?.series.map((s) => s.label)).toEqual(['実績', 'R6推計', 'H30推計'])
    expect(trend?.series[0]?.dashed).toBeFalsy()
    expect(trend?.series[1]?.dashed).toBe(true)
    expect(trend?.series[2]?.dashed).toBe(true)
    expect(trend?.series[0]?.points).toEqual([
      { x: 2015, y: 5000 },
      { x: 2020, y: 6000 },
    ])
  })

  it('半径で系列が入れ替わる（再フェッチ不要の client 絞り）', () => {
    const [chart] = populationPanels(popDetail, 500)
    const trend = chart?.type === 'trendChart' ? chart : undefined
    expect(trend?.series[0]?.points).toEqual([
      { x: 2015, y: 100 },
      { x: 2020, y: 120 },
    ])
  })

  it('1km：H30 推計誤差を注記、lowbase なし・秘匿なし', () => {
    const [chart] = populationPanels(popDetail, 1000)
    const labels = chart?.type === 'trendChart' ? chart.flags.map((f) => f.label) : []
    expect(labels.some((l) => l.includes('H30推計は2020年実績を +47.1% 乖離'))).toBe(true)
    expect(labels.some((l) => l.includes('母数が小さく'))).toBe(false)
    expect(labels.some((l) => l.includes('秘匿'))).toBe(false)
  })

  it('500m：lowbase ⚠ と秘匿メッシュ割合の注記が出る', () => {
    const [chart, table] = populationPanels(popDetail, 500)
    const flags = chart?.type === 'trendChart' ? chart.flags : []
    expect(flags.some((f) => f.label.includes('母数が小さく') && f.level === 'warn')).toBe(true)
    expect(flags.some((f) => f.label.includes('秘匿・合算メッシュ割合 21.8%（2020年）'))).toBe(true)
    // 増減率ミニ表の行が lowbase でフラグ
    const rows = table?.type === 'statTable' ? table.rows : []
    expect(rows.find((r) => r.label === '2015→2020')?.flagged).toBe(true)
  })

  it('増減率ミニ表：yearBase→year ラベル・符号付き %', () => {
    const [, table] = populationPanels(popDetail, 1000)
    const rows = table?.type === 'statTable' ? table.rows : []
    expect(rows.find((r) => r.label === '2015→2020')).toEqual({
      label: '2015→2020',
      value: '+20.0%',
      flagged: false,
    })
  })

  it('生成した人口 Panel はすべて Protocol スキーマに合致', () => {
    for (const panel of populationPanels(popDetail, 500)) {
      expect(() => panelSchema.parse(panel)).not.toThrow()
    }
  })

  it('人口増減率の表は押すと開くに畳む（行は残す・D-5）', () => {
    const [, table] = populationPanels(popDetail, 1000)
    expect(table?.type === 'statTable' ? table.folded : undefined).toBe(true)
    expect(table?.type === 'statTable' ? table.rows.length : 0).toBe(1)
  })

  it('年齢別の人口のある駅：人口の推移 → 年齢別の人口 → 人口増減率（畳む）の順', () => {
    const detail = buildStationDetail(
      KOSUGI_STATION,
      new Map(Object.entries(KOSUGI_VALUES_1KM)),
      ageRowsOf(1000, KOSUGI_1KM),
    )
    const panels = populationPanels(detail, 1000)
    expect(
      panels.map((panel) =>
        panel.type === 'statTable'
          ? 'table'
          : panel.type === 'trendChart'
            ? panel.title
            : panel.type,
      ),
    ).toEqual(['人口の推移（実績・将来推計・1km圏）', '年齢別の人口（1km圏）', 'table'])
    for (const panel of panels) expect(() => panelSchema.parse(panel)).not.toThrow()
  })

  it('チャットの中（compact）でも人口増減率の表は畳んで出す（AI の要約がこのパネルから増減率を読む・D-5）', () => {
    const detail = buildStationDetail(
      KOSUGI_STATION,
      new Map(Object.entries(KOSUGI_VALUES_1KM)),
      ageRowsOf(1000, KOSUGI_1KM),
    )
    const panels = populationPanels(detail, 1000, 'compact')
    expect(panels.map((panel) => panel.type)).toEqual(['trendChart', 'trendChart', 'statTable'])
    const table = panels[2]
    expect(table?.type === 'statTable' ? table.folded : undefined).toBe(true)
    expect(table?.type === 'statTable' ? table.rows.length : 0).toBeGreaterThan(0)
    expect(populationPanels(popDetail, 1000, 'compact').map((panel) => panel.type)).toEqual([
      'trendChart',
      'statTable',
    ])
  })

  it('人口増減率の行が 1 つも無い駅・半径は、表を出さない（「人口増減率（0）」を畳んで見せない）', () => {
    const noGrowth = new Map([...popValues].filter(([key]) => !key.startsWith('pop_gr_')))
    for (const size of ['full', 'compact'] as const) {
      const panels = populationPanels(buildStationDetail(station, noGrowth), 1000, size)
      expect(panels.map((panel) => panel.type)).toEqual(['trendChart'])
    }
  })
})

/** 2025 年の人口（国のメッシュが出るまで、国勢調査の小地域の人口を割り振った値・2026-12-23・261222 PR-2）。 */
describe('populationPanels：2025 年の実績', () => {
  const PROVISIONAL = '2025年は国勢調査の小地域の人口を当サイトで割り振った値です'
  const values2025 = new Map<string, number>([
    ...popValues,
    ['pop_2025_1km', 6300],
    ['pop_gr_2025_2020_1km', 5],
    ['pop_gr_2025_2015_1km', 26],
    ['pop_2025_500m', 130],
  ])
  const trendOf = (values: ReadonlyMap<string, number>, radiusM: number) => {
    const [chart] = populationPanels(buildStationDetail(station, values), radiusM)
    if (chart?.type !== 'trendChart') throw new Error('推移の図が無い')
    return chart
  }

  it('実績の線は 2025 年まで。2025 年の点だけが作り方の補足を持つ（文末の「。」は無い・印は変えない）', () => {
    const [actual, r6, h30] = trendOf(values2025, 1000).series
    expect(actual?.points).toEqual([
      { x: 2015, y: 5000 },
      { x: 2020, y: 6000 },
      { x: 2025, y: 6300, note: PROVISIONAL },
    ])
    expect(actual).not.toHaveProperty('marker')
    // 推計の線の 2025 年には付けない（国の推計で、割り振った値ではない）
    for (const line of [r6, h30]) {
      expect(line?.points.some((point) => point.note !== undefined)).toBe(false)
    }
  })

  it('2025 年の値が無い駅・半径では、補足のある点も無い', () => {
    const without = new Map([...values2025].filter(([key]) => key !== 'pop_2025_1km'))
    expect(trendOf(without, 1000).series[0]?.points.map((point) => point.x)).toEqual([2015, 2020])
  })

  it('参考値の印の立っている駅だけ、図の下に ⚠ の 1 行（どの年の値かを言う・印の無い駅は今までどおり）', () => {
    const plain = trendOf(values2025, 1000).flags
    expect(plain.some((flag) => flag.label.includes('参考値です'))).toBe(false)
    const flagged = trendOf(new Map([...values2025, ['pop_pooled_2025_1km', 1]]), 1000).flags
    expect(flagged[0]).toEqual({
      label: '2025年の人口：この駅の周りは町の番号や区切りが変わったため、参考値です',
      level: 'warn',
    })
    expect(flagged.slice(1)).toEqual(plain)
    // ほかの半径の印では出さない
    const other = trendOf(new Map([...values2025, ['pop_pooled_2025_500m', 1]]), 1000).flags
    expect(other).toEqual(plain)
  })

  it('増減率の表：2020→2025 年の行が入り、⚠ は母数のフラグだけ（参考値の印では付けない）', () => {
    const values = new Map([...values2025, ['pop_pooled_2025_1km', 1]] as const)
    const [, table] = populationPanels(buildStationDetail(station, values), 1000)
    const rows = table?.type === 'statTable' ? table.rows : []
    expect(rows).toEqual([
      { label: '2015→2020', value: '+20.0%', flagged: false },
      { label: '2020→2025', value: '+5.0%', flagged: false },
      { label: '2015→2025', value: '+26.0%', flagged: false },
    ])
  })

  describe('増減率の表の年の組（D-6・2026-12-24）', () => {
    /** 1km の人口増減率の全部の組（15 組・カタログから）。値は「何番目か」にして、行と組の取り違えを見つける。 */
    const allPairs = entries.filter(
      ({ baseMetric, radiusM }) => baseMetric === 'pop_gr' && radiusM === 1000,
    )
    const rowsOf = (keys: readonly string[]) => {
      const values = new Map(keys.map((key, index) => [key, index + 1] as const))
      const [, table] = populationPanels(buildStationDetail(station, values), 1000)
      return table?.type === 'statTable' ? table.rows : []
    }

    it('続く 5 年の 6 行と、各年から 2025 年への 5 行（途中の年で終わる長い組は出さない）', () => {
      expect(allPairs).toHaveLength(15)
      expect(rowsOf(allPairs.map(({ key }) => key)).map((row) => row.label)).toEqual([
        '1995→2000',
        '2000→2005',
        '2005→2010',
        '2010→2015',
        '2015→2020',
        '2020→2025',
        '2015→2025',
        '2010→2025',
        '2005→2025',
        '2000→2025',
        '1995→2025',
      ])
    })

    it('行の値は、その組の値のまま（間引いても、ほかの組の値とずれない）', () => {
      const keys = allPairs.map(({ key }) => key)
      const valueOf = (year: number, yearBase: number): string => {
        const at = allPairs.findIndex((each) => each.year === year && each.yearBase === yearBase)
        return `+${at + 1}.0%`
      }
      for (const { label, value } of rowsOf(keys)) {
        const [yearBase = 0, year = 0] = label.split('→').map(Number)
        expect(value, label).toBe(valueOf(year, yearBase))
      }
    })

    it('2025 年の組が無い駅（2025 年の値が無い）は、前と同じ 9 行（2020 年がいちばん新しい年）', () => {
      const before = allPairs.filter(({ year }) => year !== 2025).map(({ key }) => key)
      expect(rowsOf(before).map((row) => row.label)).toEqual([
        '1995→2000',
        '2000→2005',
        '2005→2010',
        '2010→2015',
        '2015→2020',
        '2010→2020',
        '2005→2020',
        '2000→2020',
        '1995→2020',
      ])
    })
  })

  it('500m の秘匿の注意は、国のメッシュの最新の年（2020 年）のまま（2025 年の値に秘匿は無い）', () => {
    const labels = trendOf(values2025, 500).flags.map((flag) => flag.label)
    expect(labels).toContain('500m圏は秘匿・合算メッシュ割合 21.8%（2020年）')
  })
})

const p5cValues = new Map<string, number>([
  // 地価（lp_med は年次系列＝P5d。現在値バーは最新年 2026 を使う）
  ['lp_near_price', 37600000],
  ['lp_near_dist_m', 252],
  ['lp_med_2026_500m', 24400000],
  ['lp_med_2011_1km', 14750000],
  ['lp_med_2021_1km', 16700000],
  ['lp_med_2026_1km', 19050000],
  ['lp_med_2026_2km', 5540000],
  ['lp_gr_2026_2025_1km', 7.6],
  ['lp_gr_2026_2023_1km', 15.1],
  // バス
  ['bus_n_1km', 44],
  ['bus_n2010_1km', 41],
  ['bus_n_local_1km', 33],
  ['bus_n_hw_1km', 17],
  ['bus_gr_1km', 7.3],
  // 事業所・従業者
  ['estab_n_2012_1km', 13909],
  ['estab_n_2021_1km', 15375],
  ['emp_n_2012_1km', 451361],
  ['emp_n_2021_1km', 565228],
  ['estab_gr_2021_2012_1km', 10.5],
  ['emp_gr_2021_2012_1km', 25.2],
])
const p5cDetail = buildStationDetail(station, p5cValues)

describe('landPricePanels', () => {
  it('最寄カード（価格・用途・距離）＋半径別バー＋増減率表', () => {
    const panels = landPricePanels(p5cDetail, 1000)
    expect(panels.map((p) => p.type)).toEqual(['statTable', 'trendChart', 'barChart', 'statTable'])
  })

  it('中央値の推移：選択半径の年次折れ線（P5e）', () => {
    const line = landPricePanels(p5cDetail, 1000).find((p) => p.type === 'trendChart')
    const trend = line?.type === 'trendChart' ? line : undefined
    expect(trend?.unit).toBe('円/㎡')
    expect(trend?.series[0]?.points.map((pt) => pt.x)).toEqual([2011, 2021, 2026])
    expect(trend?.series[0]?.points.at(-1)?.y).toBe(19050000)
  })

  it('最寄の地価公示：円/㎡・用途・m', () => {
    const [near] = landPricePanels(p5cDetail, 1000)
    const rows = near?.type === 'statTable' ? near.rows : []
    expect(rows).toEqual([
      { label: '公示価格', value: '37,600,000 円/㎡', flagged: false },
      { label: '用途', value: '商業地', flagged: false },
      { label: '最寄地点まで', value: '252 m', flagged: false },
    ])
  })

  it('中央値バー：選択半径を emphasis（読み方の注記は置かない）', () => {
    const bar = landPricePanels(p5cDetail, 1000).find((p) => p.type === 'barChart')
    const bars = bar?.type === 'barChart' ? bar.bars : []
    expect(bars.map((b) => b.label)).toEqual(['500m', '1km', '2km'])
    expect(bars.find((b) => b.label === '1km')?.emphasis).toBe(true)
    expect(bars.find((b) => b.label === '500m')?.emphasis).toBe(false)
    // 「半径が大きいほど郊外を含み〜」の説明文は 260818 に削除した（値そのものを読ませる）
    expect(bar?.type === 'barChart' ? bar.note : undefined).toBeNull()
  })

  it('lp_med は年次系列：現在値バーは最新年（2026）を使う', () => {
    const bar = landPricePanels(p5cDetail, 1000).find((p) => p.type === 'barChart')
    const oneKm = bar?.type === 'barChart' ? bar.bars.find((b) => b.label === '1km') : undefined
    expect(oneKm?.value).toBe(19050000) // 2026（2011=14,750,000 ではない）
  })

  it('500m 圏は増減率が非対応 → 空＋注記（カタログ駆動フォールド）', () => {
    const table = landPricePanels(p5cDetail, 500).at(-1)
    expect(table?.type).toBe('statTable')
    if (table?.type === 'statTable') {
      expect(table.rows).toEqual([])
      expect(table.note).toContain('500m')
    }
  })
})

describe('busPanels', () => {
  it('2010→現在の2点折れ線（P5e）＋内訳・増減表', () => {
    const panels = busPanels(p5cDetail, 1000)
    expect(panels.map((p) => p.type)).toEqual(['trendChart', 'statTable'])
    const line = panels[0]
    if (line?.type === 'trendChart') {
      expect(line.series[0]?.points).toEqual([
        { x: 2010, y: 41 },
        { x: 2023, y: 44 },
      ])
    }
    const table = panels[1]
    if (table?.type === 'statTable') {
      expect(table.rows).toEqual([
        { label: '一般バス停', value: '33 箇所', flagged: false },
        { label: '高速バス停', value: '17 箇所', flagged: false },
        { label: '対2010年 増減率', value: '+7.3%', flagged: false },
      ])
    }
  })
})

describe('establishmentPanels / employeePanels（P5e で分離）', () => {
  it('事業所タブ：事業所数の折れ線＋事業所増減率（従業者は含まない）', () => {
    const panels = establishmentPanels(p5cDetail, 1000)
    expect(panels.map((p) => p.type)).toEqual(['trendChart', 'statTable'])
    const chart = panels[0]
    if (chart?.type === 'trendChart') expect(chart.unit).toBe('事業所')
    const table = panels[1]
    if (table?.type === 'statTable') {
      expect(table.title).toBe('事業所数 増減率')
      expect(table.rows).toEqual([{ label: '2012→2021', value: '+10.5%', flagged: false }])
    }
  })

  it('従業者タブ：従業者数（人）の折れ線＋従業者増減率', () => {
    const panels = employeePanels(p5cDetail, 1000)
    expect(panels.map((p) => p.type)).toEqual(['trendChart', 'statTable'])
    const chart = panels[0]
    if (chart?.type === 'trendChart') {
      expect(chart.unit).toBe('人')
      expect(chart.series[0]?.points.at(-1)?.y).toBe(565228)
    }
    const table = panels[1]
    if (table?.type === 'statTable') {
      expect(table.title).toBe('従業者数 増減率')
      expect(table.rows).toEqual([{ label: '2012→2021', value: '+25.2%', flagged: false }])
    }
  })
})

// --- 所得（260813・PR5 で駅詳細タブに載せた） ------------------------------
// 値は `data/derived/station_dataset.csv` の実測。テストが仕様書としても読めるようにする。

/** 東京（1km 圏に政令市なし・納税義務者は十分）。500m だけは分母が小さくフラグが立つ。 */
const incomeTokyo = buildStationDetail(
  station,
  new Map<string, number>([
    ['inc_pc_2015_1km', 614.9],
    ['inc_pc_2020_1km', 717.2],
    ['inc_pc_2025_1km', 921.3],
    ['inc_total_2025_1km', 28374],
    ['inc_gr_2025_2020_1km', 28.5],
    ['inc_gr_2025_2015_1km', 49.8],
    ['inc_lown_2015_1km', 0],
    ['inc_lown_2020_1km', 0],
    ['inc_lown_2025_1km', 0],
    ['inc_city_only_1km', 0],
    ['inc_pc_2025_500m', 1000.3],
    ['inc_lown_2025_500m', 1],
    ['inc_city_only_500m', 0],
    ['inc_pc_2025_2km', 963.9],
    ['inc_lown_2025_2km', 0],
    ['inc_city_only_2km', 0],
  ]),
)

describe('incomePanels（所得タブ）', () => {
  it('推移チャート → 半径別バー → 総額 → 1人当たり増減率の順で返す（UI/AI 同一配列）', () => {
    expect(incomePanels(incomeTokyo, 1000).map((panel) => panel.type)).toEqual([
      'trendChart',
      'barChart',
      'statTable',
      'statTable',
    ])
  })

  it('推移：3 年度の折れ線＋「最新年度」「全国中央値比」の KPI', () => {
    const chart = incomePanels(incomeTokyo, 1000)[0]
    if (chart?.type !== 'trendChart') throw new Error('trendChart ではない')
    expect(chart.title).toBe('1人当たり課税対象所得の推移（1km圏）')
    expect(chart.unit).toBe('万円/人')
    expect(chart.category).toBe('income')
    expect(chart.series[0]?.color).toBe(CATEGORY_COLORS.income)
    expect(chart.series[0]?.points).toEqual([
      { x: 2015, y: 614.9 },
      { x: 2020, y: 717.2 },
      { x: 2025, y: 921.3 },
    ])
    // 全国の市区町村中央値 309.9 万円との比（921.3 / 309.9 − 1 = +197.3%）
    expect(chart.stats).toEqual([
      { label: '2025年度', value: '921.3', flagged: false },
      { label: '全国の市区町村中央値比', value: '+197.3%', flagged: false },
    ])
    expect(chart.flags).toEqual([]) // 低分母でないので警告なし
  })

  it('半径別バー：選択半径を強調し、低分母の半径には ⚠ が付く', () => {
    const bar = incomePanels(incomeTokyo, 1000)[1]
    if (bar?.type !== 'barChart') throw new Error('barChart ではない')
    expect(bar.bars).toEqual([
      { label: '500m', value: 1000.3, formatted: '1,000.3', flagged: true, emphasis: false },
      { label: '1km', value: 921.3, formatted: '921.3', flagged: false, emphasis: true },
      { label: '2km', value: 963.9, formatted: '963.9', flagged: false, emphasis: false },
    ])
    // 「半径が大きいほど周辺の市区町村が混ざり〜」の説明文は 260818 に削除した
    expect(bar.note).toBeNull()
  })

  // 総額（規模）と 1 人当たりの増減率は主語が違うので表を分け、主語は表題・行は年次にする（260816）。
  it('総額：規模だけの表（最新年度 1 行・百万円）', () => {
    const table = incomePanels(incomeTokyo, 1000)[2]
    if (table?.type !== 'statTable') throw new Error('statTable ではない')
    expect(table.title).toBe('課税対象所得 総額（1km圏）')
    expect(table.rows).toEqual([{ label: '2025年度', value: '28,374 百万円', flagged: false }])
  })

  it('増減率：1人当たりの 5年/10年（表題に主語・行は年次）', () => {
    const table = incomePanels(incomeTokyo, 1000)[3]
    if (table?.type !== 'statTable') throw new Error('statTable ではない')
    expect(table.title).toBe('1人当たり課税対象所得 増減率（1km圏）')
    expect(table.rows).toEqual([
      { label: '2020→2025', value: '+28.5%', flagged: false },
      { label: '2015→2025', value: '+49.8%', flagged: false },
    ])
  })

  it('注記：所得の定義と按分は常に出し、政令市のときだけ粒度の 1 文が増える', () => {
    // 注記はタブ全体に効くので、表が 2 つでも最後の 1 つにだけ付く（重複させない）。
    const panels = incomePanels(incomeTokyo, 1000)
    const plain = panels.at(-1)
    if (plain?.type !== 'statTable') throw new Error('statTable ではない')
    expect(plain.note).toContain('給与収入ではなく給与所得控除後')
    expect(plain.note).toContain('15〜64歳人口で按分')
    expect(plain.note).not.toContain('政令指定都市')
    const total = panels[2]
    if (total?.type !== 'statTable') throw new Error('statTable ではない')
    expect(total.note).toBeNull()

    // 横浜（1km 圏の納税義務者の過半が横浜市＝市全体の平均）。inc_total の notice で解決する。
    const yokohama = buildStationDetail(
      station,
      new Map<string, number>([
        ['inc_pc_2025_1km', 463.7],
        ['inc_total_2025_1km', 123965],
        ['inc_lown_2025_1km', 0],
        ['inc_city_only_1km', 1],
      ]),
    )
    // 増減率のデータが無い駅では表は総額だけ。それでも注記は最後の表に必ず出る。
    const noted = incomePanels(yokohama, 1000).at(-1)
    if (noted?.type !== 'statTable') throw new Error('statTable ではない')
    expect(noted.title).toBe('課税対象所得 総額（1km圏）')
    expect(noted.note).toContain('政令指定都市')
  })

  it('低分母：桜田門のように分母が小さい駅は 1人当たりに警告と ⚠ が付く', () => {
    // 皇居まわりで住民がほとんどいないため 1,376 万円と暴れる。値は消さず注意を促す。
    const sakuradamon = buildStationDetail(
      station,
      new Map<string, number>([
        ['inc_pc_2025_1km', 1376.1],
        ['inc_total_2025_1km', 10113],
        ['inc_lown_2025_1km', 1],
        ['inc_city_only_1km', 0],
      ]),
    )
    const chart = incomePanels(sakuradamon, 1000)[0]
    if (chart?.type !== 'trendChart') throw new Error('trendChart ではない')
    expect(chart.flags).toEqual([{ label: '納税義務者が少なく1人当たりは参考値', level: 'warn' }])
    expect(chart.stats?.[0]?.flagged).toBe(true)
  })

  it('データが無い駅では空配列（タブは「データがありません」を出す）', () => {
    expect(incomePanels(detail, 1000)).toEqual([])
  })
})

// --- 売上（260816・PR3 でカタログ／ドメインに載せた） ----------------------
// 値は `data/derived/station_dataset.csv` の吉祥寺（1km／500m／2km）実測。

const salesKichijoji = buildStationDetail(
  station,
  new Map<string, number>([
    ['sales_dest_2016_1km', 2591.9],
    ['sales_dest_2021_1km', 1902.3],
    ['sales_retail_2016_1km', 1762.6],
    ['sales_retail_2021_1km', 1469.2],
    ['sales_food_2016_1km', 423.3],
    ['sales_food_2021_1km', 263.3],
    ['sales_leisure_2016_1km', 406.0],
    ['sales_leisure_2021_1km', 169.9],
    ['sales_dest_gr_2021_2016_1km', -26.6],
    ['sales_lown_2016_1km', 0],
    ['sales_lown_2021_1km', 0],
    ['emp_dest_gr_2021_2016_1km', -11.2],
    ['emp_trade_gr_2021_2016_1km', -2.2],
    ['emp_food_gr_2021_2016_1km', -22.4],
    ['emp_life_gr_2021_2016_1km', -7.4],
    ['sales_dest_2021_500m', 1323.4],
    ['sales_lown_2021_500m', 0],
    ['sales_dest_2021_2km', 3450.3],
    ['sales_lown_2021_2km', 0],
  ]),
)

describe('salesPanels（売上タブ）', () => {
  it('積み上げ推移 → 半径別バー → 産業別従業者の増減率の順で返す（UI/AI 同一配列）', () => {
    expect(salesPanels(salesKichijoji, 1000).map((panel) => panel.type)).toEqual([
      'trendChart',
      'barChart',
      'statTable',
    ])
  })

  it('推移：3 業種の積み上げ（stacked）＋「合計」「前回調査比」の KPI', () => {
    const chart = salesPanels(salesKichijoji, 1000)[0]
    if (chart?.type !== 'trendChart') throw new Error('trendChart ではない')
    expect(chart.title).toBe('目的地としての売上（1km圏）')
    expect(chart.unit).toBe('億円')
    expect(chart.category).toBe('sales')
    expect(chart.stacked).toBe(true)
    expect(chart.series.map((series) => series.label)).toEqual(['小売', '飲食・宿泊', '娯楽ほか'])
    expect(chart.series[0]?.color).toBe(CATEGORY_COLORS.sales)
    expect(chart.series[0]?.points).toEqual([
      { x: 2016, y: 1762.6 },
      { x: 2021, y: 1469.2 },
    ])
    // 棒の上に描く合計は「内訳の丸め和」ではなく目的地計そのもの。
    // 1,469.2 + 263.3 + 169.9 = 1,902.4 だが、正しい合計は 1,902.3（docs/sales.md §4.5）。
    expect(chart.totals).toEqual([
      { x: 2016, y: 2591.9 },
      { x: 2021, y: 1902.3 },
    ])
    expect(chart.stats).toEqual([
      { label: '2021年調査 合計', value: '1,902.3 億円', flagged: false },
      { label: '2016年調査比', value: '-26.6%', flagged: false },
    ])
    // 注意書きは「該当するときだけ」出す。この駅はどのフラグも立たないので空
    // （売上の対象期間の注記は、タブ末尾の statTable の note に残している・260818）。
    expect(chart.flags).toEqual([])
  })

  it('半径別バー：最新調査・選択半径を強調（注記は置かない）', () => {
    const bar = salesPanels(salesKichijoji, 1000)[1]
    if (bar?.type !== 'barChart') throw new Error('barChart ではない')
    expect(bar.title).toBe('目的地としての売上（半径別・2021年調査）')
    expect(bar.note).toBeNull()
    expect(bar.bars).toEqual([
      { label: '500m', value: 1323.4, formatted: '1,323.4', flagged: false, emphasis: false },
      { label: '1km', value: 1902.3, formatted: '1,902.3', flagged: false, emphasis: true },
      { label: '2km', value: 3450.3, formatted: '3,450.3', flagged: false, emphasis: false },
    ])
  })

  it('従業者の増減率：マス（3業種計）→ 内訳の順・実測なので推計の注記と区別する', () => {
    const table = salesPanels(salesKichijoji, 1000)[2]
    if (table?.type !== 'statTable') throw new Error('statTable ではない')
    expect(table.title).toBe('産業別の従業者数 増減率（実測・2016→2021年・1km圏）')
    expect(table.rows).toEqual([
      { label: '3業種計', value: '-11.2%', flagged: false },
      { label: '卸売・小売', value: '-2.2%', flagged: false },
      { label: '宿泊・飲食', value: '-22.4%', flagged: false },
      { label: '生活関連・娯楽', value: '-7.4%', flagged: false },
    ])
    expect(table.note).toContain('売上は推計値')
    expect(table.note).toContain('卸売を含まず')
    expect(table.note).toContain('2021年の小売は個人経営分')
  })

  it('増減率だけが信頼できない駅（娯楽の集計定義が年で揃わない）にも警告が出る', () => {
    // 水準は動かさず、増減率だけ sales_gr_unrel で守る（docs/sales.md §12-9）。
    // ユニバーサルシティのように「水準は妥当だが 2 年が同じ定義で比べられない」駅が該当する。
    const asymmetric = buildStationDetail(
      station,
      new Map<string, number>([
        ['sales_dest_2016_1km', 330.7],
        ['sales_dest_2021_1km', 1667.2],
        ['sales_leisure_2021_1km', 1463.5],
        ['sales_dest_gr_2021_2016_1km', 404.1],
        ['sales_lown_2016_1km', 0],
        ['sales_lown_2021_1km', 0],
        ['sales_asym_1km', 1],
        ['sales_gr_unrel_1km', 1],
      ]),
    )
    const chart = salesPanels(asymmetric, 1000)[0]
    if (chart?.type !== 'trendChart') throw new Error('trendChart ではない')
    // 水準の警告は出ない（低分母ではない）／増減率の警告だけが出る
    expect(chart.flags).toHaveLength(1)
    expect(chart.flags[0]).toEqual({
      label: '増減率は参考値（分母が小さい、または娯楽の集計定義が年で揃わない）',
      level: 'warn',
    })
    expect(chart.stats?.[0]?.flagged).toBe(false) // 合計（水準）は無印
    expect(chart.stats?.[1]?.flagged).toBe(true) // 増減率に ⚠
  })

  it('低分母：対象従業者が 50 人未満の駅は警告と ⚠ が付く（値は消さない）', () => {
    const tiny = buildStationDetail(
      station,
      new Map<string, number>([
        ['sales_dest_2016_1km', 0.9],
        ['sales_dest_2021_1km', 3.2],
        ['sales_retail_2021_1km', 2.6],
        ['sales_dest_gr_2021_2016_1km', 255.6],
        ['sales_lown_2016_1km', 1],
        ['sales_lown_2021_1km', 1],
        ['sales_gr_unrel_1km', 1], // 低分母は合成フラグにも入る
      ]),
    )
    const chart = salesPanels(tiny, 1000)[0]
    if (chart?.type !== 'trendChart') throw new Error('trendChart ではない')
    expect(chart.flags[0]).toEqual({
      label: '半径内の対象従業者が少なく推計は参考値',
      level: 'warn',
    })
    expect(chart.stats?.[0]?.flagged).toBe(true)
    expect(chart.stats?.[1]?.flagged).toBe(true) // 増減率も合成フラグで ⚠
  })

  it('データが無い駅では空配列（タブは「データがありません」を出す）', () => {
    expect(salesPanels(detail, 1000)).toEqual([])
  })
})

describe('P5c/P5e パネルは Protocol スキーマに合致', () => {
  it('地価・バス・事業所・従業者・所得・売上すべて parse できる', () => {
    const all = [
      ...landPricePanels(p5cDetail, 1000),
      ...busPanels(p5cDetail, 1000),
      ...establishmentPanels(p5cDetail, 1000),
      ...employeePanels(p5cDetail, 1000),
      ...incomePanels(incomeTokyo, 1000),
      ...salesPanels(salesKichijoji, 1000),
    ]
    for (const panel of all) expect(() => panelSchema.parse(panel)).not.toThrow()
  })
})

/**
 * よく行く場所の**地図と札の組み立て**（純関数の部分・2026-12-12・不動産 PR-4・計画書 261210 §5.2〜§5.4）。
 *
 * - 色分けの印：上限より高い駅は「6,000 万円より高い」（段の色で描かない）・添え書き・起点からの距離（同心円が 1 つのときだけ）
 * - 同心円の層：円ごとの線・円の上の「10km」・起点（同じ起点は 1 回）・寄せる範囲はいちばん外の円・起点の菱形の画像
 * - 札：近い順の条件と「一覧 ›」の図（同じ条件・⚠ も含める）・見出し・半径の選択肢・携帯の引き出しを出すか
 * - 図の URL：ランキングの範囲と近い順の往復（近い順は起点と組でだけ・読めない範囲は捨てる・ほかの図は範囲を残さない）
 */

import { createLoader, createSerializer } from 'nuqs'
import { describe, expect, it } from 'vitest'
import { coloredStationLinesJa, coloredStations } from '@/domain/style/coloring'
import { type StationClassesResponse } from '@/shared/area-summary'
import { destinationPoint } from '@/shared/geodesic'
import { originDiamondImage, ringFeatures } from '@/components/map/ringsSource'
import { ORIGIN_FILL, ringsBounds } from '@/domain/style/rings'
import { nearListFigure, nearListUrl } from '@/components/coloring/useNearList'
import { nearListHeadingJa } from '@/components/coloring/OriginList'
import { radiusOptions } from '@/components/coloring/OriginConditions'
import { originSheetShown } from '@/components/coloring/originPlacement'
import {
  DEFAULT_SCATTER_FIGURE,
  FIGURE_PARSERS,
  figureFromUrl,
  figureToUrl,
  type Figure,
  type RankingFigure,
} from '@/components/figure/url'
import { rankingResponseSchema } from '@/shared/api'

const OTEMACHI = { grp: '大手町#1', labelJa: '大手町', lon: 139.764186, lat: 35.685174 }
const RINGS_30KM = {
  area: 'near:大手町#1@30000',
  origin: OTEMACHI,
  radiiM: [10000, 20000, 30000],
  labelsJa: ['10km', '20km', '30km'],
}

/** 大手町から 30km・上限 6,000 万円の色分けの応答（段は 2 つだけの小さな形）。 */
const RESPONSE: StationClassesResponse = {
  areas: ['near:大手町#1@30000'],
  areaLabelsJa: ['大手町から 30km'],
  legend: {
    metricKey: 'condo70',
    titleJa: '中古マンションの取引価格（70㎡換算）',
    unit: '万円',
    scheme: 'sequential',
    classes: [
      { index: 0, color: '#c7e9b4', lower: null, upper: 6000, labelJa: '6,000 万円未満', count: 1 },
      { index: 1, color: '#225ea8', lower: 6000, upper: null, labelJa: '6,000 万円以上', count: 1 },
    ],
    flagged: { color: '#9ca3af', labelJa: '参考値（⚠）', count: 1 },
    missingCount: 0,
    meaningJa: null,
    sourceJa: '国土交通省 不動産情報ライブラリ',
    reasonJa: null,
  },
  stations: [
    {
      grp: '大島#0',
      cls: 0,
      value: 5328.4,
      valueJa: '5,330 万円',
      noteJa: '208件・平均築31.0年',
      distanceJa: '6.4km',
    },
    {
      grp: '木場#0',
      cls: 1,
      value: 6998.1,
      valueJa: '7,000 万円',
      aboveMax: true,
      noteJa: '159件・平均築26.9年',
      distanceJa: '4.3km',
    },
    { grp: '荒川区役所前#0', cls: null, value: 5779.2, valueJa: '5,780 万円', distanceJa: '5.9km' },
  ],
  limit: {
    max: 6000,
    labelJa: '6,000 万円以下',
    aboveLabelJa: '6,000 万円より高い',
    withinCount: 2,
    aboveCount: 1,
  },
  rings: [RINGS_30KM],
}

describe('色分けの印：上限・添え書き・起点からの距離', () => {
  const stations = coloredStations(RESPONSE)
  const byGrp = new Map(stations.map((station) => [station.grp, station]))

  it('上限より高い駅だけ「6,000 万円より高い」を持つ（段の色は持ったまま・描く側が灰色にする）', () => {
    expect(byGrp.get('木場#0')).toMatchObject({
      aboveLabelJa: '6,000 万円より高い',
      color: '#225ea8',
    })
    expect(byGrp.get('大島#0')).not.toHaveProperty('aboveLabelJa')
  })

  it('ホバーの行：値と段（上限より高い駅は上限の言い方）・添え書き・「大手町から 6.4km（直線）」', () => {
    expect(coloredStationLinesJa(byGrp.get('大島#0') ?? stations[0]!)).toEqual([
      '5,330 万円・6,000 万円未満',
      '208件・平均築31.0年',
      '大手町から 6.4km（直線）',
    ])
    expect(coloredStationLinesJa(byGrp.get('木場#0') ?? stations[0]!)).toEqual([
      '7,000 万円・6,000 万円より高い',
      '159件・平均築26.9年',
      '大手町から 4.3km（直線）',
    ])
    // 添え書きの無い ⚠ の駅：参考値と距離
    expect(coloredStationLinesJa(byGrp.get('荒川区役所前#0') ?? stations[0]!)).toEqual([
      '5,780 万円・参考値（⚠）',
      '大手町から 5.9km（直線）',
    ])
  })

  it('同心円が 2 つ（起点が 2 つ）なら、どの起点からかが決まらないので距離を書かない', () => {
    const two = { ...RESPONSE, rings: [RINGS_30KM, { ...RINGS_30KM, area: 'near:横浜#0@30000' }] }
    expect(coloredStations(two).every((station) => station.distanceJa === undefined)).toBe(true)
  })

  it('上限も同心円も無い応答の印は、以前と同じ形', () => {
    const { limit: _limit, rings: _rings, ...plain } = RESPONSE
    const bare = {
      ...plain,
      stations: plain.stations.map(({ grp, cls, value, valueJa }) => ({
        grp,
        cls,
        value,
        valueJa,
      })),
    }
    expect(coloredStations(bare)[0]).toEqual({
      grp: '大島#0',
      kind: 'class',
      color: '#c7e9b4',
      classLabelJa: '6,000 万円未満',
      valueJa: '5,330 万円',
    })
  })
})

describe('同心円の層', () => {
  const { lines, labels, origins } = ringFeatures([RINGS_30KM])

  it('円ごとに閉じた線（楕円体の上の同じ距離）・半径を属性に', () => {
    expect(lines.features.map((feature) => feature.properties?.radiusM)).toEqual([
      10000, 20000, 30000,
    ])
    const ring = lines.features[2]?.geometry.coordinates ?? []
    expect(ring[0]).toEqual(ring.at(-1))
    const north = destinationPoint(OTEMACHI, 0, 30000)
    expect(ring[0]?.[0]).toBeCloseTo(north.lon, 9)
    expect(ring[0]?.[1]).toBeCloseTo(north.lat, 9)
  })

  it('円の言い方は円の上（北）に', () => {
    expect(labels.features.map((feature) => feature.properties?.labelJa)).toEqual([
      '10km',
      '20km',
      '30km',
    ])
    const top = labels.features[0]?.geometry.coordinates
    const north = destinationPoint(OTEMACHI, 0, 10000)
    expect(top).toEqual([north.lon, north.lat])
  })

  it('起点は 1 つ（同じ起点の円が 2 つでも 1 回）・名前を持つ', () => {
    expect(origins.features).toHaveLength(1)
    expect(origins.features[0]?.properties).toEqual({ grp: '大手町#1', labelJa: '大手町' })
    expect(ringFeatures([RINGS_30KM, RINGS_30KM]).origins.features).toHaveLength(1)
  })

  it('寄せる範囲はいちばん外の円（30km）が入る範囲。円が無ければ null', () => {
    const box = ringsBounds([RINGS_30KM])
    if (box === null) throw new Error('範囲が無い')
    const [west, south, east, north] = box
    expect(north).toBeCloseTo(destinationPoint(OTEMACHI, 0, 30000).lat, 6)
    expect(south).toBeCloseTo(destinationPoint(OTEMACHI, 180, 30000).lat, 6)
    expect(east).toBeCloseTo(destinationPoint(OTEMACHI, 90, 30000).lon, 3)
    expect(west).toBeCloseTo(destinationPoint(OTEMACHI, 270, 30000).lon, 3)
    expect(ringsBounds([])).toBeNull()
  })

  it('起点の菱形の画像：中を抜いた枠（中の穴と外は透明・枠は slate-900・枠の両側は白い縁）。上下左右に対称', () => {
    const image = originDiamondImage()
    const at = (x: number, y: number): number[] => {
      const offset = (y * image.width + x) * 4
      return [...image.data.slice(offset, offset + 4)]
    }
    // 2 倍の画素：穴は中心から縦＋横 17 まで・白い縁 17〜19・枠 19〜24・白い縁 24〜27（画像は 56×56・中心 28）。
    const center = image.width / 2
    const dark = [0x0f, 0x17, 0x2a, 255]
    const white = [255, 255, 255, 255]
    expect(image.width).toBe(56)
    expect(image.data).toHaveLength(image.width * image.height * 4)
    // 中の穴（色分けの点が見える）と外は透明
    expect(at(center, center)[3]).toBe(0)
    expect(at(center + 10, center)[3]).toBe(0)
    expect(at(0, 0)[3]).toBe(0)
    expect(at(image.width - 1, image.height - 1)[3]).toBe(0)
    // 右の頂点へ向かって：内の白い縁 → 黒い枠 → 外の白い縁
    expect(at(center + 17, center)).toEqual(white)
    expect(at(center + 21, center)).toEqual(dark)
    expect(at(center + 25, center)).toEqual(white)
    // 斜めも菱形の辺の上が枠（円ではない：中心から斜めに 10.5 ずつ＝縦＋横 21 は枠、直線の距離 14.8 なら穴になる）
    expect(at(center + 10, center + 10)).toEqual(dark)
    expect(at(center - 11, center - 11)).toEqual(dark)
    // 上下左右に対称（画素の中心は +0.5 なので、左右は 1 ずれた画素どうし）
    expect(at(center - 22, center)).toEqual(at(center + 21, center))
    expect(at(center, center - 22)).toEqual(at(center, center + 21))
    expect(ORIGIN_FILL).toBe('#0f172a')
  })
})

describe('札：近い順と一覧', () => {
  const query = { metricKey: 'condo70', grp: '大手町#1', withinM: 30000, max: 6000 }

  it('「一覧 ›」は同じ条件の順位表（近い順・⚠ も含める・上限つき）', () => {
    const figure = nearListFigure(query)
    expect(figure).toMatchObject({
      kind: 'ranking',
      metricKey: 'condo70',
      near: { grp: '大手町#1', radiusM: 30000 },
      excludeLowN: false,
      sort: 'distance',
      max: 6000,
      prefectures: [],
      lines: [],
    })
    expect(nearListFigure({ ...query, max: null })).not.toHaveProperty('max')
  })

  it('先頭の 3 駅を引く URL（一覧と同じ条件・件数だけ 3）', () => {
    const url = new URL(nearListUrl(query), 'https://example.test')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      metric: 'condo70',
      order: 'desc',
      limit: '3',
      offset: '0',
      nearStation: '大手町#1',
      withinM: '30000',
      max: '6000',
      sort: 'distance',
    })
    expect(nearListUrl({ ...query, max: null })).not.toContain('max=')
  })

  it('見出し：「6,000 万円以下 424 駅（近い順）」・上限が無ければ「値のある 748 駅（近い順）」', () => {
    const base = {
      metric: { key: 'condo70', labelJa: '70㎡換算', unit: '万円' },
      prefectures: [],
      operatorLabels: [],
      order: 'desc',
      offset: 0,
      rows: [],
    }
    const limited = rankingResponseSchema.parse({
      ...base,
      total: 424,
      bounds: { min: null, max: 6000, labelJa: '6,000 万円以下' },
      outOfBoundsCount: 324,
    })
    expect(nearListHeadingJa(limited)).toBe('6,000 万円以下 424 駅（近い順）')
    expect(nearListHeadingJa(rankingResponseSchema.parse({ ...base, total: 1748 }))).toBe(
      '値のある 1,748 駅（近い順）',
    )
  })

  it('半径の選択肢は 10・20・30・50km。いまの半径が違えば（AI の 5km）それも小さい順に並べる', () => {
    expect(radiusOptions(30000)).toEqual([10000, 20000, 30000, 50000])
    expect(radiusOptions(5000)).toEqual([5000, 10000, 20000, 30000, 50000])
    expect(radiusOptions(25000)).toEqual([10000, 20000, 25000, 30000, 50000])
  })

  it('携帯の引き出しは、よく行く場所の色分けで、チャットも地点のカードも開いていないときだけ', () => {
    const base = { isDesktop: false, origin: true, chatOpen: false, pointOpen: false }
    expect(originSheetShown(base)).toBe(true)
    expect(originSheetShown({ ...base, isDesktop: true })).toBe(false)
    expect(originSheetShown({ ...base, origin: false })).toBe(false)
    expect(originSheetShown({ ...base, chatOpen: true })).toBe(false)
    expect(originSheetShown({ ...base, pointOpen: true })).toBe(false)
  })
})

describe('図の URL：ランキングの範囲と近い順', () => {
  const serialize = createSerializer(FIGURE_PARSERS)
  const load = createLoader(FIGURE_PARSERS)
  const roundTrip = (figure: Figure): Figure | null =>
    figureFromUrl(load(serialize(figureToUrl(figure))))
  const listFigure: RankingFigure = nearListFigure({
    metricKey: 'condo70',
    grp: '大手町#1',
    withinM: 30000,
    max: 6000,
  })

  it('範囲と近い順が往復する（「一覧 ›」の図をリロード・戻る・共有で開き直せる）', () => {
    expect(roundTrip(listFigure)).toEqual(listFigure)
    const url = decodeURIComponent(serialize(figureToUrl(listFigure)))
    expect(url).toContain('figMax=6000')
    expect(url).toContain('figSort=distance')
    expect(url).toContain('figLowN=false')
  })

  it('下限・小数も往復する', () => {
    const figure: RankingFigure = { ...listFigure, min: 3000.5, max: 6000 }
    expect(roundTrip(figure)).toEqual(figure)
  })

  it('近い順は起点と組でだけ（起点の無い URL は値の順で開く）・読めない範囲は「範囲なし」', () => {
    expect(figureFromUrl(load('?fig=ranking&figSort=distance'))).not.toHaveProperty('sort')
    const broken = figureFromUrl(load('?fig=ranking&figMax=abc&figMin=x'))
    expect(broken).not.toHaveProperty('max')
    expect(broken).not.toHaveProperty('min')
  })

  it('散布・エリアの図を開くと、前のランキングの範囲を URL に残さない', () => {
    const scatter = figureToUrl(DEFAULT_SCATTER_FIGURE)
    expect([scatter.figMin, scatter.figMax, scatter.figSort]).toEqual([null, null, null])
    const area = figureToUrl({ kind: 'area', areas: ['muni:14100'], radiusM: 1000, colorBy: null })
    expect([area.figMin, area.figMax, area.figSort]).toEqual([null, null, null])
  })
})

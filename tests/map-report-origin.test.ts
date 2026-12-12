/**
 * 地図のレポート（`render_map`・`/api/map`）の**よく行く場所**（2026-12-12・不動産 PR-5・`docs/261210_user_feedback_real_estate.md` §18.4）。
 *
 * 色分けのエリアが起点の駅から N m のとき、Web の地図（PR-4）と同じ見た目で描く：同心円（楕円体の上の測地線・破線・「10km」）・
 * 起点の中を抜いた菱形の枠と駅名・上限より高い駅の白い小さな輪（段の色の点の下）・ホバーの行（値と段・件数と平均築年数・起点からの
 * 距離）・いちばん外の円へ寄せる。凡例・注意・要約・題にも上限と同心円が入る。上限も同心円も無い色分けは以前と同じ。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type RankRow, type StationFilter } from '@/db/queries'
import {
  clearStationIndexCache,
  coloringSummary,
  defaultTitleJa,
  placeColoredStations,
  reportNotesJa,
  sceneFor,
} from '@/ai/map-report/build'
import { buildMapReportHtml } from '@/ai/map-report/html'
import { LEAFLET_CSS, LEAFLET_JS, LEAFLET_VERSION } from '@/ai/map-report/assets'
import { originDiamondSvg, reportRingsOf } from '@/ai/map-report/rings'
import { mapQuerySchema, signMapToken } from '@/ai/map-report/token'
import { resetRateLimitStore } from '@/ai/rate-limit'
import { signedUrlSecret } from '@/ai/signed-url'
import { mapScene, sceneBounds, type MapScene } from '@/domain/map/scene'
import { ABOVE_MAX_FILL, ABOVE_MAX_STROKE } from '@/domain/style/coloring'
import { ORIGIN_DIAMOND_PX, ORIGIN_FILL, ORIGIN_OUTLINE, ringsBounds } from '@/domain/style/rings'
import { type StationClassesResponse } from '@/shared/area-summary'
import { GEODESIC_CIRCLE_SEGMENTS } from '@/shared/geodesic'
import { type MapAction } from '@/shared/protocol'

const db = vi.hoisted(() => ({
  areaRows: vi.fn(),
  stationMetricValues: vi.fn(),
  stationCatalog: vi.fn(),
  listStations: vi.fn(),
  stationByGrp: vi.fn(),
  rankByColumn: vi.fn(),
}))

vi.mock('@/db/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/db/queries')>()
  return { ...actual, ...db }
})

const { GET: getMap } = await import('@/app/api/map/route')

/** 竹橋の座標（本物の `station_catalog()`）。 */
const TAKEBASHI = { lon: 139.75852, lat: 35.69028 }
const NEAR_30KM = 'near:竹橋#0@30000'
const COLOR_ORIGIN: MapAction = {
  type: 'colorStations',
  metricKey: 'condo70',
  areas: [NEAR_30KM],
  max: 6000,
}

/** 竹橋から 30km・6,000 万円以下の色分け（共通 API の応答の形・3 駅のうち 1 駅が上限より高い）。 */
const ORIGIN_CLASSES: StationClassesResponse = {
  areas: [NEAR_30KM],
  areaLabelsJa: ['竹橋から 30km'],
  legend: {
    metricKey: 'condo70',
    titleJa: '中古マンションの取引価格（70㎡換算）',
    unit: '万円',
    scheme: 'sequential',
    classes: [
      { index: 0, color: '#c7e9b4', lower: null, upper: 4900, labelJa: '4,900 万円未満', count: 1 },
      { index: 1, color: '#41b6c4', lower: 4900, upper: null, labelJa: '4,900 万円以上', count: 2 },
    ],
    flagged: { color: '#9ca3af', labelJa: '参考値（⚠）', count: 0 },
    missingCount: 0,
    meaningJa: '色が濃いほど値が大きい。',
    sourceJa: '国土交通省 不動産情報ライブラリ',
    reasonJa: null,
  },
  stations: [
    {
      grp: '大島#0',
      cls: 1,
      value: 5328.2,
      valueJa: '5,330 万円',
      noteJa: '208件・平均築31.3年',
      distanceJa: '6.3km',
    },
    {
      grp: '木場#0',
      cls: 1,
      value: 7640,
      valueJa: '7,640 万円',
      aboveMax: true,
      noteJa: '159件・平均築27.0年',
      distanceJa: '4.3km',
    },
    {
      grp: '江戸川台#0',
      cls: 0,
      value: 874.9,
      valueJa: '870 万円',
      noteJa: '32件・平均築45.9年',
      distanceJa: '27km',
    },
  ],
  limit: {
    max: 6000,
    labelJa: '6,000 万円以下',
    aboveLabelJa: '6,000 万円より高い',
    withinCount: 2,
    aboveCount: 1,
  },
  rings: [
    {
      area: NEAR_30KM,
      origin: { grp: '竹橋#0', labelJa: '竹橋', ...TAKEBASHI },
      radiiM: [10_000, 20_000, 30_000],
      labelsJa: ['10km', '20km', '30km'],
    },
  ],
}

/** 座標の索引（3 駅）。 */
const INDEX = new Map([
  ['大島#0', { lon: 139.8357, lat: 35.6898, nameJa: '大島' }],
  ['木場#0', { lon: 139.8072, lat: 35.6694, nameJa: '木場' }],
  ['江戸川台#0', { lon: 139.9062, lat: 35.8977, nameJa: '江戸川台' }],
])

function originScene(classes: StationClassesResponse = ORIGIN_CLASSES): MapScene {
  return mapScene([COLOR_ORIGIN], {
    coloring: { ok: true, coloring: placeColoredStations(classes, INDEX) },
  })
}

function htmlOf(scene: MapScene): string {
  return buildMapReportHtml({
    title: defaultTitleJa(scene),
    scene,
    layers: [],
    notesJa: reportNotesJa({ scene, layers: [], dropped: [] }),
    generatedAtJa: '2026-12-12 18:00',
    assets: { js: LEAFLET_JS, css: LEAFLET_CSS, version: LEAFLET_VERSION },
  })
}

/** 埋め込んだ描画データ。 */
function mapData(html: string): Record<string, unknown> {
  const match = /window\.MAP_DATA = (.*);<\/script>/.exec(html)
  const parsed: unknown = JSON.parse(match?.[1] ?? 'null')
  if (typeof parsed !== 'object' || parsed === null) throw new Error('描画データが無い')
  return Object.fromEntries(Object.entries(parsed))
}

/** 描画スクリプト（最後の script）。 */
function drawScript(html: string): string {
  return html.split('<script>').at(-1) ?? ''
}

describe('印（ホバーの行・上限より高い駅）', () => {
  it('ホバーは行に分ける（値と段・件数と平均築年数・起点からの直線距離）。上限より高い駅は段の代わりに「より高い」', () => {
    const { points } = placeColoredStations(ORIGIN_CLASSES, INDEX)
    expect(points.map((point) => [point.nameJa, point.aboveMax, point.detailLinesJa])).toEqual([
      [
        '大島',
        false,
        ['5,330 万円・4,900 万円以上', '208件・平均築31.3年', '竹橋から 6.3km（直線）'],
      ],
      [
        '木場',
        true,
        ['7,640 万円・6,000 万円より高い', '159件・平均築27.0年', '竹橋から 4.3km（直線）'],
      ],
      [
        '江戸川台',
        false,
        ['870 万円・4,900 万円未満', '32件・平均築45.9年', '竹橋から 27km（直線）'],
      ],
    ])
  })

  it('上限より高い駅を白い小さな輪で先に（段の色の点の下に）描く・ホバーは 1 行ずつ textContent', () => {
    const draw = drawScript(htmlOf(originScene()))
    expect(draw).toContain('above.concat(within)')
    expect(draw).toContain(`color: '${ABOVE_MAX_STROKE}'`)
    expect(draw).toContain(`fill: '${ABOVE_MAX_FILL}'`)
    expect(draw).toContain('p.detailLinesJa.forEach')
    expect(draw).toContain('row.textContent = line')
    for (const forbidden of ['innerHTML', 'insertAdjacentHTML', 'fetch(', 'XMLHttpRequest']) {
      expect(draw.includes(forbidden), forbidden).toBe(false)
    }
  })
})

describe('同心円と起点の印', () => {
  it('円は楕円体の上の測地線（円周の点の数は Web と同じ）・円の上に「10km」・起点は同じ駅で 1 回・寄せる範囲は外の円', () => {
    const rings = reportRingsOf(ORIGIN_CLASSES.rings ?? [])
    expect(rings.rings.map((ring) => ring.labelJa)).toEqual(['10km', '20km', '30km'])
    for (const ring of rings.rings) expect(ring.latLngs).toHaveLength(GEODESIC_CIRCLE_SEGMENTS + 1)
    // 言い方は北（真上）：経度は起点と同じ・緯度は起点より北
    const [first] = rings.rings
    expect(first?.labelAt[1]).toBeCloseTo(TAKEBASHI.lon, 6)
    expect(first?.labelAt[0]).toBeGreaterThan(TAKEBASHI.lat)
    expect(rings.origins).toEqual([{ ...TAKEBASHI, labelJa: '竹橋' }])
    const box = ringsBounds(ORIGIN_CLASSES.rings ?? [])
    expect(rings.bounds).toEqual([
      [box?.[1], box?.[0]],
      [box?.[3], box?.[2]],
    ])
    // 同じ起点の円が 2 つあっても、起点の印は 1 つ
    const twice = reportRingsOf([...(ORIGIN_CLASSES.rings ?? []), ...(ORIGIN_CLASSES.rings ?? [])])
    expect(twice.origins).toHaveLength(1)
    expect(reportRingsOf([])).toEqual({ rings: [], origins: [], bounds: null })
  })

  it('描画：円は点より下の面に押せない破線（Web の破線と同じ 4.5px・3px）、言い方と起点は点の上で押せない（下の点のホバーを通す）', () => {
    const html = htmlOf(originScene())
    const draw = drawScript(html)
    expect(draw).toContain("map.createPane('rings')")
    expect(draw).toContain("pane: 'rings'")
    expect(draw).toContain("dashArray: '4.5 3'")
    expect(draw).toContain('createElementNS(NS, ')
    // 円の面は地図のタイル（200）より上・駅の点の面（Leaflet の overlayPane＝400）より下
    const zIndex = Number(/getPane\('rings'\)\.style\.zIndex = (\d+)/.exec(draw)?.[1])
    expect(zIndex).toBeGreaterThan(200)
    expect(zIndex).toBeLessThan(400)
    // 円の言い方と起点の印の 2 つとも、押せない（下の駅の点のホバーを通す）
    expect(draw.match(/interactive: false, keyboard: false/g)).toHaveLength(2)
    // 外の円へ寄せる（円の範囲が先・ほかの寄せ方はその後）
    expect(draw.indexOf('D.rings.bounds !== null')).toBeLessThan(
      draw.indexOf('} else if (D.circle !== null) {'),
    )
    const data = mapData(html)
    expect(data.rings).toEqual(reportRingsOf(ORIGIN_CLASSES.rings ?? []))
    expect(data.diamond).toEqual(originDiamondSvg())
  })

  it('起点の菱形の SVG は、Web の画像と同じ「縦＋横」の距離の帯（白い縁の上に黒い枠・太さは帯の幅 ÷ √2）', () => {
    const { hole, bandIn, bandOut, haloOut } = ORIGIN_DIAMOND_PX
    const svg = originDiamondSvg()
    expect(svg.size).toBe(28)
    expect(svg.strokes).toEqual([
      { d: 'M14 3L25 14L14 25L3 14Z', color: ORIGIN_OUTLINE, width: 3.536 },
      { d: 'M14 3.25L24.75 14L14 24.75L3.25 14Z', color: ORIGIN_FILL, width: 1.768 },
    ])
    // 線の中心は帯の真ん中、太さ × √2 が帯の幅（辺に垂直な太さ ↔ 縦＋横の距離）
    expect((hole + haloOut) / 2).toBe(11)
    expect((bandIn + bandOut) / 2).toBe(10.75)
    expect((svg.strokes[0]?.width ?? 0) * Math.SQRT2).toBeCloseTo(haloOut - hole, 2)
    expect((svg.strokes[1]?.width ?? 0) * Math.SQRT2).toBeCloseTo(bandOut - bandIn, 2)
  })

  it('カメラの範囲（sceneBounds）にも外の円が入る', () => {
    const bounds = sceneBounds(originScene())
    const box = ringsBounds(ORIGIN_CLASSES.rings ?? [])
    expect(bounds?.north).toBeCloseTo(box?.[3] ?? 0, 9)
    expect(bounds?.south).toBeCloseTo(box?.[1] ?? 0, 9)
    // 30km は緯度でおよそ ±0.27 度
    expect((bounds?.north ?? 0) - TAKEBASHI.lat).toBeCloseTo(0.27, 1)
  })
})

describe('本文（凡例・注意・要約・題）', () => {
  it('凡例：段のあとに、上限より高い駅（白い輪と数）・同心円（起点からの直線距離）・起点の駅', () => {
    const html = htmlOf(originScene())
    const coloring = html.slice(
      html.indexOf('<section class="coloring">'),
      html.indexOf('</section>'),
    )
    expect(coloring).toContain('class="sw sw-above"')
    expect(coloring).toContain('6,000 万円より高い')
    expect(coloring).toContain('竹橋からの直線距離（10km・20km・30km）')
    expect(coloring).toContain('起点：竹橋')
    expect(coloring.indexOf('4,900 万円以上')).toBeLessThan(coloring.indexOf('6,000 万円より高い'))
  })

  it('注意：同心円は直線距離（道のり・所要時間ではない）・上限より高い駅は段の色を付けずに白い輪', () => {
    const notes = reportNotesJa({ scene: originScene(), layers: [], dropped: [] })
    expect(notes).toContain(
      '同心円は起点の駅（代表点）からの直線距離で、道のり・所要時間ではありません。',
    )
    expect(notes).toContain(
      '6,000 万円より高い駅は段の色を付けず、白い小さな輪で描いています（段の分け方は上限で替えていません）。',
    )
  })

  it('要約（render_map の返却）と題に、上限と同心円', () => {
    expect(coloringSummary(originScene())).toMatchObject({
      limitJa: '6,000 万円以下 2 駅・6,000 万円より高い 1 駅は白い小さな輪',
      ringsJa: ['竹橋から 10km・20km・30km（直線距離）'],
    })
    expect(defaultTitleJa(originScene())).toBe(
      '竹橋から 30kmの駅：中古マンションの取引価格（70㎡換算）・6,000 万円以下',
    )
  })

  it('上限も同心円も無い色分けは以前と同じ（要約の欄・注意・凡例の行・題・描画データが増えない）', () => {
    const plain: StationClassesResponse = {
      ...ORIGIN_CLASSES,
      areas: ['muni:13101'],
      areaLabelsJa: ['東京都千代田区'],
      limit: undefined,
      rings: undefined,
      stations: ORIGIN_CLASSES.stations.map(({ grp, cls, value, valueJa }) => ({
        grp,
        cls,
        value,
        valueJa,
      })),
    }
    const scene = originScene(plain)
    const summary = coloringSummary(scene)
    expect(summary).not.toHaveProperty('limitJa')
    expect(summary).not.toHaveProperty('ringsJa')
    const notes = reportNotesJa({ scene, layers: [], dropped: [] }).join('\n')
    expect(notes).not.toContain('同心円')
    expect(notes).not.toContain('白い小さな輪')
    const html = htmlOf(scene)
    expect(html).not.toContain('class="sw sw-above"')
    expect(html).not.toContain('class="sw sw-ring"')
    expect(defaultTitleJa(scene)).toBe('東京都千代田区の駅：中古マンションの取引価格（70㎡換算）')
    expect(mapData(html).rings).toEqual({ rings: [], origins: [], bounds: null })
    expect(scene.coloring?.resolved?.points.every((point) => !point.aboveMax)).toBe(true)
  })
})

describe('render_map の条件から描くまで（上限は共通 API の max と同じ）', () => {
  /** 共通 API の組み立てが引く値（竹橋から 30km の 3 駅・件数と平均築年数・近い順の距離）。 */
  const VALUES: Readonly<
    Record<string, readonly { grp: string; value: number; flagged: boolean }[]>
  > = {
    condo70: [
      { grp: '大島#0', value: 5328.2, flagged: false },
      { grp: '木場#0', value: 7640, flagged: false },
      { grp: '江戸川台#0', value: 874.9, flagged: false },
    ],
    condo_n: [
      { grp: '大島#0', value: 208, flagged: false },
      { grp: '木場#0', value: 159, flagged: false },
      { grp: '江戸川台#0', value: 32, flagged: false },
    ],
    condo_age: [
      { grp: '大島#0', value: 31.3, flagged: false },
      { grp: '木場#0', value: 27, flagged: false },
      { grp: '江戸川台#0', value: 45.9, flagged: false },
    ],
  }
  const DISTANCES: RankRow[] = [
    {
      grp: '木場#0',
      stationName: '木場',
      prefecture: '東京都',
      value: 7640,
      flagValue: 0,
      rank: 1,
      distM: 4300,
    },
    {
      grp: '大島#0',
      stationName: '大島',
      prefecture: '東京都',
      value: 5328.2,
      flagValue: 0,
      rank: 2,
      distM: 6300,
    },
    {
      grp: '江戸川台#0',
      stationName: '江戸川台',
      prefecture: '千葉県',
      value: 874.9,
      flagValue: 0,
      rank: 3,
      distM: 27024,
    },
  ]

  beforeEach(() => {
    vi.resetAllMocks()
    clearStationIndexCache()
    db.stationByGrp.mockResolvedValue({
      grp: '竹橋#0',
      stationName: '竹橋',
      label: '竹橋',
      searchLabel: '竹橋',
      prefecture: '東京都',
      municipality: '千代田区',
      ...TAKEBASHI,
      nOp: 1,
      operators: '東京地下鉄',
      paxLatest: 42156,
      lpNearUse: null,
      levelComplete: true,
    })
    db.stationMetricValues.mockImplementation(async (key: string, _filter: StationFilter) => {
      const values = VALUES[key] ?? []
      return { stationCount: 3, values }
    })
    db.rankByColumn.mockResolvedValue({ rows: DISTANCES, total: 3, outOfBounds: 0 })
    db.stationCatalog.mockResolvedValue(
      [...INDEX].map(([grp, at]) => ({
        grp,
        name: at.nameJa,
        label: at.nameJa,
        prefecture: '東京都',
        municipality: null,
        municipalityCode: null,
        lon: at.lon,
        lat: at.lat,
        paxLatest: null,
      })),
    )
    db.listStations.mockResolvedValue([])
    db.areaRows.mockResolvedValue([])
  })

  afterEach(() => {
    resetRateLimitStore()
  })

  it('colorStations の max が共通 API の組み立てに渡り、上限・同心円・距離・添え書きが付く', async () => {
    const scene = await sceneFor([COLOR_ORIGIN])
    expect(scene.coloring?.request).toEqual({ metricKey: 'condo70', areas: [NEAR_30KM], max: 6000 })
    const classes = scene.coloring?.resolved?.classes
    expect(classes?.limit).toMatchObject({ max: 6000, withinCount: 2, aboveCount: 1 })
    expect(classes?.rings?.[0]?.radiiM).toEqual([10_000, 20_000, 30_000])
    const kiba = scene.coloring?.resolved?.points.find((point) => point.nameJa === '木場')
    expect(kiba).toMatchObject({
      aboveMax: true,
      detailLinesJa: [
        expect.stringContaining('6,000 万円より高い'),
        '159件・平均築27.0年',
        '竹橋から 4.3km（直線）',
      ],
    })
  })

  it('上限の無い colorStations は上限を付けない（以前と同じ条件）', async () => {
    const scene = await sceneFor([{ ...COLOR_ORIGIN, max: undefined }])
    expect(scene.coloring?.request).toEqual({ metricKey: 'condo70', areas: [NEAR_30KM] })
    expect(scene.coloring?.resolved?.classes.limit).toBeUndefined()
    expect(scene.coloring?.resolved?.points.some((point) => point.aboveMax)).toBe(false)
  })

  it('/api/map：署名した条件（上限つき）から、同心円・起点・上限の凡例を含む 1 ページを返す', async () => {
    const query = mapQuerySchema.parse({ actions: [COLOR_ORIGIN] })
    const { token } = signMapToken(query, { secret: signedUrlSecret(), now: Date.now() })
    const response = await getMap(new Request(`http://localhost:3000/api/map?t=${token}`))
    expect(response.status).toBe(200)
    const html = await response.text()
    expect(html).toContain('竹橋からの直線距離（10km・20km・30km）')
    expect(html).toContain('6,000 万円より高い')
    expect(html).toContain('起点：竹橋')
    expect(mapData(html).rings).toMatchObject({ origins: [{ labelJa: '竹橋' }] })
  })
})

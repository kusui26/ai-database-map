/**
 * ランキングの**値の範囲と近い順**（`rankStations`・MCP の `rank_stations`・2026-12-12・不動産 PR-5・
 * `docs/261210_user_feedback_real_estate.md` §7.1）。
 *
 * 見ること：
 * - 入力の読み方（`ai/ranking-range.ts`）：範囲と近い順は指定したときだけ。下限＞上限・起点の無い近い順・万円の指標に円のままの数は、
 *   集計せずに直し方を返す（境目はちょうどの値で）
 * - 道具（DB を差し替えて本物の `loadRanking` を通す）：範囲と近い順が共通 API と同じ閾値で SQL に入る。返却に範囲の言い方・範囲の
 *   外の駅の数・近い順・行の距離と添え書き（件数と平均築年数）・読み方（70㎡換算・直線距離）。使わない順位の返却は以前と同じ形
 * - 地図と ⤢：起点の駅から N m だけで絞り、範囲か近い順を使った順位は「よく行く場所」の色分けを開く（ほかは上位の強調）。⤢ の条件に
 *   範囲と近い順（使ったときだけ）
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type RankRow } from '@/db/queries'
import { MAN_YEN_IMPLAUSIBLE, rankRangeOf } from '@/ai/ranking-range'
import { requireEntry } from '@/shared/catalog'
import { type RankingResponse } from '@/shared/api'
import { panelPromotionSchema } from '@/shared/promotion'
import { AREA_STATIONS } from './fixtures/area-catalog'
import { LEGAL_ROUTES, OPERATORS, lineRows } from './fixtures/line-catalog'

const db = vi.hoisted(() => ({
  rankByColumn: vi.fn(),
  datasetRows: vi.fn(),
  lineNames: vi.fn(),
  operatorNames: vi.fn(),
  routeNames: vi.fn(),
  stationCatalog: vi.fn(),
}))

vi.mock('@/db/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/db/queries')>()
  return { ...actual, ...db }
})

const { TOOL_SPECS } = await import('@/ai/tool-specs')
const { mapActionsForEffect, promotionsFor } = await import('@/ai/assemble')
const { clearAreaCache } = await import('@/ai/area/catalog')
const { clearRouteNameCache } = await import('@/ai/routes/catalog')
const { clearOperatorLabelCache } = await import('@/domain/operators')
const { originColoringOfRanking } = await import('@/domain/style/origin')

const CTX = { origin: 'http://localhost:3000' }
const CONDO = requireEntry('condo70')
const LAND = requireEntry('lp_near_price')
const GROWTH = requireEntry('pop_gr_2020_2015_1km')

/** 竹橋から 30km の 70㎡換算の近い順（荒川区役所前は 20 件未満＝⚠）。 */
const CONDO_ROWS: RankRow[] = [
  {
    grp: '荒川区役所前#0',
    stationName: '荒川区役所前',
    prefecture: '東京都',
    value: 5779.4,
    flagValue: 1,
    rank: 1,
    distM: 5900,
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
]
/** 件数と平均築年数（`dataset_rows` の返り）。 */
const CONDO_EXTRAS = {
  '荒川区役所前#0': { condo_n: 17, condo_age: 21.4 },
  '大島#0': { condo_n: 208, condo_age: 31.3 },
}
const LAND_ROWS: RankRow[] = [
  {
    grp: '新宿三丁目#0',
    stationName: '新宿三丁目',
    prefecture: '東京都',
    value: 30_000_000,
    flagValue: 0,
    rank: 1,
    distM: 4882,
  },
]

/** 起点で絞らない順位の行（距離は付かない）。 */
const LAND_ROWS_NO_DISTANCE: RankRow[] = LAND_ROWS.map((row) => ({
  grp: row.grp,
  stationName: row.stationName,
  prefecture: row.prefecture,
  value: row.value,
  flagValue: row.flagValue,
  rank: row.rank,
}))

const NEAR_30KM = { station: '竹橋', withinM: 30_000 }

beforeEach(() => {
  clearAreaCache()
  clearRouteNameCache()
  clearOperatorLabelCache()
  db.stationCatalog.mockResolvedValue([...AREA_STATIONS])
  db.lineNames.mockResolvedValue(lineRows())
  db.operatorNames.mockResolvedValue(OPERATORS)
  db.routeNames.mockResolvedValue(
    LEGAL_ROUTES.map((row) => ({ ...row, stationCount: 1, routeTypes: [4] })),
  )
  db.rankByColumn.mockResolvedValue({ rows: CONDO_ROWS, total: 424, outOfBounds: 324 })
  db.datasetRows.mockResolvedValue(CONDO_EXTRAS)
})

afterEach(() => {
  vi.clearAllMocks()
})

/** ランキングが SQL に渡した取り方（1 回目）。 */
function rankPage(): unknown {
  return db.rankByColumn.mock.calls[0]?.[2]
}

/** 道具を呼んで順位表の副産物を取り出す。 */
async function rankingEffect(input: Parameters<typeof TOOL_SPECS.rankStations.run>[0]) {
  const result = await TOOL_SPECS.rankStations.run(input, CTX)
  const [effect] = result.effects
  if (effect?.kind !== 'ranking') throw new Error('順位表が無い')
  return { effect, forLlm: result.forLlm }
}

describe('入力の読み方（rankRangeOf）', () => {
  it('範囲も近い順も無ければ空（以前と同じ取り方）。sortBy:"value" も既定と同じ', () => {
    expect(rankRangeOf({}, CONDO, true)).toEqual({ ok: true, range: {} })
    expect(rankRangeOf({ sortBy: 'value' }, CONDO, false)).toEqual({ ok: true, range: {} })
  })

  it('上限・下限・両方（指定の無い側は null）と、起点と組の近い順', () => {
    expect(rankRangeOf({ maxValue: 6000 }, CONDO, false)).toEqual({
      ok: true,
      range: { bounds: { min: null, max: 6000 } },
    })
    expect(rankRangeOf({ minValue: 3000 }, CONDO, false)).toEqual({
      ok: true,
      range: { bounds: { min: 3000, max: null } },
    })
    expect(
      rankRangeOf({ minValue: 3000, maxValue: 3000, sortBy: 'distance' }, CONDO, true),
    ).toEqual({
      ok: true,
      range: { bounds: { min: 3000, max: 3000 }, sort: 'distance' },
    })
    // 0 と負も受ける（増減率）
    expect(rankRangeOf({ minValue: -5, maxValue: 0 }, GROWTH, false)).toEqual({
      ok: true,
      range: { bounds: { min: -5, max: 0 } },
    })
  })

  it('下限＞上限は直し方を返す（両方の値を書く）', () => {
    const result = rankRangeOf({ minValue: 6001, maxValue: 6000 }, CONDO, true)
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining('minValue=6001') })
    expect(result).toMatchObject({ error: expect.stringContaining('maxValue=6000') })
  })

  it('起点（near）の無い近い順は直し方を返す', () => {
    expect(rankRangeOf({ sortBy: 'distance' }, CONDO, false)).toMatchObject({
      ok: false,
      error: expect.stringContaining('near'),
      hint: expect.stringContaining('near:{station, withinM}'),
    })
  })

  it(`万円の指標に円のままの数（${MAN_YEN_IMPLAUSIBLE.toLocaleString('en-US')} 以上）は読まない。境目のすぐ下は通る`, () => {
    for (const value of [60_000_000, MAN_YEN_IMPLAUSIBLE, -MAN_YEN_IMPLAUSIBLE]) {
      expect(rankRangeOf({ maxValue: value }, CONDO, false), String(value)).toMatchObject({
        ok: false,
        error: expect.stringContaining('万円の値として大きすぎ'),
        hint: expect.stringContaining('6000'),
      })
    }
    expect(rankRangeOf({ minValue: 60_000_000 }, CONDO, false).ok).toBe(false)
    expect(rankRangeOf({ maxValue: MAN_YEN_IMPLAUSIBLE - 1 }, CONDO, false).ok).toBe(true)
    // 万円でない指標（地価は円・増減率は %）は大きな数もそのまま（地価の上位は 1㎡ 数千万円）
    expect(rankRangeOf({ minValue: 60_000_000 }, LAND, false).ok).toBe(true)
    expect(rankRangeOf({ maxValue: 2_000_000 }, GROWTH, false).ok).toBe(true)
  })

  it('誤りの順：単位の取り違え → 下限＞上限 → 起点の無い近い順（直すと次の誤りが分かる）', () => {
    expect(
      rankRangeOf({ minValue: 70_000_000, maxValue: 60_000_000, sortBy: 'distance' }, CONDO, false),
    ).toMatchObject({ error: expect.stringContaining('万円の値として大きすぎ') })
    expect(
      rankRangeOf({ minValue: 7000, maxValue: 6000, sortBy: 'distance' }, CONDO, false),
    ).toMatchObject({ error: expect.stringContaining('下限') })
  })
})

describe('rankStations：範囲と近い順', () => {
  it('範囲と近い順が、共通 API と同じ閾値で SQL に入る（6,000 万円以下＝表示が 6,000 万円以下＝値 6,005 未満）', async () => {
    await rankingEffect({
      metric: 'condo70',
      near: NEAR_30KM,
      maxValue: 6000,
      sortBy: 'distance',
    })
    expect(rankPage()).toMatchObject({
      sort: 'distance',
      bounds: { valueMin: null, valueBelow: 6005 },
    })
  })

  it('返却：範囲の言い方と範囲の外の駅の数・近い順（order は載せない）・行の距離と件数と平均築年数・読み方', async () => {
    const { forLlm } = await rankingEffect({
      metric: 'condo70',
      near: NEAR_30KM,
      maxValue: 6000,
      sortBy: 'distance',
    })
    expect(forLlm).toMatchObject({
      resolvedMetric: 'condo70',
      unit: '万円',
      place: '竹橋から 30km',
      sort: 'distance',
      range: '6,000 万円以下',
      outOfRange: 324,
      total: 424,
      rows: [
        {
          rank: 1,
          name: '荒川区役所前',
          value: '5,780',
          flagged: true,
          distance: '5.9km',
          note: '17件・平均築21.4年',
        },
        {
          rank: 2,
          name: '大島',
          value: '5,330',
          flagged: false,
          distance: '6.3km',
          note: '208件・平均築31.3年',
        },
      ],
    })
    expect(forLlm).not.toHaveProperty('order')
    expect(forLlm).toMatchObject({
      reading: expect.stringContaining('70㎡に換算した平均'),
      // 言い方の指示まで（2026-12-12・A/B の 1 組目は「大手町から 30km 以内」とだけ書いた）
      distanceNote:
        '距離（distance）は起点の駅からの直線距離で、所要時間・通勤時間ではない。答えで距離や範囲を言うときは「直線距離」と書く。',
    })
    expect(JSON.stringify(forLlm)).toContain('個々の物件・売り出しの価格ではない')
    // 近い順は安い順ではない（築年数の一言は値の安い順だけ）
    expect(JSON.stringify(forLlm)).not.toContain('安い順の答え')
  })

  it('近い順は、order:"asc" を併せても安い順の一言を足さない（並びは距離）', async () => {
    const { forLlm } = await rankingEffect({
      metric: 'condo70',
      near: NEAR_30KM,
      maxValue: 6000,
      sortBy: 'distance',
      order: 'asc',
    })
    expect(forLlm).toMatchObject({ sort: 'distance', reading: expect.stringContaining('（例「') })
    expect(JSON.stringify(forLlm)).not.toContain('安い順の答え')
  })

  it('高い順の 70㎡換算は、例は添えるが安い順の一言は無い', async () => {
    const { forLlm } = await rankingEffect({ metric: 'condo70', order: 'desc' })
    expect(forLlm).toMatchObject({
      order: 'desc',
      reading: expect.stringContaining('（例「荒川区役所前 5,780 万円（17件・平均築21.4年）」）'),
    })
    expect(JSON.stringify(forLlm)).not.toContain('安い順の答え')
  })

  it('先頭の行に添え書きが無ければ、例を作らず前の言い方（「（undefined）」のような例を渡さない）', async () => {
    db.datasetRows.mockResolvedValue({})
    const { forLlm } = await rankingEffect({ metric: 'condo70', order: 'asc' })
    expect(forLlm).toMatchObject({
      reading: expect.stringContaining('値を言うときは、行の note（件数・平均築年数）も添える。'),
    })
    expect(JSON.stringify(forLlm)).not.toContain('（例「')
  })

  it('範囲も近い順も無く、起点でも 70㎡換算でもない順位の返却は以前と同じ形（足した欄が 1 つも無い）', async () => {
    db.rankByColumn.mockResolvedValue({ rows: LAND_ROWS_NO_DISTANCE, total: 1, outOfBounds: 0 })
    db.datasetRows.mockResolvedValue({})
    const { forLlm } = await rankingEffect({ metric: 'lp_near_price', prefectures: ['東京都'] })
    expect(Object.keys(forLlm)).toEqual([
      'metric',
      'resolvedMetric',
      'note',
      'unit',
      'place',
      'prefectures',
      'operators',
      'routes',
      'routeTypes',
      'order',
      'total',
      'rows',
    ])
    // 共通 API の取り方そのもの（範囲なし・値の順）
    expect(rankPage()).toMatchObject({
      bounds: { valueMin: null, valueBelow: null },
      sort: 'value',
    })
    const [row] = 'rows' in forLlm ? forLlm.rows : []
    expect(Object.keys(row ?? {})).toEqual(['rank', 'name', 'prefecture', 'value', 'flagged'])
  })

  it('起点で絞った順位は、値の順でも距離の読み方を添える。70㎡換算でない順位に値の読み方は無い', async () => {
    db.rankByColumn.mockResolvedValue({ rows: LAND_ROWS, total: 1, outOfBounds: 0 })
    db.datasetRows.mockResolvedValue({})
    const { forLlm } = await rankingEffect({
      metric: 'lp_near_price',
      near: { station: '竹橋', withinM: 5000 },
    })
    expect(forLlm).toMatchObject({
      order: 'desc',
      distanceNote: expect.stringContaining('直線距離'),
    })
    expect(forLlm).not.toHaveProperty('reading')
    expect(forLlm).not.toHaveProperty('range')
  })

  it('70㎡換算の順位は、起点が無くても値の読み方と行の添え書きを持つ', async () => {
    const { forLlm } = await rankingEffect({ metric: 'condo70', order: 'asc' })
    expect(forLlm).toMatchObject({
      order: 'asc',
      // 添え方は先頭の行の例で渡す。安い順は平均築年数に触れさせる
      reading: expect.stringContaining('（例「荒川区役所前 5,780 万円（17件・平均築21.4年）」）'),
      rows: [{ note: '17件・平均築21.4年' }, { note: '208件・平均築31.3年' }],
    })
    expect(JSON.stringify(forLlm)).toContain('安い順の答えには、先頭の駅を例の形で書き')
    expect(forLlm).not.toHaveProperty('distanceNote')
  })

  it.each([
    ['下限＞上限', { minValue: 7000, maxValue: 6000 }, '下限'],
    ['起点の無い近い順', { sortBy: 'distance' as const }, '近い順'],
    ['円のままの数', { maxValue: 60_000_000 }, '万円の値として大きすぎ'],
  ])('誤り（%s）は集計せずに直し方を返す', async (_label, range, message) => {
    const result = await TOOL_SPECS.rankStations.run({ metric: 'condo70', ...range }, CTX)
    expect(result.effects).toEqual([])
    expect(result.forLlm).toMatchObject({ error: expect.stringContaining(message) })
    expect(db.rankByColumn).not.toHaveBeenCalled()
  })

  it('起点の名前が決まらないときは、範囲の誤りより先に候補を返す（利用者に聞くしかない方を先に）', async () => {
    const result = await TOOL_SPECS.rankStations.run(
      {
        metric: 'condo70',
        near: { station: '府中', withinM: 5000 },
        minValue: 7000,
        maxValue: 6000,
      },
      CTX,
    )
    expect(result.forLlm).toMatchObject({ problems: [{ input: '府中' }] })
    expect(db.rankByColumn).not.toHaveBeenCalled()
  })

  it('範囲で 0 件なら図を作らず、範囲と範囲の外の駅の数を条件に書く', async () => {
    db.rankByColumn.mockResolvedValue({ rows: [], total: 0, outOfBounds: 748 })
    const result = await TOOL_SPECS.rankStations.run(
      { metric: 'condo70', near: NEAR_30KM, maxValue: 500 },
      CTX,
    )
    expect(result.effects).toEqual([])
    expect(result.forLlm).toMatchObject({
      total: 0,
      conditions: { place: '竹橋から 30km', range: '500 万円以下', outOfRange: 748 },
      hint: expect.stringContaining('範囲の外の駅の数'),
    })
  })

  it('範囲を付けていても、範囲の外の駅も 0 なら、値の範囲のせいにしない（駅か値が無い）', async () => {
    db.rankByColumn.mockResolvedValue({ rows: [], total: 0, outOfBounds: 0 })
    const { forLlm } = await TOOL_SPECS.rankStations.run(
      { metric: 'condo70', near: NEAR_30KM, maxValue: 6000 },
      CTX,
    )
    expect(forLlm).toMatchObject({
      conditions: { outOfRange: 0 },
      hint: expect.stringMatching(
        /^条件（.*）の組合せに当てはまり、指標の値がある駅がありません。/,
      ),
    })
    expect(JSON.stringify(forLlm)).not.toContain('範囲を広げて')
  })

  it('範囲の無い 0 件は、条件の組合せのせいと言う', async () => {
    db.rankByColumn.mockResolvedValue({ rows: [], total: 0 })
    const result = await TOOL_SPECS.rankStations.run(
      { metric: 'condo70', prefectures: ['東京都'] },
      CTX,
    )
    expect(result.forLlm).toMatchObject({
      hint: expect.stringContaining('条件（場所・会社・路線・事業者種別・⚠除外）の組合せ'),
    })
    expect(JSON.stringify(result.forLlm)).not.toContain('outOfRange')
  })
})

describe('地図と ⤢（範囲と近い順を使った順位）', () => {
  it('起点の駅から N m だけで絞り、範囲か近い順を使った順位は「よく行く場所」の色分けを開く（上位の強調は重ねない）', async () => {
    const { effect } = await rankingEffect({
      metric: 'condo70',
      near: NEAR_30KM,
      maxValue: 6000,
      sortBy: 'distance',
    })
    expect(mapActionsForEffect(effect)).toEqual([
      { type: 'colorStations', metricKey: 'condo70', areas: ['near:竹橋#0@30000'], max: 6000 },
    ])
  })

  it('ほかの絞り込みを併せた範囲の順位は、⤢ に範囲を載せるが地図が主役の印は付けない（キャンバスへ開く・今までどおり）', async () => {
    const { effect } = await rankingEffect({
      metric: 'condo70',
      near: NEAR_30KM,
      prefectures: ['東京都'],
      maxValue: 6000,
    })
    const [promotion] = promotionsFor([effect])
    expect(promotion).toMatchObject({ max: 6000, prefectures: ['東京都'] })
    expect(promotion).not.toHaveProperty('mapFirst')
  })

  it('近い順だけ・下限だけでも開く（色分けに下限は無いので上限だけを持ち越す）', async () => {
    const nearest = await rankingEffect({ metric: 'condo70', near: NEAR_30KM, sortBy: 'distance' })
    expect(mapActionsForEffect(nearest.effect)).toEqual([
      { type: 'colorStations', metricKey: 'condo70', areas: ['near:竹橋#0@30000'] },
    ])
    vi.clearAllMocks()
    db.rankByColumn.mockResolvedValue({ rows: CONDO_ROWS, total: 2, outOfBounds: 5 })
    db.datasetRows.mockResolvedValue(CONDO_EXTRAS)
    const floor = await rankingEffect({ metric: 'condo70', near: NEAR_30KM, minValue: 3000 })
    expect(mapActionsForEffect(floor.effect)).toEqual([
      { type: 'colorStations', metricKey: 'condo70', areas: ['near:竹橋#0@30000'] },
    ])
  })

  it('範囲も近い順も無い起点の順位・ほかの絞り込みを併せた順位は、今までどおり上位を強調する', async () => {
    const plain = await rankingEffect({ metric: 'condo70', near: NEAR_30KM })
    expect(mapActionsForEffect(plain.effect)).toEqual([
      { type: 'highlightStations', grps: ['荒川区役所前#0', '大島#0'] },
    ])
    vi.clearAllMocks()
    db.rankByColumn.mockResolvedValue({ rows: CONDO_ROWS, total: 2, outOfBounds: 5 })
    db.datasetRows.mockResolvedValue(CONDO_EXTRAS)
    const withPrefecture = await rankingEffect({
      metric: 'condo70',
      near: NEAR_30KM,
      prefectures: ['東京都'],
      maxValue: 6000,
    })
    expect(mapActionsForEffect(withPrefecture.effect)).toEqual([
      { type: 'highlightStations', grps: ['荒川区役所前#0', '大島#0'] },
    ])
  })

  it('⤢ の条件に範囲と近い順（使ったときだけ・使わない順位の条件は以前と同じ形）', async () => {
    const { effect } = await rankingEffect({
      metric: 'condo70',
      near: NEAR_30KM,
      maxValue: 6000,
      sortBy: 'distance',
    })
    const [promotion] = promotionsFor([effect])
    expect(promotion).toMatchObject({
      kind: 'ranking',
      metricKey: 'condo70',
      near: { grp: '竹橋#0', radiusM: 30_000 },
      min: null,
      max: 6000,
      sort: 'distance',
      // 地図に「よく行く場所」の色分けを開いた順位表（キャンバスへ自動で開かない・会話の中に出す）
      mapFirst: true,
    })
    expect(panelPromotionSchema.parse(promotion)).toEqual(promotion)
    vi.clearAllMocks()
    db.rankByColumn.mockResolvedValue({ rows: LAND_ROWS_NO_DISTANCE, total: 1 })
    db.datasetRows.mockResolvedValue({})
    const plain = await rankingEffect({ metric: 'lp_near_price', prefectures: ['東京都'] })
    const [old] = promotionsFor([plain.effect])
    expect(Object.keys(old ?? {})).toEqual([
      'kind',
      'metricKey',
      'order',
      'prefectures',
      'operators',
      'routes',
      'routeTypes',
      'lines',
      'municipality',
      'bbox',
      'near',
      'excludeLowN',
    ])
  })
})

describe('順位表 → よく行く場所の色分け（originColoringOfRanking）', () => {
  /** 竹橋から 30km・6,000 万円以下・近い順の応答（ほかの絞り込みなし）。 */
  const BASE: RankingResponse = {
    metric: { key: 'condo70', labelJa: '中古マンション', unit: '万円' },
    prefectures: [],
    operators: [],
    operatorLabels: [],
    routes: [],
    routeTypes: [],
    lines: [],
    municipality: null,
    bbox: null,
    near: { grp: '竹橋#0', label: '竹橋', radiusM: 30_000 },
    order: 'desc',
    offset: 0,
    total: 0,
    rows: [],
    bounds: { min: null, max: 6000, labelJa: '6,000 万円以下' },
    outOfBoundsCount: 0,
    sort: 'distance',
  }

  it('起点だけで絞り、範囲か近い順がある', () => {
    expect(originColoringOfRanking(BASE)).toEqual({
      metricKey: 'condo70',
      areas: ['near:竹橋#0@30000'],
      max: 6000,
    })
  })

  it.each([
    ['範囲も近い順も無い', { bounds: undefined, outOfBoundsCount: undefined, sort: undefined }],
    ['起点が無い', { near: null }],
    ['起点が駅でない（grp が空）', { near: { grp: '', label: '地点', radiusM: 5000 } }],
    [
      '半径がエリアの形で言えない（100km を超える）',
      { near: { grp: '竹橋#0', label: '竹橋', radiusM: 100_001 } },
    ],
    ['都道府県も絞った', { prefectures: ['東京都'] }],
    ['会社も絞った', { operators: ['東京地下鉄'] }],
    ['路線も絞った', { routes: ['丸ノ内線'] }],
    ['事業者種別も絞った', { routeTypes: [4] }],
    [
      '運行系統の路線も絞った',
      { lines: [{ lineCd: 28001, name: '丸ノ内線', company: '東京メトロ' }] },
    ],
    ['市区町村も絞った', { municipality: '千代田区' }],
    ['範囲（bbox）も絞った', { bbox: { west: 139, south: 35, east: 140, north: 36 } }],
  ])('開かない：%s', (_label, patch) => {
    expect(originColoringOfRanking({ ...BASE, ...patch })).toBeNull()
  })

  it('市区町村の空の言い方（""）は絞っていないのと同じ', () => {
    expect(originColoringOfRanking({ ...BASE, municipality: '' })).not.toBeNull()
  })
})

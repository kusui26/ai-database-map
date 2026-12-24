/**
 * ツール（ランキング・散布・駅の一覧・データセット）が市区町村・起点の駅・範囲を受け、サーバで名前を決めて
 * 共通の条件で絞ることを、DB を差し替えて確かめる（2026-10-08 B2・`docs/261001_fix_user_feedback_ui.md` §6.4）。
 *
 * 以前はランキング・散布に市区町村も範囲も無く、「横浜市で」を神奈川県で代用し、「竹橋から 5km 範囲で」を
 * 各駅の集計半径（radiusM）に入れて全国の順位で答えていた（§6.1）。ここで固定するのは：
 *
 * - 市区町村・起点の駅は名前で受け、決めた値が SQL の条件に入る。返却に場所の言い方（`place`）と読み替え（`nameNotes`）
 * - 起点から N m（near）と集計半径（radiusM）は別物——同時に指定しても混ざらない
 * - 返却の各駅に起点からの距離（`distance`）をサーバが付ける（AI に距離を作らせない）
 * - 決められなければ図を作らず、DB にも行かずに候補を返す
 * - エリアを先に決める——決めた市区町村の都道府県が、同じ名前の路線を決める手がかりになる
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type RankRow, type ScatterRow, type StationFilter } from '@/db/queries'
import { type StationListItem } from '@/shared/api'
import { datasetSecret, verifyDatasetToken } from '@/ai/dataset/token'
import { AREA_STATIONS, OSAKA_VIEW, TOKYO_VIEW } from './fixtures/area-catalog'
import { LEGAL_ROUTES, OPERATORS, lineRows } from './fixtures/line-catalog'
import { ORIGIN_STATIONS } from './fixtures/origin-catalog'

const db = vi.hoisted(() => ({
  rankByColumn: vi.fn(),
  scatterPoints: vi.fn(),
  listStations: vi.fn(),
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
const { clearAreaCache } = await import('@/ai/area/catalog')
const { clearRouteNameCache } = await import('@/ai/routes/catalog')
const { clearOperatorLabelCache } = await import('@/domain/operators')
const { rankingPanel } = await import('@/domain/ranking/panel')
const { scatterPanel } = await import('@/domain/growth/panel')

const CTX = { origin: 'http://localhost:3000' }

/** 竹橋の座標（本物の `station_catalog()`）。 */
const TAKEBASHI = { lon: 139.75852, lat: 35.69028 }

const RANK_ROWS: RankRow[] = [
  {
    grp: '新宿三丁目#0',
    stationName: '新宿三丁目',
    prefecture: '東京都',
    value: 30_000_000,
    flagValue: 0,
    rank: 1,
    distM: 4882,
  },
  {
    grp: '竹橋#0',
    stationName: '竹橋',
    prefecture: '東京都',
    value: 10_000_000,
    flagValue: 0,
    rank: 2,
    distM: 0,
  },
]
const SCATTER_ROWS: ScatterRow[] = [
  { grp: '新横浜#0', stationName: '新横浜', x: 5, y: -3, xFlag: 0, yFlag: 0 },
  { grp: '日吉#1', stationName: '日吉', x: 8, y: -6, xFlag: 0, yFlag: 0 },
]
const LISTED: StationListItem = {
  grp: '九段下#0',
  stationName: '九段下',
  label: '九段下',
  prefecture: '東京都',
  municipality: '千代田区',
  municipalityCode: '13101',
  lon: 139.75,
  lat: 35.695,
  nOp: 2,
  operators: '東京地下鉄・東京都',
  paxLatest: 100_000,
  distM: 850,
}

/** ランキングが SQL に渡した絞り込み。 */
function rankFilter(): StationFilter {
  const filter: unknown = db.rankByColumn.mock.calls[0]?.[1]
  if (typeof filter !== 'object' || filter === null) throw new Error('ランキングを呼んでいない')
  return filter
}

/** 一覧が SQL に渡した絞り込み（最後の呼び出し）。 */
function listFilter(): StationFilter {
  const filter: unknown = db.listStations.mock.calls.at(-1)?.[0]
  if (typeof filter !== 'object' || filter === null) throw new Error('一覧を呼んでいない')
  return filter
}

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
  db.rankByColumn.mockResolvedValue({ rows: RANK_ROWS, total: RANK_ROWS.length })
  db.scatterPoints.mockResolvedValue(SCATTER_ROWS)
  db.listStations.mockResolvedValue([LISTED])
  db.datasetRows.mockResolvedValue({})
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('rankStations：市区町村', () => {
  it('「横浜」→ 横浜市（神奈川県を添える）。返却に場所と読み替え・題は「神奈川県・横浜市」', async () => {
    const result = await TOOL_SPECS.rankStations.run(
      { metric: 'lp_near_price', municipality: '横浜' },
      CTX,
    )
    expect(rankFilter()).toMatchObject({ prefectures: ['神奈川県'], municipality: '横浜市' })
    expect(result.forLlm).toMatchObject({
      place: '神奈川県・横浜市',
      prefectures: ['神奈川県'],
      nameNotes: [
        '市区町村「横浜」は 横浜市（神奈川県） として扱いました（ほかに 横浜町（青森県） があります）。',
      ],
    })
    const [effect] = result.effects
    if (effect?.kind !== 'ranking') throw new Error('順位表が無い')
    expect(effect.response).toMatchObject({ municipality: '横浜市', near: null, bbox: null })
    expect(rankingPanel(effect.response).title).toBe(
      '最寄地価公示価格（2026年）（神奈川県・横浜市・上位）',
    )
  })

  it('大阪の地図の「港区」は大阪市港区（地図の範囲で決めたことを書く）', async () => {
    const result = await TOOL_SPECS.rankStations.run(
      { metric: 'lp_near_price', municipality: '港区' },
      { ...CTX, viewport: OSAKA_VIEW },
    )
    expect(rankFilter()).toMatchObject({ prefectures: ['大阪府'], municipality: '大阪市港区' })
    expect(JSON.stringify(result.forLlm)).toContain('地図の表示範囲にある 大阪市港区（大阪府）')
  })

  it('決まらない「中区」は図を作らず、集計も走らせずに候補を返す', async () => {
    const result = await TOOL_SPECS.rankStations.run(
      { metric: 'lp_near_price', municipality: '中区' },
      CTX,
    )
    expect(result.effects).toEqual([])
    expect(db.rankByColumn).not.toHaveBeenCalled()
    expect(result.forLlm).toMatchObject({
      error: '場所（市区町村・起点の駅・範囲）を決められませんでした',
      problems: [
        {
          input: '中区',
          candidates: [
            { municipality: '横浜市中区', prefecture: '神奈川県', stationCount: 2 },
            { municipality: '名古屋市中区', prefecture: '愛知県', stationCount: 1 },
            { municipality: '広島市中区', prefecture: '広島県', stationCount: 1 },
          ],
        },
      ],
    })
  })

  it('エリアを先に決める：決めた市区町村の都道府県で、同じ名前の路線が決まる（大阪市 × 中央線）', async () => {
    const result = await TOOL_SPECS.rankStations.run(
      { metric: 'lp_near_price', municipality: '大阪市', routes: ['中央線'] },
      { ...CTX, viewport: TOKYO_VIEW },
    )
    expect(rankFilter()).toMatchObject({
      prefectures: ['大阪府'],
      municipality: '大阪市',
      lines: [99621],
    })
    expect(result.effects).toHaveLength(1)
  })
})

describe('rankStations：起点の駅から N m 以内（「竹橋から 5km 範囲」）', () => {
  it('起点の座標と半径が SQL に入り、各駅に距離が付く。題は「竹橋から 5km」', async () => {
    const result = await TOOL_SPECS.rankStations.run(
      { metric: 'lp_near_price', near: { station: '竹橋', withinM: 5000 } },
      CTX,
    )
    expect(rankFilter().near).toEqual({ ...TAKEBASHI, radiusM: 5000 })
    // 起点の都道府県は添えない（半径は都道府県の境をまたぐ）
    expect(rankFilter().prefectures).toEqual([])
    expect(result.forLlm).toMatchObject({
      place: '竹橋から 5km',
      rows: [
        { rank: 1, name: '新宿三丁目', distance: '4.9km' },
        { rank: 2, name: '竹橋', distance: '0m' },
      ],
    })
    const [effect] = result.effects
    if (effect?.kind !== 'ranking') throw new Error('順位表が無い')
    expect(effect.response.near).toEqual({ grp: '竹橋#0', label: '竹橋', radiusM: 5000 })
    expect(effect.response.rows.map((row) => row.distM)).toEqual([4882, 0])
    expect(rankingPanel(effect.response).title).toBe(
      '最寄地価公示価格（2026年）（竹橋から 5km・上位）',
    )
  })

  // 2026-12-25：起点の駅名も横浜市の県の中だけで探していて、図を作れなかった（家探しでよく使う聞き方）
  it('起点が別の県でもよい：横浜市の駅を、東京駅から 40km 以内で（条件は AND・題に両方入る）', async () => {
    const result = await TOOL_SPECS.rankStations.run(
      {
        metric: 'lp_near_price',
        municipality: '横浜市',
        near: { station: '東京', withinM: 40_000 },
      },
      CTX,
    )
    expect(rankFilter()).toMatchObject({
      prefectures: ['神奈川県'],
      municipality: '横浜市',
      near: { radiusM: 40_000 },
    })
    expect(result.effects).toHaveLength(1)
    expect(result.forLlm).toMatchObject({ place: '神奈川県・横浜市・東京から 40km' })
    expect(result.forLlm).not.toHaveProperty('problems')
  })

  it('同じ名前の起点を決めたら、ほかの候補と、答えに書く言い方を nameNotes に書く（東京都 × 霞ヶ関）', async () => {
    db.stationCatalog.mockResolvedValue([...ORIGIN_STATIONS])
    const result = await TOOL_SPECS.rankStations.run(
      {
        metric: 'lp_near_price',
        prefectures: ['東京都'],
        near: { station: '霞ヶ関', withinM: 20_000 },
      },
      CTX,
    )
    expect(result.forLlm).toMatchObject({
      place: '東京都・霞ヶ関（東京地下鉄）から 20km',
      nameNotes: [
        '起点の「霞ヶ関」は 霞ヶ関（東京都千代田区） として扱いました（ほかに 霞ヶ関（埼玉県川越市） があります）。',
        '答えに、次の文をそのまま添えてください：「起点は霞ヶ関（東京都千代田区）です（同じ名前の駅：霞ヶ関（埼玉県川越市））。」',
      ],
    })
  })

  it('手がかりが割れる起点は、図を作らずに候補を返す（さいたま市 × 霞ヶ関。以前は黙って川越市から測っていた）', async () => {
    db.stationCatalog.mockResolvedValue([...ORIGIN_STATIONS])
    const result = await TOOL_SPECS.rankStations.run(
      {
        metric: 'lp_near_price',
        municipality: 'さいたま市',
        near: { station: '霞ヶ関', withinM: 30_000 },
      },
      CTX,
    )
    expect(result.effects).toEqual([])
    expect(result.forLlm).toMatchObject({
      problems: [{ candidates: [{ station: '霞ヶ関#0' }, { station: '霞ヶ関#1' }] }],
    })
    expect(db.rankByColumn).not.toHaveBeenCalled()
  })

  it('集計半径（radiusM）と起点からの範囲（near.withinM）は混ざらない', async () => {
    const result = await TOOL_SPECS.rankStations.run(
      { metric: 'pop_gr', radiusM: 2000, near: { station: '竹橋', withinM: 5000 } },
      CTX,
    )
    expect(db.rankByColumn.mock.calls[0]?.[0]).toBe('pop_gr_2025_2020_2km')
    expect(rankFilter().near?.radiusM).toBe(5000)
    expect(result.forLlm).toMatchObject({ resolvedMetric: 'pop_gr_2025_2020_2km' })
  })

  it('起点が決まらない（府中は 4 か所）・半径が無いときは、図を作らずに直し方を返す', async () => {
    const ambiguous = await TOOL_SPECS.rankStations.run(
      { metric: 'lp_near_price', near: { station: '府中', withinM: 3000 } },
      CTX,
    )
    expect(ambiguous.effects).toEqual([])
    expect(JSON.stringify(ambiguous.forLlm)).toContain('府中#0')
    expect(db.rankByColumn).not.toHaveBeenCalled()
  })

  it('範囲の外の半径は丸めて、そう書く', async () => {
    const result = await TOOL_SPECS.rankStations.run(
      { metric: 'lp_near_price', near: { station: '竹橋', withinM: 300_000 } },
      CTX,
    )
    expect(rankFilter().near?.radiusM).toBe(100_000)
    expect(result.forLlm).toMatchObject({
      place: '竹橋から 100km',
      nameNotes: ['半径は 100m〜100km なので、100km にしました。'],
    })
  })

  it('0 件なら図を作らず、条件に場所の言い方を載せる', async () => {
    db.rankByColumn.mockResolvedValue({ rows: [], total: 0 })
    const result = await TOOL_SPECS.rankStations.run(
      { metric: 'lp_near_price', near: { station: '竹橋', withinM: 200 } },
      CTX,
    )
    expect(result.effects).toEqual([])
    expect(result.forLlm).toMatchObject({
      total: 0,
      conditions: { place: '竹橋から 200m' },
    })
  })
})

describe('起点から届く駅が無いとき（0 件の説明・2026-12-25）', () => {
  const HIYOSHI: StationListItem = {
    ...LISTED,
    grp: '日吉#1',
    stationName: '日吉',
    label: '日吉',
    prefecture: '神奈川県',
    municipality: '横浜市港北区',
    distM: 17_960,
  }
  const NEAREST_JA =
    '距離のほかの条件に合う駅でいちばん近いのは 日吉（神奈川県横浜市港北区）で、東京から直線距離で約 18km です（10km 以内にはありません）。'
  const SELECTOR = { municipality: '横浜市', near: { station: '東京', withinM: 10_000 } }
  /** 頼まれた 10km なら 0 件、上限まで広げれば 1 駅。 */
  const isWidened = (filter: StationFilter) => (filter.near?.radiusM ?? 0) > 10_000

  beforeEach(() => {
    db.rankByColumn.mockImplementation(async (_key: string, filter: StationFilter) =>
      isWidened(filter)
        ? { rows: [{ ...RANK_ROWS[0], stationName: '綱島', distM: 20_610 }], total: 1 }
        : { rows: [], total: 0 },
    )
    db.scatterPoints.mockResolvedValue([])
    db.listStations.mockImplementation(async (filter: StationFilter) =>
      isWidened(filter) ? [HIYOSHI] : [],
    )
  })

  it('順位は hint に、同じ条件の順位でいちばん近い駅までの距離を添える（一覧では引かない）', async () => {
    const asked = { ...SELECTOR, metric: 'condo70', operators: ['東急'], routeTypes: [2] }
    const { effects, forLlm } = await TOOL_SPECS.rankStations.run(
      { ...asked, maxValue: 4000, excludeLowN: true },
      CTX,
    )
    expect(effects).toEqual([])
    expect(forLlm).toMatchObject({
      conditions: { place: '神奈川県・横浜市・東京から 10km' },
      hint: expect.stringMatching(
        /指標の値がある駅がありません。.*距離のほかの条件に合い、この指標の値がある駅でいちばん近いのは 綱島（東京都）で、東京から直線距離で約 20.7km です（10km 以内にはありません）。$/,
      ),
    })
    const [first, second] = db.rankByColumn.mock.calls
    expect(second?.[0]).toBe(first?.[0])
    // 距離のほかは、0 件になったのと同じ条件
    expect(second?.[1]).toEqual({ ...first?.[1], near: { ...first?.[1].near, radiusM: 100_000 } })
    expect(second?.[2]).toEqual({ ...first?.[2], limit: 1, sort: 'distance' })
    expect(db.listStations).not.toHaveBeenCalled()
  })

  it('散布は hint に、広げた散布で点になる駅のうち、いちばん近い駅までの距離を添える（⚠ で外れる駅は挙げない）', async () => {
    const asked = { ...SELECTOR, operators: ['東急'], routeTypes: [2], excludeLowN: true }
    const flagged = { grp: '綱島#0', stationName: '綱島', x: 1, y: 1, xFlag: 1, yFlag: 0 }
    type Flag = string | null
    db.scatterPoints.mockImplementation(
      async (_x: string, _y: string, _xFlag: Flag, _yFlag: Flag, filter: StationFilter) =>
        isWidened(filter) ? [flagged, SCATTER_ROWS[1]] : [],
    )
    const { forLlm } = await TOOL_SPECS.compareGrowth.run(
      { ...asked, x: 'pop_gr', y: 'lp_gr' },
      CTX,
    )
    expect(forLlm).toMatchObject({
      hint: expect.stringContaining(
        '距離のほかの条件に合い、両方の指標の値がある駅でいちばん近いのは 日吉（',
      ),
    })
    const [first, second] = db.scatterPoints.mock.calls
    // 距離のほかは、0 件になったのと同じ条件
    expect(second?.slice(0, 4)).toEqual(first?.slice(0, 4))
    expect(second?.[4]).toEqual({ ...first?.[4], near: { ...first?.[4].near, radiusM: 100_000 } })
    expect(listFilter()).toMatchObject({ grps: ['日吉#1'], near: { radiusM: 100_000 } })
  })

  it('一覧は note に、データセットは hint に、同じ説明を添える', async () => {
    const list = await TOOL_SPECS.listStations.run(SELECTOR, CTX)
    expect(list.forLlm).toMatchObject({ count: 0, note: expect.stringContaining(NEAREST_JA) })
    const dataset = await TOOL_SPECS.buildDataset.run(
      { stations: SELECTOR, metrics: ['pop_2020_1km'] },
      CTX,
    )
    expect(dataset.forLlm).toMatchObject({
      error: '条件に合う駅が 0 件でした',
      hint: expect.stringContaining(NEAREST_JA),
    })
  })

  it('データセットの 0 件でも、同じ名前の起点をどう読んだかを落とさない', async () => {
    db.stationCatalog.mockResolvedValue([...ORIGIN_STATIONS])
    const stations = { municipality: '八王子市', near: { station: '霞ヶ関', withinM: 20_000 } }
    db.listStations.mockResolvedValue([])
    const { forLlm } = await TOOL_SPECS.buildDataset.run(
      { stations, metrics: ['pop_2020_1km'] },
      CTX,
    )
    expect(forLlm).toMatchObject({
      nameNotes: [expect.stringContaining('霞ヶ関（東京都千代田区）'), expect.anything()],
    })
  })

  it('駅でない地点の起点でも同じ', async () => {
    const point = { lon: 139.767, lat: 35.681, withinM: 10_000 }
    const { forLlm } = await TOOL_SPECS.listStations.run(
      { prefectures: ['神奈川県'], near: point },
      CTX,
    )
    expect(forLlm).toMatchObject({
      note: expect.stringContaining('指定した地点から直線距離で約 18km です（10km 以内には'),
    })
  })

  it('起点で絞っていない 0 件は、引き直さない', async () => {
    db.listStations.mockResolvedValue([])
    const { forLlm } = await TOOL_SPECS.listStations.run({ municipality: '横浜市' }, CTX)
    expect(forLlm).toMatchObject({ count: 0, note: expect.stringMatching(/伝えてください。$/) })
    expect(db.listStations).toHaveBeenCalledTimes(1)
  })
})

describe('rankStations：範囲（bbox）', () => {
  it('範囲が SQL に入り、題は「地図の表示範囲」。逆さの範囲は集計せずに直し方を返す', async () => {
    const result = await TOOL_SPECS.rankStations.run(
      { metric: 'lp_near_price', bbox: [139.5, 35.4, 139.8, 35.6] },
      CTX,
    )
    expect(rankFilter().bbox).toEqual({ west: 139.5, south: 35.4, east: 139.8, north: 35.6 })
    expect(result.forLlm).toMatchObject({ place: '地図の表示範囲' })
    vi.clearAllMocks()
    const reversed = await TOOL_SPECS.rankStations.run(
      { metric: 'lp_near_price', bbox: [139.8, 35.4, 139.5, 35.6] },
      CTX,
    )
    expect(reversed.effects).toEqual([])
    expect(db.rankByColumn).not.toHaveBeenCalled()
    expect(reversed.forLlm).toMatchObject({ problems: [{ input: 'bbox' }] })
  })
})

describe('compareGrowth：ランキングと同じ場所の条件', () => {
  it('市区町村と起点が散布の条件に入り、返却・応答・題に場所が入る', async () => {
    const result = await TOOL_SPECS.compareGrowth.run(
      {
        x: 'pop_gr',
        y: 'rate_covid',
        municipality: '港北区',
        near: { station: '新横浜', withinM: 3000 },
      },
      CTX,
    )
    expect(db.scatterPoints.mock.calls[0]?.[4]).toMatchObject({
      prefectures: ['神奈川県'],
      municipality: '横浜市港北区',
      near: { lon: 139.617085176, lat: 35.507935764, radiusM: 3000 },
    })
    expect(result.forLlm).toMatchObject({ place: '神奈川県・横浜市港北区・新横浜から 3km' })
    const [effect] = result.effects
    if (effect?.kind !== 'growth') throw new Error('散布が無い')
    expect(effect.response).toMatchObject({
      municipality: '横浜市港北区',
      near: { grp: '新横浜#0', label: '新横浜', radiusM: 3000 },
    })
    expect(scatterPanel(effect.response).title).toContain(
      '（神奈川県・横浜市港北区・新横浜から 3km）',
    )
  })

  it('決まらない言い方は、散布の集計を走らせない', async () => {
    const result = await TOOL_SPECS.compareGrowth.run(
      { x: 'pop_gr', y: 'rate_covid', near: { station: '日本橋', withinM: 3000 } },
      CTX,
    )
    expect(result.effects).toEqual([])
    expect(db.scatterPoints).not.toHaveBeenCalled()
  })
})

describe('listStations：起点・市区町村（セレクタ）', () => {
  it('起点の駅から N m 以内。各駅に距離が付く', async () => {
    const result = await TOOL_SPECS.listStations.run(
      { near: { station: '竹橋', withinM: 3000 } },
      CTX,
    )
    expect(listFilter().near).toEqual({ ...TAKEBASHI, radiusM: 3000 })
    expect(result.forLlm).toMatchObject({ stations: [{ grp: '九段下#0', distance: '850m' }] })
  })

  it('駅でない地点（lon・lat）と、以前の名前 radiusM も受ける（互換）', async () => {
    await TOOL_SPECS.listStations.run({ near: { lon: 139.7, lat: 35.68, radiusM: 2000 } }, CTX)
    expect(listFilter().near).toEqual({ lon: 139.7, lat: 35.68, radiusM: 2000 })
    expect(db.stationCatalog).not.toHaveBeenCalled()
  })

  it('経度と緯度を取り違えた地点は、一覧を引かずに直し方を返す', async () => {
    const result = await TOOL_SPECS.listStations.run(
      { near: { lon: 35.68, lat: 139.7, withinM: 2000 } },
      CTX,
    )
    expect(db.listStations).not.toHaveBeenCalled()
    expect(result.forLlm).toMatchObject({ problems: [{ input: 'near' }] })
  })

  it('「港北区」→ 横浜市港北区（神奈川県を添える・読み替えを書く）', async () => {
    const result = await TOOL_SPECS.listStations.run({ municipality: '港北区' }, CTX)
    expect(listFilter()).toMatchObject({
      prefectures: ['神奈川県'],
      municipality: '横浜市港北区',
    })
    expect(result.forLlm).toMatchObject({
      nameNotes: ['市区町村「港北区」は 横浜市港北区（神奈川県） として扱いました。'],
    })
  })

  it('決まらない言い方は一覧を引かずに候補を返す', async () => {
    const result = await TOOL_SPECS.listStations.run({ municipality: '府中' }, CTX)
    expect(db.listStations).not.toHaveBeenCalled()
    expect(result.forLlm).toMatchObject({ problems: [{ input: '府中' }] })
  })
})

describe('buildDataset：署名つきの条件に、決めた場所が入る（CSV を作り直しても同じ駅）', () => {
  it('起点は座標と半径、市区町村は決めた値で署名される', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const result = await TOOL_SPECS.buildDataset.run(
      {
        stations: { municipality: '千代田', near: { station: '竹橋', withinM: 2000 } },
        metrics: ['pop_2020_1km'],
      },
      CTX,
    )
    const token = JSON.stringify(result.forLlm).match(/t=([^&"]+)/u)?.[1]
    expect(token).toBeDefined()
    const verified = verifyDatasetToken(token ?? '', { secret: datasetSecret(), now: Date.now() })
    expect(verified.ok && verified.query.selector).toMatchObject({
      prefectures: ['東京都'],
      municipality: '千代田区',
      near: { ...TAKEBASHI, radiusM: 2000 },
    })
  })
})

describe('「このあたり」（inMapView・地図に表示中の範囲・2026-10-09 B3）', () => {
  const SHIBUYA = { west: 139.66, south: 35.63, east: 139.74, north: 35.69 }
  const JAPAN = { west: 122.9, south: 24.0, east: 153.9, north: 45.6 }

  it('ランキング：送信時の地図の範囲が SQL の範囲に入り、題は「地図の表示範囲」', async () => {
    const result = await TOOL_SPECS.rankStations.run(
      { metric: 'lp_gr', inMapView: true },
      { ...CTX, viewport: SHIBUYA },
    )
    expect(rankFilter().bbox).toEqual(SHIBUYA)
    expect(result.forLlm).toMatchObject({ place: '地図の表示範囲' })
    const [effect] = result.effects
    if (effect?.kind !== 'ranking') throw new Error('順位表が無い')
    // ⤢ で開いた図も同じ範囲（応答に範囲を返す＝図の URL の figBbox になる）
    expect(effect.response.bbox).toEqual(SHIBUYA)
    expect(rankingPanel(effect.response).title).toContain('（地図の表示範囲・上位）')
    // 名前の解決は無いので、全駅の索引も読まない
    expect(db.stationCatalog).not.toHaveBeenCalled()
  })

  it('散布・一覧も同じ', async () => {
    await TOOL_SPECS.compareGrowth.run(
      { x: 'pop_gr', y: 'rate_covid', inMapView: true },
      { ...CTX, viewport: SHIBUYA },
    )
    expect(db.scatterPoints.mock.calls[0]?.[4]).toMatchObject({ bbox: SHIBUYA })
    await TOOL_SPECS.listStations.run({ inMapView: true }, { ...CTX, viewport: SHIBUYA })
    expect(listFilter().bbox).toEqual(SHIBUYA)
  })

  it('地図の範囲が無い・日本全体に近い広さなら、集計を走らせずに直し方を返す', async () => {
    const noMap = await TOOL_SPECS.rankStations.run({ metric: 'lp_gr', inMapView: true }, CTX)
    expect(noMap.effects).toEqual([])
    expect(JSON.stringify(noMap.forLlm)).toContain('地図の表示範囲が届いていません')
    const wide = await TOOL_SPECS.rankStations.run(
      { metric: 'lp_gr', inMapView: true },
      { ...CTX, viewport: JAPAN },
    )
    expect(JSON.stringify(wide.forLlm)).toContain('日本全体に近い広さ')
    expect(db.rankByColumn).not.toHaveBeenCalled()
  })

  it('ランキング・散布・一覧のスキーマは inMapView を受ける（AI SDK はスキーマで検証する＝無いと黙って落ちる）', () => {
    const inputs = [
      TOOL_SPECS.rankStations.inputSchema.parse({ metric: 'lp_gr', inMapView: true }),
      TOOL_SPECS.compareGrowth.inputSchema.parse({ x: 'pop_gr', y: 'rate_covid', inMapView: true }),
      TOOL_SPECS.listStations.inputSchema.parse({ inMapView: true }),
    ]
    for (const input of inputs) expect(input).toMatchObject({ inMapView: true })
    // データセット（MCP だけ）の対象集合には足さない（地図が無い）
    const dataset = TOOL_SPECS.buildDataset.inputSchema.parse({
      stations: { inMapView: true },
      metrics: ['pop_2020_1km'],
    })
    expect(dataset.stations).not.toHaveProperty('inMapView')
  })

  it('地図があっても、頼まれなければ範囲で絞らない（名前を決めるのにだけ使う）', async () => {
    await TOOL_SPECS.rankStations.run({ metric: 'lp_gr' }, { ...CTX, viewport: SHIBUYA })
    expect(rankFilter()).not.toHaveProperty('bbox')
  })
})

describe('全駅の索引のキャッシュ', () => {
  it('名前が無い呼び出しは索引を読まない。続けて呼んでも 1 回だけ読む', async () => {
    await TOOL_SPECS.rankStations.run({ metric: 'lp_near_price' }, CTX)
    expect(db.stationCatalog).not.toHaveBeenCalled()
    await TOOL_SPECS.rankStations.run({ metric: 'lp_near_price', municipality: '横浜市' }, CTX)
    await TOOL_SPECS.rankStations.run(
      { metric: 'lp_near_price', near: { station: '竹橋', withinM: 1000 } },
      CTX,
    )
    expect(db.stationCatalog).toHaveBeenCalledTimes(1)
  })

  it('読めなかったときは持たない（次の呼び出しで読み直す）', async () => {
    db.stationCatalog.mockRejectedValueOnce(new Error('DB が落ちている'))
    await expect(
      TOOL_SPECS.rankStations.run({ metric: 'lp_near_price', municipality: '横浜市' }, CTX),
    ).rejects.toThrow('DB が落ちている')
    await TOOL_SPECS.rankStations.run({ metric: 'lp_near_price', municipality: '横浜市' }, CTX)
    expect(db.stationCatalog).toHaveBeenCalledTimes(2)
    expect(rankFilter().municipality).toBe('横浜市')
  })
})

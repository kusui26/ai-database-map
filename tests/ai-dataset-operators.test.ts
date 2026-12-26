/**
 * build_dataset と /api/dataset：会社の列（operators）・乗降客数の意味の注意・確定できない指標のまとめ
 * （2026-12-13・プラグイン 0.8.26・輸送計画の黄金テスト）。DB を差し替えて、道具の応答と CSV／meta.json を確かめる。
 *
 * 東急東横線の需要分析で、モデルは乗換駅を見分けようと get_station_detail を 1 駅ずつ呼び（6 回中 5 回・1 回に 6〜9 駅）、
 * 無い年の指標を 1 つ直すたびに build_dataset を呼び直していた（最大 4 回）。どちらも道具の応答に要るものが無かった。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { type StationListItem } from '@/shared/api'
import { datasetSecret, signDatasetToken, type DatasetQuery } from '@/ai/dataset/token'
import { resetRateLimitStore } from '@/ai/rate-limit'

const db = vi.hoisted(() => ({
  listStations: vi.fn(),
  datasetRows: vi.fn(),
  stationHazardSummaries: vi.fn(),
}))

vi.mock('@/db/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/db/queries')>()
  return { ...actual, ...db }
})

const { TOOL_SPECS } = await import('@/ai/tool-specs')
const { GET } = await import('@/app/api/dataset/route')

const CTX = { origin: 'http://localhost:3000' }

function station(grp: string, label: string, operators: string | null): StationListItem {
  return {
    grp,
    stationName: label,
    label,
    prefecture: '東京都',
    municipality: '目黒区',
    municipalityCode: '13110',
    lon: 139.7,
    lat: 35.6,
    nOp: operators === null ? null : operators.split('・').length,
    operators,
    paxLatest: 1000,
  }
}

const NAKAMEGURO = station('中目黒#0', '中目黒', '東急電鉄・東京地下鉄')
const YUTENJI = station('祐天寺#0', '祐天寺', '東急電鉄')
const VALUES = {
  '中目黒#0': { pax_2019: 196777, pax_2024: 381738, rate_covid: 94, flag_covid: 1 },
  '祐天寺#0': { pax_2019: 32013, pax_2024: 29907, rate_covid: -6.6 },
}
const TOTAL = '駅にある全社・全路線の合計'

beforeEach(() => {
  resetRateLimitStore()
  db.listStations.mockResolvedValue([NAKAMEGURO, YUTENJI])
  db.datasetRows.mockResolvedValue(VALUES)
  db.stationHazardSummaries.mockResolvedValue([])
})

afterEach(() => {
  vi.clearAllMocks()
})

/** 道具の応答（forLlm）のうち、ここで見る部分（ほかのキーは読み捨てる）。 */
const datasetForLlmSchema = z.object({
  preview: z.object({ header: z.array(z.string()), rows: z.array(z.array(z.string())) }).optional(),
  notes: z.array(z.string()).optional(),
  error: z.string().optional(),
  problems: z.array(z.object({ metric: z.string() })).optional(),
})
type DatasetForLlm = z.infer<typeof datasetForLlmSchema>

async function buildDataset(input: Record<string, unknown>): Promise<DatasetForLlm> {
  const parsed = TOOL_SPECS.buildDataset.inputSchema.parse(input)
  const result = await TOOL_SPECS.buildDataset.run(parsed, CTX)
  return datasetForLlmSchema.parse(result.forLlm)
}

describe('build_dataset：会社の列と、乗降客数の意味', () => {
  it('識別列の最後（lat の後）に operators が入り、行には乗降の多い順の会社名', async () => {
    const result = await buildDataset({
      grps: ['中目黒#0', '祐天寺#0'],
      metrics: ['pax_2019', 'pax_2024', 'rate_covid'],
    })
    const header = result.preview?.header ?? []
    expect(header.slice(0, 8)).toEqual([
      'grp',
      'station_name',
      'prefecture',
      'municipality',
      'municipality_code',
      'lon',
      'lat',
      'operators',
    ])
    expect(result.preview?.rows[0]?.[7]).toBe('東急電鉄・東京地下鉄')
    expect(result.preview?.rows[1]?.[7]).toBe('東急電鉄')
  })

  it('乗降客数の列を頼んだ回だけ、全社の合計であることと operators 列を notes で先に言う', async () => {
    const withPax = await buildDataset({
      grps: ['中目黒#0'],
      metrics: ['pax_2024', 'pop_2020_1km'],
    })
    const note = withPax.notes?.find((each) => each.includes(TOTAL))
    expect(note).toContain('operators 列')
    // 既定で埋めた事実（pop の半径・年）の次、欠損・フラグの注意より前
    const index = withPax.notes?.findIndex((each) => each.includes(TOTAL)) ?? -1
    const flags = withPax.notes?.findIndex((each) => each.includes('フラグ列は')) ?? -1
    expect(index).toBeGreaterThanOrEqual(0)
    if (flags >= 0) expect(index).toBeLessThan(flags)

    const withoutPax = await buildDataset({ grps: ['中目黒#0'], metrics: ['pop_2020_1km'] })
    expect(withoutPax.notes?.some((each) => each.includes(TOTAL))).toBe(false)
  })

  it('long は会社の列を持たないので、wide にあると言う', async () => {
    const result = await buildDataset({ grps: ['中目黒#0'], metrics: ['pax_2024'], shape: 'long' })
    expect(result.preview?.header).toEqual(['grp', 'station_name', 'prefecture', 'key', 'value'])
    expect(result.notes?.find((each) => each.includes(TOTAL))).toContain(
      'shape: "wide" の operators 列',
    )
  })
})

describe('build_dataset：確定できない指標は全部まとめて返し、DB に行かない', () => {
  it('無い年の指標 2 つ（2035 年の 15〜64 歳・65 歳以上）→ 1 回の応答で両方と指定ごとの失敗', async () => {
    const result = await buildDataset({
      grps: ['中目黒#0', '祐天寺#0'],
      metrics: [
        'pax_2024',
        'rate_covid',
        'pop_gr_pred_2024_2035_1km',
        'pop15_64_gr_pred_2024_2035_1km',
        'pop65_gr_pred_2024_2035_1km',
      ],
    })
    expect(result.error).toContain('指標を 2 件確定できませんでした')
    expect(result.problems?.map((each) => each.metric)).toEqual([
      'pop15_64_gr_pred_2024_2035_1km',
      'pop65_gr_pred_2024_2035_1km',
    ])
    expect(db.listStations).not.toHaveBeenCalled()
    expect(db.datasetRows).not.toHaveBeenCalled()
  })

  it('1 つだけなら以前と同じ形（problems は付けない）', async () => {
    const result = await buildDataset({
      grps: ['中目黒#0'],
      metrics: ['pax_2024', 'pop65_gr_pred_2024_2040_1km'],
    })
    expect(result.error).toBe(
      '指定した年の指標がありません: pop65_gr_pred_2024_2040_1km（2024・2040）',
    )
    expect(result).not.toHaveProperty('problems')
  })
})

/** build_dataset が発行するのと同じ署名 URL で、/api/dataset を開く。 */
async function open(query: DatasetQuery, kind?: 'meta'): Promise<Response> {
  const signed = signDatasetToken(query, { secret: datasetSecret(), now: Date.now() })
  const suffix = kind === undefined ? '' : `&kind=${kind}`
  return GET(new Request(`http://localhost:3000/api/dataset?t=${signed.token}${suffix}`))
}

describe('/api/dataset：CSV と meta.json にも同じ列と注意', () => {
  const PAX: DatasetQuery = {
    grps: ['中目黒#0', '祐天寺#0'],
    keys: ['pax_2019', 'pax_2024', 'rate_covid', 'flag_covid'],
    shape: 'wide',
  }

  it('CSV：識別列に operators、他社と共用の駅は 2 社', async () => {
    const response = await open(PAX)
    expect(response.status).toBe(200)
    const lines = (await response.text()).trimEnd().split('\n')
    expect(lines[0]).toBe(
      'grp,station_name,prefecture,municipality,municipality_code,lon,lat,operators,pax_2019,pax_2024,rate_covid,flag_covid',
    )
    expect(lines[1]).toBe(
      '中目黒#0,中目黒,東京都,目黒区,13110,139.7,35.6,東急電鉄・東京地下鉄,196777,381738,94,1',
    )
    expect(lines[2]).toBe(
      '祐天寺#0,祐天寺,東京都,目黒区,13110,139.7,35.6,東急電鉄,32013,29907,-6.6,0',
    )
  })

  const metaSchema = z.object({ idColumns: z.array(z.string()), notes: z.array(z.string()) })

  it('meta.json：idColumns に operators・乗降客数の列があれば同じ注意', async () => {
    const meta = metaSchema.parse(await (await open(PAX, 'meta')).json())
    expect(meta.idColumns.at(-1)).toBe('operators')
    expect(meta.notes.find((each) => each.includes(TOTAL))).toContain('operators 列')

    const population = metaSchema.parse(
      await (
        await open({ grps: ['中目黒#0'], keys: ['pop_2020_1km'], shape: 'wide' }, 'meta')
      ).json(),
    )
    expect(population.notes.some((each) => each.includes(TOTAL))).toBe(false)
  })

  it('meta.json（long）：idColumns は long の CSV にある 3 列だけ・会社は wide にあると言う', async () => {
    const query: DatasetQuery = { ...PAX, shape: 'long' }
    const meta = metaSchema.parse(await (await open(query, 'meta')).json())
    expect(meta.idColumns).toEqual(['grp', 'station_name', 'prefecture'])
    const header = (await (await open(query)).text()).split('\n')[0] ?? ''
    expect(header.split(',').slice(0, meta.idColumns.length)).toEqual(meta.idColumns)
    expect(meta.notes.find((each) => each.includes(TOTAL))).toContain(
      'shape: "wide" の operators 列',
    )
  })

  it('meta.json（wide）：idColumns は CSV の先頭の列と同じ並び', async () => {
    const meta = metaSchema.parse(await (await open(PAX, 'meta')).json())
    const header = (await (await open(PAX)).text()).split('\n')[0] ?? ''
    expect(header.split(',').slice(0, meta.idColumns.length)).toEqual(meta.idColumns)
  })
})

describe('将来推計の無い駅の注意（2026-12-24）：道具の応答と meta.json の両方で、駅の名前を挙げて言う', () => {
  const PRED = 'pop_pred_2024_2050_1km'
  const BASE = 'pop_pred_2024_2020_1km'
  const QUERY: DatasetQuery = { grps: ['中目黒#0', '祐天寺#0'], keys: [PRED], shape: 'wide' }
  const NOTE = `${PRED}：祐天寺 には推計が無い（R6推計のもとになる2020年の人口が 0 人）ので、値は入っていない。「0 人になる」という推計ではない。ほかの駅の 0 は推計の値。`
  const metaSchema = z.object({
    columns: z.array(z.object({ key: z.string() })),
    notes: z.array(z.string()),
  })
  /** 中目黒は 2 人から 0 人になる推計、祐天寺は推計が無い（行が無い）。DB と同じく、頼んだ列だけを返す。 */
  const STORED: Readonly<Record<string, Readonly<Record<string, number>>>> = {
    '中目黒#0': { [PRED]: 0, [BASE]: 2 },
    '祐天寺#0': {},
  }

  beforeEach(() => {
    db.datasetRows.mockImplementation(async (grps: readonly string[], keys: readonly string[]) =>
      Object.fromEntries(
        grps.map((grp) => [
          grp,
          Object.fromEntries(
            Object.entries(STORED[grp] ?? {}).filter(([key]) => keys.includes(key)),
          ),
        ]),
      ),
    )
  })

  it('build_dataset：もとの年の列を引いて見分け、その列は CSV にもプレビューにも足さない', async () => {
    const result = await buildDataset({ grps: ['中目黒#0', '祐天寺#0'], metrics: [PRED] })
    expect(result.notes).toContain(NOTE)
    expect(result.preview?.header.at(-1)).toBe(PRED)
    expect(result.preview?.header).not.toContain(BASE)
  })

  it('meta.json にも同じ注意が入り、columns は頼んだ列だけ', async () => {
    const meta = metaSchema.parse(await (await open(QUERY, 'meta')).json())
    expect(meta.notes).toContain(NOTE)
    expect(meta.columns.map(({ key }) => key)).toEqual([PRED])
  })

  it('CSV は頼んだ列だけを引き、0 人になる推計は 0、推計の無い駅は空欄', async () => {
    const lines = (await (await open(QUERY)).text()).trimEnd().split('\n')
    expect(lines[0]?.endsWith(`,operators,${PRED}`)).toBe(true)
    expect(lines.slice(1).map((line) => [line.split(',')[1], line.split(',').at(-1)])).toEqual([
      ['中目黒', '0'],
      ['祐天寺', ''],
    ])
    expect(db.datasetRows).toHaveBeenLastCalledWith(QUERY.grps, [PRED])
  })
})

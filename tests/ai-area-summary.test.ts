/**
 * AI の道具 `getAreaSummary`（MCP は `get_area_summary`・2026-10-11 B5d・`docs/261001_fix_user_feedback_ui.md` §6.12.9）。
 *
 * DB と名前の索引だけを差し替え、共通 API（`/api/areas/summary`）と同じ組み立て（`loadAreaSummary`）を通す。
 *
 * 見ること：
 * - LLM へ返すのは**サーバが書いた文**（区域の値と年と増減・作り方・内訳の上位と下位・駅の周りは「エリア全体の値ではない」・
 *   色の意味・答え方 answerGuide）。値を作らせない
 * - パネルは要約・推移・内訳（会話の中）、地図はエリアの駅の色分け（`colorStations`）。⤢ はまだ無い（B5e）
 * - 比較は 1 回で 2 つ（比べる表と指数の推移・内訳は出さない）。色分けしない（none）なら地図の操作を送らない
 * - 色分けの指標はファミリ名で受け、半径つきのキーに決める。知らない指標・決まらない名前は理由を返し、集計しない
 * - MCP：15 本目として登録・`present:"echarts"` で推移と内訳の図・地図の範囲（inMapView）は SDK の検めで外れるので空のエリアとして理由
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { type StationFilter, type StationMetricValue } from '@/db/queries'
import { buildAdminIndex } from '@/ai/area-summary/admin-index'
import {
  AREA_SUMMARY_ANSWER_GUIDE_JA,
  areaSummaryForLlm,
  pointAnswerLeadJa,
  pointMethodJa,
} from '@/ai/area-summary/for-llm'
import { provisionalValueGuideJa } from '@/ai/provisional-guide'
import { type SummaryAreasDeps } from '@/ai/area-summary/resolve'
import { type SelectedPoint } from '@/ai/selected-point'
import { buildAreaIndex } from '@/ai/area/place-index'
import { assemble, mapActionsForEffect, panelsForAreaSummary, promotionsFor } from '@/ai/assemble'
import {
  MCP_TOOL_CONFIGS,
  registerMcpTools,
  type McpToolRegistry,
  type McpToolResult,
} from '@/ai/mcp-tools'
import { resetRateLimitStore } from '@/ai/rate-limit'
import { TOOL_SPECS, type ToolRunContext } from '@/ai/tool-specs'
import { type AreaSummaryEffect, type ToolEffect } from '@/ai/types'
import { mapResponseSchema } from '@/shared/protocol'
import { panelPromotionsSchema } from '@/shared/promotion'
import { type Viewport } from '@/shared/viewport'
import { NAME_ROWS, NAME_STATIONS, YOKOHAMA_VIEW } from './fixtures/area-names'
import {
  KAWASAKI_POP_GR,
  KANAGAWA_ROWS,
  KAWASAKI_ROWS,
  TOYOKO_ROWS,
  YOKOHAMA_LP_MED,
  YOKOHAMA_POP_GR,
  YOKOHAMA_ROWS,
  YOKOHAMA_STATION_STATS,
} from './fixtures/area-summary'
import { POINT_MESH_CASES } from './fixtures/point-mesh'

const db = vi.hoisted(() => ({
  areaRows: vi.fn(),
  areaStationStats: vi.fn(),
  stationMetricValues: vi.fn(),
  lineStationsInOrder: vi.fn(),
  datasetRows: vi.fn(),
  stationByGrp: vi.fn(),
  pointMeshValues: vi.fn(),
  townsByCodes: vi.fn(),
}))

vi.mock('@/db/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/db/queries')>()
  return { ...actual, ...db }
})

const names = vi.hoisted(() => ({ summaryAreasDeps: vi.fn() }))
vi.mock('@/ai/area-summary/deps', () => names)

const ALL_ROWS = [...YOKOHAMA_ROWS, ...KAWASAKI_ROWS, ...TOYOKO_ROWS, ...KANAGAWA_ROWS]
/** 日吉の地点（固定データ・2025 年 53,560 人）の円 1 つの答え方。 */
function pointGuideOf(labelJa: string): string {
  const noteJa = '2025年は国勢調査の小地域の人口を当サイトで割り振った値です。'
  return [
    pointAnswerLeadJa([labelJa]),
    provisionalValueGuideJa({ year: 2025, noteJa }, { valueJa: '53,560 人', perStation: true }),
    pointMethodJa([labelJa], { mixed: false, besideMade: true }),
    AREA_SUMMARY_ANSWER_GUIDE_JA,
  ].join('')
}
const CTX: ToolRunContext = { origin: 'http://localhost:3000' }

const NAME_DEPS: SummaryAreasDeps = {
  adminIndex: async () => buildAdminIndex(NAME_ROWS, NAME_STATIONS),
  stationIndex: async () => buildAreaIndex(NAME_STATIONS),
  resolveLines: async () => ({ ok: true, filters: { operators: [], lines: [] }, notes: [] }),
}

/** 知っている区域の行（内訳の子は鍵の子だけ・`area_rows` と同じ返し方）。 */
function rowsFor(keys: readonly string[], withChildren: boolean) {
  return ALL_ROWS.filter(
    (row) =>
      keys.includes(row.key) ||
      (withChildren && row.parentKey !== null && keys.includes(row.parentKey)),
  )
}

/** 指標と絞り込み → その駅の値（横浜市・川崎市・地価）。 */
function valuesFor(key: string, filter: StationFilter): readonly StationMetricValue[] {
  if (key.startsWith('lp_med')) return YOKOHAMA_LP_MED
  if (filter.municipality === '川崎市') return KAWASAKI_POP_GR
  return YOKOHAMA_POP_GR
}

beforeEach(() => {
  vi.resetAllMocks()
  names.summaryAreasDeps.mockReturnValue(NAME_DEPS)
  db.areaRows.mockImplementation(async (keys: readonly string[], withChildren: boolean) =>
    rowsFor(keys, withChildren),
  )
  db.areaStationStats.mockResolvedValue(YOKOHAMA_STATION_STATS)
  db.stationMetricValues.mockImplementation(async (key: string, filter: StationFilter) => {
    const values = valuesFor(key, filter)
    return { stationCount: values.length, values }
  })
  // 町丁目の無いエリアは空の並びで呼ぶ（本物は DB を引かずに空を返す）
  db.townsByCodes.mockResolvedValue([])
})

afterEach(() => {
  resetRateLimitStore()
})

type Input = Parameters<typeof TOOL_SPECS.getAreaSummary.run>[0]

async function run(input: unknown, viewport: Viewport | null = null) {
  const spec = TOOL_SPECS.getAreaSummary
  const parsed: Input = spec.inputSchema.parse(input)
  return spec.run(parsed, { ...CTX, viewport })
}

function areaEffectOf(effects: readonly ToolEffect[]): AreaSummaryEffect {
  const effect = effects.find((each): each is AreaSummaryEffect => each.kind === 'areaSummary')
  if (effect === undefined) throw new Error('エリアの要約の副産物がありません')
  return effect
}

/** LLM 向けの要約を JSON の形で読む（型の共用体を潰さずに中身を見る）。 */
function llmOf(forLlm: unknown): Record<string, unknown> {
  return JSON.parse(JSON.stringify(forLlm))
}

describe('横浜市全体（区域の値・内訳・駅の周り・色分け）', () => {
  it('LLM へはサーバが書いた文（年と増減・作り方・内訳の上位と下位・答え方）', async () => {
    const { effects, forLlm } = await run({ areas: [{ municipality: '横浜市' }] })
    const llm = llmOf(forLlm)
    expect(llm.areas).toEqual([
      expect.objectContaining({
        name: '神奈川県横浜市',
        totals: expect.arrayContaining([
          expect.objectContaining({
            headline: '3,750,952 人（2025年）・2020→2025年で -0.7%（2015→2020年は +1.4%）',
            method: '公表値',
          }),
        ]),
      }),
    ])
    expect(JSON.stringify(llm)).toContain('西区 +3.1%')
    expect(JSON.stringify(llm)).toContain('金沢区 -3.4%')
    expect(JSON.stringify(llm)).toContain('エリア全体の値ではない')
    expect(llm.answerGuide).toBe(AREA_SUMMARY_ANSWER_GUIDE_JA)
    expect(llm.coloring).toMatchObject({
      colored: true,
      metric: '人口増減率（2020→2025年・1km圏）',
    })
    expect(areaEffectOf(effects).response.areas[0]?.ref).toBe('muni:14100')
  })

  it('パネルは要約・推移・内訳（会話の中）、地図は横浜市の駅の色分け、⤢ はエリアの図を同じ条件で開く', async () => {
    const { effects } = await run({ areas: [{ municipality: '横浜市' }] })
    const effect = areaEffectOf(effects)
    const panels = panelsForAreaSummary(effect)
    expect(panels.map((panel) => panel.type)).toEqual(['areaSummary', 'trendChart', 'barChart'])
    expect(panels.every((panel) => panel.placement === 'inline')).toBe(true)
    expect(mapActionsForEffect(effect)).toEqual([
      { type: 'colorStations', metricKey: 'pop_gr_2025_2020_1km', areas: ['muni:14100'] },
    ])
    // ⤢ の条件は要約のパネルにだけ付く（推移・内訳は同じ図の続き）。既定の色分けでも key を載せる（2026-10-15 B5e）
    expect(promotionsFor(effects)).toEqual([
      { kind: 'area', areas: ['muni:14100'], radiusM: 1000, colorBy: 'pop_gr_2025_2020_1km' },
      null,
      null,
    ])
    // チャットのルートは送る前にこの型で検める（通らなければ回答ごと落ちる）
    expect(panelPromotionsSchema.safeParse(promotionsFor(effects)).success).toBe(true)
    expect(mapResponseSchema.safeParse(assemble(effects, '横浜市は減っています。')).success).toBe(
      true,
    )
  })
})

describe('⤢ の条件の型（エリアの図・2026-10-15 B5e）', () => {
  const area = { kind: 'area', areas: ['muni:14100'], radiusM: 1000, colorBy: 'none' }

  it('エリアは 1〜4 つ（空・5 つは通さない＝図を開けない条件を送らない）', () => {
    expect(panelPromotionsSchema.safeParse([area]).success).toBe(true)
    expect(panelPromotionsSchema.safeParse([{ ...area, areas: [] }]).success).toBe(false)
    const five = ['jp', 'pref:13', 'pref:14', 'muni:14100', 'muni:14130']
    expect(panelPromotionsSchema.safeParse([{ ...area, areas: five }]).success).toBe(false)
  })

  it('色分けの指標は必ず載せる（既定でも key・しなければ none）', () => {
    expect(panelPromotionsSchema.safeParse([{ ...area, colorBy: undefined }]).success).toBe(false)
  })
})

describe('比較・色分けの指定・半径', () => {
  it('横浜市と川崎市は 1 回で比べる（比べる表・内訳は出さない）', async () => {
    const { effects, forLlm } = await run({
      areas: [{ municipality: '横浜市' }, { municipality: '川崎市' }],
    })
    expect(llmOf(forLlm).comparison).toMatchObject({ areas: ['神奈川県横浜市', '神奈川県川崎市'] })
    const panels = panelsForAreaSummary(areaEffectOf(effects))
    expect(panels.map((panel) => panel.type)).toEqual(['areaSummary', 'trendChart'])
    expect(mapActionsForEffect(areaEffectOf(effects))).toEqual([
      {
        type: 'colorStations',
        metricKey: 'pop_gr_2025_2020_1km',
        areas: ['muni:14100', 'muni:14130'],
      },
    ])
    // ⤢ は比べたエリアを同じ並びで開く
    expect(promotionsFor(effects)[0]).toEqual({
      kind: 'area',
      areas: ['muni:14100', 'muni:14130'],
      radiusM: 1000,
      colorBy: 'pop_gr_2025_2020_1km',
    })
  })

  it('横浜市と神奈川県：比べる表に占める割合の行が入り、答え方は割合を作らせない（2026-10-13 B5d″）', async () => {
    const { forLlm } = await run({
      areas: [{ municipality: '横浜市' }, { prefecture: '神奈川県' }],
      colorBy: 'none',
    })
    expect(llmOf(forLlm)).toMatchObject({
      comparison: {
        rows: expect.arrayContaining([
          '人口の占める割合（2025年）：神奈川県の 40.8% / —',
          '将来推計人口の占める割合（2050年）：神奈川県の 41.5% / —',
          '事業所の占める割合（2021年）：神奈川県の 40.8% / —',
          '従業者の占める割合（2021年）：神奈川県の 43.3% / —',
        ]),
        notes: expect.arrayContaining([
          '占める割合は、比べるエリアのうち入っているいちばん近いエリアに対する割合（区は市、市は県、県は全国）。',
        ]),
      },
      answerGuide: expect.stringContaining(
        '割合は comparison の「占める割合」の行にあるときだけ言う',
      ),
    })
  })

  it('答え方：データに無い理由・地域の様子・評価を書かない（2026-10-14・答えに「経済の中心地」「臨海部」を足していた）', () => {
    for (const phrase of [
      'データに無いことは書かない',
      '名前から思い浮かべた地域の様子（臨海部',
      '「中心的な地域」',
      '割合が大きくても「中心」とまとめない',
      'どう読むかは利用者が決める',
    ]) {
      expect(AREA_SUMMARY_ANSWER_GUIDE_JA, phrase).toContain(phrase)
    }
  })

  it('答え方：「どのあたり」は内訳の名前と値で答える（2026-10-14・区を挙げず市の合計だけ答えたことがある）', () => {
    expect(AREA_SUMMARY_ANSWER_GUIDE_JA).toContain(
      '「どのあたり」の問いには内訳（breakdown）の名前と値で答える',
    )
    // 失敗の形を名指しすると（「全体の値だけで終えない」）、かえって全体の値だけで答えた（2026-10-14・7 回中 4 回）
    expect(AREA_SUMMARY_ANSWER_GUIDE_JA).not.toContain('全体の値だけ')
  })

  it('色分けしない（none）なら地図の操作を送らず、そう言う（色分けしたと書かせない）', async () => {
    const { effects, forLlm } = await run({ areas: [{ municipality: '横浜市' }], colorBy: 'none' })
    expect(mapActionsForEffect(areaEffectOf(effects))).toEqual([])
    expect(llmOf(forLlm).coloring).toEqual({
      colored: false,
      meaning: '色分けしていない（colorBy:none）。',
    })
    expect(db.stationMetricValues).not.toHaveBeenCalled()
    // ⤢ で開く図も色分けしない（地図の色分けを図が勝手に足さない）
    expect(promotionsFor(effects)[0]).toMatchObject({ kind: 'area', colorBy: 'none' })
  })

  it('色分けの指標はファミリ名で受け、半径つきのキーに決める（地価の中央値・1km）', async () => {
    const { effects, forLlm } = await run({
      areas: [{ municipality: '横浜市' }],
      colorBy: 'lp_med',
    })
    // 決め方（既定の年）は色分けの欄に書く（名前の読み替えの欄に混ぜない）
    expect(llmOf(forLlm).coloring).toMatchObject({ note: '色分けの指標：2026年（既定）' })
    expect(llmOf(forLlm)).not.toHaveProperty('nameNotes')
    expect(db.stationMetricValues).toHaveBeenCalledWith('lp_med_2026_1km', expect.anything())
    expect(mapActionsForEffect(areaEffectOf(effects))[0]).toMatchObject({
      metricKey: 'lp_med_2026_1km',
    })
    expect(promotionsFor(effects)[0]).toMatchObject({ colorBy: 'lp_med_2026_1km' })
  })

  it('将来推計の色分けは 2050 年、質問に年が書いてあればその年（2026-12-26・260728 §10.9）', async () => {
    const spec = TOOL_SPECS.getAreaSummary
    const input = spec.inputSchema.parse({
      areas: [{ municipality: '横浜市' }],
      colorBy: 'pop_pred',
    })
    const colored = async (askedYears: readonly number[]): Promise<unknown> => {
      const { effects } = await spec.run(input, { ...CTX, viewport: null, askedYears })
      return mapActionsForEffect(areaEffectOf(effects))[0]
    }
    expect(await colored([])).toMatchObject({ metricKey: 'pop_pred_2024_2050_1km' })
    expect(await colored([2070])).toMatchObject({ metricKey: 'pop_pred_2024_2070_1km' })
  })

  it('6 つ以外の半径は 1km にして言う', async () => {
    const { effects, forLlm } = await run({ areas: [{ municipality: '横浜市' }], radiusM: 3000 })
    expect(areaEffectOf(effects).response.radiusM).toBe(1000)
    expect(llmOf(forLlm).nameNotes).toContain('半径 3000m は無いため、1km圏で集計しました。')
    // ⤢ は集計した半径で開く（頼まれた 3000m ではない）
    expect(promotionsFor(effects)[0]).toMatchObject({ radiusM: 1000 })
  })
})

describe('LLM 向けの要約の形', () => {
  it('内訳は増減の大きい順と小さい順（「増えた上位」とは書かない）・色の段は駅のある段だけ', async () => {
    const { effects } = await run({ areas: [{ municipality: '横浜市' }] })
    const response = areaEffectOf(effects).response
    const legend = response.legend
    const [first, ...rest] = legend?.classes ?? []
    if (first === undefined || legend === null) throw new Error('凡例がありません')
    const emptied = {
      ...response,
      legend: { ...legend, classes: [{ ...first, count: 0 }, ...rest] },
    }
    expect(JSON.stringify(llmOf(areaSummaryForLlm(emptied, [])).coloring)).not.toContain(
      first.labelJa,
    )
    const areas = JSON.stringify(llmOf(areaSummaryForLlm(response, [])).areas)
    expect(areas).toContain('"highest":["西区 +3.1%')
    expect(areas).toContain('"lowest":["金沢区 -3.4%')
    expect(areas).toContain('上位でも増えたとは限らない')
  })
})

describe('2025 年の人口の作り方と、増減の起点（2026-12-23・261222 PR-2）', () => {
  const MADE_HOW = '2025年は国勢調査の小地域の人口を当サイトで割り振った値です。'
  const HIYOSHI = POINT_MESH_CASES[0]

  /** 1 つ目のエリアの区域の値（系統の名前 → 渡した欄）。 */
  function totalsOf(forLlm: unknown): Map<string, Record<string, unknown>> {
    const schema = z.object({
      areas: z.array(z.object({ totals: z.array(z.record(z.string(), z.unknown())) })),
    })
    const [area] = schema.parse(llmOf(forLlm)).areas
    return new Map(area?.totals.map((total) => [String(total.label), total]))
  }

  it('市（公表値）：起点の人数は渡し、作り方の断りは区域の値に付けない（駅の周りの値にだけ）', async () => {
    const { forLlm } = await run({ areas: [{ municipality: '横浜市' }] })
    const totals = totalsOf(forLlm)
    expect(totals.get('人口')).toMatchObject({ start: '2020年 3,777,491 人' })
    expect(totals.get('将来推計人口')).toMatchObject({ start: '推計の起点 2020年 3,777,491 人' })
    for (const total of totals.values()) expect(total).not.toHaveProperty('note')
    // 率を持たない系統（事業所・従業者・年齢）には起点を足さない
    expect(totals.get('事業所（民営）')).not.toHaveProperty('start')
    expect(JSON.stringify(llmOf(forLlm).areas)).toContain(`駅の周りの${MADE_HOW}`)
  })

  it('地点の円：人口の値に作り方の断り・推計の起点は推計の 2020 年（国勢調査の 2020 年と別の数）', async () => {
    if (HIYOSHI === undefined) throw new Error('固定データが空')
    db.pointMeshValues.mockResolvedValue({
      cells250: HIYOSHI.cells250,
      cells500: HIYOSHI.cells500,
      values: new Map(Object.entries(HIYOSHI.values)),
    })
    const spec = TOOL_SPECS.getAreaSummary
    const selectedPoint = { point: { lon: 139.642, lat: 35.55 }, radiusM: 1000 } as const
    const { forLlm } = await spec.run(spec.inputSchema.parse({ areas: [{ here: true }] }), {
      ...CTX,
      selectedPoint,
    })
    const totals = totalsOf(forLlm)
    expect(totals.get('人口')).toMatchObject({ start: '2020年 50,732 人', note: MADE_HOW })
    expect(totals.get('将来推計人口')).toMatchObject({ start: '推計の起点 2020年 49,986 人' })
    expect(totals.get('将来推計人口')).not.toHaveProperty('note')
  })

  it('区域の値の無い要約（地図の範囲・6 つ以外の半径）でも、駅の周りの 2025 年の値に作り方の断りがある', async () => {
    const { forLlm } = await run({ areas: [{ inMapView: true }] }, YOKOHAMA_VIEW)
    const text = JSON.stringify(llmOf(forLlm).areas)
    expect(text).toContain('人口（2025年）中央値')
    expect(text).toContain(`駅の周りの${MADE_HOW}`)
  })
})

describe('理由を返して集計しない', () => {
  it('知らない色分けの指標（候補つき）', async () => {
    const { effects, forLlm } = await run({ areas: [{ municipality: '横浜市' }], colorBy: 'nope' })
    expect(effects).toEqual([])
    expect(llmOf(forLlm)).toHaveProperty('error')
    expect(db.areaRows).not.toHaveBeenCalled()
  })

  it('決まらない名前は候補つきの理由（推測で選ばない）', async () => {
    const { effects, forLlm } = await run({ areas: [{ municipality: 'ほげ市' }] })
    expect(effects).toEqual([])
    expect(JSON.stringify(forLlm)).toContain('市区町村「ほげ市」が見つかりません')
    expect(db.areaRows).not.toHaveBeenCalled()
  })

  it('エリアは 1〜4 つ（5 つは入力の形で弾く）', () => {
    const five = Array.from({ length: 5 }, () => ({ municipality: '横浜市' }))
    expect(TOOL_SPECS.getAreaSummary.inputSchema.safeParse({ areas: five }).success).toBe(false)
    expect(TOOL_SPECS.getAreaSummary.inputSchema.safeParse({ areas: [] }).success).toBe(false)
  })
})

/**
 * エリアの候補は、色分けの指標の誤りより先に返す（2026-11-15）。
 *
 * 順位・散布の「名前の候補は、指標・年の誤りより先に返す」（`ai-tool-names.test.ts`・2026-11-13）と同じ決まり。
 * 以前は、本番で「東西線の沿線」と知らない指標を一緒に渡すと指標の誤りだけが返り、色分けをやめると候補が 6 本返った。
 */
describe('エリアの候補は、色分けの指標の誤りより先に返す', () => {
  const UNKNOWN_METRIC = '未知の指標です'

  it('同じ名前（「中区」）と知らない色分けの指標 → 指標の誤りでなく候補', async () => {
    const { effects, forLlm } = await run({ areas: [{ municipality: '中区' }], colorBy: 'nope' })
    expect(effects).toEqual([])
    expect(llmOf(forLlm)).toMatchObject({ problems: [{ input: '中区' }] })
    expect(JSON.stringify(forLlm)).toContain('横浜市中区')
    expect(JSON.stringify(forLlm)).not.toContain(UNKNOWN_METRIC)
    expect(db.areaRows).not.toHaveBeenCalled()
  })

  it('名前が決まれば、知らない色分けの指標は今までどおり断る（集計もしない）', async () => {
    const { effects, forLlm } = await run({ areas: [{ municipality: '横浜市' }], colorBy: 'nope' })
    expect(effects).toEqual([])
    expect(JSON.stringify(forLlm)).toContain(UNKNOWN_METRIC)
    expect(db.areaRows).not.toHaveBeenCalled()
  })
})

describe('地図の範囲（アプリのチャットだけ）', () => {
  it('このあたり（inMapView）は送信時の地図の範囲で、範囲の駅の分布と色分け（区域の値は出さない）', async () => {
    const { effects } = await run(
      { areas: [{ inMapView: true }], colorBy: 'lp_med' },
      YOKOHAMA_VIEW,
    )
    const effect = areaEffectOf(effects)
    expect(effect.response.areas[0]).toMatchObject({ kind: 'bbox', totals: [] })
    expect(mapActionsForEffect(effect)).toEqual([
      {
        type: 'colorStations',
        metricKey: 'lp_med_2026_1km',
        areas: ['bbox:139.55,35.4,139.72,35.55'],
      },
    ])
    // 区域の行は引かない（鍵が無いので、本物の areaRows は DB に行かずに空を返す）。
    expect(db.areaRows).toHaveBeenCalledWith([], true)
  })
})

type RegisteredTool = {
  readonly name: string
  /** 広告した入力の型（MCP の SDK はこれで入力を検めてから callback を呼ぶ）。 */
  readonly inputSchema: z.ZodTypeAny
  readonly callback: (input: unknown) => Promise<McpToolResult>
}

function mcpTools(): RegisteredTool[] {
  const tools: RegisteredTool[] = []
  const server: McpToolRegistry = {
    registerTool: (name, config, callback) => {
      tools.push({ name, inputSchema: config.inputSchema, callback })
    },
    registerResource: () => {},
  }
  registerMcpTools(server, 'http://localhost:3000')
  return tools
}

/** 先頭の content のテキスト（型ガードで取り出す）。 */
function firstTextOf(result: McpToolResult): string {
  const item = result.content[0]
  if (item === undefined || item.type !== 'text') throw new Error('先頭がテキストではありません')
  return item.text
}

/** SDK と同じく、広告した型で入力を検めてから呼ぶ（広告する型は loose なので、知らない引数も道具の手前まで届く）。 */
function callLikeSdk(tool: RegisteredTool, args: unknown): Promise<McpToolResult> {
  return tool.callback(tool.inputSchema.parse(args))
}

function mcpTool(name: string): RegisteredTool {
  const tool = mcpTools().find((each) => each.name === name)
  if (tool === undefined) throw new Error(`${name} が登録されていない`)
  return tool
}

describe('道具の説明（すべての問でモデルに見えている）', () => {
  it('地図の表示範囲・駅の道具の名前・起点の駅から N m を書かない（関係の無い問の最初の一手が変わった・§6.17.1）', () => {
    const { description } = TOOL_SPECS.getAreaSummary
    // 「…地図の表示範囲の全体」と書くと「この区で人口が増えている駅は？」が地図の範囲で絞った（区で答えたのは 10 回中 6 回）
    expect(description).not.toContain('地図の表示範囲')
    // 「1 つの駅の値は駅の道具（getStationDetail・getStationProfile）」と書くと「東京駅の人口推移」が 5 回とも getStationProfile へ
    expect(description).not.toMatch(/getStation(Detail|Profile)/)
    // 冒頭に「起点の駅から N m」と書くと「東京駅と新宿駅の人口を比べて」を駅から 1km のエリア 2 つとして比べた（5 回中 5 回）
    expect(description).not.toContain('起点の駅から')
    const { near } = TOOL_SPECS.getAreaSummary.inputSchema.shape.areas.element.shape
    expect(near.unwrap().description).toContain('起点の駅から N m')
    // 駅を並べる問いとの線引きは残す（「横浜市で人口が増えている駅は？」は rankStations）
    expect(description).toContain('駅を並べる問い（「人口が増えている駅は？」）は rankStations')
  })
})

describe('MCP（15 本目・get_area_summary）', () => {
  it('英語の説明：公表値は市区町村・都道府県だけと言う（沿線・円の 2025 年は当サイトの割り振り・2026-12-23）', () => {
    const { descriptionEn } = MCP_TOOL_CONFIGS.getAreaSummary
    expect(descriptionEn).not.toMatch(/: official population up to/)
    expect(descriptionEn).toContain('official counts for municipalities and prefectures')
    expect(descriptionEn).toContain('for corridors and circles, mesh apportionment')
    expect(descriptionEn).toContain('allocated from the census small-area counts')
  })

  it('登録され、present:"echarts" で推移と内訳の図も返す（要約そのものは表と文なので図にしない）', async () => {
    expect(MCP_TOOL_CONFIGS.getAreaSummary.mcpName).toBe('get_area_summary')
    expect(mcpTools()).toHaveLength(15)
    const result = await mcpTool('get_area_summary').callback({
      areas: [{ municipality: '横浜市' }],
      present: 'echarts',
    })
    expect(result.isError).toBeUndefined()
    const structured = JSON.parse(JSON.stringify(result.structuredContent))
    expect(structured.panels.map((panel: { type: string }) => panel.type)).toEqual([
      'areaSummary',
      'trendChart',
      'barChart',
    ])
    expect(structured.mapActions[0]).toMatchObject({ type: 'colorStations' })
    expect(structured.presenters.echarts).toBeDefined()
    expect(structured.result.answerGuide).toBe(AREA_SUMMARY_ANSWER_GUIDE_JA)
  })

  it('MCP に地図の範囲は無い：入れ子の areas[].inMapView も黙って外さず、場所つきで断る（集計しない・2026-10-13）', async () => {
    // 以前は SDK が外して空のエリアになり、「エリアが空です」と理由を取り違えていた
    const result = await callLikeSdk(mcpTool('get_area_summary'), {
      areas: [{ municipality: '横浜市' }, { inMapView: true }],
    })
    expect(result.isError).toBe(true)
    const parsed: unknown = JSON.parse(firstTextOf(result))
    expect(parsed).toMatchObject({
      unknownArgs: [
        {
          arg: 'areas[1].inMapView',
          usable: ['prefecture', 'municipality', 'line', 'widthM', 'near', 'point'],
          note: expect.stringContaining('MCP の呼び出しには地図が無い'),
        },
      ],
    })
    expect(db.areaRows).not.toHaveBeenCalled()
  })

  it('MCP で起点の駅（near）は使える（チャットには見せないが、MCP には見せる）', async () => {
    const result = await callLikeSdk(mcpTool('get_area_summary'), {
      areas: [{ near: { station: '竹橋', withinM: 5000 } }],
      colorBy: 'none',
    })
    expect(firstTextOf(result)).not.toContain('広告していない引数')
  })
})

describe('地点の周り（アプリのチャットの here・MCP の point・2026-12-09・261208 §7）', () => {
  // 本番の関数の返り値（#225 の評価の地点・日吉駅の南西 610m・1km）。半径を替えても同じ値を返す（見たいのは円の作り方）。
  const HIYOSHI = POINT_MESH_CASES[0]
  const HERE: SelectedPoint = { point: { lon: 139.642, lat: 35.55 }, radiusM: 1000 }

  beforeEach(() => {
    if (HIYOSHI === undefined) throw new Error('固定データに日吉の地点が無い')
    db.pointMeshValues.mockResolvedValue({
      cells250: HIYOSHI.cells250,
      cells500: HIYOSHI.cells500,
      values: new Map(Object.entries(HIYOSHI.values)),
    })
  })

  async function runHere(input: unknown, here: SelectedPoint | null = HERE) {
    const spec = TOOL_SPECS.getAreaSummary
    return spec.run(spec.inputSchema.parse(input), { ...CTX, selectedPoint: here })
  }

  it('here は、その回の地点と地図の半径から円を描く（座標はモデルに書かせない）。名前は「選んだ地点から 1km」', async () => {
    const { effects, forLlm } = await runHere({ areas: [{ here: true }] })
    expect(db.pointMeshValues).toHaveBeenCalledWith(139.642, 35.55, 1000)
    const llm = llmOf(forLlm)
    expect(llm.areas).toEqual([
      expect.objectContaining({ area: 'point:139.642,35.55@1000', name: '選んだ地点から 1km' }),
    ])
    expect(JSON.stringify(llm.areas)).toContain(
      '53,560 人（2025年）・2020→2025年で +5.6%（2015→2020年は +8.0%）',
    )
    // 2025 年の作り方は注記で渡る（「2025 年は無い」はどこにも無い）
    expect(JSON.stringify(llm.notes)).toContain(
      '人口の 2025 年は、国勢調査の小地域の人口を当サイトで割り振った値',
    )
    expect(JSON.stringify(llm)).not.toMatch(
      /人口の 2025 年（国勢調査のメッシュが未公表）|人口の実績は 2020 年まで/,
    )
    expect(areaEffectOf(effects).response.areas[0]?.ref).toBe('point:139.642,35.55@1000')
  })

  it('答え方：年は、人口の実績はどのエリアも 2025 年まで・年齢の実績は 2020 年まで（2026-12-23）', () => {
    expect(AREA_SUMMARY_ANSWER_GUIDE_JA).toContain(
      '人口の実績はどのエリアも 2025 年まで、年齢の実績は 2020 年まで',
    )
    expect(AREA_SUMMARY_ANSWER_GUIDE_JA).not.toContain('沿線と駅の周りは 2020 年まで')
  })

  it('答え方の先頭に、地点の円の値の言い方（名前と作り方の括弧）を置く。地点の無い要約は前のまま', async () => {
    const point = llmOf((await runHere({ areas: [{ here: true }] })).forLlm)
    // 名前の言い方 → 2025 年の人口の断り → ほかの値の作り方（2026-12-24・組み合わせは `tests/ai-provisional-guide.test.ts`）
    expect(point.answerGuide).toBe(pointGuideOf('選んだ地点から 1km'))
    const city = llmOf((await runHere({ areas: [{ municipality: '横浜市' }] })).forLlm)
    expect(city.answerGuide).toBe(AREA_SUMMARY_ANSWER_GUIDE_JA)
  })

  it('これからの人口だけを聞く回（文脈の futureOnly）は、2025 年の断りの添え方を載せない（2026-12-24・261222 PR-3）', async () => {
    const spec = TOOL_SPECS.getAreaSummary
    const input = spec.inputSchema.parse({ areas: [{ here: true }] })
    const guideAt = async (futureOnly: boolean): Promise<unknown> =>
      llmOf((await spec.run(input, { ...CTX, selectedPoint: HERE, futureOnly })).forLlm).answerGuide
    expect(await guideAt(true)).not.toContain('当サイトで割り振った値')
    expect(await guideAt(false)).toBe(pointGuideOf('選んだ地点から 1km'))
  })

  it('半径：言われたら withinM（2km）、言われなければ地図の半径（地図が 2km なら 2km）', async () => {
    await runHere({ areas: [{ here: true, withinM: 2000 }] })
    expect(db.pointMeshValues).toHaveBeenLastCalledWith(139.642, 35.55, 2000)
    await runHere({ areas: [{ here: true }] }, { ...HERE, radiusM: 2000 })
    expect(db.pointMeshValues).toHaveBeenLastCalledWith(139.642, 35.55, 2000)
  })

  it.each([
    [50, 100, '100m'],
    [30000, 20000, '20km'],
  ])('半径 %i m は %i m に収め、収めたと言う（100〜20,000m）', async (asked, used, label) => {
    const { forLlm } = await runHere({ areas: [{ here: true, withinM: asked }] })
    expect(db.pointMeshValues).toHaveBeenLastCalledWith(139.642, 35.55, used)
    expect(llmOf(forLlm).nameNotes).toEqual([
      `地点からの距離は 100m〜20km なので、${label} にしました。`,
    ])
  })

  it('町丁目の代表点の回（townCode）は町丁目の円（town:コード@m）。名前は「日吉本町三丁目の代表点から 1km」・出典に位置参照情報（2026-12-09・PR-5）', async () => {
    db.townsByCodes.mockResolvedValue([
      {
        code: '141090030003',
        prefName: '神奈川県',
        muniCode: '14109',
        muniName: '横浜市港北区',
        name: '日吉本町三丁目',
        lon: 139.637497,
        lat: 35.549862,
      },
    ])
    const town: SelectedPoint = {
      point: { lon: 139.6375, lat: 35.54986 },
      radiusM: 1000,
      townCode: '141090030003',
    }
    const { effects, forLlm } = await runHere({ areas: [{ here: true, withinM: 2000 }] }, town)
    expect(db.townsByCodes).toHaveBeenCalledWith(['141090030003'])
    expect(db.pointMeshValues).toHaveBeenCalledWith(139.6375, 35.54986, 2000)
    const llm = llmOf(forLlm)
    expect(llm.areas).toEqual([
      expect.objectContaining({
        area: 'town:141090030003@2000',
        name: '日吉本町三丁目の代表点から 2km',
      }),
    ])
    expect(llm.answerGuide).toBe(pointGuideOf('日吉本町三丁目の代表点から 2km'))
    const response = areaEffectOf(effects).response
    expect(response.areas[0]?.ref).toBe('town:141090030003@2000')
    expect(response.sources.some((each) => each.source.startsWith('位置参照情報 国土交通省'))).toBe(
      true,
    )
  })

  it('町丁目の無い地点の回（townCode が無い・null）は、地点の円のまま', async () => {
    const { forLlm } = await runHere({ areas: [{ here: true }] }, { ...HERE, townCode: null })
    expect(llmOf(forLlm).areas).toEqual([
      expect.objectContaining({ area: 'point:139.642,35.55@1000', name: '選んだ地点から 1km' }),
    ])
    expect(db.townsByCodes).not.toHaveBeenCalledWith(['141090030003'])
  })

  it('地点を選んでいない回（文脈に地点が無い）の here は、理由を返して集計しない', async () => {
    const { effects, forLlm } = await runHere({ areas: [{ here: true }] }, null)
    expect(effects).toEqual([])
    expect(JSON.stringify(forLlm)).toContain('地図で選んだ地点が届いていません')
    expect(db.pointMeshValues).not.toHaveBeenCalled()
  })

  it('1 つのエリアに here と市区町村は書けない（比べるならエリアを分ける）。分ければ地点と区を 1 回で比べる', async () => {
    const mixed = await runHere({ areas: [{ here: true, municipality: '港北区' }] })
    expect(JSON.stringify(mixed.forLlm)).toContain('1 つのエリアに municipality・here があります')
    const { forLlm } = await runHere({ areas: [{ here: true }, { municipality: '港北区' }] })
    const llm = llmOf(forLlm)
    expect(llm.comparison).toEqual(
      expect.objectContaining({ areas: ['選んだ地点から 1km', '神奈川県横浜市港北区'] }),
    )
  })

  it('MCP の point：座標から円を描く（半径の省略は 1km）。チャットの here は広告せず、送られたら断る', async () => {
    const tool = mcpTool('get_area_summary')
    const result = await callLikeSdk(tool, {
      areas: [{ point: { lon: 139.642, lat: 35.55 } }],
      colorBy: 'none',
    })
    expect(result.isError).toBeUndefined()
    expect(db.pointMeshValues).toHaveBeenCalledWith(139.642, 35.55, 1000)
    expect(firstTextOf(result)).toContain('point:139.642,35.55@1000')
    const here = await callLikeSdk(tool, { areas: [{ here: true }] })
    expect(here.isError).toBe(true)
    expect(firstTextOf(here)).toContain('areas[0].here')
  })

  it('MCP の point の書き違い（radius）は、黙って外して 1km で数えずに断る（point も知らない引数を通す型）', async () => {
    const result = await callLikeSdk(mcpTool('get_area_summary'), {
      areas: [{ point: { lon: 139.642, lat: 35.55, radius: 2000 } }],
    })
    expect(result.isError).toBe(true)
    expect(JSON.parse(firstTextOf(result))).toMatchObject({
      unknownArgs: [{ arg: 'areas[0].point.radius', usable: ['lon', 'lat', 'withinM'] }],
    })
    expect(db.pointMeshValues).not.toHaveBeenCalled()
  })

  it.each([
    ['経度と緯度の取り違え', { lon: 35.55, lat: 139.642 }],
    // 範囲は DB の関数と同じ四角（経度 122〜154・緯度 20〜46）なので、ソウルは中に入る（区画が無い円として数える）
    ['範囲の外（北京）', { lon: 116.397, lat: 39.909 }],
  ])(
    'MCP の point：数えられる範囲の外（%s）は、lon と lat が何かを添えた理由を返して集計しない',
    async (_label, point) => {
      const result = await callLikeSdk(mcpTool('get_area_summary'), { areas: [{ point }] })
      const text = firstTextOf(result)
      expect(text).toContain('数えられる範囲の外です')
      expect(text).toContain('lon は経度（日本は 122〜154）')
      expect(db.pointMeshValues).not.toHaveBeenCalled()
    },
  )
})

import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  TOOL_SPECS,
  TOOL_SPEC_NAMES,
  type ToolRunContext,
  type ToolRunResult,
} from '@/ai/tool-specs'
import {
  activeToolNames,
  createTools,
  executeFromSpec,
  RANK_RANGE_FIELDS,
  rankStationsInputSchema,
} from '@/ai/tools'
import {
  CHAT_INPUT_SCHEMA as AREA_SUMMARY_CHAT_INPUT_SCHEMA,
  CHAT_POINT_INPUT_SCHEMA as AREA_SUMMARY_CHAT_POINT_INPUT_SCHEMA,
  CHAT_WARD_INPUT_SCHEMA as AREA_SUMMARY_CHAT_WARD_INPUT_SCHEMA,
  CHAT_WARD_POINT_INPUT_SCHEMA as AREA_SUMMARY_CHAT_WARD_POINT_INPUT_SCHEMA,
} from '@/ai/area-summary/tool'
import { resolveDatasetColumns } from '@/ai/dataset/columns'
import { APP_GUIDE_TOOL } from '@/ai/guide/tool'
import { createCollector, type ToolEffect } from '@/ai/types'
import { entries } from '@/shared/catalog'

/**
 * **ToolSpec の分離**（`docs/260828_research_claude_auth.md` §10 PR-1）。
 *
 * 目的は「Gemini（AI SDK）と MCP が同じ定義を消費する」ための分離であって、
 * **挙動を 1 ミリも変えない**こと。ここで固定するのは、
 * ① Gemini が見るツール表面（説明・スキーマ）が Spec と**同一の参照**であること、
 * ② アダプタ（`executeFromSpec`）の副産物・エラーの扱いが分離前の execute と同じであること。
 */

describe('TOOL_SPECS（登録の網羅）', () => {
  it('15 ツールが揃っている（増減したら MCP 側の写しも見直す・B4 で getStationProfile・2026-10-11 B5d で getAreaSummary）', () => {
    expect(TOOL_SPEC_NAMES).toEqual([
      'searchStations',
      'listStations',
      'buildDataset',
      'renderMap',
      'getHazardSummary',
      'getStationDetail',
      'getStationProfile',
      'getAreaSummary',
      'rankStations',
      'compareGrowth',
      'getHazardAtPoint',
      'getHazardAlerts',
      'findEvacuationSites',
      'findEscapeDirection',
      'getMetricsCatalog',
    ])
    // 名簿とレジストリのキーが一致（片方だけ増える事故を防ぐ）。
    expect(Object.keys(TOOL_SPECS)).toEqual([...TOOL_SPEC_NAMES])
  })

  it('name はキーと一致し、説明は空でない', () => {
    for (const key of TOOL_SPEC_NAMES) {
      const spec = TOOL_SPECS[key]
      expect(spec.name).toBe(key)
      expect(spec.description.length).toBeGreaterThan(10)
    }
  })

  it('捕捉しないのは純粋な照会（getMetricsCatalog）だけ', () => {
    for (const key of TOOL_SPEC_NAMES) {
      const spec = TOOL_SPECS[key]
      if (key === 'getMetricsCatalog') expect(spec.errorFallbackJa).toBeNull()
      else expect(typeof spec.errorFallbackJa).toBe('string')
    }
  })
})

describe('説明の例の年（2026-12-24・261222 PR-3）', () => {
  /** モデルが見る文（説明と、引数の型の説明）。 */
  const seen = TOOL_SPEC_NAMES.map((key) => {
    const spec = TOOL_SPECS[key]
    return `${spec.description}${JSON.stringify(z.toJSONSchema(spec.inputSchema, { io: 'input' }))}`
  }).join('')
  const newest = Math.max(
    ...entries.flatMap(({ baseMetric, year }) =>
      baseMetric === 'pop' && year !== null ? [year] : [],
    ),
  )

  // 例が `pop_gr_2020_2015_1km` だったとき、「本郷三丁目から 3km 以内で人口が増えている駅は？」に、モデルが例の年（2020・2015）を
  // 自分で付けて、前の 5 年の順位を出した（年を付けた回は、いつも例の年だった）。
  it('例に出す人口のキーは、いちばん新しい国勢調査の年（モデルは例の年をそのまま写す）', () => {
    const keys = [...seen.matchAll(/\bpop(?:_gr)?_(\d{4})_[a-z0-9_]+/g)]
    expect(keys.length).toBeGreaterThanOrEqual(4)
    for (const [key, year] of keys) expect(Number(year), key).toBe(newest)
  })

  // 例の年を [2020, 2025] にしたら、同じ説明の例の指標（乗降客数は 2025 年が無い）で断られた（独立した点検・2026-12-24）
  it('buildDataset の例の年の並びは、例に出す指標のどれでも列を作れる', () => {
    const { shape } = TOOL_SPECS.buildDataset.inputSchema
    const metrics = [...(shape.metrics.description ?? '').matchAll(/"([a-z_]+)"/g)].map(
      ([, family]) => family ?? '',
    )
    const [, list] = (shape.years.description ?? '').match(/例 \[([\d, ]+)\]/) ?? []
    const years = (list ?? '').split(',').map(Number)
    expect(metrics.length).toBeGreaterThanOrEqual(5)
    expect(years.length).toBeGreaterThanOrEqual(2)
    const resolved = resolveDatasetColumns(metrics, 1000, years)
    expect(resolved.ok ? [] : resolved.error).toEqual([])
  })
})

describe('Gemini のツール表面 ＝ Spec（同一の参照・ずれない）', () => {
  const tools = createTools(createCollector(), 'http://localhost:3000')
  /** アプリ内チャットには出さないツール（理由は下のテストに書いてある）。 */
  const GEMINI_EXCLUDED = ['buildDataset', 'getHazardSummary', 'renderMap'] as const
  /** アプリ内チャットだけのツール（Spec の名簿の外・理由は下のテストに書いてある）。 */
  const CHAT_ONLY = ['getAppGuide'] as const
  const isExcluded = (
    key: (typeof TOOL_SPEC_NAMES)[number],
  ): key is (typeof GEMINI_EXCLUDED)[number] => GEMINI_EXCLUDED.some((each) => each === key)

  it('全ツールの説明とスキーマが Spec と同じ物体（アプリ内で出せない 3 本は除外・getAreaSummary と rankStations は下の例外）', () => {
    for (const key of TOOL_SPEC_NAMES) {
      if (isExcluded(key)) continue
      const spec = TOOL_SPECS[key]
      const built = tools[key]
      expect(built.description, key).toBe(spec.description)
      const expected =
        key === 'getAreaSummary'
          ? AREA_SUMMARY_CHAT_INPUT_SCHEMA
          : key === 'rankStations'
            ? rankStationsInputSchema(false, false)
            : spec.inputSchema
      expect(built.inputSchema, key).toBe(expected)
    }
  })

  it('rankStations の値の範囲と近い順は、見せる回（よく行く場所・予算・中古マンション）だけ（2026-12-12・不動産 PR-5）', () => {
    const keysOf = (schema: z.ZodObject): string[] => Object.keys(schema.shape)
    const specKeys = keysOf(TOOL_SPECS.rankStations.inputSchema)
    const range = Object.keys(RANK_RANGE_FIELDS)
    // Spec（MCP と解く型）は範囲と近い順を末尾に持つ。見せない回は外すだけで、残りの並びは Spec のまま（＝足す前の main と同じ）。
    expect(specKeys.slice(-3)).toEqual(['maxValue', 'minValue', 'sortBy'])
    expect(keysOf(rankStationsInputSchema(false, false))).toEqual(
      specKeys.filter((key) => !range.includes(key)),
    )
    expect(rankStationsInputSchema(false, true)).toBe(TOOL_SPECS.rankStations.inputSchema)
    expect(keysOf(rankStationsInputSchema(true, false))).toEqual(
      specKeys.filter((key) => !range.includes(key) && key !== 'inMapView'),
    )
    expect(keysOf(rankStationsInputSchema(true, true))).toEqual(
      specKeys.filter((key) => key !== 'inMapView'),
    )
    // 道具の組は、その回の見せ方の型をそのまま使う（型は 1 回だけ作る＝回ごとに作り直さない）
    const shown = (options: Parameters<typeof createTools>[3]) =>
      createTools(createCollector(), 'http://localhost:3000', null, options).rankStations
        .inputSchema
    expect(shown({})).toBe(rankStationsInputSchema(false, false))
    expect(shown({ showRankRange: false })).toBe(rankStationsInputSchema(false, false))
    expect(shown({ showRankRange: true })).toBe(rankStationsInputSchema(false, true))
    expect(shown({ hideMapView: true })).toBe(rankStationsInputSchema(true, false))
    expect(shown({ hideMapView: true, showRankRange: true })).toBe(
      rankStationsInputSchema(true, true),
    )
  })

  it('getAreaSummary だけは、Spec の型から起点の駅（near）を外した形を見せる（2026-10-11 B5d・§6.17.1）', () => {
    // 見せると「東京駅と新宿駅の人口を比べて」を「駅から 1km」のエリア 2 つとして比べた。解くのは Spec の型（MCP は near を使う）。
    // 地点（2026-12-09・261208 §7）：選んだ地点（here・withinM）は地点を選んでいる回だけ、座標（point）は MCP だけ
    const keysOf = (schema: z.ZodObject): string[] => Object.keys(schema.shape)
    const specAreas = TOOL_SPECS.getAreaSummary.inputSchema.shape.areas.element
    const chatAreas = AREA_SUMMARY_CHAT_INPUT_SCHEMA.shape.areas.element
    const notShown = ['near', 'here', 'withinM', 'point']
    expect(keysOf(chatAreas)).toEqual(keysOf(specAreas).filter((key) => !notShown.includes(key)))
    expect(keysOf(AREA_SUMMARY_CHAT_INPUT_SCHEMA)).toEqual(
      keysOf(TOOL_SPECS.getAreaSummary.inputSchema),
    )
  })

  it('地点を選んでいる回だけ、getAreaSummary に「選んだ地点」（here・withinM）を足した型を見せる（2026-12-09・261208 §7.1）', () => {
    const keysOf = (schema: z.ZodObject): string[] => Object.keys(schema.shape)
    const SELECTED = { point: { lon: 139.642, lat: 35.55 }, radiusM: 1000 }
    const shown = (options: Parameters<typeof createTools>[3]) =>
      createTools(createCollector(), 'http://localhost:3000', null, options).getAreaSummary
        .inputSchema
    expect(shown({})).toBe(AREA_SUMMARY_CHAT_INPUT_SCHEMA)
    expect(shown({ selectedPoint: null })).toBe(AREA_SUMMARY_CHAT_INPUT_SCHEMA)
    expect(shown({ hideMapView: true })).toBe(AREA_SUMMARY_CHAT_WARD_INPUT_SCHEMA)
    expect(shown({ selectedPoint: SELECTED })).toBe(AREA_SUMMARY_CHAT_POINT_INPUT_SCHEMA)
    expect(shown({ selectedPoint: SELECTED, hideMapView: true })).toBe(
      AREA_SUMMARY_CHAT_WARD_POINT_INPUT_SCHEMA,
    )
    // 足すのは前の引数の続き（前の並びはそのまま）。座標（point）は見せない
    const areasOf = (schema: z.ZodObject): string[] => {
      const areas = schema.shape.areas
      const element = areas instanceof z.ZodArray ? areas.element : null
      return element instanceof z.ZodObject ? keysOf(element) : []
    }
    expect(areasOf(AREA_SUMMARY_CHAT_POINT_INPUT_SCHEMA)).toEqual([
      ...areasOf(AREA_SUMMARY_CHAT_INPUT_SCHEMA),
      'here',
      'withinM',
    ])
    expect(areasOf(AREA_SUMMARY_CHAT_WARD_POINT_INPUT_SCHEMA)).toEqual([
      ...areasOf(AREA_SUMMARY_CHAT_WARD_INPUT_SCHEMA),
      'here',
      'withinM',
    ])
    // 道具の説明は変えない（地点の回も、ほかの回と同じ説明）
    expect(
      createTools(createCollector(), 'http://localhost:3000', null, { selectedPoint: SELECTED })
        .getAreaSummary.description,
    ).toBe(TOOL_SPECS.getAreaSummary.description)
  })

  it('buildDataset / getHazardSummary / renderMap は Gemini に出さない', () => {
    // 前 2 本は Layer 2（§5.6・アプリ内にコード実行環境が無い）。renderMap は PR-13——
    // アプリは自前の地図を持っているので、HTML の地図ページを渡す相手がいない。
    for (const key of GEMINI_EXCLUDED) expect(key in tools, key).toBe(false)
    expect(Object.keys(tools)).toHaveLength(
      TOOL_SPEC_NAMES.length - GEMINI_EXCLUDED.length + CHAT_ONLY.length,
    )
  })

  it('アプリのチャットだけの道具は getAppGuide だけで、Spec の名簿（MCP と共通）には入らない（2026-12・261128 §6.4）', () => {
    // 外の AI には同じ中身を MCP の instructions で渡す（`ai/mcp-instructions.ts`）。
    const specKeys: readonly string[] = TOOL_SPEC_NAMES
    const chatOnly = Object.keys(tools).filter((key) => !specKeys.includes(key))
    expect(chatOnly).toEqual([...CHAT_ONLY])
    expect(tools.getAppGuide.description).toBe(APP_GUIDE_TOOL.description)
    expect(tools.getAppGuide.inputSchema).toBe(APP_GUIDE_TOOL.inputSchema)
  })

  it('モデルに見せるのは、アプリそのものについての問いの回だけ全部・ほかの回は getAppGuide を除いた同じ並び（2026-12-06）', () => {
    // 見せるだけで、関係の無い問い（2 駅の比較）の道具の選び方が変わった。外すのは見せる道具（activeTools）だけ
    const all = Object.keys(tools)
    expect(activeToolNames(tools, true)).toEqual(all)
    expect(activeToolNames(tools, false)).toEqual(all.filter((key) => key !== 'getAppGuide'))
    expect(all.at(-1)).toBe('getAppGuide')
  })
})

describe('executeFromSpec（アダプタの不変条件）', () => {
  // 形だけの副産物。collector もアダプタも中身を見ない（運ぶだけ）ので、
  // 巨大な応答型をここで組み立てない。JSON 経由（any→ToolEffect）でキャストを避ける。
  function fakeEffect(kind: ToolEffect['kind']): ToolEffect {
    return JSON.parse(JSON.stringify({ kind, response: {} }))
  }
  const EFFECT_A = fakeEffect('ranking')
  const EFFECT_B = fakeEffect('growth')

  type StubInput = { value: string }

  function stub<Out>(
    behavior: (input: StubInput, ctx: ToolRunContext) => Promise<ToolRunResult<Out>>,
    errorFallbackJa: string | null = '失敗しました',
  ): { errorFallbackJa: string | null; run: typeof behavior } {
    return { errorFallbackJa, run: behavior }
  }

  const VIEWPORT = { west: 139.5, south: 35.5, east: 140, north: 35.9 }

  async function call<Out>(spec: {
    errorFallbackJa: string | null
    run: (input: StubInput, ctx: ToolRunContext) => Promise<ToolRunResult<Out>>
  }): Promise<{ result: Out | { error: string }; drained: readonly ToolEffect[] }> {
    const collector = createCollector()
    const execute = executeFromSpec(spec, collector, {
      origin: 'http://origin',
      viewport: VIEWPORT,
    })
    const result = await execute({ value: 'x' })
    return { result, drained: collector.drain() }
  }

  it('成功：副産物を順序どおり収集し、forLlm を返す', async () => {
    const { result, drained } = await call(
      stub(async () => ({ effects: [EFFECT_A, EFFECT_B], forLlm: { ok: true } })),
    )
    expect(result).toEqual({ ok: true })
    expect(drained).toEqual([EFFECT_A, EFFECT_B])
  })

  it('構造化エラー（forLlm に error）：例外ではないので素通し・副産物なし', async () => {
    const { result, drained } = await call(
      stub(async () => ({ effects: [], forLlm: { error: 'だめ', hint: 'こうして' } })),
    )
    expect(result).toEqual({ error: 'だめ', hint: 'こうして' })
    expect(drained).toEqual([])
  })

  it('Error を投げたら message を返す（分離前の catch と同じ）', async () => {
    const { result, drained } = await call(
      stub<never>(async () => {
        throw new Error('接続できません')
      }),
    )
    expect(result).toEqual({ error: '接続できません' })
    expect(drained).toEqual([])
  })

  it('Error 以外を投げたら errorFallbackJa を返す', async () => {
    const { result } = await call(
      stub<never>(async () => {
        throw 'boom'
      }, 'ランキングに失敗しました'),
    )
    expect(result).toEqual({ error: 'ランキングに失敗しました' })
  })

  it('errorFallbackJa が null なら捕捉しない（純粋な照会は投げたら上へ）', async () => {
    await expect(
      call(
        stub<never>(async () => {
          throw new Error('カタログ破損')
        }, null),
      ),
    ).rejects.toThrow('カタログ破損')
  })

  it('run へ origin と地図の表示範囲が渡る（共通API の絶対 URL・同じ名前の路線を決める文脈）', async () => {
    const seen: ToolRunContext[] = []
    await call(
      stub(async (_input, ctx) => {
        seen.push(ctx)
        return { effects: [], forLlm: { ok: true } }
      }),
    )
    expect(seen).toEqual([{ origin: 'http://origin', viewport: VIEWPORT }])
  })
})

describe('純粋な Spec は直接実行できる（MCP からの消費の予行）', () => {
  it('getMetricsCatalog.run は副産物なしでダイジェストを返す', async () => {
    const { effects, forLlm } = await TOOL_SPECS.getMetricsCatalog.run(
      { category: undefined, baseMetric: undefined },
      { origin: '' },
    )
    expect(effects).toEqual([])
    expect(forLlm).toBeTruthy()
    expect(typeof forLlm).toBe('object')
  })
})

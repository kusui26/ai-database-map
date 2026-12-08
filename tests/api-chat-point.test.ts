/**
 * `/api/chat` の、地図で選んだ地点（`selectedPoint`・`docs/261128_fix_PLAN_app_description.md` §7.2 ②-2・PR-4）を、ルートごと確かめる。
 *
 * - 地点を選んでいる回だけ、システムプロンプトに地点の節（`pointContextPrompt`）を足す。近い駅は地点のカードと同じ API・同じ決め方
 * - 駅を選んでいれば駅の文脈だけ（駅と地点は同時に選ばない）。壊れた地点・DB が読めないときも会話は止めない
 * - 駅の値を返す道具が地点の近くの駅を引いた結果に、断り方（`pointNote`）を添える。名前で聞いた駅・住所の問いの回は添えない
 * - 地点を選んでいない回は、プロンプトも道具の結果も変えない（`api-chat-guide.test.ts` と同じ基準）
 *
 * モデルは `MockLanguageModelV3`、データベースは `@/db/queries` の関数だけ、道具の中身は名前と答え方を返すだけに差し替える
 * （見たいのはルートの配線で、道具の中身ではない）。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { resetRateLimitStore } from '@/ai/rate-limit'
import { ADDRESS_NOTE_JA } from '@/ai/address-question'
import { POINT_NOTE_JA } from '@/ai/selected-point'
import { buildSystemPrompt, pointContextPrompt } from '@/ai/system-prompt'
import { clearAreaCache } from '@/ai/area/catalog'
import { MAP_POINT_LABEL_JA } from '@/shared/map-point'
import { nearbyStationsOf } from '@/shared/nearby-stations'
import { type StationSummary } from '@/shared/api'
import { AREA_STATIONS } from './fixtures/area-catalog'

const current: { model: MockLanguageModelV3 | null } = { model: null }

vi.mock('@/ai/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/ai/client')>()
  return { ...actual, chatModel: () => current.model, isChatConfigured: () => true }
})

vi.mock('@/ai/tool-specs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/ai/tool-specs')>()
  const stubbed = Object.fromEntries(
    Object.entries(actual.TOOL_SPECS).map(([name, spec]) => [
      name,
      { ...spec, run: async () => ({ effects: [], forLlm: { tool: name, answerGuide: 'A' } }) },
    ]),
  )
  return { ...actual, TOOL_SPECS: stubbed }
})

const NEAR: StationSummary[] = [
  // DB は平面の近さで返す（綱島が先に来ることがある）。ルートは測った距離で並べ直す。
  summary('綱島#0', '綱島', 1820),
  summary('日吉#1', '日吉', 612),
  summary('日吉本町#0', '日吉本町', 835),
]

function summary(grp: string, stationName: string, distM: number): StationSummary {
  return {
    grp,
    stationName,
    label: stationName,
    prefecture: '神奈川県',
    lon: 139.6,
    lat: 35.5,
    paxLatest: null,
    distM,
  }
}

const db = vi.hoisted(() => ({
  nearestStations: vi.fn(),
  stationCatalog: vi.fn(),
  stationByGrp: vi.fn(),
}))

vi.mock('@/db/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/db/queries')>()
  return { ...actual, ...db }
})

const { POST } = await import('@/app/api/chat/route')

const USAGE = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
}
const START = { type: 'stream-start' as const, warnings: [] }

type StepAnswer = Awaited<ReturnType<MockLanguageModelV3['doStream']>>

function toolCallStep(toolName: string, input: Record<string, unknown>): StepAnswer {
  return {
    stream: simulateReadableStream({
      chunks: [
        START,
        { type: 'tool-call' as const, toolCallId: 'c1', toolName, input: JSON.stringify(input) },
        {
          type: 'finish' as const,
          finishReason: { unified: 'tool-calls' as const, raw: 'STOP' },
          usage: USAGE,
        },
      ],
    }),
  }
}

function textStep(text: string): StepAnswer {
  return {
    stream: simulateReadableStream({
      chunks: [
        START,
        { type: 'text-start' as const, id: 't1' },
        { type: 'text-delta' as const, id: 't1', delta: text },
        { type: 'text-end' as const, id: 't1' },
        {
          type: 'finish' as const,
          finishReason: { unified: 'stop' as const, raw: 'STOP' },
          usage: USAGE,
        },
      ],
    }),
  }
}

function modelAnswering(steps: readonly StepAnswer[]): MockLanguageModelV3 {
  const queue = [...steps]
  return new MockLanguageModelV3({
    doStream: async () => {
      const next = queue.shift()
      if (next === undefined) throw new Error('テストの応答を使い切った')
      return next
    },
  })
}

type Chunk = Record<string, unknown>

function isChunk(value: unknown): value is Chunk {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function ask(question: string, extra: Record<string, unknown> = {}): Promise<Chunk[]> {
  const response = await POST(
    new Request('http://localhost/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-vercel-forwarded-for': '198.51.100.11' },
      body: JSON.stringify({
        messages: [{ role: 'user', parts: [{ type: 'text', text: question }] }],
        ...extra,
      }),
    }),
  )
  expect(response.status).toBe(200)
  const body = await response.text()
  return body
    .split('\n')
    .filter((line) => line.startsWith('data: ') && !line.includes('[DONE]'))
    .map((line): unknown => JSON.parse(line.slice('data: '.length)))
    .filter(isChunk)
}

/** モデルが受け取ったシステムプロンプト（1 回目の呼び出し）。 */
function systemPrompt(): string {
  const prompt = current.model?.doStreamCalls[0]?.prompt ?? []
  const system = prompt.find((message) => message.role === 'system')
  return system !== undefined && typeof system.content === 'string' ? system.content : ''
}

/** 道具の結果（モデルに返したもの）を 1 つの文字列に。 */
function toolOutputs(chunks: readonly Chunk[]): string {
  return JSON.stringify(chunks.filter((chunk) => chunk.type === 'tool-output-available'))
}

const POINT = [139.642, 35.55] as const

beforeEach(() => {
  resetRateLimitStore()
  clearAreaCache()
  db.nearestStations.mockReset()
  db.nearestStations.mockResolvedValue([...NEAR])
  db.stationCatalog.mockReset()
  db.stationCatalog.mockResolvedValue([...AREA_STATIONS])
  db.stationByGrp.mockReset()
  db.stationByGrp.mockResolvedValue({ grp: '日吉#1', label: '日吉', prefecture: '神奈川県' })
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  current.model = null
})

describe('プロンプトの地点の節', () => {
  it('地点を選んでいる回は、いつものプロンプトのあとに地点の節を足す（近い駅は近い順）', async () => {
    current.model = modelAnswering([textStep('答えました。')])
    await ask('この場所に近い駅は？', { selectedPoint: POINT })
    const expected = pointContextPrompt({ lon: 139.642, lat: 35.55 }, nearbyStationsOf(NEAR))
    expect(systemPrompt()).toBe(buildSystemPrompt() + expected)
    expect(expected).toContain('近い駅は、近い順に 日吉（')
    expect(db.nearestStations).toHaveBeenCalledWith(139.642, 35.55)
  })

  it('地点を選んでいない回は、いつものプロンプトのまま（DB も読まない）', async () => {
    current.model = modelAnswering([textStep('答えました。')])
    await ask('この場所に近い駅は？')
    expect(systemPrompt()).toBe(buildSystemPrompt())
    expect(db.nearestStations).not.toHaveBeenCalled()
  })

  it('駅を選んでいれば駅の文脈だけ（両方来ても、地点の節は足さない）', async () => {
    current.model = modelAnswering([textStep('答えました。')])
    await ask('この駅の人口は？', { selectedGrp: '日吉#1', radiusM: 1000, selectedPoint: POINT })
    expect(systemPrompt()).toContain('を半径1km圏で選択中です（grp="日吉#1"）')
    expect(systemPrompt()).not.toContain(MAP_POINT_LABEL_JA)
    expect(db.nearestStations).not.toHaveBeenCalled()
  })

  it.each([
    ['文字', 'x'],
    ['1 値', [139.642]],
    ['3 値', [139.642, 35.55, 1]],
    ['範囲の外', [999, 35.55]],
    ['数でない要素', ['139.642', '35.55']],
  ])('壊れた地点（%s）は地点なしとして続ける', async (_label, selectedPoint) => {
    current.model = modelAnswering([textStep('答えました。')])
    await ask('この場所に近い駅は？', { selectedPoint })
    expect(systemPrompt()).toBe(buildSystemPrompt())
  })

  it('近くの駅を読めない（DB の失敗）ときは、駅を挙げずに地点だけ渡す', async () => {
    db.nearestStations.mockRejectedValue(new Error('DB に届かない'))
    current.model = modelAnswering([textStep('答えました。')])
    await ask('この場所の水害リスクは？', { selectedPoint: POINT })
    expect(systemPrompt()).toBe(
      buildSystemPrompt() + pointContextPrompt({ lon: 139.642, lat: 35.55 }, []),
    )
  })
})

describe('道具の結果の断り方（pointNote）', () => {
  it('場所を省いた問いで、近くの駅（日吉）の値を引いたら添える', async () => {
    current.model = modelAnswering([
      toolCallStep('getStationProfile', { grp: '日吉#1', radiusM: 1000 }),
      textStep('（選んだ地点の値ではなく、日吉駅から 1km の範囲の値です）人口は…'),
    ])
    const chunks = await ask('この場所の周りの人口は？', { selectedPoint: POINT })
    expect(toolOutputs(chunks)).toContain(JSON.stringify(POINT_NOTE_JA))
  })

  it('近くにない駅（東京）を引いた結果には添えない', async () => {
    current.model = modelAnswering([
      toolCallStep('getStationDetail', { grp: '東京#0', category: 'population' }),
      textStep('東京駅の人口は…'),
    ])
    const chunks = await ask('東京駅の人口推移を教えて', { selectedPoint: POINT })
    expect(toolOutputs(chunks)).not.toContain('pointNote')
  })

  it('近くの駅でも、名前で聞いた駅には添えない（駅そのものの問い）', async () => {
    current.model = modelAnswering([
      toolCallStep('getStationProfile', { grp: '日吉#1', radiusM: 1000 }),
      textStep('日吉駅の周辺は…'),
    ])
    const chunks = await ask('日吉駅の周辺はどんなエリア？', { selectedPoint: POINT })
    expect(toolOutputs(chunks)).not.toContain('pointNote')
  })

  it('住所の問いの回は住所の断り方だけ（2 つの括弧を並べない）', async () => {
    current.model = modelAnswering([
      toolCallStep('getStationProfile', { grp: '日吉#1', radiusM: 1000 }),
      textStep('答えました。'),
    ])
    // 近くの駅の名前を含まない住所（含むと、名前で聞いた駅として地点の断りから外れ、この決まりを試せない）。
    const chunks = await ask('横浜市港北区下田町3丁目の周り1kmの人口は？', {
      selectedPoint: POINT,
    })
    expect(toolOutputs(chunks)).toContain(JSON.stringify(ADDRESS_NOTE_JA))
    expect(toolOutputs(chunks)).not.toContain('pointNote')
  })

  it('地点を選んでいない回は添えない', async () => {
    current.model = modelAnswering([
      toolCallStep('getStationProfile', { grp: '日吉#1', radiusM: 1000 }),
      textStep('答えました。'),
    ])
    const chunks = await ask('この場所の周りの人口は？')
    expect(toolOutputs(chunks)).not.toContain('pointNote')
  })
})

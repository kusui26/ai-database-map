/**
 * `/api/chat`：モデルが年を渡し忘れた将来推計を、質問に書かれた年で決める（2026-12-26・
 * `docs/260728_chat_scatter_plot_timeout_mitigation.md` §10.9）を、ルートごと確かめる。
 *
 * 本番で「福島県で、2050年の推計人口が少ない駅は？」に、2070 年の順位を返していた。モデルは `rankStations {"metric":"pop_pred",…}` と、年を
 * 付けずに呼ぶ（ここでは、その入力をそのまま返すモデルを使う）。質問の文は道具に渡らないので、ルートが年を読んで渡す。
 *
 * やり方は `api-chat-promotions.test.ts` と同じ：モデルは `MockLanguageModelV3`、データベースは `@/db/queries` の関数だけを差し替え、
 * 道具・SDK・ルートは本物を通す。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { resetRateLimitStore } from '@/ai/rate-limit'
import { clearAreaCache } from '@/ai/area/catalog'
import { mapResponseSchema, type Panel } from '@/shared/protocol'
import { AREA_STATIONS } from './fixtures/area-catalog'

const current: { model: MockLanguageModelV3 | null } = { model: null }

vi.mock('@/ai/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/ai/client')>()
  return { ...actual, chatModel: () => current.model, isChatConfigured: () => true }
})

const db = vi.hoisted(() => ({
  stationCatalog: vi.fn(),
  rankByColumn: vi.fn(),
  scatterPoints: vi.fn(),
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

/** 1 手順でツールを 1 回呼ぶ応答。 */
function toolCallStep(toolName: string, input: Record<string, unknown>): StepAnswer {
  const call = { toolCallId: 'c1', toolName, input: JSON.stringify(input) }
  const finishReason = { unified: 'tool-calls' as const, raw: 'STOP' }
  return {
    stream: simulateReadableStream({
      chunks: [
        START,
        { type: 'tool-call' as const, ...call },
        { type: 'finish' as const, finishReason, usage: USAGE },
      ],
    }),
  }
}

function textStep(delta: string): StepAnswer {
  const finishReason = { unified: 'stop' as const, raw: 'STOP' }
  return {
    stream: simulateReadableStream({
      chunks: [
        START,
        { type: 'text-start' as const, id: 't1' },
        { type: 'text-delta' as const, id: 't1', delta },
        { type: 'text-end' as const, id: 't1' },
        { type: 'finish' as const, finishReason, usage: USAGE },
      ],
    }),
  }
}

/** この道具を 1 回呼んで、一言で終えるモデル。 */
function modelCalling(toolName: string, input: Record<string, unknown>): MockLanguageModelV3 {
  const queue = [toolCallStep(toolName, input), textStep('地図と一覧をご覧ください。')]
  return new MockLanguageModelV3({
    doStream: async () => {
      const next = queue.shift()
      if (next === undefined) throw new Error('テストの応答を使い切った')
      return next
    },
  })
}

function isChunk(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 会話（利用者の質問の並び。間に答えを挟む）を送り、最後に届いた図を返す。 */
async function panelsAfter(questions: readonly string[]): Promise<readonly Panel[]> {
  const messages = questions
    .flatMap((question) => [
      { role: 'user', parts: [{ type: 'text', text: question }] },
      { role: 'assistant', parts: [{ type: 'text', text: '2060年の値も見られます。' }] },
    ])
    .slice(0, -1)
  const response = await POST(
    new Request('http://localhost/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-vercel-forwarded-for': '198.51.100.26' },
      body: JSON.stringify({ messages }),
    }),
  )
  const chunks = (await response.text())
    .split('\n')
    .filter((line) => line.startsWith('data: ') && !line.includes('[DONE]'))
    .map((line): unknown => JSON.parse(line.slice('data: '.length)))
    .filter(isChunk)
  const map = chunks.filter((chunk) => chunk.type === 'data-map').at(-1)
  return mapResponseSchema.parse(map?.data).panels
}

/** モデルが順位を頼んだときの、順位表の題。 */
async function rankingTitle(
  questions: readonly string[],
  input: Record<string, unknown> = { metric: 'pop_pred', radiusM: 1000 },
): Promise<string> {
  current.model = modelCalling('rankStations', input)
  const table = (await panelsAfter(questions)).find((panel) => panel.type === 'rankingTable')
  return table?.type === 'rankingTable' ? table.title : ''
}

beforeEach(() => {
  resetRateLimitStore()
  clearAreaCache()
  db.stationCatalog.mockResolvedValue([...AREA_STATIONS])
  db.rankByColumn.mockResolvedValue({
    rows: [
      {
        grp: '赤岩#0',
        stationName: '赤岩',
        prefecture: '福島県',
        value: 4,
        flagValue: 0,
        rank: 1,
      },
    ],
    total: 1,
    outOfBounds: 0,
  })
  db.scatterPoints.mockResolvedValue([
    { grp: '赤岩#0', stationName: '赤岩', x: 4, y: 1, xFlag: 0, yFlag: 0 },
  ])
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  current.model = null
})

describe('順位：モデルが年を渡さなかったとき', () => {
  it.each([
    ['福島県で、2050年の推計人口が少ない駅を5つ教えて', '将来推計人口（2050年・R6推計・1km圏）'],
    ['2070年の将来人口が少ない駅を教えて', '将来推計人口（2070年・R6推計・1km圏）'],
    ['千葉県で、2030年の人口が多い駅は？', '将来推計人口（2030年・R6推計・1km圏）'],
    // 質問に年が無ければ 2050 年
    ['大阪府で、将来の人口が多い駅は？', '将来推計人口（2050年・R6推計・1km圏）'],
  ])('%s → %s', async (question, title) => {
    expect(await rankingTitle([question])).toContain(title)
  })

  it('増減率も、質問の年まで（無ければ 2050 年まで）', async () => {
    const input = { metric: 'pop_gr_pred', municipality: '横浜市' }
    expect(await rankingTitle(['横浜市で、2040年までに人口が増える駅は？'], input)).toContain(
      '2020→2040年',
    )
    expect(await rankingTitle(['横浜市で、将来も人口が増える駅は？'], input)).toContain(
      '2020→2050年',
    )
  })

  it('モデルが年を渡した回は、その年', async () => {
    const input = { metric: 'pop_pred', year: 2060 }
    expect(await rankingTitle(['2070年の将来人口が少ない駅を教えて'], input)).toContain('2060年')
  })

  it('続きの質問は、利用者が前に言った年（答えの文の年は見ない）', async () => {
    const first = '東京都で、2040年の推計人口が多い駅は？'
    expect(await rankingTitle([first, 'じゃあ、千葉県は？'])).toContain('2040年')
    expect(await rankingTitle([first, '神奈川県で、将来の人口が多い駅は？'])).toContain('2040年')
    expect(await rankingTitle([first, '2050年じゃなくて2060年で'])).toContain('2060年')
  })

  it('「10年後」は、今年から数える（値のある、いちばん近い年）', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-26T12:00:00+09:00'), toFake: ['Date'] })
    try {
      expect(await rankingTitle(['10年後の人口が多い駅は？'])).toContain('2035年')
    } finally {
      vi.useRealTimers()
    }
  })

  it('実績の指標は、質問に将来の年があっても最新年のまま', async () => {
    const input = { metric: 'lp_med' }
    expect(await rankingTitle(['2050年に向けて、いま地価が高い駅は？'], input)).toContain('2026年')
  })
})

describe('散布：2 つの軸とも、質問の年', () => {
  it('compareGrowth には年の引数が無い（以前は、年を言っても既定の年だった）', async () => {
    current.model = modelCalling('compareGrowth', { x: 'pop_pred', y: 'pop_gr_pred' })
    const scatter = (await panelsAfter(['2040年の推計人口と、その増減率の散布図を見せて'])).find(
      (panel) => panel.type === 'scatter',
    )
    const axes = scatter?.type === 'scatter' ? [scatter.xLabel, scatter.yLabel] : []
    expect(axes).toEqual([
      expect.stringContaining('2040年・R6推計'),
      expect.stringContaining('2020→2040年'),
    ])
  })
})

/**
 * `/api/chat` の、アプリの案内と住所の問い（`docs/261128_fix_PLAN_app_description.md` §6.4・§7.2 ②-1・PR-3）を、ルートごと確かめる。
 *
 * - **答えのあとの候補**：モデルがアプリの案内（getAppGuide）を呼んだ回だけ、できること 4 つの代表の質問を `data-suggestions` で
 *   送る。図（パネル・地図の操作）は作らない。ほかの道具の回・道具を呼ばない回には送らない（画面はいつもの候補を出す）。
 *   駅を選んでいる回（駅が読めた）は「この駅…」、地図で地点を選んでいる回は「この場所…」を送り、モデルに返す案内は変えない
 *   （2026-12-19・`docs/261219_user_feedback_chat_station_bug.md` §7）
 * - **住所の問いの断り方**：住所らしい言い方（丁目・番地）のある回だけ、システムプロンプトに節を足す。ほかの回は 1 文字も変えない
 * - **モデルに見せる道具**：getAppGuide（アプリのチャットだけの道具）を見せるのは、アプリそのものについての問いの回だけ。
 *   ほかの回に見える道具は main と同じ 12 本・同じ並び（見せるだけで 2 駅の比較の道具の選び方が変わった・2026-12-06）
 *
 * やり方は `api-chat-promotions.test.ts` と同じ：モデルは `MockLanguageModelV3`、データベースは `@/db/queries` の 1 関数だけを
 * 差し替え、道具・SDK・ルートは本物を通す。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { resetRateLimitStore } from '@/ai/rate-limit'
import { ADDRESS_GUIDE_LEAD_JA, ADDRESS_NOTE_JA } from '@/ai/address-question'
import { guideSuggestionsJa } from '@/ai/guide/tool'
import {
  addressQuestionPrompt,
  buildSystemPrompt,
  RANK_RANGE_LINES_JA,
  TRAVEL_TIME_LINE_JA,
} from '@/ai/system-prompt'
import { clearAreaCache } from '@/ai/area/catalog'
import { mapResponseSchema } from '@/shared/protocol'
import { panelPromotionsSchema } from '@/shared/promotion'
import { answerSuggestionsSchema } from '@/shared/suggestions'
import { type RankRow } from '@/db/queries'
import { AREA_STATIONS } from './fixtures/area-catalog'

const current: { model: MockLanguageModelV3 | null } = { model: null }

vi.mock('@/ai/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/ai/client')>()
  return { ...actual, chatModel: () => current.model, isChatConfigured: () => true }
})

const RANK_ROWS: RankRow[] = [
  { grp: 'C#0', stationName: 'C駅', prefecture: '千葉県', value: 12.3, flagValue: 0, rank: 1 },
]

// 全駅の索引（住所らしい問いの回だけ読む・駅名の「丁目」を外す）と、選んでいる駅・地点の近くの駅（地図の文脈）。
// 本物の DB に行かせない。
const db = vi.hoisted(() => ({
  stationCatalog: vi.fn(),
  stationByGrp: vi.fn(),
  nearestStations: vi.fn(),
}))

vi.mock('@/db/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/db/queries')>()
  return {
    ...actual,
    ...db,
    rankByColumn: async (): Promise<{ rows: RankRow[]; total: number }> => ({
      rows: RANK_ROWS,
      total: RANK_ROWS.length,
    }),
  }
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

/** 呼ばれるたびに次の応答を返すモデル（配列を渡す形は 1 回目に 2 番目を返すので使わない）。 */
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

/** 質問を送る。`selection` は画面が同送する地図の選択（selectedGrp・selectedPoint・radiusM）。 */
async function ask(question: string, selection: Record<string, unknown> = {}): Promise<Chunk[]> {
  const response = await POST(
    new Request('http://localhost/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-vercel-forwarded-for': '198.51.100.9' },
      body: JSON.stringify({
        messages: [{ role: 'user', parts: [{ type: 'text', text: question }] }],
        ...selection,
      }),
    }),
  )
  const body = await response.text()
  return body
    .split('\n')
    .filter((line) => line.startsWith('data: ') && !line.includes('[DONE]'))
    .map((line): unknown => JSON.parse(line.slice('data: '.length)))
    .filter(isChunk)
}

function partsOf(chunks: readonly Chunk[], type: string): readonly Chunk[] {
  return chunks.filter((chunk) => chunk.type === type)
}

/** モデルが受け取ったシステムプロンプト（1 回目の呼び出し）。 */
function systemPrompt(): string {
  const prompt = current.model?.doStreamCalls[0]?.prompt ?? []
  const system = prompt.find((message) => message.role === 'system')
  return system !== undefined && typeof system.content === 'string' ? system.content : ''
}

/** モデルに見せた道具の名前（1 回目の呼び出し）。 */
function shownToolNames(): readonly string[] {
  const tools = current.model?.doStreamCalls[0]?.tools ?? []
  return tools.flatMap((each) => (each.type === 'function' ? [each.name] : []))
}

beforeEach(() => {
  resetRateLimitStore()
  clearAreaCache()
  // 呼ばれた回数を試験ごとに数え直す（restoreAllMocks は vi.fn の記録を消さない）。
  db.stationCatalog.mockReset()
  db.stationCatalog.mockResolvedValue([...AREA_STATIONS])
  db.stationByGrp.mockReset()
  db.stationByGrp.mockResolvedValue(null)
  db.nearestStations.mockReset()
  db.nearestStations.mockResolvedValue([])
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  current.model = null
})

describe('アプリの案内のあとの候補（data-suggestions）', () => {
  it('getAppGuide を呼んだ回は、できること 4 つの代表の質問を送り、図は作らない', async () => {
    current.model = modelAnswering([
      toolCallStep('getAppGuide', {}),
      textStep('全国の駅のまわりを調べて比べられるアプリです。'),
    ])
    const chunks = await ask('このアプリで何ができますか？')

    const suggestions = partsOf(chunks, 'data-suggestions')
    expect(suggestions.length).toBeGreaterThan(0)
    expect(answerSuggestionsSchema.parse(suggestions.at(-1)?.data)).toEqual(guideSuggestionsJa())

    const map = mapResponseSchema.parse(partsOf(chunks, 'data-map').at(-1)?.data)
    expect(map.panels).toEqual([])
    expect(map.mapActions).toEqual([])
    expect(panelPromotionsSchema.parse(partsOf(chunks, 'data-promotions').at(-1)?.data)).toEqual([])
  })

  it('案内の結果（モデルに返すもの）に答え方が入る', async () => {
    current.model = modelAnswering([toolCallStep('getAppGuide', {}), textStep('案内しました。')])
    const chunks = await ask('はじめてです。何から聞けばいい？')
    const outputs = JSON.stringify(partsOf(chunks, 'tool-output-available'))
    expect(outputs).toContain('answerGuide')
    expect(outputs).toContain('answerJa')
  })

  it('ほかの道具の回は送らない（画面はいつもの候補）', async () => {
    current.model = modelAnswering([
      toolCallStep('rankStations', { metric: 'pop_gr_2020_2015_1km', prefectures: ['千葉県'] }),
      textStep('表示しました。'),
    ])
    const chunks = await ask('千葉県で人口が増えている駅は？')
    expect(partsOf(chunks, 'data-map').length).toBeGreaterThan(0)
    expect(partsOf(chunks, 'data-suggestions')).toEqual([])
  })

  it('道具を呼ばない回も送らない', async () => {
    current.model = modelAnswering([textStep('駅名を教えてください。')])
    const chunks = await ask('家を買う予定の場所の周りがどんな所か知りたい')
    expect(partsOf(chunks, 'data-suggestions')).toEqual([])
  })
})

describe('案内のあとの候補は、選んでいるものについて聞く（2026-12-19・261219 §7）', () => {
  /** 選んでいる駅（地図の文脈が読む行）。 */
  const AOYAMA_ROW = {
    grp: '青山一丁目#0',
    stationName: '青山一丁目',
    label: '青山一丁目',
    searchLabel: '青山一丁目（東京都）',
    prefecture: '東京都',
    municipality: '港区',
    lon: 139.72404,
    lat: 35.67282,
    nOp: 2,
    operators: '東京地下鉄・東京都',
    paxLatest: 124550,
    lpNearUse: null,
    levelComplete: true,
  }
  const POINT = [139.72404, 35.67282]

  /** 「何ができますか？」に案内を呼んで答えた回の、候補とモデルに返した案内。 */
  async function guideTurn(
    selection: Record<string, unknown>,
  ): Promise<{ suggestions: readonly string[]; outputs: string }> {
    current.model = modelAnswering([toolCallStep('getAppGuide', {}), textStep('案内しました。')])
    const chunks = await ask('このアプリで何ができますか？', selection)
    return {
      suggestions: answerSuggestionsSchema.parse(partsOf(chunks, 'data-suggestions').at(-1)?.data),
      outputs: JSON.stringify(partsOf(chunks, 'tool-output-available').map((part) => part.output)),
    }
  }

  it('駅を選んでいる回（駅が読めた）は「この駅…」', async () => {
    db.stationByGrp.mockResolvedValue(AOYAMA_ROW)
    const turn = await guideTurn({ selectedGrp: '青山一丁目#0', radiusM: 1000 })
    expect(turn.suggestions).toEqual(guideSuggestionsJa('station'))
    expect(db.stationByGrp).toHaveBeenCalledWith('青山一丁目#0')
  })

  it('地図で地点を選んでいる回は「この場所…」', async () => {
    const turn = await guideTurn({ selectedPoint: POINT, radiusM: 1000 })
    expect(turn.suggestions).toEqual(guideSuggestionsJa('point'))
  })

  it('何も選んでいない回は例のまま', async () => {
    expect((await guideTurn({})).suggestions).toEqual(guideSuggestionsJa('none'))
  })

  it('読めない駅（無い grp・DB に届かない）は例のまま（「この駅」を決められない）', async () => {
    expect((await guideTurn({ selectedGrp: '無い駅#9' })).suggestions).toEqual(
      guideSuggestionsJa('none'),
    )
    db.stationByGrp.mockRejectedValue(new Error('DB に届かない'))
    expect((await guideTurn({ selectedGrp: '青山一丁目#0' })).suggestions).toEqual(
      guideSuggestionsJa('none'),
    )
  })

  it('壊れた地点（経度・緯度として使えない）は例のまま', async () => {
    expect((await guideTurn({ selectedPoint: [999, 999] })).suggestions).toEqual(
      guideSuggestionsJa('none'),
    )
  })

  it('駅と地点が両方来たら駅（画面は片方しか送らない・地図の文脈も駅を先に見る）', async () => {
    db.stationByGrp.mockResolvedValue(AOYAMA_ROW)
    const turn = await guideTurn({ selectedGrp: '青山一丁目#0', selectedPoint: POINT })
    expect(turn.suggestions).toEqual(guideSuggestionsJa('station'))
  })

  it('モデルに返す案内（道具の結果）は、選んでいるものに依らず同じ', async () => {
    const none = await guideTurn({})
    db.stationByGrp.mockResolvedValue(AOYAMA_ROW)
    const station = await guideTurn({ selectedGrp: '青山一丁目#0', radiusM: 1000 })
    const point = await guideTurn({ selectedPoint: POINT, radiusM: 1000 })
    expect(none.outputs).toContain('answerJa')
    expect(station.outputs).toBe(none.outputs)
    expect(point.outputs).toBe(none.outputs)
  })
})

describe('中古マンションのカタログの行（システムプロンプト・2026-12-10）', () => {
  it('中古マンションを聞く回だけ、カタログの要約に中古マンションの行を載せる（PR-5 から範囲の行も）', async () => {
    current.model = modelAnswering([textStep('表示しました。')])
    await ask('日吉駅の中古マンションの価格は？')
    expect(systemPrompt()).toBe(buildSystemPrompt({ condoQuestion: true, rankRangeQuestion: true }))
    expect(systemPrompt()).toContain('中古マンション(condo)')
  })

  it('ほかの問いのプロンプトには載せない（中古マンションを足す前と同じ）', async () => {
    current.model = modelAnswering([textStep('表示しました。')])
    await ask('東京駅の人口推移を教えて')
    expect(systemPrompt()).toBe(buildSystemPrompt())
    expect(systemPrompt()).not.toContain('中古マンション')
  })
})

describe('よく行く場所・予算・所要時間（システムプロンプトと道具の型・2026-12-12・不動産 PR-5）', () => {
  /** モデルに見せた rankStations の引数の名前（1 回目の呼び出し）。 */
  function shownRankArgs(): readonly string[] {
    const tools = current.model?.doStreamCalls[0]?.tools ?? []
    const rank = tools.find((each) => each.type === 'function' && each.name === 'rankStations')
    const schema = rank?.type === 'function' ? rank.inputSchema : undefined
    return isChunk(schema) && isChunk(schema.properties) ? Object.keys(schema.properties) : []
  }
  const RANGE_ARGS = ['maxValue', 'minValue', 'sortBy']

  it.each([
    '日吉駅の中古マンションの価格は？',
    '会社は大手町。30km 以内で、70㎡換算 6,000 万円以下の駅を近い順に',
    '予算 5,000 万円で、勤務先の新宿から 20km 以内',
    'よく行く場所から近い順に並べて',
  ])(
    'よく行く場所・予算・中古マンションの回（%s）：中古マンションの行と範囲の行・範囲と近い順の引数',
    async (question) => {
      current.model = modelAnswering([textStep('表示しました。')])
      await ask(question)
      expect(systemPrompt()).toBe(
        buildSystemPrompt({ condoQuestion: true, rankRangeQuestion: true }),
      )
      for (const line of RANK_RANGE_LINES_JA) expect(systemPrompt()).toContain(line)
      expect(systemPrompt()).not.toContain(TRAVEL_TIME_LINE_JA)
      expect(shownRankArgs().slice(-3)).toEqual(RANGE_ARGS)
    },
  )

  it('所要時間の回は所要時間の行だけ（範囲の引数は見せない＝分を距離に読み替える道を作らない）', async () => {
    current.model = modelAnswering([textStep('所要時間のデータはありません。')])
    await ask('新宿まで電車で 30 分以内で、安い駅は？')
    expect(systemPrompt()).toBe(buildSystemPrompt({ travelTimeQuestion: true }))
    expect(systemPrompt()).toContain(TRAVEL_TIME_LINE_JA)
    expect(shownRankArgs().length).toBeGreaterThan(0)
    for (const arg of RANGE_ARGS) expect(shownRankArgs()).not.toContain(arg)
  })

  it.each([
    '東京駅の人口推移を教えて',
    '亀有駅は氾濫が起きたら何分後に浸水しますか？',
    '亀有駅から浸水域の外まで、どの道を通ればいい？何分かかる？',
    'この場所に近い駅は？',
    '東急の運営会社の駅で人口が増えている駅は？',
    '東急東横線沿線の人口は2050年までにどれだけ減る？',
  ])('ほかの問い（%s）のプロンプトと型は変えない（足す前の main と同じ）', async (question) => {
    current.model = modelAnswering([textStep('表示しました。')])
    await ask(question)
    expect(systemPrompt()).toBe(buildSystemPrompt())
    expect(shownRankArgs().length).toBeGreaterThan(0)
    for (const arg of RANGE_ARGS) expect(shownRankArgs()).not.toContain(arg)
  })
})

describe('住所の問いの断り方（システムプロンプト）', () => {
  it('住所らしい問いの回だけ、いつものプロンプトのあとに節を足す', async () => {
    current.model = modelAnswering([textStep('住所の地点の値はありません。')])
    await ask('横浜市港北区日吉本町3丁目の周り1kmの人口は？')
    expect(systemPrompt()).toBe(buildSystemPrompt() + addressQuestionPrompt())
  })

  it('ほかの問いのプロンプトは変えない（駅名の「丁目駅」も）', async () => {
    current.model = modelAnswering([textStep('表示しました。')])
    await ask('新宿三丁目駅の人口は？')
    expect(systemPrompt()).toBe(buildSystemPrompt())
    expect(db.stationCatalog).not.toHaveBeenCalled()
  })

  it('「駅」の付かない駅名の「丁目」（新宿三丁目から 3km）は、全駅の索引で駅名と分かるので足さない', async () => {
    current.model = modelAnswering([textStep('表示しました。')])
    await ask('新宿三丁目から 3km 以内で人口が増えている駅は？')
    expect(systemPrompt()).toBe(buildSystemPrompt())
    expect(db.stationCatalog).toHaveBeenCalled()
  })

  it('駅名を外しても住所の言い方が残れば足す（新宿三丁目駅から日吉本町3丁目まで）', async () => {
    current.model = modelAnswering([textStep('住所の地点の値はありません。')])
    await ask('新宿三丁目から日吉本町3丁目までの人口は？')
    expect(systemPrompt()).toBe(buildSystemPrompt() + addressQuestionPrompt())
  })

  it('全駅の索引が読めなければ、足す側に倒す（住所を黙って読み替えるより、要らない括弧のほうがよい）', async () => {
    db.stationCatalog.mockRejectedValue(new Error('接続できません'))
    current.model = modelAnswering([textStep('表示しました。')])
    await ask('新宿三丁目から 3km 以内で人口が増えている駅は？')
    expect(systemPrompt()).toBe(buildSystemPrompt() + addressQuestionPrompt())
  })
})

describe('住所の問いの断り方（道具の結果の addressNote）', () => {
  const RANK_CALL = { metric: 'pop_gr_2020_2015_1km', prefectures: ['千葉県'] }

  /** モデルに返した道具の結果の JSON。 */
  function toolOutputs(chunks: readonly Chunk[]): string {
    return JSON.stringify(partsOf(chunks, 'tool-output-available'))
  }

  it('住所らしい問いの回は、値を返す道具の結果に断り方を添える', async () => {
    current.model = modelAnswering([
      toolCallStep('rankStations', RANK_CALL),
      textStep('表示しました。'),
    ])
    const chunks = await ask('千葉市中央区中央1丁目のまわりで人口が増えている駅は？')
    expect(toolOutputs(chunks)).toContain(JSON.stringify(ADDRESS_NOTE_JA))
  })

  it('ほかの問いの回は添えない（道具の結果はいつもどおり）', async () => {
    current.model = modelAnswering([
      toolCallStep('rankStations', RANK_CALL),
      textStep('表示しました。'),
    ])
    const chunks = await ask('千葉県で人口が増えている駅は？')
    expect(toolOutputs(chunks)).not.toContain('addressNote')
  })

  it.each([
    ['getMetricsCatalog', { baseMetric: 'pop_gr' }],
    ['getAppGuide', {}],
  ])('値を返さない道具（%s）には、住所らしい問いの回も添えない', async (toolName, input) => {
    current.model = modelAnswering([toolCallStep(toolName, input), textStep('案内しました。')])
    // アプリについての問い（案内の道具が見える）で、住所らしい言い方もある回。
    const chunks = await ask('このアプリで、日吉本町3丁目のまわりの何が分かる？')
    expect(shownToolNames()).toContain('getAppGuide')
    expect(partsOf(chunks, 'tool-output-available').length).toBe(1)
    expect(toolOutputs(chunks)).not.toContain('addressNote')
    expect(toolOutputs(chunks)).not.toContain(ADDRESS_GUIDE_LEAD_JA)
  })
})

describe('モデルに見せる道具', () => {
  /** main（案内の道具が無かったとき）にモデルが見ていた道具と並び。 */
  const MAIN_TOOL_NAMES = [
    'searchStations',
    'listStations',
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
  ]

  it.each(['このアプリで何ができますか？', 'はじめてです。何から聞けばいい？', '家探しに使える？'])(
    'アプリそのものについての問い（%s）の回は、getAppGuide を足して見せる',
    async (question) => {
      current.model = modelAnswering([textStep('案内しました。')])
      await ask(question)
      expect(shownToolNames()).toEqual([...MAIN_TOOL_NAMES, 'getAppGuide'])
    },
  )

  it.each([
    '東京駅と新宿駅の人口を比べて',
    'こんにちは',
    '横浜市港北区日吉本町3丁目の周り1kmの人口は？',
  ])('ほかの問い（%s）には見せない（見える道具と並びは main と同じ）', async (question) => {
    current.model = modelAnswering([textStep('表示しました。')])
    await ask(question)
    expect(shownToolNames()).toEqual(MAIN_TOOL_NAMES)
  })

  it('見せない回も、道具の組は変えない（あとの手順で見える道具も同じ）', async () => {
    current.model = modelAnswering([
      toolCallStep('rankStations', { metric: 'pop_gr_2020_2015_1km', prefectures: ['千葉県'] }),
      textStep('表示しました。'),
    ])
    await ask('千葉県で人口が増えている駅は？')
    const calls = current.model.doStreamCalls
    expect(calls).toHaveLength(2)
    const namesOf = (index: number): readonly string[] =>
      (calls[index]?.tools ?? []).flatMap((each) => (each.type === 'function' ? [each.name] : []))
    expect(namesOf(1)).toEqual(MAIN_TOOL_NAMES)
  })
})

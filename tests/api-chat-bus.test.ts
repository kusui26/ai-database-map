/**
 * `/api/chat` の、バスの質問の回（`src/ai/bus/turn.ts`・2027-01-01・PR-4・`docs/transit_data.md` §12.3・§12.4）を、ルートごと確かめる。
 *
 * - 決まった質問は、AI を呼ばずに答える（鍵が無くても・AI の回数の上限を使い切っても）
 * - AI の書いた文は、照合が済むまで画面に流さない。合わなければ 1 回だけ書き直させ、それでも合わなければサーバの文に替える
 * - AI が止まっているとき（上限・障害・時間切れ・鍵が無い）も、データの答えを出す
 * - **バスではない質問の回に、モデルへ渡すものは、1 文字も変わらない**
 * - 記録に、発話を出さない
 *
 * モデルは `MockLanguageModelV3`、データベースは `@/db/transit` と `@/db/queries` の関数だけを差し替え、道具・SDK・ルートは本物を通す。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { APICallError, simulateReadableStream } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { resetRateLimitStore } from '@/ai/rate-limit'
import { clearBusContextCache } from '@/ai/bus/context'
import { buildSystemPrompt } from '@/ai/system-prompt'
import { clearAreaCache } from '@/ai/area/catalog'
import { DbError } from '@/db/client'
import { ANSWER_ORIGIN_LABELS_JA, answerOriginSchema } from '@/shared/answer-origin'
import { busQuestionJa } from '@/shared/bus-questions'
import { BUS_DATA_FAILURE_JA } from '@/shared/chat-errors'
import { type MapResponse, mapResponseSchema } from '@/shared/protocol'
import { answerSuggestionsSchema } from '@/shared/suggestions'
import { AREA_STATIONS } from './fixtures/area-catalog'
import { overviewRow, pointRow, townDistrict, townRow } from './fixtures/transit'

const current: { model: MockLanguageModelV3 | null; configured: boolean } = {
  model: null,
  configured: true,
}

vi.mock('@/ai/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/ai/client')>()
  return { ...actual, chatModel: () => current.model, isChatConfigured: () => current.configured }
})

const transit = vi.hoisted(() => ({
  transitOverview: vi.fn(),
  transitMunicipalityList: vi.fn(),
  transitMunicipality: vi.fn(),
  transitPoint: vi.fn(),
}))
vi.mock('@/db/transit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/db/transit')>()
  return { ...actual, ...transit }
})

const queries = vi.hoisted(() => ({
  stationCatalog: vi.fn(),
  stationByGrp: vi.fn(),
  nearestStations: vi.fn(),
  searchStations: vi.fn(),
  searchTowns: vi.fn(),
}))
vi.mock('@/db/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/db/queries')>()
  return { ...actual, ...queries }
})

const { POST } = await import('@/app/api/chat/route')
const { clearMunicipalityCache } = await import('@/domain/transit/search')

// --- モデルの応答 ------------------------------------------------------------------------------

type StepAnswer = Awaited<ReturnType<MockLanguageModelV3['doStream']>>
type StreamPart = StepAnswer['stream'] extends ReadableStream<infer Part> ? Part : never

const USAGE = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
}

function step(unified: 'stop' | 'tool-calls' | 'other', parts: StreamPart[]): StepAnswer {
  const start: StreamPart = { type: 'stream-start', warnings: [] }
  const finish: StreamPart = {
    type: 'finish',
    finishReason: { unified, raw: unified === 'other' ? undefined : 'STOP' },
    usage: USAGE,
  }
  return { stream: simulateReadableStream({ chunks: [start, ...parts, finish] }) }
}

function says(text: string): StepAnswer {
  return step('stop', [
    { type: 'text-start', id: 't1' },
    { type: 'text-delta', id: 't1', delta: text },
    { type: 'text-end', id: 't1' },
  ])
}

/** 書き終わりの合図が来ないまま、途中で切れた文（本物の AI で、1 割ほど起きた）。 */
function cutOff(text: string): StepAnswer {
  return step('other', [
    { type: 'text-start', id: 't1' },
    { type: 'text-delta', id: 't1', delta: text },
    { type: 'text-end', id: 't1' },
  ])
}

let callId = 0
function looksUp(input: Record<string, unknown>): StepAnswer {
  callId += 1
  return step('tool-calls', [
    {
      type: 'tool-call',
      toolCallId: `c${callId}`,
      toolName: 'getBusMunicipality',
      input: JSON.stringify(input),
    },
  ])
}

const refused = (statusCode: number): APICallError =>
  new APICallError({
    message: 'provider said no',
    url: 'https://example.invalid/model',
    requestBodyValues: {},
    statusCode,
  })

/** 呼ばれるたびに次の応答（か失敗）を返すモデル。 */
function useModel(...answers: readonly (StepAnswer | Error)[]): MockLanguageModelV3 {
  const queue = [...answers]
  const model = new MockLanguageModelV3({
    doStream: async () => {
      const next = queue.shift()
      if (next === undefined) throw new Error('テストの応答を使い切った')
      if (next instanceof Error) throw next
      return next
    },
  })
  current.model = model
  return model
}

// --- 質問と応答 --------------------------------------------------------------------------------

type Chunk = Record<string, unknown>
const isChunk = (value: unknown): value is Chunk =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const TOWN = { bus: { municipality: '39209' } }
const NATION = { bus: { municipality: null } }

type Said = { readonly role: 'user' | 'assistant'; readonly text: string }

function post(conversation: readonly Said[], extra: Record<string, unknown>, ip: string) {
  const messages = conversation.map(({ role, text }) => ({
    role,
    parts: [{ type: 'text', text }],
  }))
  return POST(
    new Request('http://localhost/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-vercel-forwarded-for': ip },
      body: JSON.stringify({ messages, ...extra }),
    }),
  )
}

type Answer = {
  readonly chunks: readonly Chunk[]
  readonly text: string
  readonly origin: string | null
  readonly map: MapResponse | null
  readonly suggestions: readonly string[]
}

function answerOf(chunks: readonly Chunk[]): Answer {
  const last = (type: string) => chunks.filter((chunk) => chunk.type === type).at(-1)?.data
  const map = mapResponseSchema.safeParse(last('data-map'))
  const origin = answerOriginSchema.safeParse(last('data-origin'))
  return {
    chunks,
    text: chunks.map((chunk) => (chunk.type === 'text-delta' ? String(chunk.delta) : '')).join(''),
    origin: origin.success ? origin.data : null,
    map: map.success ? map.data : null,
    suggestions: answerSuggestionsSchema.parse(last('data-suggestions') ?? []),
  }
}

async function talk(
  conversation: readonly Said[],
  extra: Record<string, unknown> = TOWN,
): Promise<Answer> {
  const response = await post(conversation, extra, '198.51.100.7')
  const lines = (await response.text()).split('\n')
  return answerOf(
    lines
      .filter((line) => line.startsWith('data: ') && !line.includes('[DONE]'))
      .map((line): unknown => JSON.parse(line.slice('data: '.length)))
      .filter(isChunk),
  )
}

const ask = (question: string, extra: Record<string, unknown> = TOWN) =>
  talk([{ role: 'user', text: question }], extra)

/** モデルが受け取ったもの（`index` 回目の呼び出し）。 */
function received(index = 0) {
  const call = current.model?.doStreamCalls[index]
  const system = call?.prompt.find((message) => message.role === 'system')
  return {
    system: typeof system?.content === 'string' ? system.content : '',
    messages: (call?.prompt ?? []).filter(({ role }) => role !== 'system'),
    toolChoice: call?.toolChoice?.type,
    toolNames: (call?.tools ?? []).map(({ name }) => name),
  }
}

const listed = (code: string, prefecture: string, name: string) => ({
  ...{ code, name, label: `${prefecture}${name}`, prefecture },
  ...{ people: 10_000, one: 1_000 },
})

beforeEach(() => {
  resetRateLimitStore()
  clearAreaCache()
  clearMunicipalityCache()
  clearBusContextCache()
  current.configured = true
  for (const each of [...Object.values(transit), ...Object.values(queries)]) each.mockReset()
  transit.transitOverview.mockResolvedValue(overviewRow())
  transit.transitMunicipality.mockImplementation(async (code: string) =>
    code === '22209'
      ? townRow({ code, name: '島田市', label: '静岡県島田市' })
      : code === '39209'
        ? townRow()
        : null,
  )
  transit.transitMunicipalityList.mockResolvedValue([
    listed('39209', '高知県', '土佐清水市'),
    listed('22209', '静岡県', '島田市'),
  ])
  queries.stationCatalog.mockResolvedValue([...AREA_STATIONS])
  queries.stationByGrp.mockResolvedValue(null)
  queries.nearestStations.mockResolvedValue([])
  queries.searchStations.mockResolvedValue([])
  queries.searchTowns.mockResolvedValue([])
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  current.model = null
})

const LIST_TEXT =
  '高知県土佐清水市では、バスが 1 路線だけの地区は 3 か所あり、合わせて 1,303 人が住んでいます。'

describe('決まった質問（ボタンと候補）', () => {
  it('AI を呼ばずに、文・表・地図の操作・続けて聞ける候補を出し、データから作ったと名乗る', async () => {
    const model = useModel()
    const { text, origin, map, suggestions } = await ask(busQuestionJa('draft'))
    expect(model.doStreamCalls).toHaveLength(0)
    expect(text).toContain('高知県土佐清水市の候補を下書きしました')
    expect(origin).toBe('data')
    expect(map?.panels.map(({ type }) => type)).toEqual(['busDistricts'])
    expect(map?.mapActions).toEqual([{ type: 'showMunicipality', code: '39209', districtJa: null }])
    expect(suggestions).toEqual(
      (['fewTrips', 'noSunday', 'over75', 'outlook'] as const).map((id) => busQuestionJa(id)),
    )
  })

  it('AI の鍵が無くても答える（ほかの質問は、いままでどおり断る）', async () => {
    current.configured = false
    expect((await ask(busQuestionJa('outlook'))).text).toContain('2050 年には')
    const other = await post([{ role: 'user', text: '横浜駅の人口は？' }], {}, '198.51.100.8')
    expect(other.status).toBe(503)
  })

  it('AI の質問の上限を使い切っても答える。決まった質問にも、別の上限がある', async () => {
    const question: Said[] = [{ role: 'user', text: busQuestionJa('districts') }]
    current.configured = false
    for (let index = 0; index < 20; index += 1) {
      await post([{ role: 'user', text: '横浜駅の人口は？' }], {}, '198.51.100.9')
    }
    const status = async () => (await post(question, TOWN, '198.51.100.9')).status
    const over = await post([{ role: 'user', text: '75 歳以上は？' }], TOWN, '198.51.100.9')
    expect(over.status).toBe(429)
    expect(await status()).toBe(200)
    for (let index = 1; index < 120; index += 1) await post(question, TOWN, '198.51.100.9')
    expect(await status()).toBe(429)
  })

  it('形だけが決まった質問で、まちの名前ではないものは、AI の回数に数える', async () => {
    current.configured = false
    const odd: Said[] = [{ role: 'user', text: '日本は、2050 年にはどうなる？' }]
    for (let index = 0; index < 20; index += 1) await post(odd, TOWN, '198.51.100.10')
    expect((await post(odd, TOWN, '198.51.100.10')).status).toBe(429)
  })

  it('ボタンを続けて押しても、会話が長いと断らない（50 で断っていて、26 回目で止まった）。とても長ければ、日本語で断る', async () => {
    const exchange: Said[] = [
      { role: 'user', text: busQuestionJa('fewTrips') },
      { role: 'assistant', text: '…' },
    ]
    const talked = (times: number) => Array.from({ length: times }, () => exchange).flat()
    const question: Said = { role: 'user', text: busQuestionJa('districts') }
    expect((await talk([...talked(60), question])).text).toContain('バスが 1 路線だけの地区は')
    const refusal = await post([...talked(100), question], TOWN, '198.51.100.12')
    expect(refusal.status).toBe(400)
    expect(await refusal.text()).toContain('会話が長くなりました')
  })

  it('ふだんの地図でも、バスの答えの下の候補はすぐ答える', async () => {
    const model = useModel()
    const { text, map } = await talk(
      [
        { role: 'user', text: busQuestionJa('districts', '島田市') },
        { role: 'assistant', text: '…' },
        { role: 'user', text: busQuestionJa('outlook', '島田市') },
      ],
      {},
    )
    expect(model.doStreamCalls).toHaveLength(0)
    expect(text).toContain('静岡県島田市の')
    expect(map?.panels[0]?.type).toBe('trendChart')
  })
})

describe('AI が答える質問', () => {
  it('道具で調べ、照合の済んだ文を出す。本文は、照合の前には 1 文字も流さない', async () => {
    useModel(looksUp({ show: 'districts' }), says(LIST_TEXT))
    const { chunks, text, origin, map } = await ask('どのへんがバス 1 本だけなの？')
    expect(text).toBe(LIST_TEXT)
    expect(origin).toBe('ai')
    expect(map?.panels[0]?.type).toBe('busDistricts')
    const types = chunks.map(({ type }) => type)
    // 表は、文より先に出る
    expect(types.indexOf('data-map')).toBeLessThan(types.indexOf('text-start'))
    expect(types.filter((type) => type === 'text-start')).toHaveLength(1)
  })

  it('数が違えば、どこが違うかを伝えて 1 回だけ書き直させる。画面には直した文だけ', async () => {
    const model = useModel(
      looksUp({ show: 'districts' }),
      says('土佐清水市では、9,999 人が住んでいます。'),
      says(LIST_TEXT),
    )
    const { text, origin, chunks } = await ask('どのへんがバス 1 本だけなの？')
    expect(text).toBe(LIST_TEXT)
    expect(origin).toBe('ai')
    expect(JSON.stringify(chunks)).not.toContain('9,999')
    expect(model.doStreamCalls).toHaveLength(3)
    // 書き直しは、道具を使わせない。何を直すかを、会話の続きとして渡す
    expect(received(2).toolChoice).toBe('none')
    expect(JSON.stringify(received(2).messages.at(-1))).toContain('9,999')
  })

  it('書き直しても合わなければ、サーバの文に替え、データから作ったと名乗る', async () => {
    useModel(
      looksUp({ show: 'districts' }),
      says('土佐清水市では、9,999 人が住んでいます。'),
      says('土佐清水市では、8,888 人が住んでいます。'),
    )
    const { text, origin } = await ask('どのへんがバス 1 本だけなの？')
    expect(text).toContain('バスが 1 路線だけの地区は 3 か所あり')
    expect(text).not.toMatch(/9,999|8,888/)
    expect(origin).toBe('read')
  })

  it('数え方を言い違えたら書き直させ、それでも違えば、数え方の決まった答えに替える', async () => {
    const wrong = '駅のまん中から直線で測って、500m 以内に平日のバスが何路線来るかを調べています。'
    const right = 'マスのまん中から直線で測って、駅は 1km、バス停は 500m までを見ています。'
    useModel(says(wrong), says(right))
    expect(await ask('どうやって数えたの？駅から何キロまで？')).toMatchObject({
      text: right,
      origin: 'ai',
    })
    expect(JSON.stringify(received(1).messages.at(-1))).toContain('数え方の説明と違います')
    useModel(says(wrong), says(wrong))
    const { text, map } = await ask('どうやって数えたの？駅から何キロまで？')
    expect(text).toContain('代わりに、分かることをお答えします。')
    expect(text).toContain('全国を 250m 四方のマスに分け、マスのまん中から')
    expect(map?.panels ?? []).toEqual([])
  })

  it('使わない言葉（利用者・廃止される…）も、同じように止める', async () => {
    useModel(says('利用者は 1,303 人です。'), says('利用者は 1,303 人です。'))
    const { text } = await ask('何人が使っているの？')
    expect(text).not.toContain('利用者は')
    expect(text).toContain('うまく答えられませんでした')
  })

  it('条件をつけた下書きは、AI が条件を読んだら、サーバの文と表で終わり（続きを書かせない）', async () => {
    const model = useModel(looksUp({ show: 'draft', maxTrips: 5 }))
    const { text, origin, map } = await ask('平日 5 本以下の地区だけで、候補の一覧を作って')
    expect(model.doStreamCalls).toHaveLength(1)
    expect(text).toContain('条件（平日の本数が片道 5 本以下）に合うのは、1 地区')
    expect(origin).toBe('read')
    expect(map?.panels[0]).toMatchObject({ draft: true, queryString: '?maxTrips=5' })
  })

  it('頼まれていない下書きは、答えにしない（「どの地区から？」に、候補の一覧の文を返さない）', async () => {
    const model = useModel(
      looksUp({ show: 'draft' }),
      says('人がいちばん多いのは、グリーンハイツの 703 人です。決めるのは市区町村です。'),
    )
    const { text, origin } = await ask('デマンドを入れるなら、どの地区から？')
    expect(model.doStreamCalls).toHaveLength(2)
    expect(text).toContain('グリーンハイツ')
    expect(origin).toBe('ai')
    // 手本は、質問のいちばん近く（プロンプトの終わり）に置く
    const { system } = received()
    expect(system).toContain('# この質問への答え')
    expect(system.indexOf('# この質問への答え')).toBeGreaterThan(
      system.indexOf('# わかっていること'),
    )
    expect(system).toContain('どの地区から考えるかは、見方で変わります。')
  })

  it('手本だけで答えになる質問では、道具を使わせない。手本の無い質問には、何も足さない', async () => {
    useModel(says('時刻表は、2026 年 12 月 27 日に取ったものです。'))
    await ask('これ、いつの時刻表？')
    expect(received().toolChoice).toBe('none')
    expect(received().system).toContain('「分かりません」とは言わない')
    useModel(says('乗っている人の数は、このデータでは分かりません。'))
    await ask('何人くらい乗っていますか')
    expect(received().system).not.toContain('「分かりません」とは言わない')
    useModel(says(LIST_TEXT))
    await ask('どこの話？')
    expect(received().system).not.toContain('# この質問への答え')
  })

  it('いちばん減る地区を聞かれたら、まち全体の推計の文で終わりにしない', async () => {
    const answer = 'いちばん多い地区は、グリーンハイツの 703 人です。'
    const model = useModel(looksUp({ show: 'outlook', year: 2050 }), says(answer))
    const { text, origin } = await ask('2050年の人口は？いちばん減る地区を教えて')
    expect(model.doStreamCalls).toHaveLength(2)
    expect(text).toBe(answer)
    expect(origin).toBe('ai')
  })

  it('まちを開いていて、全国の話でなければ、全国の値は見せない（まちのことに、全国の数で答えた）', async () => {
    const title = '# わかっていること（全国）'
    for (const [question, shown] of [
      ['お年寄りは何人？', false],
      ['生徒にわかりやすく説明して', false],
      ['全国と比べて多いほう？', true],
      ['1100万人って本当？', true],
    ] as const) {
      useModel(says('75 歳以上は 400 人です。'))
      await ask(question)
      expect(received().system.includes(title), question).toBe(shown)
    }
  })

  it('まちの中の場所（「八千代座の周り」）は、はじめに必ず調べさせる。名前の出てくる駅なら、渡した値で答えさせる', async () => {
    useModel(looksUp({ show: 'districts', districts: ['八千代座'] }), says(LIST_TEXT))
    await ask('八千代座の周りはバス多い方？')
    expect(received().toolChoice).toBe('required')
    queries.searchStations.mockResolvedValue([
      { stationName: '横浜', prefecture: '神奈川県', lon: 139.62, lat: 35.46 },
    ])
    transit.transitPoint.mockResolvedValueOnce(pointRow())
    useModel(says('横浜駅には、日曜もバスが来る路線があります。'))
    await ask('横浜駅から出る循環線のバスはある？')
    expect(received().toolChoice).not.toBe('required')
  })

  it('駅の名前で聞かれたら、その駅の値を渡し、まち全体の手本は付けない', async () => {
    queries.searchStations.mockResolvedValue([
      { stationName: '横浜', prefecture: '神奈川県', lon: 139.62, lat: 35.46 },
    ])
    transit.transitPoint.mockResolvedValueOnce(pointRow())
    useModel(says('横浜駅には、日曜もバスが来る路線があります。'))
    await ask('横浜駅のバスは日曜も来る？')
    expect(received().system).toContain('# わかっていること（横浜駅')
    expect(received().system).not.toContain('# この質問への答え')
    // 駅の値を読めなくても、答えは止めない
    transit.transitPoint.mockRejectedValueOnce(new Error('つながらない'))
    useModel(says('1 路線だけの場所に住む人のうち、75 歳以上は 400 人です。'))
    expect((await ask('横浜駅のバスは日曜も来る？')).text).toContain('400 人')
  })

  it('表を出していないのに「下の表」と言えば、書き直させる。出していれば、そのまま', async () => {
    const said = '地区ごとの数は、下の表をご覧ください。'
    const better = 'いちばん多い地区は、グリーンハイツの 703 人です。'
    const model = useModel(says(said), says(better))
    expect((await ask('どこの話？')).text).toBe(better)
    expect(model.doStreamCalls).toHaveLength(2)
    useModel(looksUp({ show: 'districts' }), says(said))
    expect((await ask('どこの話？')).text).toBe(said)
  })

  it('「分かりません」だけの答えは、書き直させる', async () => {
    const better = 'バスの色は、このデータには入っていません。'
    const model = useModel(says('このデータでは分かりません。'), says(better))
    expect((await ask('バスは何色？')).text).toMatch(new RegExp(`^${better}\n`))
    expect(model.doStreamCalls).toHaveLength(2)
    expect(JSON.stringify(received(1).messages.at(-1))).toContain('「分かりません」だけの答えです')
  })

  it('先の年の推計も、サーバの文で終わり（AI が言い直すと、いまの路線のままの数だという断りが落ちた）', async () => {
    const model = useModel(looksUp({ show: 'outlook', year: 2050 }))
    const { text, origin, map } = await ask('2050 年はどうなってるの？')
    expect(model.doStreamCalls).toHaveLength(1)
    expect(text).toContain('いまの路線が 1 本も変わらなかったときの数です')
    expect(origin).toBe('read')
    expect(map?.panels[0]?.type).toBe('trendChart')
  })

  it('まちを 2 つ聞かれたら、2 つとも調べるまで終わらない', async () => {
    const both =
      '土佐清水市では 1,303 人（人口の 12%）、島田市では 1,303 人（人口の 12%）が、バスが 1 路線だけの場所に住んでいます。'
    const model = useModel(
      looksUp({ place: '土佐清水市', show: 'overview' }),
      looksUp({ place: '島田市', show: 'overview' }),
      says(both),
    )
    const { text } = await ask('土佐清水市と島田市を比べて', NATION)
    expect(model.doStreamCalls).toHaveLength(3)
    expect(text).toBe(both)
  })

  it('AI が同じことを 2 度調べても、同じ表は 1 つだけ', async () => {
    useModel(looksUp({ show: 'districts' }), looksUp({ show: 'districts' }), says(LIST_TEXT))
    const { text, map } = await ask('どのへんがバス 1 本だけなの？')
    expect(text).toBe(LIST_TEXT)
    expect(map?.panels).toHaveLength(1)
  })

  it('まちを 2 つ挙げた下書きも、1 つ目の下書きで止まらない', async () => {
    const model = useModel(
      looksUp({ place: '土佐清水市', show: 'draft' }),
      looksUp({ place: '島田市', show: 'draft' }),
    )
    const { text, map } = await ask('土佐清水市と島田市の候補の一覧を作って', NATION)
    expect(model.doStreamCalls).toHaveLength(2)
    expect(text).toContain('高知県土佐清水市の候補')
    expect(text).toContain('静岡県島田市の候補')
    expect(map?.panels).toHaveLength(2)
  })

  it('「市」の無い名前でも、比べる言葉があれば、2 つとも調べる', async () => {
    const model = useModel(
      looksUp({ place: '土佐清水', show: 'draft' }),
      looksUp({ place: '島田', show: 'draft' }),
    )
    await ask('土佐清水と島田の下書きを、それぞれ作って', NATION)
    expect(model.doStreamCalls).toHaveLength(2)
  })

  it('まちの名前か、開いているまちの地区・路線が出てくれば、はじめに必ず調べさせる', async () => {
    const choice = async (question: string, extra = TOWN) => {
      useModel(looksUp({ show: 'draft' }))
      await ask(question, extra)
      return received().toolChoice
    }
    expect(await choice('島田市はどう？')).toBe('required')
    expect(await choice('中浜はどうなの？')).toBe('required')
    expect(await choice('足摺線が無くなったら？')).toBe('required')
    expect(await choice('2050 年はどうなってるの？')).toBe('required')
    expect(await choice('75 歳以上はどのくらい？')).toBe('auto')
  })

  it('文章を頼まれたら、道具を使わせずに書かせる', async () => {
    useModel(says('土佐清水市では、1,303 人が、バスが 1 路線だけの場所に住んでいます。'))
    const { origin } = await ask('この数字を、3 行でまとめて')
    expect(received().toolChoice).toBe('none')
    expect(origin).toBe('ai')
  })

  it('渡すのは、開いているまちの値・数え方・直前のやりとりだけ（長い会話でも断らない）', async () => {
    const long: Said[] = Array.from({ length: 20 }, (_, index) => ({
      role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
      text: `${index} 番目の発話。${'あ'.repeat(400)}`,
    }))
    useModel(says('土佐清水市では、1,303 人が、バスが 1 路線だけの場所に住んでいます。'))
    const { origin } = await talk([...long, { role: 'user', text: '何人だっけ？' }])
    expect(origin).toBe('ai')
    expect(received().messages).toHaveLength(6)
    expect(received().system).toContain('高知県土佐清水市')
    expect(received().system).toContain('坂・川・橋・実際の道のりは見ていません')
    expect(received().toolNames).toEqual(['getBusMunicipality', 'getBusLine'])
  })

  it('前のやりとりは、1 つずつ短く切って渡す（送られてくる会話は、長さを選べる）', async () => {
    const huge = (role: Said['role']): Said => ({ role, text: 'あ'.repeat(200_000) })
    useModel(says('土佐清水市では、1,303 人が、バスが 1 路線だけの場所に住んでいます。'))
    await talk([huge('user'), huge('assistant'), { role: 'user', text: '何人だっけ？' }])
    expect(JSON.stringify(received().messages).length).toBeLessThan(3_000)
  })
})

describe('AI が言わなかったことを、サーバが足す', () => {
  const untimed = { weekday: null, saturday: null, sunday: null }

  it('本数の分からない地区が入っていないことを、AI が落としても言う。言っていれば、2 度は言わない', async () => {
    const districts = [townDistrict({ weekday: 3 }), townDistrict({ district: '松尾', ...untimed })]
    transit.transitMunicipality.mockResolvedValue(townRow({ districts }))
    const caveat = '本数の分からない地区が 1 か所あり、この中には入っていません'
    const short = '平日の本数が片道 5 本以下の地区に住む人は、合わせて 369 人です。'
    useModel(looksUp({ show: 'districts', maxTrips: 5 }), says(short))
    const { text, origin } = await ask('平日5本以下の地区の合計は？')
    expect(text).toMatch(new RegExp(`^${short}\n${caveat}`))
    expect(origin).toBe('ai')
    useModel(looksUp({ show: 'districts', maxTrips: 5 }), says(`${short}${caveat}。`))
    expect((await ask('平日5本以下の地区の合計は？')).text).toBe(`${short}${caveat}。`)
  })

  it('1 路線だけの場所が無いまちでは、わけも言う（調べても、調べなくても）', async () => {
    transit.transitMunicipality.mockResolvedValue(
      townRow({ zero: 'served', districts: [], oneTimed: 0 }),
    )
    const none = '土佐清水市では、バスが 1 路線だけの場所は見つかりませんでした。'
    const why = /住む人の \d+% は、駅か、2 路線以上のバスまで歩けます。$/
    useModel(says(none))
    expect((await ask('ここはどう？')).text).toMatch(why)
    useModel(looksUp({ show: 'districts', districts: ['三国'] }), says(none))
    expect((await ask('三国のほうはどう？')).text).toMatch(why)
    // ほかのことも言っていて、「分かりません」だけの答えではないとき
    const more = `${none}まちの人口は 10,962 人です。`
    useModel(says(more))
    expect((await ask('ここはどう？')).text).toMatch(why)
    useModel(looksUp({ show: 'overview' }), says('まちの人口は 10,962 人です。'))
    expect((await ask('土佐清水市の人口は？')).text).toMatch(why)
    // 国への届けを聞かれたときは、1 路線だけの場所の話ではない
    const official =
      '国の一覧表では、「交通空白」は 0 地区、要モニタリング地区は 1 地区・約 1 万 1 千人です。'
    useModel(looksUp({ show: 'official' }), says(official))
    expect((await ask('土佐清水市は国にどう届けてる？')).text).toBe(official)
  })

  it('洪水の数を言ったら、安全という意味ではないと添える（英語でも）', async () => {
    useModel(says('洪水の浸水想定区域に住む人は、バスが 1 路線だけの場所のうち 101 人です。'))
    expect((await ask('洪水は？')).text).toContain('安全という意味ではありません。')
    const english =
      'Of the people in places with only one bus line, 101 live in an assumed flood area.'
    useModel(says(english))
    expect((await ask('How about floods?')).text).toContain('it does not mean that a place is safe')
  })

  it('先の年を聞かれて答えたら、いまの路線のままなら、という前提を添える（全国でも、英語でも）', async () => {
    const answer =
      '全国で、バスが 1 路線だけの場所に住む人は、2050 年には約 850 万人になる推計です。'
    useModel(says(answer))
    expect((await ask('将来はもっと増えるの？', NATION)).text).toContain(
      'いまの路線が 1 本も変わらなかったときの数です',
    )
    const english =
      'In Japan, about 8,500,000 people are projected to live in places with only one bus line in 2050.'
    useModel(says(english))
    expect((await ask('What about 2050 in Japan?', NATION)).text).toContain(
      'assume that every bus line stays as it is today',
    )
    useModel(says(answer))
    expect((await ask('全国は？', NATION)).text).not.toContain('1 本も変わらなかった')
  })

  it('「分かりません」だけなら、代わりに分かることを足す。続けて聞けることは、いつも出す', async () => {
    const unknown = 'バスの色や大きさは、このデータでは分かりません。'
    useModel(says(unknown))
    const inTown = await ask('バスは何色？')
    expect(inTown.text).toBe(
      `${unknown}\n分かるのは住んでいる人の数で、土佐清水市では、駅まで 1km より遠く、歩いて行けるバスが 1 路線だけの場所に 1,303 人が住んでいます（人口の 12%）。`,
    )
    expect(inTown.suggestions).toContain(busQuestionJa('districts'))
    useModel(says(unknown))
    const inJapan = await ask('バスは何色？', NATION)
    expect(inJapan.text).toContain('分かるのは住んでいる人の数で、全国では、')
    expect(inJapan.suggestions).toContain(busQuestionJa('nation'))
    useModel(says('The color of the buses is not included in this data.'))
    expect((await ask('What color are the buses?')).text).toContain('In 高知県土佐清水市, 1,303')
  })

  it('場所を選んでいれば、代わりに言うのは、その場所のこと。表が出ていれば、それが代わりになる', async () => {
    const unknown = 'バスの色は、このデータでは分かりません。'
    queries.stationByGrp.mockResolvedValue({ stationName: '島田', lon: 138.17, lat: 34.83 })
    transit.transitPoint.mockResolvedValue(pointRow())
    useModel(says(unknown))
    const here = await ask('この駅に来るバスは何色？', { ...TOWN, selectedGrp: '島田#0' })
    expect(here.text).toContain(`${unknown}\n島田駅（高知県土佐清水市）：駅は遠く`)
    expect(here.text).not.toContain('分かるのは住んでいる人の数で')
    useModel(looksUp({ show: 'districts' }), says(unknown))
    expect((await ask('地区ごとのバスの色は？')).text).toBe(unknown)
  })

  it('続けて聞けることを読めなくても、答えは出す', async () => {
    const answer = '1 路線だけの場所に住む人のうち、75 歳以上は 400 人です。'
    useModel(says(answer))
    transit.transitMunicipality.mockResolvedValueOnce(townRow())
    transit.transitMunicipality.mockRejectedValue(new DbError('つながらない'))
    const { text, suggestions } = await ask('お年寄りは？')
    expect(text).toBe(answer)
    expect(suggestions).toEqual([])
  })
})

describe('AI が選んだ名前', () => {
  const again = (districts: readonly string[]) => looksUp({ show: 'districts', districts })

  it('質問に無い地区の名前を足しても、使わない（「アウトレット」に、覚えている近くの町を足した）', async () => {
    useModel(again(['アウトレット', '中浜']), says('「アウトレット」は、一覧に見つかりません。'))
    const { text, map } = await ask('アウトレットのあたりに住む人いる？')
    expect(text).toContain('建物や施設のまわりのことは、ふだんの地図でその場所を押してから')
    expect(text).not.toContain('中浜')
    expect(map?.panels).toEqual([])
    // 施設の名前なので、地区の名前の一覧は見せない・調べ直させない
    expect(JSON.stringify(received(1).messages)).not.toContain('地区の名前（のはじめ）の全部')
    expect(received(1).toolChoice).toBe('auto')
  })

  it('地域の呼び名なら、本当の名前の一覧から選ばせて、もう 1 度だけ調べさせ、何で調べたかを書く', async () => {
    const answer = '中浜では、バスが 1 路線だけの場所に 369 人が住んでいます。'
    const model = useModel(again(['足摺半島']), again(['中浜']), says(answer))
    const { text, map } = await ask('足摺半島は入ってる？')
    expect(model.doStreamCalls).toHaveLength(3)
    expect(JSON.stringify(received(1).messages)).toContain(
      'この一覧にある地区の名前（のはじめ）の全部：グリーンハイツ・中浜・松尾',
    )
    expect(JSON.stringify(received(1).messages)).toContain('getBusMunicipality をもう一度使う')
    expect(received(1).toolChoice).toBe('required')
    expect(received(2).toolChoice).toBe('auto')
    expect(text).toBe(
      `${answer}\n地区は、「中浜」という名前で調べました（質問の言葉とは違う名前です）。`,
    )
    expect(map?.panels).toHaveLength(1)
  })

  it('本当にある町の名前（駅の近くなどで、一覧に無い町）なら、その町のまん中あたりの値で答える', async () => {
    const row = {
      code: '392090001001',
      prefName: '高知県',
      muniCode: '39209',
      muniName: '土佐清水市',
    }
    queries.searchTowns.mockResolvedValue([{ ...row, name: '本通一丁目', lon: 132.9, lat: 32.8 }])
    transit.transitPoint.mockResolvedValue(
      pointRow({ cell: { kind: 'many', lines: 3, booked: false, inhabited: true } }),
    )
    const note = '町のまん中あたりで見た答えなので、町の中の場所によっては違うことがあります。'
    const answer = '「本通」は、1 路線だけの地区の一覧にはありません。'
    const model = useModel(again(['本通']), says(answer))
    const { text, map } = await ask('本通は？')
    // その町がどうなのかを、AI が言わなくても言う
    expect(text).toMatch(
      new RegExp(
        `^${answer}\n本通一丁目のまん中あたりでは、駅は遠く、歩いて行けるバスは 3 路線です。`,
      ),
    )
    expect(text.endsWith(note)).toBe(true)
    useModel(again(['本通']), says('「本通」という町は、あります。'))
    const short = (await ask('本通は？')).text
    expect(short).toContain('まん中あたりでは、駅は遠く、歩いて行けるバスは 3 路線です。')
    expect(short.endsWith(note)).toBe(true)
    expect(map?.panels).toEqual([])
    // ほかの地区を選ばせない
    expect(model.doStreamCalls).toHaveLength(2)
    expect(received(1).toolChoice).toBe('auto')
    const seen = JSON.stringify(received(1).messages)
    expect(seen).toContain('「本通」は、バスが 1 路線だけの地区の一覧にはありません。')
    expect(seen).toContain('本通一丁目のまん中あたりでは、駅は遠く')
    expect(seen).not.toContain('地区の名前（のはじめ）の全部')
    // 候補を頼まれても、無い町の候補は作らずに、その町の様子を言う
    useModel(looksUp({ show: 'draft', districts: ['本通'] }))
    expect((await ask('本通の候補を作って')).text).toContain('場所によっては違うことがあります')
  })

  it('一覧にある地区と、無い町を一緒に聞かれたら、両方を答える（無いほうを、黙って落とした）', async () => {
    const row = {
      code: '392090001001',
      prefName: '高知県',
      muniCode: '39209',
      muniName: '土佐清水市',
    }
    queries.searchTowns.mockResolvedValue([{ ...row, name: '本通一丁目', lon: 132.9, lat: 32.8 }])
    transit.transitPoint.mockResolvedValue(
      pointRow({ cell: { kind: 'many', lines: 3, booked: false, inhabited: true } }),
    )
    const answer = '中浜は 369 人です。本通一丁目は、駅は遠く、歩いて行けるバスは 3 路線です。'
    useModel(again(['中浜', '本通']), says(answer))
    const { text, map } = await ask('中浜と本通を比べて')
    expect(text).toContain(answer)
    expect(map?.panels).toHaveLength(1)
    const seen = JSON.stringify(received(1).messages)
    expect(seen).toContain('中浜では、駅まで 1km より遠く')
    expect(seen).toContain('「本通」は、バスが 1 路線だけの地区の一覧にはありません。')
  })

  it('町の名前を調べられなくても、答えは止めない', async () => {
    queries.searchTowns.mockRejectedValue(new DbError('つながらない'))
    useModel(
      again(['本通']),
      again(['本通']),
      says('「本通」は、バスが 1 路線だけの地区の一覧に見つかりません。'),
    )
    expect((await ask('本通は？')).text).toContain('一覧に見つかりません')
  })

  it('調べ直しても見つからなければ、それ以上は調べさせない', async () => {
    const answer = '「足摺半島」は、バスが 1 路線だけの地区の一覧に見つかりません。'
    const model = useModel(again(['足摺半島']), again(['足摺半島']), says(answer))
    expect((await ask('足摺半島は入ってる？')).text).toContain(answer)
    expect(model.doStreamCalls).toHaveLength(3)
    expect(received(2).toolChoice).toBe('auto')
  })

  it('同じ名前の駅がほかにもあれば、どこの駅のことかを書く。まちを開いていれば、近い駅に決まる', async () => {
    const station = (prefecture: string, lon: number, lat: number) => ({
      ...{ stationName: '橋本', prefecture, lon, lat },
    })
    queries.searchStations.mockResolvedValue([
      station('神奈川県', 139.34, 35.59),
      station('和歌山県', 135.61, 34.31),
    ])
    transit.transitPoint.mockResolvedValue(pointRow())
    const answer = '平日に 1 路線が来ます。'
    useModel(says(answer))
    expect((await ask('橋本駅のバスは何路線？', {})).text).toBe(
      `${answer}\n答えたのは、橋本駅（高知県土佐清水市）のことです。同じ名前の駅は、和歌山県にもあります。`,
    )
    expect(transit.transitPoint).toHaveBeenLastCalledWith(139.34, 35.59)
    useModel(says(answer))
    expect((await ask('橋本駅のバスは何路線？')).text).toBe(answer)
    expect(transit.transitPoint).toHaveBeenLastCalledWith(135.61, 34.31)
  })

  it('駅の名前が出てきても、離れた住宅地や地区のことなら、まちの地区を調べさせる', async () => {
    queries.searchStations.mockResolvedValue([
      { stationName: '橋本', prefecture: '和歌山県', lon: 135.61, lat: 34.31 },
    ])
    transit.transitPoint.mockResolvedValue(pointRow())
    useModel(looksUp({ show: 'districts' }), says(LIST_TEXT))
    await ask('橋本駅からちょっと離れた住宅地、バス1本だけ？')
    expect(received().toolChoice).toBe('required')
  })

  it('「の」でつないだ名前・「高原」などの付いた名前は、はじめの名前で当たれば、それで答える', async () => {
    const answer = '中浜では、バスが 1 路線だけの場所に 369 人が住んでいます。'
    for (const name of ['中浜のかずら橋', '中浜高原', '中浜半島']) {
      const model = useModel(again([name]), says(answer))
      expect((await ask(`${name}の近くに人は住んでる？`)).text, name).toBe(answer)
      expect(model.doStreamCalls).toHaveLength(2)
    }
  })

  it('全国の画面で都道府県を言われたら、調べさせる。引用したいと言われたら、出典の書き方を必ず言う', async () => {
    useModel(looksUp({ show: 'overview', place: '静岡県' }))
    const { text } = await ask('うちは静岡なんですが、どこを見ればいい？', NATION)
    expect(received().toolChoice).toBe('required')
    expect(text).toContain('静岡県の全体では')
    // 行き方を聞いているのは、県の数のことではない
    useModel(says('行き方は、このデータには入っていません。バス会社に確かめてください。'))
    await ask('静岡から高知までバスで行ける？', NATION)
    expect(received().toolChoice).toBe('none')
    const answer = '約 1,100 万人は、国の将来推計人口をもとに数えた推計です。'
    useModel(says(answer))
    const cited = (await ask('この数は推計？引用したいです', NATION)).text
    expect(cited).toMatch(new RegExp(`^${answer}\n出典は、「出典：バスの時刻表のオープンデータ`))
  })

  it('地区を挙げてと聞かれたら、調べさせる（表が出る）。「地区って何？」は、調べなくてよい', async () => {
    for (const question of ['一番バスが少ない地区は？', '75歳以上の人数を地区で出して']) {
      useModel(looksUp({ show: 'districts' }), says(LIST_TEXT))
      await ask(question)
      expect(received().toolChoice, question).toBe('required')
    }
    useModel(says(LIST_TEXT))
    await ask('地区って何のこと？')
    expect(received().toolChoice).toBe('auto')
  })
})

describe('「このまち」', () => {
  /** 土佐清水市を開いたまま、島田市にある駅を選んでいる。 */
  const ELSEWHERE = { ...TOWN, selectedGrp: '島田#0' }

  beforeEach(() => {
    queries.stationByGrp.mockResolvedValue({ stationName: '島田', lon: 138.17, lat: 34.83 })
    const home = { code: '22209', name: '島田市', label: '静岡県島田市', district: '大井町' }
    transit.transitPoint.mockResolvedValue(
      pointRow({ nearestHome: { ...home, row: 15712, col: 10554 } }),
    )
  })

  it('開いているまちと、選んだ駅のあるまちが違えば、駅のまちのこと（画面は「現在の対象：島田駅」）', async () => {
    const { map } = await ask('このまちで、バスが 1 路線だけの地区は？', ELSEWHERE)
    expect(map?.mapActions).toEqual([{ type: 'showMunicipality', code: '22209', districtJa: null }])
    useModel(says('1 路線だけの場所に 1,303 人が住んでいます。'))
    await ask('ここに来るバスは何路線？', ELSEWHERE)
    const { system } = received()
    expect(system).toContain('（この場所のあるまち：静岡県島田市）')
    expect(system).toContain('「このまち」と、主語の無い質問は、静岡県島田市のこと。')
    expect(system).not.toContain('土佐清水市）')
  })

  it('「ここ」の数は、選んだ駅の値なら通し、まちの値なら書き直させる', async () => {
    const here = 'ここに来るのは、平日に 1 路線です。'
    const model = useModel(says(here))
    expect((await ask('ここに来るバスは何路線？', ELSEWHERE)).text).toBe(here)
    expect(model.doStreamCalls).toHaveLength(1)
    useModel(says('ここには、平日に 2 路線が来ます。'), says(here))
    expect((await ask('ここに来るバスは何路線？', ELSEWHERE)).text).toBe(here)
    expect(JSON.stringify(received(1).messages.at(-1))).toContain('別の地区かまちの数です')
  })

  it('選んだ場所のあるまちが分からなければ、開いているまち（「この場所のあるまち」とは書かない）', async () => {
    transit.transitPoint.mockResolvedValue(pointRow({ nearestHome: null }))
    useModel(says('1 路線だけの場所に 1,303 人が住んでいます。'))
    await ask('ここに来るバスは何路線？', ELSEWHERE)
    expect(received().system).toContain('（開いているまち：高知県土佐清水市）')
    expect(received().system).not.toContain('この場所のあるまち')
  })
})

describe('回数の上限', () => {
  it('どの質問も合わせた上限は、中身を読む前に数える', async () => {
    const ip = '198.51.100.20'
    const question: Said[] = [{ role: 'user', text: busQuestionJa('districts') }]
    for (let index = 0; index < 150; index += 1) await post(question, TOWN, ip)
    const request = new Request('http://localhost/api/chat', {
      method: 'POST',
      headers: { 'x-vercel-forwarded-for': ip },
      body: '{}',
    })
    const read = vi.spyOn(request, 'json')
    expect((await POST(request)).status).toBe(429)
    expect(read).not.toHaveBeenCalled()
  })
})

describe('英語の質問', () => {
  const EN = 'In 土佐清水市, 1,303 people live in places with only one bus line.'

  it('英語で答えさせ、日本語で答えたら書き直させる', async () => {
    useModel(looksUp({ show: 'districts' }), says(LIST_TEXT), says(EN))
    const { text } = await ask('Which districts have only one bus line?')
    expect(text).toBe(EN)
    expect(received().system).toContain('Answer in English')
    expect(received().system).toContain('add its share of the population')
    expect(JSON.stringify(received(1).messages.at(-1))).toContain('Answer in English')
  })

  it('下書きを頼まれても、英語の文は AI が書く（サーバの日本語の文では終わらない）', async () => {
    const draft = 'I drafted a list of 3 districts in 土佐清水市, with 1,303 people in total.'
    const model = useModel(looksUp({ show: 'draft' }), says(draft))
    const { text, map } = await ask('Make a draft list of candidate areas')
    expect(model.doStreamCalls).toHaveLength(2)
    expect(text).toBe(draft)
    expect(map?.panels[0]).toMatchObject({ draft: true })
  })

  it('AI が止まっていれば、サーバの英語の文', async () => {
    useModel(refused(429))
    const { text } = await ask('How many people live here?')
    expect(text).toContain('The AI cannot answer right now')
    expect(text).toContain('1,303 people')
  })
})

describe('AI が止まっているとき', () => {
  it('上限（429）なら、待たずに、データの答えを出す', async () => {
    const model = useModel(refused(429))
    const { text, origin, map } = await ask('75 歳以上はどのくらい？')
    expect(model.doStreamCalls).toHaveLength(1)
    expect(text).toContain('いま、AI が答えられません')
    expect(origin).toBe('data')
    expect(map?.panels[0]?.type).toBe('busDistricts')
  })

  it('文が途中で切れたら、切れた文は出さずに、1 回だけ聞き直す。また切れたら、データの答え', async () => {
    const whole = '乗り換えや行き方は、このデータには入っていません。バス会社に確かめてください。'
    const model = useModel(cutOff('乗り換えや行き'), says(whole))
    expect(await ask('乗り換えは分かる？')).toMatchObject({ text: whole, origin: 'ai' })
    expect(model.doStreamCalls).toHaveLength(2)
    useModel(cutOff('乗り換えや行き'), cutOff('乗り換え'))
    const { text, chunks } = await ask('乗り換えは分かる？')
    expect(text).toContain('いま、AI が答えられません')
    expect(text).toContain('行き方・停留所の場所は、このデータには入っていません')
    expect(JSON.stringify(chunks)).not.toContain('乗り換えや行き"')
  })

  it('道具で調べたあとに切れても、聞き直す（同じ表を 2 つ出さない）', async () => {
    useModel(
      ...[looksUp({ show: 'districts' }), cutOff('高知県土佐清水市では、バスが')],
      ...[looksUp({ show: 'districts' }), says(LIST_TEXT)],
    )
    const { text, map } = await ask('どのへんがバス 1 本だけなの？')
    expect(text).toBe(LIST_TEXT)
    expect(map?.panels).toHaveLength(1)
  })

  it('一時的な不調（503）なら、1 回だけ聞き直す', async () => {
    const ok = '1 路線だけの場所に住む人のうち、75 歳以上は 400 人です。'
    const model = useModel(refused(503), says(ok))
    expect((await ask('75 歳以上はどのくらい？')).text).toBe(ok)
    expect(model.doStreamCalls).toHaveLength(2)
    useModel(refused(503), refused(503))
    expect((await ask('75 歳以上はどのくらい？')).text).toContain('いま、AI が答えられません')
  })

  it('調べたあとで止まったら、調べた答えをそのまま出す（聞いたことに合う表）', async () => {
    useModel(looksUp({ show: 'districts', order: 'over75' }), refused(429))
    const { text, origin, map } = await ask('お年寄りの割合が高いのはどのへん？')
    expect(text).toContain('75 歳以上の割合がいちばん高い地区は')
    expect(origin).toBe('read')
    expect(map?.panels[0]).toMatchObject({ orderJa: '75 歳以上の割合の高い順' })
  })

  it('返事が来ないまま時間が過ぎたら、データの答えを出す', async () => {
    const controller = new AbortController()
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal)
    current.model = new MockLanguageModelV3({
      doStream: ({ abortSignal }) =>
        new Promise((_resolve, reject) => {
          abortSignal?.addEventListener('abort', () => reject(abortSignal.reason))
          controller.abort(new DOMException('時間切れ', 'TimeoutError'))
        }),
    })
    const { text, origin } = await ask('75 歳以上はどのくらい？')
    expect(text).toContain('いま、AI が答えられません')
    expect(origin).toBe('data')
  })

  it('はじめの答えに時間がかかったら、書き直しは、残りの時間だけ待つ（合わせて 45 秒まで）', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    const began = Date.now()
    const now = vi.spyOn(Date, 'now')
    const queue = [
      looksUp({ show: 'districts' }),
      says('9,999 人が住んでいます。'),
      says(LIST_TEXT),
    ]
    current.model = new MockLanguageModelV3({
      doStream: async () => {
        // 道具を使ったあとの答えが、始まりから 30 秒後に届く
        if (queue.length === 2) now.mockImplementation(() => began + 30_000)
        const next = queue.shift()
        if (next === undefined) throw new Error('テストの応答を使い切った')
        return next
      },
    })
    expect((await ask('どのへんがバス 1 本だけなの？')).text).toBe(LIST_TEXT)
    const [first = 0, rewrite = 0] = timeout.mock.calls.map(([ms]) => ms)
    expect(first).toBe(25_000)
    // 質問が届くまでの数ミリ秒の差は見ない
    expect(rewrite).toBeLessThan(15_500)
    expect(rewrite).toBeGreaterThan(14_000)
  })

  it('鍵が無いときも、条件をつけた質問に、データの答えを出す', async () => {
    current.configured = false
    const { text, map } = await ask('平日 5 本以下の地区だけで、候補の一覧を作って')
    expect(text).toContain('いま、AI が答えられません')
    expect(map?.panels[0]).toMatchObject({ type: 'busDistricts', draft: true })
  })

  it('元のデータを読めなければ、そう言う（AI の失敗とは言わない）', async () => {
    transit.transitOverview.mockRejectedValue(new DbError('transit_overview', '読めない'))
    useModel()
    const { chunks, text } = await ask('75 歳以上はどのくらい？')
    expect(text).toBe('')
    expect(chunks.find(({ type }) => type === 'error')?.errorText).toBe(BUS_DATA_FAILURE_JA)
  })
})

describe('バスではない質問の回', () => {
  const PLAIN = '横浜駅の人口は？'

  it('モデルに渡すものは、いままでと同じ（バスの道具も、バスの言葉も見せない）', async () => {
    useModel(says('横浜駅の…'))
    await ask(PLAIN, {})
    expect(received().system).toBe(buildSystemPrompt())
    expect(received().toolNames.some((name) => name.startsWith('getBus'))).toBe(false)
  })

  it('答えに、だれが書いたかの印を付けない', async () => {
    useModel(says('横浜駅の…'))
    const { chunks } = await ask(PLAIN, {})
    expect(chunks.some(({ type }) => type === 'data-origin')).toBe(false)
  })

  it('バスの画面でまちを開いていれば、「このまち」がどこかだけを足す', async () => {
    useModel(says('土佐清水市の地価は…'))
    await ask('このまちの地価は？')
    const { system } = received()
    expect(system.startsWith(buildSystemPrompt())).toBe(true)
    expect(system.slice(buildSystemPrompt().length)).toContain('「高知県土佐清水市」を開いています')
  })

  it('まちを開いていない・駅を選んでいる・まちを読めないときは、足さない', async () => {
    const added = async (extra: Record<string, unknown>) => {
      useModel(says('…'))
      await ask('このまちの地価は？', extra)
      return received().system.includes('バスの地図で市区町村')
    }
    expect(await added(NATION)).toBe(false)
    expect(await added({ ...TOWN, selectedGrp: 'C#0' })).toBe(false)
    transit.transitMunicipality.mockRejectedValue(new DbError('transit_overview', '読めない'))
    expect(await added(TOWN)).toBe(false)
  })

  it('長い会話は、いままでどおり断る', async () => {
    const long: Said[] = Array.from({ length: 10 }, () => ({
      role: 'user',
      text: 'あ'.repeat(450),
    }))
    const response = await post([...long, { role: 'user', text: PLAIN }], {}, '198.51.100.11')
    expect(response.status).toBe(400)
  })

  it('送られてきたまちのコードの形が崩れていれば、ふだんの地図の質問として続ける', async () => {
    useModel(says('…'))
    await ask('このまちの人は何人？', { bus: { municipality: '../39209' } })
    expect(received().system).toBe(buildSystemPrompt())
  })
})

describe('記録', () => {
  it('どう決まったか・時間・合わなかったことの種類だけ。発話も答えの文も出さない', async () => {
    useModel(
      looksUp({ show: 'districts' }),
      says('土佐清水市では、9,999 人が住んでいます。'),
      says(LIST_TEXT),
    )
    await ask('ひみつの質問：どのへんがバス 1 本だけなの？')
    const logged = [console.info, console.warn, console.error]
      .flatMap((each) => vi.mocked(each).mock.calls)
      .flat()
      .map(String)
    expect(logged.some((line) => /^\[api\/chat\] bus rewritten \d+ms/.test(line))).toBe(true)
    expect(logged.join('\n')).toContain('mismatch=number')
    expect(logged.join('\n')).not.toMatch(/ひみつ|9,999|土佐清水/)
  })
})

describe('だれが書いたかの言い方', () => {
  it('3 つとも違う言い方で、AI が書いたものだけが「AI の答え」', () => {
    const labels = Object.values(ANSWER_ORIGIN_LABELS_JA)
    expect(new Set(labels).size).toBe(labels.length)
    expect(ANSWER_ORIGIN_LABELS_JA.ai).toContain('AI の答え')
    expect(ANSWER_ORIGIN_LABELS_JA.data).not.toContain('AI')
  })
})

/**
 * 地図で地点を選んでいる回の、道具の結果の断り方（`pointNote`・答え方の先頭・`src/ai/tools.ts`・
 * `docs/261128_fix_PLAN_app_description.md` §7.2 ②-2）。
 *
 * 断り方を添えるのは、**駅の値を返す道具（駅の詳細・駅周辺のプロフィール）が、地点の近くの駅（`pointCaveatGrps`）を引いた結果**
 * だけ。ほかの駅・ほかの道具（災害は地点の経度緯度で引く・順位や一覧は駅の名前つきで並ぶ）・地点を選んでいない回は変えない。
 *
 * 道具の中身（DB・上流）は差し替え、名前と答え方（answerGuide）を返すだけにする（`chat-tools-address-note.test.ts` と同じ作り）。
 */

import { describe, expect, it, vi } from 'vitest'
import { POINT_GUIDE_LEAD_JA, POINT_NOTE_JA } from '@/ai/selected-point'
import { APP_GUIDE_ANSWER_GUIDE_JA } from '@/ai/guide/tool'
import { createTools } from '@/ai/tools'
import { createCollector } from '@/ai/types'

/** 差し替えた道具が返す答え方（どの道具も同じ）。 */
const STUB_GUIDE = '答え方：差し替えた道具の答え方'

vi.mock('@/ai/tool-specs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/ai/tool-specs')>()
  const stubbed = Object.fromEntries(
    Object.entries(actual.TOOL_SPECS).map(([name, spec]) => [
      name,
      {
        ...spec,
        run: async () => ({ effects: [], forLlm: { tool: name, answerGuide: STUB_GUIDE } }),
      },
    ]),
  )
  return { ...actual, TOOL_SPECS: stubbed }
})

/** 駅の値を返す道具（地点の近くの駅を引いたら断り方を添える）。 */
const STATION_VALUE_TOOLS = ['getStationDetail', 'getStationProfile']
const NEAR = '日吉#1'

type Execute = (input: object, options: { toolCallId: string; messages: [] }) => unknown

function isExecute(value: unknown): value is Execute {
  return typeof value === 'function'
}

/** 道具を 1 つ実行して、モデルに返す結果を得る（中身は差し替えてある）。 */
async function resultOf(tool: unknown, input: object): Promise<unknown> {
  const execute =
    typeof tool === 'object' && tool !== null && 'execute' in tool ? tool.execute : null
  if (!isExecute(execute)) throw new Error('execute の無い道具')
  return execute(input, { toolCallId: 'c1', messages: [] })
}

function hasPointNote(result: unknown): boolean {
  return typeof result === 'object' && result !== null && 'pointNote' in result
}

function guideOf(result: unknown): unknown {
  return typeof result === 'object' && result !== null && 'answerGuide' in result
    ? result.answerGuide
    : null
}

function toolNamed(tools: object, name: string): unknown {
  return Object.entries(tools).find(([key]) => key === name)?.[1]
}

/** 差し替えた道具のそのままの答え方（案内だけは本物の答え方）。 */
function plainGuide(name: string): string {
  return name === 'getAppGuide' ? APP_GUIDE_ANSWER_GUIDE_JA : STUB_GUIDE
}

describe('地点を選んでいる回（pointCaveatGrps）', () => {
  const tools = createTools(createCollector(), 'http://origin', null, {
    pointCaveatGrps: new Set([NEAR]),
  })

  it.each(STATION_VALUE_TOOLS)(
    '%s が地点の近くの駅を引いた結果に、断り方を添え、答え方の先頭にも置く',
    async (name) => {
      const result = await resultOf(toolNamed(tools, name), { grp: NEAR, radiusM: 1000 })
      expect(result).toMatchObject({
        tool: name,
        pointNote: POINT_NOTE_JA,
        answerGuide: `${POINT_GUIDE_LEAD_JA}${STUB_GUIDE}`,
      })
    },
  )

  it.each(STATION_VALUE_TOOLS)('%s がほかの駅を引いた結果は変えない', async (name) => {
    const result = await resultOf(toolNamed(tools, name), { grp: '東京#0', radiusM: 1000 })
    expect(hasPointNote(result)).toBe(false)
    expect(guideOf(result)).toBe(STUB_GUIDE)
  })

  it.each(Object.keys(tools).filter((name) => !STATION_VALUE_TOOLS.includes(name)))(
    'ほかの道具 %s は、近くの駅の grp を渡しても変えない（災害は地点の経度緯度で引く・順位は駅の名前つき）',
    async (name) => {
      const result = await resultOf(toolNamed(tools, name), { grp: NEAR })
      expect(hasPointNote(result)).toBe(false)
      expect(guideOf(result)).toBe(plainGuide(name))
    },
  )
})

describe('地点を選んでいない回（既定）・断る駅が無い回', () => {
  const plain = createTools(createCollector(), 'http://origin')
  const empty = createTools(createCollector(), 'http://origin', null, {
    pointCaveatGrps: new Set(),
  })

  it.each(Object.keys(plain))('%s の結果は変えない', async (name) => {
    for (const tools of [plain, empty]) {
      const result = await resultOf(toolNamed(tools, name), { grp: NEAR })
      expect(hasPointNote(result)).toBe(false)
      expect(guideOf(result)).toBe(plainGuide(name))
    }
  })
})

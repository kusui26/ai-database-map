/**
 * 住所らしい問いの回の、道具の結果の断り方（`addressNote`・答え方の先頭・`src/ai/tools.ts`・
 * `docs/261128_fix_PLAN_app_description.md` §7.2 ②-1）。
 *
 * 道具ごとに、どの結果に断り方が添わるかを固定する。値を返す道具（駅・順位・散布・エリア・災害・駅の検索）は添え、
 * 値を返さない道具（指標のカタログ・アプリの案内）は添えない。住所らしくない回は、どの道具の結果も変えない。
 *
 * 道具の中身（DB・上流）は差し替え、名前と答え方（answerGuide）を返すだけにする——見たいのは結果の包み方で、中身ではない。
 */

import { describe, expect, it, vi } from 'vitest'
import { ADDRESS_GUIDE_LEAD_JA, ADDRESS_NOTE_JA } from '@/ai/address-question'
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

/** 値を返さない道具（断り方を添えない）。 */
const WITHOUT_NOTE = ['getMetricsCatalog', 'getAppGuide']

type Execute = (input: object, options: { toolCallId: string; messages: [] }) => unknown

function isExecute(value: unknown): value is Execute {
  return typeof value === 'function'
}

/** 道具を 1 つ実行して、モデルに返す結果を得る（入力の形は見ない＝中身は差し替えてある）。 */
async function resultOf(tool: unknown): Promise<unknown> {
  const execute =
    typeof tool === 'object' && tool !== null && 'execute' in tool ? tool.execute : null
  if (!isExecute(execute)) throw new Error('execute の無い道具')
  return execute({}, { toolCallId: 'c1', messages: [] })
}

function hasNote(result: unknown): boolean {
  return typeof result === 'object' && result !== null && 'addressNote' in result
}

/** 結果の答え方の欄（無ければ null）。 */
function guideOf(result: unknown): unknown {
  return typeof result === 'object' && result !== null && 'answerGuide' in result
    ? result.answerGuide
    : null
}

/** 道具の名前 → チャットに出す道具。 */
function toolNamed(tools: object, name: string): unknown {
  return Object.entries(tools).find(([key]) => key === name)?.[1]
}

describe('住所らしい問いの回（addressQuestion）', () => {
  const tools = createTools(createCollector(), 'http://origin', null, { addressQuestion: true })

  it.each(Object.keys(tools).filter((name) => !WITHOUT_NOTE.includes(name)))(
    '値を返す道具 %s の結果に、断り方を添え、答え方の先頭にも置く',
    async (name) => {
      const result = await resultOf(toolNamed(tools, name))
      expect(result).toMatchObject({
        tool: name,
        addressNote: ADDRESS_NOTE_JA,
        answerGuide: `${ADDRESS_GUIDE_LEAD_JA}${STUB_GUIDE}`,
      })
    },
  )

  it.each(WITHOUT_NOTE)(
    '値を返さない道具 %s の結果には添えない（答え方も変えない）',
    async (name) => {
      const result = await resultOf(toolNamed(tools, name))
      expect(hasNote(result)).toBe(false)
      expect(guideOf(result)).toBe(name === 'getAppGuide' ? APP_GUIDE_ANSWER_GUIDE_JA : STUB_GUIDE)
    },
  )

  it('値を返す道具は 11 本（チャットに出す 13 本から、カタログと案内を除く）', () => {
    expect(Object.keys(tools).filter((name) => !WITHOUT_NOTE.includes(name))).toHaveLength(11)
  })
})

describe('ほかの回（既定）', () => {
  const tools = createTools(createCollector(), 'http://origin')

  it.each(Object.keys(tools))(
    '%s の結果は変えない（断り方を添えない・答え方もそのまま）',
    async (name) => {
      const result = await resultOf(toolNamed(tools, name))
      expect(hasNote(result)).toBe(false)
      expect(guideOf(result)).toBe(name === 'getAppGuide' ? APP_GUIDE_ANSWER_GUIDE_JA : STUB_GUIDE)
    },
  )
})

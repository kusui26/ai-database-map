/**
 * 住所らしい問いの回の、道具の結果の断り方（`addressNote`・`src/ai/tools.ts`・`docs/261128_fix_PLAN_app_description.md` §7.2 ②-1）。
 *
 * 道具ごとに、どの結果に断り方が添わるかを固定する。値を返す道具（駅・順位・散布・エリア・災害・駅の検索）は添え、
 * 値を返さない道具（指標のカタログ・アプリの案内）は添えない。住所らしくない回は、どの道具の結果も変えない。
 *
 * 道具の中身（DB・上流）は差し替え、名前を返すだけにする——見たいのは結果の包み方で、中身ではない。
 */

import { describe, expect, it, vi } from 'vitest'
import { ADDRESS_NOTE_JA } from '@/ai/address-question'
import { createTools } from '@/ai/tools'
import { createCollector } from '@/ai/types'

vi.mock('@/ai/tool-specs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/ai/tool-specs')>()
  const stubbed = Object.fromEntries(
    Object.entries(actual.TOOL_SPECS).map(([name, spec]) => [
      name,
      { ...spec, run: async () => ({ effects: [], forLlm: { tool: name } }) },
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

describe('住所らしい問いの回（addressQuestion）', () => {
  const tools = createTools(createCollector(), 'http://origin', null, { addressQuestion: true })

  it.each(Object.keys(tools).filter((name) => !WITHOUT_NOTE.includes(name)))(
    '値を返す道具 %s の結果に、断り方を添える',
    async (name) => {
      const result = await resultOf(Object.entries(tools).find(([key]) => key === name)?.[1])
      expect(result).toMatchObject({ tool: name, addressNote: ADDRESS_NOTE_JA })
    },
  )

  it.each(WITHOUT_NOTE)('値を返さない道具 %s の結果には添えない', async (name) => {
    const result = await resultOf(Object.entries(tools).find(([key]) => key === name)?.[1])
    expect(hasNote(result)).toBe(false)
  })

  it('値を返す道具は 11 本（チャットに出す 13 本から、カタログと案内を除く）', () => {
    expect(Object.keys(tools).filter((name) => !WITHOUT_NOTE.includes(name))).toHaveLength(11)
  })
})

describe('ほかの回（既定）', () => {
  const tools = createTools(createCollector(), 'http://origin')

  it.each(Object.keys(tools))('%s の結果は変えない（断り方を添えない）', async (name) => {
    const result = await resultOf(Object.entries(tools).find(([key]) => key === name)?.[1])
    expect(hasNote(result)).toBe(false)
  })
})

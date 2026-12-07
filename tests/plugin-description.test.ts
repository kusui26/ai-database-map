/**
 * プラグインの説明文を、アプリの使い方ガイドと同じ言葉にそろえる（`docs/261128_fix_PLAN_app_description.md` §6.5・PR-3）。
 *
 * plugin.json・マーケットプレイス・README はガイド（`src/shared/guide.ts`）を読めない。だからここで、同じ言葉が入っていることと、
 * データに無いもの（物件・家賃・お店・住みやすさ）を思わせる言葉が無いことを確かめる。ガイドの言葉を変えたら、ここが落ちて気づく。
 * スキルを呼ぶ例の質問（Codex の `defaultPrompt`）は説明文ではないので見ない（おすすめ駅のスキルは残す・261110 D-6）。
 */

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { appGuide } from '@/shared/guide'
import { BANNED_WORDS, ONLY_IN_LIMITS_WORDS } from './fixtures/wording'

type Json = Readonly<Record<string, unknown>>

function isJson(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readJson(path: string): Json {
  const parsed: unknown = JSON.parse(readFileSync(path, 'utf-8'))
  if (!isJson(parsed)) throw new Error(`${path} がオブジェクトでない`)
  return parsed
}

/** 入れ子のキーをたどって文字列を取る（無ければ空）。 */
function textAt(json: unknown, keys: readonly (string | number)[]): string {
  const value = keys.reduce<unknown>(
    (current, key) =>
      Array.isArray(current) && typeof key === 'number'
        ? current[key]
        : isJson(current) && typeof key === 'string'
          ? current[key]
          : undefined,
    json,
  )
  return typeof value === 'string' ? value : ''
}

/** README の冒頭の段落（題の次から、最初の見出しの前まで）。 */
function readmeLead(path: string): string {
  const [, lead = ''] =
    readFileSync(path, 'utf-8')
      .split(/^## /m)[0]
      ?.split(/^# .*$/m) ?? []
  return lead.trim()
}

const CLAUDE_PLUGIN = readJson('plugins/ai-database-map/.claude-plugin/plugin.json')
const CODEX_PLUGIN = readJson('plugins/ai-database-map/.codex-plugin/plugin.json')
const MARKETPLACE = readJson('.claude-plugin/marketplace.json')

const DESCRIPTIONS: readonly (readonly [string, string])[] = [
  ['Claude の plugin.json', textAt(CLAUDE_PLUGIN, ['description'])],
  ['Codex の description', textAt(CODEX_PLUGIN, ['description'])],
  ['Codex の shortDescription', textAt(CODEX_PLUGIN, ['interface', 'shortDescription'])],
  ['Codex の longDescription', textAt(CODEX_PLUGIN, ['interface', 'longDescription'])],
  ['マーケットプレイス', textAt(MARKETPLACE, ['description'])],
  ['マーケットプレイスのプラグイン', textAt(MARKETPLACE, ['plugins', 0, 'description'])],
  ['README の冒頭', readmeLead('plugins/ai-database-map/README.md')],
]

/** ひとことの芯（短い形と長い形に共通する言い方）。 */
const CORE_PHRASE = '公的なデータで調べて比べ'

describe('プラグインの説明文は、アプリの説明と同じ言葉（計画 §6.5）', () => {
  it.each(DESCRIPTIONS)(
    '%s は空でなく、駅のまわりを公的なデータで調べて比べる、と言う',
    (_label, text) => {
      expect(text.length).toBeGreaterThan(20)
      expect(text).toContain('駅のまわり')
      expect(text).toContain(CORE_PHRASE)
    },
  )

  it('長い説明（Claude の plugin.json・Codex の longDescription・README）は、ひとことの長い形をそのまま含む', () => {
    const { useJa, whatJa } = appGuide.tagline
    expect(textAt(CLAUDE_PLUGIN, ['description'])).toContain(`${useJa}${whatJa}`)
    expect(textAt(CODEX_PLUGIN, ['interface', 'longDescription'])).toContain(`${useJa}${whatJa}`)
    const lead = readmeLead('plugins/ai-database-map/README.md')
    expect(lead).toContain(useJa)
    expect(lead).toContain(whatJa)
  })

  it('短い説明（Codex・マーケットプレイスのプラグイン）は、ひとことの短い形で始まる', () => {
    const { shortJa } = appGuide.tagline
    expect(textAt(CODEX_PLUGIN, ['description']).startsWith(shortJa)).toBe(true)
    expect(textAt(CODEX_PLUGIN, ['interface', 'shortDescription']).startsWith(shortJa)).toBe(true)
    expect(textAt(MARKETPLACE, ['plugins', 0, 'description']).startsWith(shortJa)).toBe(true)
  })

  it.each(DESCRIPTIONS)(
    '%s は、前の言い方（駅×半径のオープンデータ分析）に戻っていない',
    (_label, text) => {
      expect(text).not.toContain('オープンデータ分析')
      expect(text).not.toContain('open-data analysis')
    },
  )
})

describe('データに無いものを思わせない（計画 §4.0）', () => {
  const words = [...BANNED_WORDS, ...ONLY_IN_LIMITS_WORDS]

  it.each(DESCRIPTIONS)('%s に、外した言葉もデータに無いものの名前も無い', (_label, text) => {
    expect(words.filter((word) => text.includes(word))).toEqual([])
  })
})

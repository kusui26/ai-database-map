/**
 * MCP の `instructions`（`src/ai/mcp-instructions.ts`・`docs/261128_fix_PLAN_app_description.md` §6.5・PR-3）。
 *
 * 見ること：
 * - **先頭 512 字で完結する**：何のサーバか・できること 4 つと最初に使う道具・入っていないもの・答え方（値・住所・災害・将来）
 * - **ガイドから作る**（説明用ページ・チャットの答えと同じ言葉）。入っていないもの・できないことはガイドの行を全部
 * - 文面に出る道具の名前は、すべて実在する MCP の道具
 * - **本当に返る**：`/api/mcp` に 2025 年版の `initialize` と 2026-07-28 版の `server/discover` を送り、応答に入っている
 */

import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  CONDO_DISTANCE_ANSWER_JA,
  JOB_TOOLS,
  MCP_INSTRUCTIONS_HEAD_CHARS,
  MCP_INSTRUCTIONS_HEAD_END,
  mcpInstructions,
} from '@/ai/mcp-instructions'
import { MCP_TOOL_CONFIGS } from '@/ai/mcp-tools'
import { resetRateLimitStore } from '@/ai/rate-limit'
import { POST } from '@/app/api/mcp/route'
import { appGuide, guideJobIdSchema } from '@/shared/guide'
import { BANNED_WORDS } from './fixtures/wording'

const TEXT = mcpInstructions()
const [HEAD = '', TAIL = '', ...REST] = TEXT.split(MCP_INSTRUCTIONS_HEAD_END)
const MCP_NAMES: readonly string[] = Object.values(MCP_TOOL_CONFIGS).map((config) => config.mcpName)

const charsOf = (text: string): number => [...text].length

describe(`先頭 ${MCP_INSTRUCTIONS_HEAD_CHARS} 字で完結する`, () => {
  it(`先頭は ${MCP_INSTRUCTIONS_HEAD_CHARS} 字以内で、空行で後ろと分かれる（2 つだけ）`, () => {
    expect(charsOf(HEAD)).toBeLessThanOrEqual(MCP_INSTRUCTIONS_HEAD_CHARS)
    expect(TAIL.length).toBeGreaterThan(0)
    expect(REST).toEqual([])
  })

  it('何のサーバか：アプリの名前・読み取り専用・ひとこと・データの行', () => {
    expect(HEAD).toContain(appGuide.appName)
    expect(HEAD).toContain('読み取り専用')
    expect(HEAD).toContain(appGuide.tagline.whatJa)
    expect(HEAD).toContain(appGuide.data.leadJa)
  })

  it('できること 4 つの名前と、それぞれ最初に使う道具（駅は search_stations の grp で指す）', () => {
    appGuide.jobs.forEach((job) => {
      const tools = JOB_TOOLS[job.id].map((key) => MCP_TOOL_CONFIGS[key].mcpName).join('・')
      expect(HEAD).toContain(`${job.nameJa}（${tools}）`)
    })
    expect(HEAD).toContain(`駅は ${MCP_TOOL_CONFIGS.searchStations.mcpName} の grp で指す`)
  })

  it('できることごとの道具は、ガイドのできることと過不足なく対応する', () => {
    expect(Object.keys(JOB_TOOLS)).toEqual(guideJobIdSchema.options)
    Object.values(JOB_TOOLS).forEach((keys) => expect(keys.length).toBeGreaterThan(0))
  })

  it('入っていないもの・できないこと：ガイドの行を全部（物件・家賃・お店・番地）', () => {
    appGuide.limits.forEach((limit) => expect(HEAD).toContain(limit.titleJa))
    expect(HEAD).toContain('物件')
    expect(HEAD).toContain('番地・建物の位置')
  })

  it('MCP は住所を引けない：住所は駅の値で答えて断る・英語の 1 文は no address lookup（アプリの検索欄は町丁目まで・2026-12-09・PR-5）', () => {
    expect(HEAD).toContain('住所を駅の値で答えるなら断る')
    expect(TEXT).toContain('no address lookup')
    // 町丁目まで探せるのはアプリの検索欄とチャットだけ——MCP の先頭に「町丁目」と書かない（探せると読ませない）
    expect(HEAD).not.toContain('町丁目')
  })

  it('答え方：値は返り値だけ・地点は get_area_summary の point・住所を駅の値で答えるなら断る・災害は「安全」と言わない・将来は推計（データの行）', () => {
    expect(HEAD).toContain('値は道具の返り値だけを使う')
    expect(HEAD).toContain(`地点は ${MCP_TOOL_CONFIGS.getAreaSummary.mcpName} の point で数える`)
    expect(HEAD).toContain('住所を駅の値で答えるなら断る')
    expect(HEAD).toContain('災害は「安全」と言わない')
    expect(HEAD).toContain('将来の人口は推計')
  })

  it('地点の周りを「出せない」とは、もう言わない（2026-12-09・261208 §7.2）', () => {
    expect(TEXT).not.toContain('住所や地点を聞かれて')
    expect(TEXT).not.toContain('no values around arbitrary')
  })
})

describe('後ろ（先頭のあと）', () => {
  it('使われ方（ガイドの scenes）と、英語の 1 文', () => {
    appGuide.scenes.forEach((scene) => {
      expect(TAIL).toContain(`${scene.nameJa}（${scene.detailJa}）`)
    })
    expect(TAIL).toContain('EN: ')
    expect(TAIL).toContain('No property listings')
    expect(TAIL).toContain('no address lookup')
    expect(TAIL).toContain(`as point to ${MCP_TOOL_CONFIGS.getAreaSummary.mcpName}`)
  })

  it('中古マンションと距離の答え方（取引の平均・件数と平均築年数・直線距離・所要時間は無い・2026-12-12・PR-5）', () => {
    expect(TAIL).toContain(CONDO_DISTANCE_ANSWER_JA)
    expect(CONDO_DISTANCE_ANSWER_JA).toContain('個々の物件の価格ではない')
    expect(CONDO_DISTANCE_ANSWER_JA).toContain('件数と平均築年数を添える')
    expect(CONDO_DISTANCE_ANSWER_JA).toContain('直線距離')
    expect(CONDO_DISTANCE_ANSWER_JA).toContain('所要時間のデータは無い')
    // 先頭（512 字）には入れない（使い切っている）
    expect(HEAD).not.toContain('70㎡換算')
  })
})

describe('名前と言葉', () => {
  it('文面に出る道具の名前（snake_case）は、すべて実在する MCP の道具', () => {
    const named = TEXT.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? []
    expect(named.length).toBeGreaterThan(0)
    expect(named.filter((name) => !MCP_NAMES.includes(name))).toEqual([])
  })

  it('アプリのチャットの道具の名前（camelCase）は出さない（MCP では呼べない）', () => {
    expect(TEXT).not.toMatch(/\b(?:get|search|rank|find|list|build|render|compare)[A-Z]\w+/)
  })

  it.each(BANNED_WORDS)('データに無いものを思わせる言葉「%s」を使わない', (word) => {
    expect(TEXT).not.toContain(word)
  })
})

/** JSON-RPC の結果の instructions（SSE でも JSON でも）。 */
const instructionsReply = z.object({ result: z.object({ instructions: z.string() }) })

async function instructionsOf(response: Response): Promise<string> {
  const body = await response.text()
  const json = response.headers.get('content-type')?.includes('text/event-stream')
    ? (body.split('\n').find((line) => line.startsWith('data: ')) ?? '').slice('data: '.length)
    : body
  return instructionsReply.parse(JSON.parse(json)).result.instructions
}

function mcpRequest(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request('http://localhost:3000/api/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...headers,
    },
    body: JSON.stringify(body),
  })
}

describe('MCP の初期化で返る（/api/mcp）', () => {
  afterEach(() => resetRateLimitStore())

  it('2025 年版の initialize', async () => {
    const response = await POST(
      mcpRequest({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'test', version: '0' },
        },
      }),
    )
    expect(response.status).toBe(200)
    expect(await instructionsOf(response)).toBe(TEXT)
  })

  it('2026-07-28 版の server/discover', async () => {
    const version = '2026-07-28'
    const response = await POST(
      mcpRequest(
        {
          jsonrpc: '2.0',
          id: 2,
          method: 'server/discover',
          params: {
            _meta: {
              'io.modelcontextprotocol/protocolVersion': version,
              'io.modelcontextprotocol/clientInfo': { name: 'test', version: '0' },
              'io.modelcontextprotocol/clientCapabilities': {},
            },
          },
        },
        { 'mcp-protocol-version': version, 'mcp-method': 'server/discover' },
      ),
    )
    expect(response.status).toBe(200)
    expect(await instructionsOf(response)).toBe(TEXT)
  })
})

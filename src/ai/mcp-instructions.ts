/**
 * MCP の `instructions`（2026-12・`docs/261128_fix_PLAN_app_description.md` §6.5・PR-3）。
 *
 * Claude・ChatGPT などの MCP ホストは、つないだときにサーバの `instructions` を読む（このサーバの使い方。2025 年版の
 * `initialize` と 2026-07-28 版の `server/discover` の両方で返る）。以前は空で、外の AI は 15 本の道具の説明だけから、
 * 何のサーバかを推し量っていた（計画 §2.1）。
 *
 * - 言葉は使い方ガイド（`src/shared/guide.ts`）から作る——説明用ページ・アプリのチャットの答えと同じ言葉（計画 §5）。
 *   入っていないもの・できないことはガイドの行を全部並べる（行が増減しても、番号でずれない）
 * - **先頭 512 字で完結させる**（ホストによっては先頭しか見せない）：何のサーバか・できること 4 つと最初に使う道具・
 *   入っていないもの・答え方（値・住所・災害）。使われ方と英語の 1 文は、空行のあとに置く
 * - 道具の名前は MCP の名前（`mcp-tools.ts` の `MCP_TOOL_CONFIGS`）から引く（名前を変えたら、ここも変わる）
 */

import { appGuide, type GuideJobId } from '@/shared/guide'
import { MCP_TOOL_CONFIGS } from './mcp-tools'
import { type TOOL_SPEC_NAMES } from './tool-specs'

type SpecKey = (typeof TOOL_SPEC_NAMES)[number]

/** 先頭で完結させる長さ（字）。 */
export const MCP_INSTRUCTIONS_HEAD_CHARS = 512

/** 先頭と、そのあと（使われ方・英語）の区切り。 */
export const MCP_INSTRUCTIONS_HEAD_END = '\n\n'

/** 駅を指す道具は、この道具が返す grp を受ける。 */
const STATION_SEARCH_TOOL: SpecKey = 'searchStations'

/** できることごとに、最初に使う道具（アプリのチャットの答えの例と同じ道具・`src/ai/eval/cases.ts` の guide-*）。 */
export const JOB_TOOLS: Readonly<Record<GuideJobId, readonly SpecKey[]>> = {
  know: ['getStationProfile', 'getStationDetail'],
  find: ['rankStations'],
  hazard: ['getHazardAtPoint', 'getHazardAlerts', 'findEvacuationSites'],
  future: ['getAreaSummary'],
}

/** 道具の MCP の名前を並べる（「get_station_profile・get_station_detail」）。 */
function mcpNamesJa(keys: readonly SpecKey[]): string {
  return keys.map((key) => MCP_TOOL_CONFIGS[key].mcpName).join('・')
}

/** 先頭（512 字以内で完結する部分）。 */
function headLines(): readonly string[] {
  const { appName, tagline, data, jobs, limits } = appGuide
  const jobsJa = jobs.map((job) => `${job.nameJa}（${mcpNamesJa(JOB_TOOLS[job.id])}）`).join('／')
  return [
    `${appName} の MCP サーバ（読み取り専用）。${tagline.whatJa}`,
    data.leadJa,
    `できること（最初に使う道具。駅は ${mcpNamesJa([STATION_SEARCH_TOOL])} の grp で指す）：${jobsJa}。`,
    `入っていないもの・できないこと：${limits.map((limit) => limit.titleJa).join('／')}。`,
    // 将来が推計であることは、データの行と、できないことの 3 つ目が言う（先頭の字数を、答え方に使う）。
    '答え方：値は道具の返り値だけを使う。住所や地点を聞かれて駅のまわりの値で答えるときは、そう断る。' +
      '災害は「安全」と言わない（想定区域の外でも安全とは限らない）。',
  ]
}

/** 先頭のあと（使われ方・英語の 1 文）。 */
function tailLines(): readonly string[] {
  const scenesJa = appGuide.scenes.map((scene) => `${scene.nameJa}（${scene.detailJa}）`)
  return [
    `使われ方：${scenesJa.join('・')}。`,
    'EN: Read-only API of AI Database Map: public statistics aggregated around every station in Japan, plus hazard zones. ' +
      'No property listings, rents, individual shops, crime or school data, and no values around arbitrary addresses.',
  ]
}

/** MCP の `instructions`（`/api/mcp` が `createMcpHandler` に渡す）。 */
export function mcpInstructions(): string {
  return [headLines().join('\n'), tailLines().join('\n')].join(MCP_INSTRUCTIONS_HEAD_END)
}

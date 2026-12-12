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

/** 地点（経度・緯度）の周りを数える道具（2026-12-09・`docs/261208_PLAN_point_area.md` §7.2）。 */
const POINT_AREA_TOOL: SpecKey = 'getAreaSummary'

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
    // 地点の周り（人口・年齢・将来の人口など）は、座標を point に渡して数える（2026-12-09・261208 §7.2）。MCP は住所を引けない
    // （町丁目まで探せるのはアプリの検索欄とチャットだけ・PR-5）ので、住所を駅のまわりの値で答えるなら断る。ガイドの入っていない
    // ものの題は番地と建物の位置の行（MCP にもアプリにも本当のこと）。先頭の字数に収めるため短く言う（506 字）——
    // 災害の括弧は「想定区域の外でも安全とは限らない」を「想定区域の外でも（安全と言わない）」に縮めた（意味は同じ）。
    `答え方：値は道具の返り値だけを使う。地点は ${mcpNamesJa([POINT_AREA_TOOL])} の point で数える。` +
      '住所を駅の値で答えるなら断る。' +
      '災害は「安全」と言わない（想定区域の外でも）。',
  ]
}

/**
 * 中古マンションと距離の答え方（先頭のあと・2026-12-12・不動産 PR-5・計画 §7.1）。先頭の字数（512）は使い切っているので、ここに置く。
 * 道具の返り値にも同じ読み方がある（`rank_stations` の reading・distanceNote）。
 */
export const CONDO_DISTANCE_ANSWER_JA =
  '答え方（中古マンション・距離）：70㎡換算は駅ごとの取引の平均で、個々の物件の価格ではない——件数と平均築年数を添える。' +
  '距離は直線距離で、所要時間のデータは無い（分を km に読み替えない）。'

/** 先頭のあと（使われ方・中古マンションと距離の答え方・英語の 1 文）。 */
function tailLines(): readonly string[] {
  const scenesJa = appGuide.scenes.map((scene) => `${scene.nameJa}（${scene.detailJa}）`)
  return [
    `使われ方：${scenesJa.join('・')}。`,
    CONDO_DISTANCE_ANSWER_JA,
    'EN: Read-only API of AI Database Map: public statistics aggregated around every station in Japan, plus hazard zones. ' +
      'No property listings, rents, individual shops, crime or school data, and no address lookup — ' +
      `for population, age and projections around a spot, pass its coordinates as point to ${mcpNamesJa([POINT_AREA_TOOL])}.`,
  ]
}

/** MCP の `instructions`（`/api/mcp` が `createMcpHandler` に渡す）。 */
export function mcpInstructions(): string {
  return [headLines().join('\n'), tailLines().join('\n')].join(MCP_INSTRUCTIONS_HEAD_END)
}

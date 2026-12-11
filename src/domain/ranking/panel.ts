/**
 * ドメイン：RankingResponse → GUI Chat Protocol の rankingTable Panel（純関数）。
 * クリックUI（P6a のダイアログ）と Step2 のチャットが同一 Panel を描画する（.claude/CLAUDE.md §2）。
 */

import { type RankingResponse } from '@/shared/api'
import { scopeLabel } from '@/domain/scope'
import { type PanelSize, type RankingTablePanel } from '@/shared/protocol'

/** 題の並べ方（近い順・上位・下位）。 */
function directionJa(response: RankingResponse): string {
  if (response.sort === 'distance') return '近い順'
  return response.order === 'desc' ? '上位' : '下位'
}

/**
 * 題（「中古マンションの取引価格（70㎡換算…）（大手町から 30km・6,000 万円以下・近い順）」）。範囲は範囲を指定した順位表だけ
 * （2026-12-11・不動産 PR-3）。ほかの順位表の題は以前と同じ。
 */
function rankingTitle(response: RankingResponse): string {
  const parts = [scopeLabel(response), response.bounds?.labelJa, directionJa(response)]
  const scope = parts.filter((part): part is string => part !== undefined && part !== '')
  return `${response.metric.labelJa}（${scope.join('・')}）`
}

export function rankingPanel(
  response: RankingResponse,
  size: PanelSize = 'full',
): RankingTablePanel {
  return {
    type: 'rankingTable',
    title: rankingTitle(response),
    metricKey: response.metric.key,
    unit: response.metric.unit,
    rows: response.rows,
    ...(response.noticeJa === undefined ? {} : { noticeJa: response.noticeJa }),
    size,
  }
}

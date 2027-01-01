/**
 * `/api/chat` の失敗の記録（サーバのログ）。ふだんの回とバスの質問の回が、同じ書き方をする。発話は、どの行にも出さない。
 */

import {
  chatFailureLogLine,
  classifyChatFailure,
  failuresToRecord,
  type ToolFailure,
  toolFailureLogLine,
} from './chat-errors'
import { chatModelId } from './client'

/**
 * 失敗を 1 件ずつ記録する。**元のエラーを捨てない**——捨てると、次の障害で原因が分からない
 * （2026-09-25）。重複・打ち切りの残骸・派生のエラーを除く規則は `failuresToRecord`。
 */
export function logFailures(
  failures: readonly unknown[],
  aborted: boolean,
  startedAt: number,
  utterances: string[],
): void {
  const context = { modelId: chatModelId(), elapsedMs: Date.now() - startedAt, utterances }
  for (const failure of failuresToRecord(failures, aborted)) {
    console.error(chatFailureLogLine(classifyChatFailure(failure), context))
  }
}

/**
 * ツールの失敗を 1 件ずつ記録する。**ターンの失敗ではない**（SDK がモデルに差し戻して手順が続く）ので、
 * `model failure` とは別の行にし、結果の 1 行（ok / failed）にも数えない。形の合わない引数が
 * どれくらい起きるかは、モデルやツールの説明の良し悪しを測る材料になる。
 */
export function logToolFailures(failures: readonly ToolFailure[], utterances: string[]): void {
  const context = { modelId: chatModelId(), utterances }
  for (const failure of failures) console.warn(toolFailureLogLine(failure, context))
}

'use client'

/**
 * 説明用ページの「試す」（`/?try=<例の id>`）を受ける（`docs/261128_fix_PLAN_app_description.md` §6.1）。
 *
 * - **ガイドにある id だけ**を受け、その例の質問をチャットで聞く（チャットを開く・携帯でも）。知らない id は何もしない。
 *   任意の文を URL から送らせない——リンクを踏ませて勝手に質問させないため（`exampleForTry`）
 * - どちらでも `?try` は**すぐ URL から消す**（履歴を積まずに置き換える）。再読み込み・戻るで二度聞かない
 *
 * 送るのはチャットが送れる状態になってから（`chatStore` の `askInChat` → `ChatPanel.tsx`）。地図アプリで 1 回だけ呼ぶ。
 */

import { useEffect } from 'react'
import { parseAsString, useQueryState } from 'nuqs'
import { exampleForTry, TRY_PARAM } from '@/shared/guide'
import { useChatStore } from '@/stores/chatStore'

export function useTryLink(): void {
  const [tryId, setTryId] = useQueryState(TRY_PARAM, parseAsString)
  const askInChat = useChatStore((state) => state.askInChat)

  useEffect(() => {
    if (tryId === null) return
    const example = exampleForTry(tryId)
    if (example !== null) askInChat(example.questionJa)
    void setTryId(null, { history: 'replace' })
  }, [tryId, askInChat, setTryId])
}

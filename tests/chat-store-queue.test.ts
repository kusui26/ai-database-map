/**
 * チャットの「開いたら送る質問」（`chatStore` の `askInChat`・`takeQueuedQuestion`・説明用ページの「試す」）。
 *
 * 見ること：聞くとチャットが開く・受け取れるのは 1 回だけ（効果が 2 回走っても二度は送らない）・待っている間に
 * 2 回聞いたら最後の質問だけ・何も待っていないときに受け取っても、ほかの状態を変えない。
 */

import { beforeEach, describe, expect, it } from 'vitest'
import { useChatStore } from '@/stores/chatStore'

const INITIAL = useChatStore.getState()

beforeEach(() => {
  useChatStore.setState(INITIAL, true)
})

describe('開いたら送る質問', () => {
  it('聞くと、質問を預かってチャットを開く', () => {
    useChatStore.getState().askInChat('横浜市で人口が増えている駅は？')
    expect(useChatStore.getState().queuedQuestion).toBe('横浜市で人口が増えている駅は？')
    expect(useChatStore.getState().open).toBe(true)
  })

  it('受け取れるのは 1 回だけ（2 回目は null・二度送らない）', () => {
    useChatStore.getState().askInChat('亀有駅は浸水しますか？')
    expect(useChatStore.getState().takeQueuedQuestion()).toBe('亀有駅は浸水しますか？')
    expect(useChatStore.getState().takeQueuedQuestion()).toBeNull()
    expect(useChatStore.getState().queuedQuestion).toBeNull()
  })

  it('受け取る前に 2 回聞いたら、最後の質問だけを送る', () => {
    useChatStore.getState().askInChat('1 つ目')
    useChatStore.getState().askInChat('2 つ目')
    expect(useChatStore.getState().takeQueuedQuestion()).toBe('2 つ目')
    expect(useChatStore.getState().takeQueuedQuestion()).toBeNull()
  })

  it('何も待っていないときに受け取ると null で、開閉などは変えない', () => {
    useChatStore.getState().setCanvasKey('answer-1')
    const before = useChatStore.getState()
    expect(before.takeQueuedQuestion()).toBeNull()
    const after = useChatStore.getState()
    expect(after.open).toBe(false)
    expect(after.canvasKey).toBe('answer-1')
    expect(after).toBe(before)
  })

  it('受け取っても、開いたチャットは開いたまま（閉じない）', () => {
    useChatStore.getState().askInChat('武蔵小杉駅の周辺はどんなエリア？')
    useChatStore.getState().takeQueuedQuestion()
    expect(useChatStore.getState().open).toBe(true)
  })
})

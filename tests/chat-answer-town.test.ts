/**
 * src/components/chat/answerTown：答えを待つあいだに、利用者がほかのまちへ移っていたら、その答えではまちを開かない（2027-01-01・PR-4）。
 */

import { describe, expect, it } from 'vitest'
import { createAnswerTown } from '@/components/chat/answerTown'

const [SHIMADA, FUJIEDA, KOHOKU] = ['22209', '22214', '14109']

describe('答えが開くまち', () => {
  it('送ったときのまちにいれば開く（全国で聞いたときも）', () => {
    const town = createAnswerTown()
    town.asked(SHIMADA)
    expect(town.mayOpen(SHIMADA, KOHOKU)).toBe(true)
    town.asked(null)
    expect(town.mayOpen(null, SHIMADA)).toBe(true)
  })

  it('ほかのまちへ移っていたら・全国へ戻っていたら、開かない', () => {
    const town = createAnswerTown()
    town.asked(SHIMADA)
    expect(town.mayOpen(FUJIEDA, SHIMADA)).toBe(false)
    expect(town.mayOpen(null, SHIMADA)).toBe(false)
  })

  it('移った先が、答えのまちなら開いてよい（同じまちの地区へ寄せる）', () => {
    const town = createAnswerTown()
    town.asked(SHIMADA)
    expect(town.mayOpen(FUJIEDA, FUJIEDA)).toBe(true)
  })

  it('2 つのまちを続けて開く。画面の状態がまだ古くても、続きを止めない', () => {
    const town = createAnswerTown()
    town.asked(SHIMADA)
    expect(town.mayOpen(SHIMADA, FUJIEDA)).toBe(true)
    expect(town.mayOpen(SHIMADA, KOHOKU)).toBe(true)
    expect(town.mayOpen(FUJIEDA, KOHOKU)).toBe(true)
  })

  it('答えの途中で移ったら、そのあとの送り直しでは開かない。次の質問では、また開く', () => {
    const town = createAnswerTown()
    town.asked(SHIMADA)
    expect(town.mayOpen(SHIMADA, SHIMADA)).toBe(true)
    expect(town.mayOpen(FUJIEDA, SHIMADA)).toBe(false)
    town.asked(FUJIEDA)
    expect(town.mayOpen(FUJIEDA, SHIMADA)).toBe(true)
    // 前の質問のときのまちは、次の質問では「動いていない」とみない
    town.asked(KOHOKU)
    expect(town.mayOpen(FUJIEDA, SHIMADA)).toBe(false)
  })
})

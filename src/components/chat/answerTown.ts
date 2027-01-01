/**
 * 答えが開くまち（バスの画面・2027-01-01・PR-4）。**答えを待つあいだに、利用者がほかのまちへ移っていたら、その答えではまちを開かない**——
 * あとから届いた答えが、いま見ているまちから引き戻し、表が先に届いたときは、移った先の履歴まで上書きした。✕ で全国に戻ったときも同じ。
 *
 * 「動いていない」とみるのは、質問を送ったときのまちか、この答えが開いたまちにいるとき（2 つのまちを比べる答えは、続けて開く）。
 */

export type AnswerTown = {
  /** 質問を送るときに呼ぶ。`code` は、いま開いているまち（全国なら null）。 */
  readonly asked: (code: string | null) => void
  /** 答えが `next` を開く直前に呼ぶ。開いてよければ true。 */
  readonly mayOpen: (current: string | null, next: string) => boolean
}

export function createAnswerTown(): AnswerTown {
  let expected: readonly (string | null)[] = []
  return {
    asked: (code) => {
      expected = [code]
    },
    mayOpen: (current, next) => {
      if (current !== next && !expected.includes(current)) return false
      expected = [...expected, next]
      return true
    },
  }
}

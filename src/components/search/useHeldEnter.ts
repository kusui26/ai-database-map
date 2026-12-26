'use client'

/**
 * 検索欄で、答えを待っているあいだに押した Enter（2026-12-25・`docs/261001_fix_user_feedback_ui.md` §6.9.3）。
 *
 * 待っているあいだの一覧は、まだ前の言葉の答え。そのまま開くと、「天王」の一覧が出ているうちに「寺」と打って Enter を押した人に、
 * 秋田県の天王を開いてしまう。**Enter を預かり、答えが届いてから、その先頭の行を開く。** 預からない Enter は 2 つ：
 *
 * - かな漢字変換の確定（一覧の行も開かない＝cmdk と同じ）
 * - 矢印やマウスで行を選び直したあと（選んだその行を開く）
 *
 * 打ち足すか、欄を離れるか、Escape で、預かりは取り消す。
 */

import { type KeyboardEvent, useEffect, useState } from 'react'

/** かな漢字変換の確定の Enter も、このコードで来るブラウザがある（`isComposing` は false）。 */
const COMPOSING_KEY_CODE = 229

export type HeldEnterInput = {
  /** 打った言葉。 */
  readonly query: string
  /** この言葉の答えを待っているか。 */
  readonly waiting: boolean
  /** 矢印やマウスで、先頭でない行を選んだか。 */
  readonly rowChosen: boolean
  /** 先頭の行を開く。 */
  readonly openFirst: () => void
}

/** 押したキー（React の `KeyboardEvent` のうち、見るところ）。 */
type PressedKey = {
  readonly key: string
  readonly keyCode: number
  readonly nativeEvent: { readonly isComposing: boolean }
}

/** 一覧を操作するキーか（かな漢字変換の確定の Enter・取り消しの Escape ではない）。 */
export function isListKey(
  name: 'Enter' | 'Escape',
  { key, keyCode, nativeEvent }: PressedKey,
): boolean {
  return key === name && !nativeEvent.isComposing && keyCode !== COMPOSING_KEY_CODE
}

export function useHeldEnter({ query, waiting, rowChosen, openFirst }: HeldEnterInput) {
  const [held, setHeld] = useState(false)
  useEffect(() => setHeld(false), [query])
  useEffect(() => {
    if (!held || waiting) return
    setHeld(false)
    openFirst()
  }, [held, waiting, openFirst])

  const holdEnter = (event: KeyboardEvent): void => {
    if (!isListKey('Enter', event) || !waiting || rowChosen) return
    event.preventDefault() // cmdk に、いまの一覧の行を開かせない
    setHeld(true)
  }
  return { holdEnter, dropEnter: () => setHeld(false) }
}

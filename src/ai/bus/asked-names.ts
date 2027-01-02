/**
 * AI が道具に入れた地区の名前を、会話に出てきた言葉と照らす（純関数・2027-01-02・PR-4・`docs/transit_data.md` §12.3）。
 *
 * 「アウトレットのあたりは？」と聞かれて、AI が、自分の覚えている近くの町の名前も入れて調べた。数はどれも本当でも、**どこの数かが、AI の
 * 思い込み**になる。会話に出てきた名前があれば、それだけを使う。1 つも出てきていなければ（「五箇山」を、一覧にある地区の名前に言い換えた・
 * かなを漢字に直した）、使ってよいが、何という名前で調べたかを、必ず答えに添える。
 */

import { type ModelMessage } from 'ai'
import { townKey } from '@/domain/towns/key'

/** 断りに並べる名前の数の上限。 */
const NAMES_MAX = 6

export type UsedNames = {
  readonly names: readonly string[]
  /** 質問の言葉とは違う名前で調べたときの断り。 */
  readonly noteJa: string | null
}

function insteadNoteJa(names: readonly string[]): string {
  const shown = names.slice(0, NAMES_MAX).map((name) => `「${name}」`)
  const rest = names.length > NAMES_MAX ? `など ${names.length} の` : 'という'
  return `地区は、${shown.join('')}${rest}名前で調べました（質問の言葉とは違う名前です）。`
}

/** 会話に出てくるか。1 字になる名前（「字上」の「上」）は、ほかの言葉の中にもあるので、書いたとおりのときだけ。 */
function isSpoken(name: string, conversation: string): boolean {
  const key = townKey(name)
  return (
    conversation.normalize('NFKC').includes(name.normalize('NFKC')) ||
    (key.length > 1 && townKey(conversation).includes(key))
  )
}

/** 道具に入った名前のうち、使うもの。`conversation` は、やりとりの全文。 */
export function usedNames(given: readonly string[], conversation: string): UsedNames {
  const said = given.filter((name) => isSpoken(name, conversation))
  if (given.length === 0 || said.length > 0) return { names: said, noteJa: null }
  return { names: given, noteJa: insteadNoteJa(given) }
}

/** やりとりの文の全部。 */
export function conversationText(messages: readonly ModelMessage[]): string {
  return messages
    .flatMap(({ content }) =>
      typeof content === 'string'
        ? [content]
        : content.flatMap((part) => (part.type === 'text' ? [part.text] : [])),
    )
    .join('\n')
}

/**
 * 聞かれた名前の路線を、まちの路線から選ぶ（純関数・2027-01-01・PR-4・`docs/transit_data.md` §12.2）。
 *
 * 路線は、番号でも呼ばれる（「205系統」「40番」「高32」）。データの名前は「市バス２０５号系統」「40仙台港線」「北5条線[58]」とまちまちなので、番号は
 * ひとまとまりで比べる——「5系統」を「15系統」のことにせず、「40系統」で「40仙台港線」が見つかるように。
 */

import { foldedText } from '@/domain/towns/key'

export type LineName = { readonly operator: string; readonly name: string }

/** 番号のあとに付けて言う言葉。データの名前には付いていないことが多いので、外しても比べる。 */
const NUMBER_ENDING = /(?<=\d[A-Z甲乙丙]?)(?:[号番]?系統|[番号]線?)$/
/** 番号の前に付けて言う、バスの呼び名（「市バス205系統」「都バスの都01」）。 */
const BUS_NICKNAME = /^.*バスノ?(?=.*\d)/

/** 番号だけで聞かれたとき、番号とは見ない数（「第1便」「北5条線」「3丁目」・枝番「39-2」の 2）。 */
const NOT_LINE_NUMBER = {
  before: String.raw`(?<!\d|\d-|第)`,
  after: String.raw`(?!\d|条|丁目|便|周|年|月)`,
}
/** 番号が、その路線の番号として書かれている所（「市バス205号系統」「北5条線[58]」の 58）。「特205」「205甲」「39-2」は、別の番号。 */
const AS_NUMBER = {
  before: String.raw`(?<=^|[・/,、[\]【】():.~〜→]|バス|系統|号|線)`,
  after: String.raw`(?![\dA-Z甲乙丙]|-\d)`,
}

/** 比べる形（全角・空白・ゆれる字・大文字と小文字をそろえる）。 */
function keyOf(text: string): string {
  return foldedText(text).toUpperCase()
}

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)
}

/** 名前の中に、その言葉があるか。数の途中では切らない。 */
function hasPart(name: string, part: string): boolean {
  const { before, after } = /^\d+$/.test(part)
    ? NOT_LINE_NUMBER
    : {
        before: /^\d/.test(part) ? String.raw`(?<!\d)` : '',
        after: /\d$/.test(part) ? String.raw`(?!\d)` : '',
      }
  return new RegExp(`${before}${escaped(part)}${after}`).test(name)
}

/** 聞かれた言葉の、比べ方のいくつか：会社の名前と、番号のあとの「系統」「番」を外したもの。 */
function formsOf(asked: string, operator: string): readonly string[] {
  const own = asked.startsWith(operator) ? asked.slice(operator.length).replace(/^ノ/, '') : asked
  return [own, own.replace(NUMBER_ENDING, '')]
}

/** 名前か会社の名前に、聞かれた言葉があるか（「足摺線」「高知西南交通」「高知西南交通 足摺線」）。 */
function isNamed({ operator, name }: LineName, asked: string): boolean {
  return (
    formsOf(asked, operator).some((form) => hasPart(name, form)) || hasPart(operator + name, asked)
  )
}

/** 名前か番号が、聞かれた言葉とぴったり同じか。 */
function isCalled({ operator, name }: LineName, asked: string): boolean {
  return formsOf(asked, operator).some(
    (form) =>
      name === form ||
      (/\d[A-Z甲乙丙]?$/.test(form) &&
        new RegExp(`${AS_NUMBER.before}${escaped(form)}${AS_NUMBER.after}`).test(name)),
  )
}

/** 当たる路線。ぴったりのものがあれば、それだけ（「205系統」は「205号系統」のことで、「特205号系統」ではない）。 */
function linesCalled<T extends LineName>(lines: readonly T[], asked: string): readonly T[] {
  const keys = (line: T): LineName => ({ operator: keyOf(line.operator), name: keyOf(line.name) })
  const named = lines.filter((line) => isNamed(keys(line), asked))
  const called = named.filter((line) => isCalled(keys(line), asked))
  return called.length > 0 ? called : named
}

/** 聞かれた名前か番号の路線（無ければ空）。 */
export function linesAsked<T extends LineName>(lines: readonly T[], askedJa: string): readonly T[] {
  const asked = keyOf(askedJa)
  const found = linesCalled(lines, asked)
  return found.length > 0 ? found : linesCalled(lines, asked.replace(BUS_NICKNAME, ''))
}

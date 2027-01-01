/**
 * 番号や短い呼び名で言った路線を、渡した路線の名前に読み替える（純関数・2027-01-01・PR-4・`docs/transit_data.md` §12.4）。
 *
 * 聞く人も AI も、「市バス２０５号系統」を「205系統」、「40仙台港線」を「仙台港線」と言う。そのまま照らすと、205 を路線の数と読んだり、だれの
 * 本数か分からなかったりして、正しい答えまで止めてしまう。読み替えるのは、路線が 1 つに決まるときだけ。
 */

import { linesAsked } from '@/domain/transit/line-name'
import { type FactLine } from './facts'
import { listedNames, mentionsIn, writtenName } from './names'
import { plainText } from './text-numbers'

/** 番号で言った路線（前に付く字も一緒に：「特205系統」「高32番」）。「3番目」「2番地」は、路線ではない。 */
const BY_NUMBER =
  /[A-Za-z一-龠]{0,3}\d+(?:-\d+)*[A-Za-z甲乙丙]?(?:[号番]?系統|番(?![目地街町号])線?)/g

/** 長い名前を文の中で短くしたもの（`shortLineNameJa`。「…」は、そろえると「...」になる）。全部の名前も一緒に渡してあるので、数えない。 */
const SHORTENED = /(?:\.{3}|ほか)$/

/** 渡した路線の名前（1 つの路線に 1 つ）。 */
function lineNames(facts: readonly FactLine[]): readonly string[] {
  return listedNames(facts, 'lines').filter((name) => !SHORTENED.test(name))
}

/** 言った番号 → 路線の名前（決まらなければ、言ったまま）。前の字が番号の一部でなければ（「市内205系統」）、数字から後ろだけを読み替える。 */
function lineNameOf(said: string, names: readonly string[]): string {
  const lines = names.map((name) => ({ operator: '', name }))
  const number = said.replace(/^\D+/, '')
  const asked = linesAsked(lines, said).length > 0 ? said : number
  const [only, ...others] = linesAsked(lines, asked)
  return only === undefined || others.length > 0
    ? said
    : `${said.slice(0, said.length - asked.length)}${writtenName(only.name)}`
}

/** 名前の頭の番号（「40仙台港線」「K43 観光通り線」）と、かっこ書き（「藤戸線【100】」）。 */
const HEAD_NUMBER = /^[A-Za-z一-龠]?\d+[A-Za-z]?\s*/
const BRACKETED = /\s*[([【].*$/
/** 呼び名にする長さの下限（字）。短いと、ふつうの言葉と見分けられない。 */
const CALL_NAME_MIN_CHARS = 3

/** 番号とかっこ書きを外した呼び名 → 路線の名前。いくつかの路線が同じ呼び名になるなら、どれのことか決まらないので入れない。 */
function callNames(names: readonly string[]): ReadonlyMap<string, string> {
  const called = names.map((name) => ({
    name,
    call: name.replace(HEAD_NUMBER, '').replace(BRACKETED, ''),
  }))
  const isOnly = (call: string): boolean => called.filter((each) => each.call === call).length === 1
  return new Map(
    called
      .filter(({ name, call }) => call !== name && call.length >= CALL_NAME_MIN_CHARS)
      .filter(({ call }) => isOnly(call))
      .map(({ name, call }) => [call, name]),
  )
}

/** 呼び名の出てくる所を、路線の名前に替える（地区や会社の名前の一部は、替えない）。 */
function withFullNames(text: string, facts: readonly FactLine[]): string {
  const calls = callNames(lineNames(facts))
  const known = (['districts', 'lines', 'operators'] as const).flatMap((kind) =>
    listedNames(facts, kind),
  )
  return mentionsIn(text, [...known, ...calls.keys()]).reduceRight(
    (rest, { nameJa, start, end }) =>
      known.includes(nameJa)
        ? rest
        : `${rest.slice(0, start)}${calls.get(nameJa) ?? nameJa}${rest.slice(end)}`,
    text,
  )
}

/** 番号や呼び名で言った路線を、渡した路線の名前に読み替えた文。 */
export function withLineNames(text: string, facts: readonly FactLine[]): string {
  const names = lineNames(facts)
  const numbered = plainText(text).replace(BY_NUMBER, (said) => lineNameOf(said, names))
  return withFullNames(numbered, facts)
}

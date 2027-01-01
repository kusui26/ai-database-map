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

/** 1 つの路線の呼び名：いくつかの名前をまとめたもの（「武31／武31深夜」）ならそれぞれと、番号とかっこ書きを外したもの。 */
function callsOf(name: string): readonly string[] {
  return name
    .split('/')
    .flatMap((part) => [part, part.replace(HEAD_NUMBER, '').replace(BRACKETED, '')])
    .filter((call) => call.length >= CALL_NAME_MIN_CHARS)
}

/** 呼び名 → 路線の名前。いくつかの路線が同じ呼び名になるなら、どれのことか決まらないので入れない。 */
function callNames(names: readonly string[]): ReadonlyMap<string, string> {
  const pairs = names.flatMap((name) => callsOf(name).map((call) => [call, name] as const))
  const last = new Map(pairs)
  const shared = new Set(pairs.flatMap(([call, name]) => (last.get(call) === name ? [] : [call])))
  return new Map(pairs.filter(([call]) => !shared.has(call)))
}

/** 渡した名前の出てくる所は変えずに、間の文だけを変える（名前の中にも「30A系統／30系統」のように番号がある）。 */
function betweenNames(
  text: string,
  names: readonly string[],
  change: (rest: string) => string,
): string {
  const mentions = mentionsIn(text, names)
  const starts = [0, ...mentions.map(({ end }) => end)]
  return starts
    .flatMap((start, index) => {
      const next = mentions[index]
      const rest = change(text.slice(start, next?.start))
      return next === undefined ? [rest] : [rest, text.slice(next.start, next.end)]
    })
    .join('')
}

/**
 * 呼び名の出てくる所を、路線の名前に替える。地区や会社の名前と一緒に、長いほうから当てる（「121 引田線」の中の「引田」を地区にしない・
 * 「中浜」が地区の名前でもあれば、路線のことにしない）。
 */
function withFullNames(
  text: string,
  known: readonly string[],
  calls: ReadonlyMap<string, string>,
): string {
  const found = mentionsIn(text, [...known, ...calls.keys()])
  return found.reduceRight((rest, { nameJa, start, end }) => {
    const full = known.includes(nameJa) ? undefined : calls.get(nameJa)
    return full === undefined ? rest : `${rest.slice(0, start)}${full}${rest.slice(end)}`
  }, text)
}

/** 番号や呼び名で言った路線を、渡した路線の名前に読み替えた文。 */
export function withLineNames(text: string, facts: readonly FactLine[]): string {
  const names = lineNames(facts)
  const calls = callNames(names)
  const known = (['districts', 'lines', 'operators'] as const).flatMap((kind) =>
    listedNames(facts, kind),
  )
  const numbered = betweenNames(plainText(text), [...known, ...calls.keys()], (rest) =>
    rest.replace(BY_NUMBER, (said) => lineNameOf(said, names)),
  )
  return withFullNames(numbered, known, calls)
}

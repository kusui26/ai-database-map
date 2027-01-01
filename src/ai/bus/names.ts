/**
 * バスの答えの中の、地区・路線・会社・まちの名前（純関数・2027-01-01・PR-4）。
 *
 * 名前の中の数字や言葉は、値でも、使わない言葉でもない（「王40甲」の 40・「廃止代替路線」の廃止）。まちの名前の中に、地区の名前が入っている
 * こともある（「枝幸町」と「幸町」）。照合の前に、名前の出てくる所をここで決める。
 */

import { type FactLine, type TownNames } from './facts'
import { plainText } from './text-numbers'

/** 数字だけの路線の名前（「43」）は、かぎかっこの中だけで見る——「43 人」を路線の名前にしない。 */
function writtenName(nameJa: string): string {
  return /^[\d\s-]+$/.test(nameJa) ? `「${nameJa}」` : nameJa
}

/** 値の行に付いている、まちごとの名前（同じまちのものは 1 つに）。 */
function townNames(facts: readonly FactLine[]): TownNames[] {
  return [...new Set(facts.flatMap(({ names }) => (names === null ? [] : [names])))]
}

/** 渡した名前（地区・路線・会社）の、文の中での書き方。1 字の名前（「郡」）は、ふつうの言葉と見分けられないので入れない。 */
export function givenNames(facts: readonly FactLine[]): string[] {
  const subjects = facts.flatMap(({ subjectJa }) => (subjectJa === null ? [] : [subjectJa]))
  const listed = townNames(facts).flatMap(({ districts, lines, operators }) => [
    ...districts,
    ...lines,
    ...operators,
  ])
  return [...new Set([...subjects, ...listed])]
    .map((name) => writtenName(plainText(name)))
    .filter((name) => name.length > 1)
}

/** 名前のうち、数字の入ったもの（数を読むとき、値と取り違えないように伏せる）。 */
export function numberedNames(facts: readonly FactLine[]): string[] {
  return givenNames(facts).filter((name) => /\d/.test(name))
}

/** 名前を、同じ長さの印に替える（長い名前から・文字の位置は変わらない）。 */
export function withoutNames(text: string, names: readonly string[]): string {
  return [...new Set(names)]
    .sort((a, b) => b.length - a.length)
    .reduce((rest, name) => rest.replaceAll(name, '□'.repeat(name.length)), text)
}

/** 値の行に出てくるまち。 */
export function allTowns(facts: readonly FactLine[]): string[] {
  return [...new Set(facts.flatMap(({ townJa }) => (townJa === null ? [] : [townJa])))]
}

/** 区別の要るまち。1 つだけなら、どの値もそのまちのものなので、区別しない。 */
export function townsIn(facts: readonly FactLine[]): string[] {
  const towns = allTowns(facts)
  return towns.length < 2 ? [] : towns
}

/** まちが 1 つなら、そのまちの名前を伏せる（「枝幸町」の中の「幸町」は、地区の名前ではない）。 */
export function withoutOwnTown(text: string, facts: readonly FactLine[]): string {
  return townsIn(facts).length === 0 ? withoutNames(text, allTowns(facts)) : text
}

/** 文の中に出てくる名前。 */
export type Mention = { readonly nameJa: string; readonly start: number; readonly end: number }

/** ある言葉の出てくる位置。 */
function positionsOf(text: string, word: string): number[] {
  return text
    .split(word)
    .slice(0, -1)
    .reduce<number[]>((starts, part) => {
      const last = starts.at(-1)
      return [...starts, (last === undefined ? 0 : last + word.length) + part.length]
    }, [])
}

/** 名前の出てくる所（長い名前から先に当て、重なりは取らない：「中浜」の中の「中」を地区にしない）。 */
export function mentionsIn(text: string, names: readonly string[]): Mention[] {
  const longestFirst = [...new Set(names)].sort((a, b) => b.length - a.length)
  const found = longestFirst.reduce<Mention[]>((mentions, nameJa) => {
    const written = writtenName(nameJa)
    const free = positionsOf(text, written)
      .map((start) => ({ nameJa, start, end: start + written.length }))
      .filter((each) => mentions.every(({ start, end }) => each.end <= start || each.start >= end))
    return [...mentions, ...free]
  }, [])
  return found.sort((a, b) => a.start - b.start)
}

/** 地区か路線の名前の出てくる所。 */
export type Named = Mention & { readonly kind: 'district' | 'line' }

/** 2 字以上の名前だけ（1 字の地区の名前は、ふつうの言葉と見分けられない）。 */
function readable(names: readonly string[]): Set<string> {
  return new Set(names.map(plainText).filter((name) => name.length > 1))
}

/** 値の行に付いている、地区・路線・会社の名前の全部（1 字の名前は、ふつうの言葉と見分けられないので入れない）。 */
export function listedNames(
  facts: readonly Pick<FactLine, 'names'>[],
  kind: keyof TownNames,
): string[] {
  const names = facts.flatMap((each) => each.names?.[kind] ?? [])
  return [...readable(names)]
}

/**
 * 地区と路線の名前の出てくる所。会社の名前も一緒に探す（「加古川市」の中の「加古」を、地区の名前にしない）。地区・路線・会社のうち 2 つ以上に
 * ある名前（「巡回バス」という会社と路線）は、どれのことか分からないので取らない。
 */
export function namedAmong(text: string, names: readonly TownNames[]): Named[] {
  const kinds = [
    ['district', readable(names.flatMap((each) => each.districts))],
    ['line', readable(names.flatMap((each) => each.lines))],
    ['operator', readable(names.flatMap((each) => each.operators))],
  ] as const
  return mentionsIn(
    text,
    kinds.flatMap(([, each]) => [...each]),
  ).flatMap((mention) => {
    const [found, ...others] = kinds.filter(([, each]) => each.has(mention.nameJa))
    const kind = found?.[0]
    return kind === undefined || kind === 'operator' || others.length > 0
      ? []
      : [{ ...mention, kind }]
  })
}

/** 値の行に付いている名前の、文の中に出てくる所。 */
export function namedIn(text: string, facts: readonly FactLine[]): Named[] {
  return namedAmong(text, townNames(facts))
}

/**
 * 問いの文の住所 → 町丁目の候補の鍵（純関数・2026-12-09・`docs/261208_PLAN_point_area.md` §9.3・PR-5）。
 *
 * 「横浜市港北区日吉本町3丁目の周り1kmの人口は？」のような問いから、住所の町丁目を自前の DB で引くための鍵を作る。問いの文の
 * どこまでが町の名前か分からない（「家を買う予定の日吉本町3丁目」）ので、丁目・番地の数の前の文字の**後ろの部分**をすべて
 * 候補にし（「町」「本町」「吉本町」「日吉本町」…）、DB で完全一致をまとめて引く。いちばん長く一致した名前を選び（「本町三丁目」
 * より「日吉本町三丁目」）、その前に書かれた市区町村・都道府県で絞る（`resolve.ts`）。
 *
 * 数の読み方は検索欄と同じ（`query.ts`）：「3丁目」「三丁目」は丁目まで、「3-1-1」は先頭の数を丁目とみた鍵と数を外した鍵、
 * 「1234番地」「2番3号」は数から後ろを外す。
 */

import { foldedText, kanjiNumber, townKey } from './key'

/** 町の名前として後ろから見る文字の数の上限（長い町丁目名でも収まる・鍵は DB の 1 回の上限 100 を超えない）。 */
const MAX_NAME_CHARS = 24

/** 住所の数の言い方（最初に出たもの）。 */
type AddressNumber =
  | { readonly kind: 'chome'; readonly index: number; readonly chome: string }
  | { readonly kind: 'dashed'; readonly index: number; readonly first: string }
  | { readonly kind: 'banchi'; readonly index: number }

const CHOME = /(\d+|[〇一二三四五六七八九十]+)丁目/
/**
 * 「3-1-1」「3-1」「3の1」。すぐ後ろに単位があれば住所ではない（「2015-2020年」「1-2km」「3-5分」「20-30代」）——住所の数の
 * 並びは単位で終わらない。ここで外れた問いは住所として扱わない（前のまま・安全な側）。単位は、住所のすぐ後ろに来る名前の頭と
 * 重ならないものだけ（「本」は「2-3本」の単位でもあるが、「3-1-1本社」「2-3本町」の頭でもあるので入れない）。数の前が実在する
 * 町丁目の名前かは、どのみち DB で見る（`resolve.ts`）。
 */
const DASHED_UNITS = [
  '年',
  'km',
  'm',
  '分',
  '秒',
  '時',
  '人',
  '%',
  '歳',
  '代',
  '件',
  '駅',
  '円',
  '万',
  '億',
  '倍',
  '割',
  '回',
  '位',
  '階',
  '台',
  '週',
  '日',
  '月',
  'か月',
  'カ月',
  'ケ月',
  '号線',
  '番線',
  '番目',
  '系統',
]
const DASHED = new RegExp(
  `(\\d+)(?:[-ー−‐―]|ノ(?=\\d))\\d+(?:[-ー−‐―]\\d+)*(?!\\d|\\.|\\s*(?:${DASHED_UNITS.join('|')}))`,
)
const BANCHI = /\d+(?:番地|番\d+号)/

function chomeOf(text: string): AddressNumber | null {
  const match = CHOME.exec(text)
  return match === null
    ? null
    : { kind: 'chome', index: match.index, chome: chomeKanji(match[1] ?? '') }
}

function dashedOf(text: string): AddressNumber | null {
  const match = DASHED.exec(text)
  return match === null ? null : { kind: 'dashed', index: match.index, first: match[1] ?? '' }
}

function banchiOf(text: string): AddressNumber | null {
  const match = BANCHI.exec(text)
  return match === null ? null : { kind: 'banchi', index: match.index }
}

/** 問いの文（軽くそろえた形）の、最初の住所の数。無ければ null。 */
export function addressNumberOf(text: string): AddressNumber | null {
  const found = [chomeOf(text), dashedOf(text), banchiOf(text)].filter(
    (each): each is AddressNumber => each !== null,
  )
  return found.reduce<AddressNumber | null>(
    (first, each) => (first === null || each.index < first.index ? each : first),
    null,
  )
}

/** 丁目の数を漢数字に（「3」→「三」・漢数字はそのまま）。 */
function chomeKanji(number: string): string {
  return /^\d+$/.test(number) ? kanjiNumber(Number(number)) : number
}

/** 数の前の文字の、後ろの部分（短い順・1〜`MAX_NAME_CHARS` 文字）。 */
function nameSuffixes(head: string): string[] {
  const chars = [...head]
  const lengths = Array.from({ length: Math.min(chars.length, MAX_NAME_CHARS) }, (_, i) => i + 1)
  return lengths.map((length) => chars.slice(chars.length - length).join(''))
}

/** 後ろの部分 1 つ → その名前の鍵（丁目つき・数を外したもの）。 */
function keysForSuffix(suffix: string, number: AddressNumber): string[] {
  switch (number.kind) {
    case 'chome':
      return [townKey(`${suffix}${number.chome}丁目`)]
    case 'dashed':
      return [townKey(`${suffix}${number.first}丁目`), townKey(suffix)]
    case 'banchi':
      return [townKey(suffix)]
  }
}

/** 住所の候補の鍵と、鍵ごとの「その名前の前の文字」（市区町村・都道府県を読む）。 */
export type AddressKeys = {
  /** 候補の鍵（重なりを除く・DB の完全一致で引く）。 */
  readonly keys: readonly string[]
  /** 鍵 → その鍵を作った名前の前にある文字（「横浜市港北区」）。同じ鍵は最も長い名前のもの。 */
  readonly prefixOf: ReadonlyMap<string, string>
}

/**
 * 問いの文に「3-1-1」の形の住所の数があるか（丁目・番地の言い方が無い住所・2026-12-09）。単位の付く範囲（「2015-2020年」）は
 * 数えない。これだけでは住所と決めない——数の前の文字が実在する町丁目の名前かを DB で見る（`resolve.ts`）。
 */
export function hasDashedAddress(question: string): boolean {
  const number = dashedOf(foldedText(question))
  return number !== null && number.index > 0
}

/**
 * 問いの文 → 住所の候補の鍵（住所の数が無ければ null）。後ろの部分は短い順に並べ、同じ鍵は長い名前の方で上書きする
 * （「大字上田」と「上田」は同じ鍵「上田」——前の文字は「大字」の前までにして、市区町村を読めるようにする）。
 */
export function addressKeysOf(question: string): AddressKeys | null {
  const text = foldedText(question)
  const number = addressNumberOf(text)
  if (number === null || number.index === 0) return null
  const head = text.slice(0, number.index)
  const entries = nameSuffixes(head).flatMap((suffix) => {
    const prefix = head.slice(0, head.length - suffix.length)
    return keysForSuffix(suffix, number)
      .filter((key) => key !== '')
      .map((key): [string, string] => [key, prefix])
  })
  const prefixOf = new Map(entries)
  return { keys: [...prefixOf.keys()], prefixOf }
}

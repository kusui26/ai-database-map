/**
 * 町丁目の名前を、探すための形（鍵）にそろえる（純関数・2026-12-09・`docs/261208_PLAN_point_area.md` §9.2・PR-5）。
 *
 * 位置参照情報の名前（`pipeline/build_towns.ts` が表の `key` に入れる）と、利用者が打った住所の両方に、**この同じ関数**を
 * 当てる——決まりを 2 か所に書くと、片方だけ直したときに探せなくなる。
 *
 * 1. NFKC（全角の英数字・記号・空白を半角へ。「１丁目」→「1丁目」）
 * 2. 空白で区切った頭の「大字」「字」を外す（「大字宇貫」→「宇貫」・「西与賀町 字今津乙」→「西与賀町今津乙」）。
 *    名前そのものが「大字」のように、外すと空になるものは外さない
 * 3. 空白を外す
 * 4. 算用数字を漢数字に（「3丁目」→「三丁目」・「北1条西21丁目」→「北一条西二十一丁目」・「第10地割」→「第十地割」）。
 *    位置参照情報は丁目・条・地割の数を漢数字で書く（十を入れる書き方：「二十一」）
 * 5. ゆれる字をそろえる（「ヶ」「ヵ」「が」→「ケ」：旭ヶ丘・旭ケ丘・旭が丘、「の」「之」→「ノ」：下之宮・下ノ宮・下の宮）
 *
 * 表記のゆれのうち、ほかのもの（旧字・異体字・「ツ」と「ッ」など）はそろえない（計画 §9.2 に挙げたものだけ）。
 */

const KANJI_DIGITS: readonly string[] = ['〇', '一', '二', '三', '四', '五', '六', '七', '八', '九']
/** 位どり（千・百・十）。1 は書かない（「千百十一」）。 */
const KANJI_UNITS: readonly (readonly [number, string])[] = [
  [1000, '千'],
  [100, '百'],
  [10, '十'],
]
/** 位どりで書ける上限（これより大きい数は 1 桁ずつ漢数字にする・町丁目の名前には出ない）。 */
const MAX_POSITIONAL = 9999

const AZA_PREFIXES: readonly string[] = ['大字', '字']

/** ゆれる字 → そろえた字。 */
const VARIANTS: Readonly<Record<string, string>> = {
  ヶ: 'ケ',
  ヵ: 'ケ',
  が: 'ケ',
  の: 'ノ',
  之: 'ノ',
}

function digitKanji(digit: number): string {
  return KANJI_DIGITS[digit] ?? ''
}

/** 1 つの位（「二十」「百」）。その位の数が 0 なら空。 */
function unitKanji(count: number, unit: string): string {
  if (count === 0) return ''
  return `${count === 1 ? '' : digitKanji(count)}${unit}`
}

/** 整数 → 漢数字（「21」→「二十一」・「0」→「〇」）。上限より大きい数は 1 桁ずつ（「12345」→「一二三四五」）。 */
export function kanjiNumber(value: number): string {
  if (value === 0) return digitKanji(0)
  if (value > MAX_POSITIONAL) return [...String(value)].map((d) => digitKanji(Number(d))).join('')
  const units = KANJI_UNITS.map(([size, unit]) => unitKanji(Math.floor(value / size) % 10, unit))
  return `${units.join('')}${value % 10 === 0 ? '' : digitKanji(value % 10)}`
}

/** 区切りの頭の「大字」「字」を外す（外すと空になるなら外さない）。 */
function withoutAzaPrefix(segment: string): string {
  const prefix = AZA_PREFIXES.find(
    (each) => segment.startsWith(each) && segment.length > each.length,
  )
  return prefix === undefined ? segment : segment.slice(prefix.length)
}

/** 算用数字の並びを漢数字に（先頭の 0 は数の値で読む：「01」→「一」）。 */
function withKanjiNumbers(text: string): string {
  return text.replace(/\d+/g, (digits) => kanjiNumber(Number(digits)))
}

/** ゆれる字をそろえる。 */
function withVariantsFolded(text: string): string {
  return [...text].map((char) => VARIANTS[char] ?? char).join('')
}

/**
 * 住所の言葉を読む前の、軽いそろえ方（NFKC・空白を外す・ゆれる字をそろえる）。**数はそのまま**——番地（「3-1-1」）を
 * 読み分けてから鍵にする（`query.ts`）。都道府県・市区町村の名前の鍵（`townKey`）とは、この形のまま頭を比べられる
 * （名前に数も「大字」も無い）。
 */
export function foldedText(text: string): string {
  return withVariantsFolded(text.normalize('NFKC').replace(/\s+/g, ''))
}

/** 町丁目の名前（または住所の町丁目の部分）→ 探すための鍵。 */
export function townKey(name: string): string {
  const segments = name
    .normalize('NFKC')
    .split(/\s+/)
    .filter((segment) => segment !== '')
  const joined = segments.map(withoutAzaPrefix).join('')
  return withVariantsFolded(withKanjiNumbers(joined))
}

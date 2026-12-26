/**
 * 質問に書かれた、これからの年（純関数・2026-12-26・`docs/260728_chat_scatter_plot_timeout_mitigation.md` §10.9）。
 *
 * モデルは、質問に年が書いてあっても、道具に年を渡さないことが多い（「2050年の推計人口が少ない駅は？」で 4 回とも・年を書いた 16 回のうち
 * 10 回）。渡さなければ将来推計は既定の年になるので、「2070年の…」に 2050 年の順位を返してしまう。**渡し忘れた回だけ**、解決器
 * （`metric-resolver.ts` の `askedYears`）がこの年を使う。モデルが年を渡した回と、実績の指標には効かない。
 *
 * - 読む言い方：「2040年」・「2050は？」（「年」なし。人数や金額の数は読まない）・「令和22年」・「20年後」「今後10年」（今年から数える）
 * - 選ばない年：打ち消した年（「2050年じゃなくて」「2050年になってるけど」）・人口のことでない予定の年（「2030年までに引っ越したい」）・実績のある年
 *   （「2026年の地価」「2025年の国勢調査と比べて」）
 * - 時期の話の無い質問（「じゃあ、千葉県は？」「千葉県の将来人口は？」）は、続きの質問とみて、前の質問の年。続きの質問でも、モデルは 6 回のうち
 *   2 回、年を落とした
 *
 * 2 つ以上あれば全部返す（どれを使うかは、値のある年を知っている解決器が決める）。決まりは、実装を見ずに書いた 404 の聞き方で測って決めた。
 */

import { type CatalogEntry, entries } from '@/shared/catalog'

/** いくつかの項目の年（年の無い項目は除く）。 */
const yearsOf = (items: readonly CatalogEntry[]): readonly number[] =>
  items.flatMap(({ year }) => (year === null ? [] : [year]))

/** 実績のある、いちばん新しい年（地価の 2026 年）。これより先が「これからの年」。 */
export const NEWEST_ACTUAL_YEAR = Math.max(
  ...yearsOf(entries.filter(({ vintage }) => vintage === null)),
)
/** 将来推計の値がある、これからの年（2030〜2070 年）。 */
const PROJECTED_YEARS: ReadonlySet<number> = new Set(
  yearsOf(entries.filter(({ vintage }) => vintage !== null)).filter(
    (year) => year > NEWEST_ACTUAL_YEAR,
  ),
)

// --- 数字にそろえる --------------------------------------------------------------------------

/** 令和の元年の前の年。 */
const REIWA_ZERO = 2018
const REIWA = /令和 ?(\d{1,2}) ?年/g
/** 「十年後」「二十年後」の漢数字。 */
const KANJI_TENS = /([二三四五]?)十(?= ?年(?:後|先))/g
/** 2 桁で書いた年（「40年は？」「2020年から40年にかけて」）。「築40年」「30年は住む」「40年で」は年ではない。 */
const SHORT_YEAR =
  /(?<![\d築和成])([3-7][05]) ?年(?=(?:は|だと|なら) ?\??$|の(?:将来|推計|予測|人口)|にかけ|に ?[向む]け|時点)/g

function withDigits(question: string): string {
  return question
    .normalize('NFKC')
    .replace(REIWA, (_, year: string) => `${REIWA_ZERO + Number(year)}年`)
    .replace(KANJI_TENS, (_, tens: string) => `${'一二三四五'.indexOf(tens || '一') + 1}0`)
    .replace(SHORT_YEAR, '20$1年')
}

// --- 読む言い方 ------------------------------------------------------------------------------

/** 「年」の付いた年（2100 年のように、値の無い先の年も）。 */
const YEAR = /(?<!\d)2[01]\d{2}(?= ?年)/g
/** 「年」の無い年の形をした数（「2050は？」「2020-2040の増減率」）。うしろに単位のある数（「2050人以上」「2050円」）は年ではない。 */
const BARE_YEAR =
  /(?<![\d.,])20\d{2}(?![\d.,]| ?(?:年|人(?!口)|円|m|k|万|億|千|件|店|棟|戸|世帯|㎡|平米|時|分|駅|位|個|台|本|番|号|歳|%))/gi
/** 実績のある年でも、推計の年として聞いているもの（「2025年の将来推計人口」・続きの「2025年は？」）。 */
const PAST_YEAR = /(?<!\d)20[12]\d(?= ?年(?:の(?:将来|推計|予測)|(?:は|だと|なら|では) ?\??$))/g
/** 今年から数える言い方。「数十年後」は数えられず、「築20年以内」は建物の年数。 */
const YEARS_AHEAD =
  /(?<![\d数築])(\d{1,2}) ?年(?:くらい|ぐらい|ほど)?(?:後(?!半)|先|以内|[経た]っても)|(?:今後|この先|向こう|これから|ここから|あと|次)の? ?(\d{1,2}) ?年/g
/** 前の質問の年から数える言い方（「その10年後は？」）。 */
const YEARS_FROM_THAT = /(?:その|さらに|それから) ?(\d{1,2}) ?年(後|先|前)/

// --- 選ばない年 ------------------------------------------------------------------------------

/**
 * 打ち消した年（「2050年じゃなくて」「2050年は先すぎる」「2050年になってるけど」「2050年より2030年」）・替える前の年（「2050年から2040年に
 * 変えて」）・別の年にしてほしいという頼み。
 */
const REJECTED = new RegExp(
  [
    '(?<!\\d)20\\d{2} ?年?(?:まで)?(?:の(?:方|ほう))?' +
      '(?:じゃな|ではな|でなく|以外|より ?(?:先|後|前|(?=20))|(?:は|だと)(?:先|遠|近|いら|不要|やめ|もう)|になって(?:い|る|しま)|が(?:出て|表示))',
    '(?<!\\d)20\\d{2} ?年?(?:から|→) ?(?=20\\d{2} ?年?[にへ](?:変|切|し[てた]|直))',
    '(?:もっと|さらに|もう少し)(?:先|近い)',
  ].join('|'),
  'g',
)
/**
 * 人口のことではない予定の年（引っ越し・購入・開業など）と、データの範囲を聞く年（「2070年まであるの？」）。年と予定のあいだに人口の言葉が
 * あれば、人口の年（「2040年に人口が増える駅に引っ越したい」）。「2040年に向けて」も、見通しの年。
 */
const SCHEDULED =
  /(?<!\d)(?:20\d{2}|\d{1,2}) ?年(?!に ?[向む]け)(?:(?!人口|推計|将来|増え|減|高齢|[、。,.!?\n]).){0,15}?(?:引っ?越|買[いうっ]|購入|入居|住み替|転居|移住|転勤|定年|退職|開業|開通|延伸|完成|竣工|できる(?!だけ)|通[るっ]|結婚|入学|卒業|建て)|(?<!\d)20\d{2} ?年まで ?あ[るり]/g
/** 外した所に置く印（前後の字がつながって、別の年に読めないように）。 */
const REMOVED = '。'

// --- 質問から年へ ----------------------------------------------------------------------------

/** 書かれた年のうち、推計の年として聞いているもの。「年」の無い数は、推計の値がある年だけ。 */
function writtenYears(text: string): readonly number[] {
  const numbers = (pattern: RegExp): readonly number[] => (text.match(pattern) ?? []).map(Number)
  return [
    ...numbers(YEAR).filter((year) => year > NEWEST_ACTUAL_YEAR),
    ...numbers(BARE_YEAR).filter((year) => PROJECTED_YEARS.has(year)),
    ...numbers(PAST_YEAR),
  ]
}

/** 今年から数えた年。 */
function yearsAhead(text: string, currentYear: number): readonly number[] {
  return [...text.matchAll(YEARS_AHEAD)].map(
    ([, later, within]) => currentYear + Number(later ?? within),
  )
}

/** 前の質問の年から何年動かすか（「その10年後」は 10・「その10年前」は −10・言っていなければ 0）。 */
function shiftFromThat(text: string): number {
  const [, years = '0', side] = YEARS_FROM_THAT.exec(text) ?? []
  return side === '前' ? -Number(years) : Number(years)
}

/**
 * 利用者の質問（古い順）の、最後の質問が指す、これからの年。年の指定が無ければ空（既定の年）。
 * `currentYear` は今年（「20年後」を数える）。
 */
export function askedFutureYears(
  questions: readonly string[],
  currentYear: number,
): readonly number[] {
  const last = questions.at(-1)
  if (last === undefined) return []
  const earlier = (): readonly number[] => askedFutureYears(questions.slice(0, -1), currentYear)
  const text = withDigits(last).replace(SCHEDULED, REMOVED)
  const shift = shiftFromThat(text)
  if (shift !== 0) return earlier().map((year) => year + shift)
  const kept = text.replace(REJECTED, REMOVED)
  const years = [...new Set([...writtenYears(kept), ...yearsAhead(kept, currentYear)])]
  if (years.length > 0) return years
  // 年を打ち消しただけの質問は、前の質問の年に戻さない
  return kept === text ? earlier() : []
}

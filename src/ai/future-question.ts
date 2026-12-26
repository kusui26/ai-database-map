/**
 * これからの人口だけを聞いている問いか（純関数・2026-12-24・`docs/261222_PLAN_population_2025_update.md` §19.3・PR-3）。
 *
 * この判定が真の回は、2025 年の人口の断りの添え方（`provisional-guide.ts`）を渡さない。渡していたあいだは、2025 年の数を言わない
 * 将来の答えにも、断りだけが付いた（「2050年には 787,122 人へと増加する見込みです（2025年は…割り振った値）」・本物の Gemini で 9 回中 3 回）。
 * 渡す言葉では直らなかった：「どちらも書かない答えには添えない」と書いても、2025 年までの増減率を数で渡しても付き（8 回中 3 回）、
 * 数と断りを 1 つの形で渡すと、今度は要る答えで落とした（6 回中 5 回）。モデルに条件を守らせるのをやめて、要る回だけに渡す
 * （`origin-question.ts` と同じ作り）。渡さなければ、将来の答えは断りの無いころ（main）と同じになる。
 *
 * **迷ったら真にしない**。見落としても、将来の答えに断りが付くことがあるだけだが、いま・これまでの人口も聞く問いを真にすると、2025 年の
 * 数を断りなしに言う（独立した点検で、「この駅の人口は？今後は？」「この5年でどうなりましたか？」を真にしていたのを直した）。だから、
 * 文を 1 つずつ見て、どの文もこれからのことを言い、いま・これまでの言い方がどこにも無いときだけ真にする。
 */

/** これからのことの言い方（NFKC のあと）。「どうなっている」（いま）・「将来性」には当てない。 */
const FUTURE_WORDS = /将来(?!性)|今後|見通し|どうな[るり]|20[3-9]\d ?年|\d+ ?年後/g

/** これからの言い方の目印（いま・これまでの言い方を、これからの言い方を除いて見る——「今後」の「今」に当てない）。 */
const MARK = '〓'

/** いま・これまでのこと、ほかのことと並べる言い方。 */
const OTHER_WORDS = new RegExp(
  [
    '今|いま|現在|現状|現時点|最新|最近|直近|足元',
    '過去|これまで|推移|実績|国勢調査|2025|令和7',
    // 「増えた」「変わった」「どうなりました」・「増えている」「減ってる」「住んでいます」
    '[えっ]た|ました|[てで]い?(?:る|ます)',
    // 「人口と、その将来」「人口の変化と将来」（「将来の人口と高齢化率」「2040年と2050年」は、どちらもこれからのこと）
    `(?<!${MARK}の)人口[とや]|(?<!${MARK})と[、 ]?${MARK}`,
  ].join('|'),
)

/** 1 つの文が、これからのことだけを言うか。 */
function tellsOnlyFuture(sentence: string): boolean {
  const marked = sentence.replace(FUTURE_WORDS, MARK)
  return marked.includes(MARK) && !OTHER_WORDS.test(marked)
}

/** これからのことを言っているか（どこかに 1 つでもあれば）。 */
export function mentionsFuture(question: string): boolean {
  return question.normalize('NFKC').search(FUTURE_WORDS) >= 0
}

/** これからの人口だけを聞いているか。 */
export function asksOnlyAboutFuture(question: string): boolean {
  const sentences = question.normalize('NFKC').split(/[?!。\n]/)
  const asked = sentences.filter((sentence) => sentence.trim() !== '')
  return asked.length > 0 && asked.every(tellsOnlyFuture)
}

/**
 * 質問に書かれた、これからの年（純関数・2026-12-26・`docs/260728_chat_scatter_plot_timeout_mitigation.md` §10.9）。
 *
 * モデルは、質問に年が書いてあっても、道具に年を渡さないことが多い（「2050年の推計人口が少ない駅は？」で 4 回とも・年を書いた 16 回のうち
 * 10 回）。渡さなければ将来推計は既定の年になるので、「2070年の…」に 2050 年の順位を返してしまう。**渡し忘れた回だけ**、解決器
 * （`metric-resolver.ts` の `askedYear`）がこの年を使う。モデルが年を渡した回と、実績の指標には効かない。
 *
 * 続きの質問（「じゃあ、千葉県は？」）は、前の質問の年を引き継ぐ。将来のことだと自分で言わない質問で、モデルが将来推計を選んだのなら、前の
 * 質問の続きなので（続きの質問でも、モデルは 6 回のうち 2 回、年を落とした）。「千葉県で、将来の人口が多い駅は？」のように将来のことだと
 * 言う質問は、年の指定の無い質問とみる（既定の年）。
 */

import { mentionsFuture } from './future-question'

/**
 * これからの年。「2040年と2050年」のほか、「2040〜2050年」「2040・2050年」のように「年」を後ろにだけ付けた前の年も数える。2025 年までは
 * 国勢調査の実績があるので数えない（「2025年の人口が多く、将来も増える駅」の 2025 年は、推計の年ではない）。
 */
const FUTURE_YEAR = /(?<!\d)20(?:2[6-9]|[3-9]\d)(?= ?年| ?(?:[~〜→・、,と-]|から) ?20\d{2} ?年)/g

/** 1 つの質問に書かれた、これからの年（重複なし）。 */
function futureYearsIn(question: string): readonly number[] {
  const found = question.normalize('NFKC').match(FUTURE_YEAR) ?? []
  return [...new Set(found.map(Number))]
}

/** 利用者の質問（古い順）から、最後に言われた、これからの年。2 つ以上（「2040年と2050年」）は決められないので null。 */
export function askedFutureYear(questions: readonly string[]): number | null {
  const last = questions.at(-1)
  if (last === undefined) return null
  const [year, ...others] = futureYearsIn(last)
  if (year !== undefined) return others.length === 0 ? year : null
  return mentionsFuture(last) ? null : askedFutureYear(questions.slice(0, -1))
}

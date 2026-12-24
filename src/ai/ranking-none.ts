/**
 * 人口の増減の順位に、頼まれた向きの駅が 1 つも無いときの言い方（純関数・**AI だけに渡す**・2026-12-24・
 * `docs/261222_PLAN_population_2025_update.md` §18.6・PR-3）。
 *
 * 順位表は、増えた駅が無くても「上位」を返す（奥多摩から 5km の 4 駅は、いちばん大きい白丸で +0.0%）。渡さないと、「増えている駅は？」に
 * 「白丸は横ばい、ほかは減少」と答え、聞かれた「増えている駅」が無いとは言わなかった（5 回中 5 回）。並びの先頭の値だけで決まるので、
 * サーバが言い切る（LLM に符号を数えさせない）。答えにそのまま写しても合うように、ですます で書く。
 *
 * 言い切ってよい範囲だけを言う：
 * - 値の範囲（maxValue・minValue）を付けた順位では言わない（「0% 以下」で絞れば、先頭はいつも 0 以下になる）
 * - ⚠ を除いた順位は、除いたあとの駅の話だと言う（除いた駅が増えていることがある：武田尾 16 → 20 人）
 * - 増減率の無い駅（2020 年が 0 人の双葉など）は順位に入らないので、「増減率のある」駅の話だと言う
 * - 0.0% は四捨五入のあと（加古川 21,422 → 21,431 人も +0.0%）なので、「増えた駅」でなく「増えたと言える駅」が無いと言う
 */

import { type Order, type RankingResponse } from '@/shared/api'
import { requireEntry } from '@/shared/catalog'

/** 順位の頼み方（向き・⚠ を除いたか）。 */
export type RankAsked = { readonly order: Order; readonly excludeLowN: boolean }

/** 人口の増減率のファミリ → だれの増減か。ここに無い順位（地価・乗降客数など）は「上がった」「回復した」と聞かれるので言わない。 */
const SUBJECTS_JA: Readonly<Record<string, string>> = {
  pop_gr: '人口',
  pop_gr_pred: '人口',
  pop15_64_gr: '生産年齢人口',
  pop15_64_gr_pred: '生産年齢人口',
  pop65_gr_pred: '65歳以上の人口',
}

/** 頼まれた向き（上位＝増・下位＝減）の言い方。推計は、これからのこととして言う。 */
const CHANGES_JA: Readonly<Record<Order, { readonly actual: string; readonly future: string }>> = {
  desc: { actual: '増えた', future: '増える' },
  asc: { actual: '減った', future: '減る' },
}

/** 並びの先頭が、頼まれた向きに変わっていないか（値の順・範囲なしの順位だけで言える）。 */
function isNone(response: RankingResponse, order: Order): boolean {
  const [top] = response.rows
  if (top === undefined || response.sort === 'distance' || response.bounds !== undefined) {
    return false
  }
  return order === 'desc' ? top.value <= 0 : top.value >= 0
}

/** 頼まれた向きの駅が 1 つも無い順位なら、そのことと答え方。あれば（近い順・値の範囲つき・ほかの指標も）空。 */
export function noneChangedJa(
  response: RankingResponse,
  { order, excludeLowN }: RankAsked,
): string {
  const { baseMetric, vintage } = requireEntry(response.metric.key)
  const subject = SUBJECTS_JA[baseMetric]
  const [top] = response.rows
  if (subject === undefined || top === undefined || !isNone(response, order)) return ''
  const { actual, future } = CHANGES_JA[order]
  const [head, changed] = vintage === null ? ['', actual] : ['推計では、', future]
  const scope = `${excludeLowN ? '⚠ を除く、' : ''}増減率のある ${response.total} 駅`
  return (
    `${head}${subject}が${changed}と言える駅は 1 つもありません（${scope}のうち、いちばん上の${top.name}で ${top.formatted}）。` +
    `「${subject}が${changed}駅」を聞かれたら、最初にそう答える。`
  )
}

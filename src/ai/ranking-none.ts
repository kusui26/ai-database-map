/**
 * 人口の増減の順位に、頼まれた向きの駅が 1 つも無いときの言い方（純関数・**AI だけに渡す**・2026-12-24・
 * `docs/261222_PLAN_population_2025_update.md` §18.6・PR-3）。
 *
 * 順位表は、増えた駅が無くても「上位」を返す（奥多摩から 5km の 4 駅は、いちばん大きい白丸で +0.0%）。渡さないと、「増えている駅は？」に
 * 「白丸は横ばい、ほかは減少」と答え、聞かれた「増えている駅」が無いとは言わなかった（5 回中 5 回）。いちばん変わった駅の値だけで
 * 決まるので、サーバが言い切る（LLM に符号を数えさせない）。答えにそのまま写しても合うように、ですます で書く。答えに入れる文は「」の中、
 * 指示はその前に置く（文のあとに「…を聞かれたら、最初にそう答える。」と続けると、指示ごと答えに写す回があった）。
 *
 * 事実と違わないように（独立した点検で見つけた言い過ぎを直した）：
 * - **期間を先に言う**。前の 5 年では 1 つも無くても、2020→2025年には増えている市が 67 ある（交野市）
 * - いちばん変わった駅が範囲の外に隠れうる順位（上位に maxValue・下位に minValue）と、全部は並んでいない近い順では言わない
 * - ⚠ を除いた順位は、除いたあとの駅の話だと言う（除いた駅が増えていることがある：武田尾 16 → 20 人）
 * - 増減率の無い駅（2020 年が 0 人の双葉など）は順位に入らないので、「増減率のある」駅の話だと言う
 * - +0.0% は四捨五入のあと（加古川 21,422 → 21,431 人）なので、「0.1% 以上増えた駅」が無いと言う
 */

import { type Order, type RankingResponse } from '@/shared/api'
import { requireEntry } from '@/shared/catalog'
import { type RankingRow } from '@/shared/protocol'
import { periodOf } from '@/domain/metrics'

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
const CHANGES_JA: Readonly<
  Record<Order, { readonly actual: string; readonly future: string; readonly extreme: string }>
> = {
  desc: { actual: '増えた', future: '増える', extreme: '大きい' },
  asc: { actual: '減った', future: '減る', extreme: '小さい' },
}

/** 頼まれた向きへの変わり方（上位は増えた分・下位は減った分。0 以下なら、その向きには変わっていない）。 */
function changeToward(row: RankingRow, order: Order): number {
  return order === 'desc' ? row.value : -row.value
}

/**
 * 頼まれた向きにいちばん変わった駅。それより変わった駅が隠れているかもしれない順位（上位に上限・下位に下限を付けた・近い順で
 * 全部は並んでいない）では undefined。
 */
function mostChanged(response: RankingResponse, order: Order): RankingRow | undefined {
  const { rows, total, bounds, sort } = response
  const cut = (order === 'desc' ? bounds?.max : bounds?.min) ?? null
  if (cut !== null || (sort === 'distance' && rows.length < total)) return undefined
  return [...rows].sort((a, b) => changeToward(b, order) - changeToward(a, order))[0]
}

/** 頼まれた向きの駅が 1 つも無い順位なら、そのことと答え方。あれば（言い切れない順位・ほかの指標も）空。 */
export function noneChangedJa(
  response: RankingResponse,
  { order, excludeLowN }: RankAsked,
): string {
  const entry = requireEntry(response.metric.key)
  const subject = SUBJECTS_JA[entry.baseMetric]
  const row = mostChanged(response, order)
  if (subject === undefined || row === undefined || changeToward(row, order) > 0) return ''
  const { actual, future, extreme } = CHANGES_JA[order]
  const [when, change] = entry.vintage === null ? ['に', actual] : ['で、', future]
  const least = row.value === 0 ? ' 0.1% 以上' : ''
  const count = response.total + (response.outOfBoundsCount ?? 0)
  const scope = `${excludeLowN ? '⚠ を除く、' : ''}増減率のある ${count} 駅`
  const noneJa =
    `${periodOf(entry)}${when}${subject}が${least}${change}駅は 1 つもありません` +
    `（${scope}のうち、いちばん${extreme}${row.name}で ${row.formatted}）。`
  return `「${subject}が${change}駅」を聞かれたら、答えの最初に次の 1 文を書く：「${noneJa}」`
}

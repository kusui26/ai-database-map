/**
 * 人口の順位で、答えの最初に書く 1 文（純関数・**AI だけに渡す**・2026-12-24・`docs/261222_PLAN_population_2025_update.md` §18.6・
 * §19.3・PR-3）。「どの駅？」への答えは値だけで決まるので、サーバが言い切り、答えに入れる文そのものを渡す（LLM に符号を数えさせない）。
 *
 * 1. **頼まれた向きの駅が 1 つも無い**（`noneChangedJa`）：順位表は、増えた駅が無くても「上位」を返す（奥多摩から 5km の 4 駅は、
 *    いちばん大きい白丸で +0.0%）。渡さないと、「増えている駅は？」に「白丸は横ばい、ほかは減少」と答え、聞かれた「増えている駅」が
 *    無いとは言わなかった（5 回中 5 回）。
 * 2. **いちばんの駅**（`topStationJa`）：2025 年の人口の順位は、答えの終わりにいつの値か・作り方の 1 文を添えさせる（`provisional-guide.ts`）。
 *    答えは 1〜3 文なので、駅の名前を言う文が押し出され、「増えている駅は？」に「上位駅です。地図とランキングをご覧ください」とだけ
 *    答えた（6 回中 3 回・1 文を添えさせる前は 2 回とも言った）。
 *
 * 渡す形はどちらも「条件・置き場所 →「文」」。手順で書くと、手順ごと答えに写す回があった（文のあとに「…を聞かれたら、最初にそう答える。」・
 * 「1 位が◯◯であることも言う。」）。答えにそのまま写しても合うように、ですます で書く。
 *
 * 事実と違わないように（独立した点検で見つけた言い過ぎを直した）：
 * - **期間を先に言う**。前の 5 年では 1 つも無くても、2020→2025年には増えている市が 67 ある（交野市）
 * - いちばんの駅が範囲の外に隠れうる順位（上位に maxValue・下位に minValue）と、全部は並んでいない近い順では言わない
 * - ⚠ を除いた順位は、除いたあとの駅の話だと言う（除いた駅が増えていることがある：武田尾 16 → 20 人）
 * - 増減率の無い駅（2020 年が 0 人の双葉など）は順位に入らないので、「増減率のある」駅の話だと言う
 * - +0.0% は四捨五入のあと（加古川 21,422 → 21,431 人）なので、「0.1% 以上増えた駅」が無いと言う
 * - いちばんの駅が参考値（⚠）ならそう言い（全国の 1 位は安比高原の +8,020.0%）、同じ値の駅がほかにもあれば「など」を付ける
 */

import { type Order, type RankingResponse } from '@/shared/api'
import { type CatalogEntry, requireEntry } from '@/shared/catalog'
import { formatWithUnit } from '@/shared/format'
import { type RankingRow } from '@/shared/protocol'
import { baseMetricLabel, periodOf } from '@/domain/metrics'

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

/** いちばんの駅を言う順位：聞かれ方（「人口が増えた駅」）と、いちばんの言い方。増減率は人数でなく率の順なので「高い・低い」。 */
type TopWording = { readonly askedJa: string; readonly mostJa: string }
const TOPS_JA: Readonly<Record<string, Readonly<Record<Order, TopWording>>>> = {
  pop: {
    desc: { askedJa: '人口が多い駅', mostJa: 'いちばん多い' },
    asc: { askedJa: '人口が少ない駅', mostJa: 'いちばん少ない' },
  },
  pop_gr: {
    desc: { askedJa: '人口が増えた駅', mostJa: 'いちばん高い' },
    asc: { askedJa: '人口が減った駅', mostJa: 'いちばん低い' },
  },
}

/** 渡す形：条件と置き場所を先に言い、答えに入れる 1 文だけを「」に入れる。 */
function firstSentenceJa(askedJa: string, sentenceJa: string): string {
  return `「${askedJa}」を聞かれたら、答えの最初に次の 1 文を書く：「${sentenceJa}」`
}

/** 頼まれた向きの値（上位はそのまま・下位は逆さ）。増減率なら変わり方で、0 以下なら、その向きには変わっていない。 */
function valueToward(row: RankingRow, order: Order): number {
  return order === 'desc' ? row.value : -row.value
}

/**
 * 頼まれた向きでいちばんの駅。それより上の駅が隠れているかもしれない順位（上位に上限・下位に下限を付けた・近い順で
 * 全部は並んでいない）では undefined。
 */
function topRowOf(response: RankingResponse, order: Order): RankingRow | undefined {
  const { rows, total, bounds, sort } = response
  const cut = (order === 'desc' ? bounds?.max : bounds?.min) ?? null
  if (cut !== null || (sort === 'distance' && rows.length < total)) return undefined
  return [...rows].sort((a, b) => valueToward(b, order) - valueToward(a, order))[0]
}

/** 頼まれた向きの駅が 1 つも無い順位なら、そのことを言う 1 文と置き場所。あれば（言い切れない順位・ほかの指標も）空。 */
export function noneChangedJa(
  response: RankingResponse,
  { order, excludeLowN }: RankAsked,
): string {
  const entry = requireEntry(response.metric.key)
  const subject = SUBJECTS_JA[entry.baseMetric]
  const row = topRowOf(response, order)
  if (subject === undefined || row === undefined || valueToward(row, order) > 0) return ''
  const { actual, future, extreme } = CHANGES_JA[order]
  const [when, change] = entry.vintage === null ? ['に', actual] : ['で、', future]
  const least = row.value === 0 ? ' 0.1% 以上' : ''
  const count = response.total + (response.outOfBoundsCount ?? 0)
  const scope = `${excludeLowN ? '⚠ を除く、' : ''}増減率のある ${count} 駅`
  const noneJa =
    `${periodOf(entry)}${when}${subject}が${least}${change}駅は 1 つもありません` +
    `（${scope}のうち、いちばん${extreme}${row.name}で ${row.formatted}）。`
  return firstSentenceJa(`${subject}が${change}駅`, noneJa)
}

/** いちばんの駅とその値（「安比高原（+8,020.0%・⚠ 参考値）」・同じ値の駅がほかにもあれば「上厚内など（…）」）。 */
function topStationNameJa(row: RankingRow, { rows }: RankingResponse, entry: CatalogEntry): string {
  const tied = rows.filter(({ formatted }) => formatted === row.formatted).length > 1
  const signed = entry.kind === 'growth'
  const valueJa = formatWithUnit(row.value, entry.format, entry.unit, { signed })
  return `${row.name}${tied ? 'など' : ''}（${valueJa}${row.flagged ? '・⚠ 参考値' : ''}）`
}

/** 人口・人口増減率の順位で、いちばんの駅を言う 1 文と置き場所。言い切れない順位・ほかの指標・0 件では空。 */
export function topStationJa(response: RankingResponse, { order, excludeLowN }: RankAsked): string {
  const entry = requireEntry(response.metric.key)
  const wording = TOPS_JA[entry.baseMetric]?.[order]
  const row = topRowOf(response, order)
  if (wording === undefined || row === undefined) return ''
  const scope = excludeLowN ? '⚠ を除くと、' : ''
  const metricJa = `${periodOf(entry)}の${baseMetricLabel(entry.baseMetric)}`
  return firstSentenceJa(
    wording.askedJa,
    `${scope}${metricJa}が${wording.mostJa}駅は${topStationNameJa(row, response, entry)}です。`,
  )
}

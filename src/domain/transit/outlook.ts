/**
 * バスが 1 路線だけの場所に住む人の、これから（2025〜2050 年・将来推計・純関数・2027-01-01・PR-4）。
 *
 * 国の将来推計人口（R6）は 5 年ごと。どの年も「いまの路線が 1 本も変わらなかったら」の数で、路線の先行きは言わない。
 * 文と図（積み上げの棒：75 歳以上とそれより若い人）は、画面と AI が同じものを使う。
 */

import { type TransitMunicipalityRow } from '@/db/transit'
import { type TrendChartPanel } from '@/shared/protocol'
import {
  TRANSIT_BASE_YEAR,
  TRANSIT_FUTURE_YEAR,
  type TransitMunicipality,
  type TransitYear,
} from '@/shared/transit'
import { namedDistrictsJa } from './district-conditions'
import { DISTRICT_ORDER_LABELS_JA } from './district-order'
import { asksOnlyNames, type ListFacts, listSentences, scopeSentences } from './district-sentences'
import { afterShare, peopleJa, shareJa } from './numbers'

/** 図の 2 つの区分の色（1 路線だけの場所の色と、その薄い色）。 */
const OVER75_COLOR = '#b3400a'
const YOUNGER_COLOR = '#f9b893'

function yearOf(byYear: readonly TransitYear[], year: number): TransitYear {
  const found = byYear.find((each) => each.year === year)
  if (found === undefined) throw new Error(`${year} 年の人が無い`)
  return found
}

/** 聞かれた年に近い、推計のある年（5 年ごと）。 */
export function nearestYear(byYear: readonly TransitYear[], asked: number): TransitYear {
  const base = yearOf(byYear, TRANSIT_BASE_YEAR)
  return byYear.reduce(
    (near, each) => (Math.abs(each.year - asked) < Math.abs(near.year - asked) ? each : near),
    base,
  )
}

/** 増え方の言い方（「54% 減る見込み」「1% 未満増える見込み」・変わらなければ「ほとんど変わらない見込み」）。 */
function changeJa(before: number, after: number): string {
  if (Math.round(before) === Math.round(after)) return 'ほとんど変わらない見込み'
  const change = shareJa(Math.abs(after - before), before)
  return afterShare(change, after < before ? '減る見込み' : '増える見込み')
}

/** 2025 年と、ある年を比べた文。 */
function comparedJa(labelJa: string, now: TransitYear, then: TransitYear): string[] {
  return [
    `${labelJa}の、バスが 1 路線だけの場所に住む人は、${now.year} 年の ${peopleJa(now.people)}から、${then.year} 年には ${peopleJa(then.people)}になる推計です（${changeJa(now.people, then.people)}）。`,
    `うち 75 歳以上は、${now.year} 年の ${peopleJa(now.over75)}（${shareJa(now.over75, now.people)}）から、${then.year} 年には ${peopleJa(then.over75)}（${shareJa(then.over75, then.people)}）になります。`,
  ]
}

export const ASSUMPTION_JA =
  '国の将来推計人口で、いまの路線が 1 本も変わらなかったときの数です（路線の先の予定は分かりません）。'

/** 聞かれた年が推計の年と違うときの断り。 */
function yearNoteJa(asked: number | undefined, then: TransitYear): string[] {
  if (asked === undefined || asked === then.year) return []
  return [
    `推計は ${TRANSIT_BASE_YEAR} 年から ${TRANSIT_FUTURE_YEAR} 年までの 5 年ごとなので、${asked} 年に近い ${then.year} 年の数です。`,
  ]
}

/** これからの人を聞かれたときの文。`asked` は聞かれた年（無ければ 2050 年）。1 路線だけの場所が無いまちは、まちの要点の文。 */
export function outlookSentences(municipality: TransitMunicipality, asked?: number): string[] {
  const { labelJa, oneLine, zeroReason, summaryJa } = municipality
  if (zeroReason !== null) return [...summaryJa]
  const now = yearOf(oneLine.byYear, TRANSIT_BASE_YEAR)
  const then = nearestYear(oneLine.byYear, asked ?? TRANSIT_FUTURE_YEAR)
  if (then.year === now.year) {
    return [
      `${labelJa}の、バスが 1 路線だけの場所に住む人は、${now.year} 年の推計で ${peopleJa(now.people)}（うち 75 歳以上は ${peopleJa(now.over75)}）です。`,
      ...yearNoteJa(asked, then),
    ]
  }
  return [...comparedJa(labelJa, now, then), ...yearNoteJa(asked, then), ASSUMPTION_JA]
}

/** 絞った地区の人の呼び方（「高知県土佐清水市の中浜で、バスが 1 路線だけの場所に住む人」）。 */
function whoseJa({ label }: TransitMunicipalityRow, facts: ListFacts): string {
  const { query, districts, total, shown, order, conditionsJa: words } = facts
  const places = 'バスが 1 路線だけの場所に住む人'
  if (asksOnlyNames(facts)) {
    const [only, ...others] = districts
    return others.length === 0
      ? `${label}の${only?.nameJa ?? ''}で、${places}`
      : `${label}で、${namedDistrictsJa(query.districts ?? [])} ${total} 地区の、${places}`
  }
  const among = words === null ? '' : `条件（${words}）に合う`
  if (shown !== null) {
    const tail = words === null ? '' : `${among}所のうち、`
    return `${label}で、${tail}${DISTRICT_ORDER_LABELS_JA[order]}に ${shown.count} 地区に住む人`
  }
  return words === null ? `${label}の、${places}` : `${label}で、${among} ${total} 地区に住む人`
}

/** 条件で絞った地区の、これからを聞かれたときの文（地区ごとの推計は 2050 年だけ）。 */
export function futureSentences(row: TransitMunicipalityRow, facts: ListFacts): string[] {
  if (facts.total === 0) return listSentences(row, facts)
  const { people, people2050 } = facts.shown?.exact ?? facts.exact
  return [
    `${whoseJa(row, facts)}は、${TRANSIT_BASE_YEAR} 年の ${peopleJa(people)}から、${TRANSIT_FUTURE_YEAR} 年には ${peopleJa(people2050)}になる推計です（${changeJa(people, people2050)}）。`,
    ...scopeSentences(facts),
    ASSUMPTION_JA,
  ]
}

/** 図の 1 つの区分（年ごとの人）。 */
function seriesOf(
  label: string,
  color: string,
  byYear: readonly TransitYear[],
  peopleOf: (year: TransitYear) => number,
): TrendChartPanel['series'][number] {
  return { label, color, points: byYear.map((each) => ({ x: each.year, y: peopleOf(each) })) }
}

/** 年ごとの人の図（積み上げの棒）。1 路線だけの場所が無いまちは null。 */
export function outlookPanel(municipality: TransitMunicipality): TrendChartPanel | null {
  const { nameJa, oneLine, zeroReason } = municipality
  if (zeroReason !== null) return null
  const { byYear } = oneLine
  return {
    type: 'trendChart',
    title: `${nameJa}：バスが 1 路線だけの場所に住む人（将来推計）`,
    unit: '人',
    format: 'int',
    stacked: true,
    flags: [],
    series: [
      seriesOf('75 歳以上', OVER75_COLOR, byYear, ({ over75 }) => over75),
      seriesOf('75 歳未満', YOUNGER_COLOR, byYear, ({ people, over75 }) => people - over75),
    ],
    totals: byYear.map(({ year, people }) => ({ x: year, y: people })),
    size: 'compact',
  }
}

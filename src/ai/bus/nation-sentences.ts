/**
 * 全国のことを聞かれたときの文（純関数・2027-01-01・PR-4）。決まった質問（`presets.ts`）と、AI がまちの名前の所に「全国」と渡したとき
 * （`answer.ts`）が使う。
 */

import { aboutPeopleJa, percentJa } from '@/domain/transit/numbers'
import { TRANSIT_FUTURE_YEAR, type TransitNation } from '@/shared/transit'

/** 全国の値の答え。 */
export function nationSentences({ summaryJa, oneLine }: TransitNation): string[] {
  const [people = '', ...trips] = summaryJa
  const { over75 } = oneLine
  return [
    people,
    `うち 75 歳以上は、${over75.peopleJa}（${over75.shareJa}）です。`,
    ...trips,
    'まちの名前を入れて聞くと、そのまちの数が出ます。',
  ]
}

/** 日曜にバスが来ない所の、2010 年との比べ。 */
export function sundaySentences({ changes }: TransitNation): string[] {
  const { noSunday, noWeekend } = changes.since2010
  return [
    noSunday.textJa,
    `土日とも 1 本も来ない所に住む人は、${percentJa(noWeekend.beforePercent)} から ${percentJa(noWeekend.afterPercent)} になりました。`,
    '増えたのは割合です。定時のバスだけを見ていて、予約制の交通に替わった所もふくみます。',
  ]
}

/** 1 路線だけの場所に住む人の、全国の 2050 年の推計。 */
export function nationOutlookSentences({ oneLine }: TransitNation): string[] {
  const future = oneLine.byYear.find(({ year }) => year === TRANSIT_FUTURE_YEAR)
  if (future === undefined) return []
  return [
    `全国で、バスが 1 路線だけの場所に住む人は、2025 年の${oneLine.peopleJa}から、${TRANSIT_FUTURE_YEAR} 年には${aboutPeopleJa(future.people)}になる推計です。`,
    `うち 75 歳以上は、2025 年の${oneLine.over75.peopleJa}から、${TRANSIT_FUTURE_YEAR} 年には${aboutPeopleJa(future.over75)}になります。`,
    'いまの路線が 1 本も変わらなかったときの数です（路線の先の予定は分かりません）。まちの名前を選ぶと、まちごとの推計が出ます。',
  ]
}

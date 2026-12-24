/**
 * 駅の将来の人口を聞かれた答えの、最初の 1 文（純関数・**AI だけに渡す**・2026-12-24・`docs/261222_PLAN_population_2025_update.md` §20）。
 *
 * 要約だけを渡していたあいだは、R6 推計の値を、注意に出る前の版の名前（「H30推計は2020年実績を…」）で呼ぶ回があった（22 回中 1 回）。推計の
 * 無い駅（2020 年に人のいなかった双葉など）では、「お示しすることができません」とだけ言い、理由を言わない回があった。値と版の名前・無いことは
 * サーバが決められるので、答えに入れる文そのものを渡す（`answer-sentence.ts`）。
 *
 * 事実と違わないように（独立した点検で見つけたもの）：
 * - 2020 年の人数は**国勢調査の**人数だと名乗る（年齢別の人口の図・将来の増減率の分母と同じ）。推計の版にも 2020 年の人数があり、渋谷の
 *   1km圏では 31,640 人と 29,681 人で違う
 * - 「増える」「減る」は、国勢調査の 2020 年・推計の版の 2020 年・2025 年のどこから見ても同じ向きのときだけ言う。渋谷（2050年の推計は
 *   31,127 人）や堺筋本町（44,752 人 → 2025年 56,058 人・2050年の推計は 49,390 人）では、向きを言わずに人数を並べる
 * - もとの人数が少ない駅は参考値と言い、2025 年の人口が推計と食い違う駅では、2025 年を反映していないと言う（人口タブの印と同じ決まり）
 */

import { type StationDetail } from '@/shared/api'
import { radiusLabel } from '@/shared/constants'
import { formatWithUnit } from '@/shared/format'
import { FUTURE_LEAD_YEAR } from '@/domain/area-summary/totals'
import { vintageLabel } from '@/domain/metrics'
import {
  isWithoutProjection,
  projectionBaseNoteJa,
  R6_BASE_YEAR,
  R6_VINTAGE,
  type StationOutlook,
  stationOutlookOf,
} from '@/domain/stations/projection-base'
import { seriesAt } from '@/domain/stations/series'
import { firstSentenceJa } from './answer-sentence'

/** もとの人数が少なく、将来の増減が参考値の駅か（2020 年の人口が 50 人未満・人口タブの ⚠ と同じ列）。 */
function isReference(detail: StationDetail, radiusM: number): boolean {
  const growth = seriesAt(detail, 'pop_gr_pred', radiusM, R6_VINTAGE)
  return growth?.points.some(({ flagged }) => flagged) ?? false
}

/** 2050 年への向き（増える 1・減る -1）。どの人数から見るかで変わる駅・どれかと同じ人数の駅では null。 */
function directionOf({ census, base, future, actual }: StationOutlook): 1 | -1 | null {
  const starts = [census, base, ...(actual === null ? [] : [actual])]
  if (starts.every((start) => start < future)) return 1
  return starts.every((start) => start > future) ? -1 : null
}

/** 人数と向き（「2050年に 27,128 人で、2020年の国勢調査の 23,790 人より増える見込みです」）と、括弧で添えること。 */
function outlookJa(outlook: StationOutlook): { textJa: string; asideJa: string } {
  const censusJa = formatWithUnit(outlook.census, 'int', '人')
  const futureJa = `${FUTURE_LEAD_YEAR}年に ${formatWithUnit(outlook.future, 'int', '人')}`
  const direction = directionOf(outlook)
  if (direction === null) {
    return {
      textJa: `${futureJa}の見込みです`,
      asideJa: `${R6_BASE_YEAR}年の国勢調査では ${censusJa}`,
    }
  }
  const changeJa = direction > 0 ? '増える' : '減る'
  const thanJa = `${R6_BASE_YEAR}年の国勢調査の ${censusJa}より${changeJa}見込みです`
  return { textJa: `${futureJa}で、${thanJa}`, asideJa: '' }
}

/** 答えに入れる文。もとの年に人がいなければ「ありません」、値がそろわない駅では null。 */
function futureSentenceJa(detail: StationDetail, radiusM: number): string | null {
  const subjectJa = `${detail.station.label}の周り（${radiusLabel(radiusM)}圏）の将来推計人口（${vintageLabel(R6_VINTAGE)}）は`
  if (isWithoutProjection(detail, radiusM)) {
    return `${subjectJa}ありません（推計のもとになる${R6_BASE_YEAR}年に、人が住んでいなかったため）。`
  }
  const outlook = stationOutlookOf(detail, radiusM)
  if (outlook === null) return null
  const { textJa, asideJa } = outlookJa(outlook)
  const asides = [
    asideJa,
    isReference(detail, radiusM) ? '人数が少ないので参考値' : '',
    projectionBaseNoteJa(detail, radiusM)?.replace(/。$/, '') ?? '',
  ].filter((each) => each !== '')
  return `${subjectJa}、${textJa}${asides.length === 0 ? '' : `（${asides.join('。')}）`}。`
}

/** 将来の人口を聞かれたときの、最初の 1 文と置き場所（言えることが無い駅では空）。 */
export function stationFutureJa(detail: StationDetail, radiusM: number): string {
  const sentenceJa = futureSentenceJa(detail, radiusM)
  return sentenceJa === null ? '' : firstSentenceJa('将来の人口', sentenceJa)
}

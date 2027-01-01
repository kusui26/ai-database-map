/**
 * 答えの手本（`topics.ts`）に使う文（純関数・2027-01-01・PR-4）。数字は、どれもまちと全国の値から作る。**そのまま答えにできる、短い「です・
 * ます」の文**で書く。
 */

import { dateJa } from '@/domain/transit/numbers'
import { type TransitClassId, type TransitMunicipality, type TransitNation } from '@/shared/transit'
import { leaderLineJa, weekendLinesJa } from './facts'

/** 手本を作るもと。 */
export type TopicScene = {
  /** 聞かれているまち（全国の話なら null）。 */
  readonly town: TransitMunicipality | null
  readonly nation: TransitNation
}

/** そこに住んでいる人の数（聞かれたことがデータに無いとき、代わりに分かること）。 */
export function livingHereJa({ town, nation }: TopicScene): readonly string[] {
  const [firstJa = ''] = town === null ? nation.summaryJa : town.summaryJa
  return ['分かるのは、そこに住んでいる人の数です。', firstJa]
}

/** いつの、何のデータか。 */
export function staleJa({ nation }: TopicScene): readonly string[] {
  return [
    `時刻表は、${dateJa(nation.timetablesTakenOn)}に取ったものです。`,
    '時刻表が公開されていない路線は、国の 2022 年度のデータの路線名を使い、多くは市町村や会社の案内で、いまも走っているかを確かめました。',
    'そのあとに変わった路線や、確かめ切れなかった路線が、残っていることがあります。違う所に気づいたら、「数え方と出典・問い合わせ先」から知らせてください。',
  ]
}

/** データに無い、乗るときのこと。 */
export const ASK_THERE_JA =
  '運賃・発車の時刻・行き方・停留所の場所は、このデータには入っていません。バス会社か市町村の案内で確かめてください。'

/** 1 路線だけの場所に来るバスの本数（時刻表が無ければ空）。 */
export function tripsHereJa({ town }: TopicScene): readonly string[] {
  const textJa = town?.oneLine.trips?.textJa
  if (textJa === undefined) return []
  return [textJa.startsWith('時刻表のある所') ? textJa : `バスが 1 路線だけの場所では、${textJa}`]
}

/** まちの地図の色。 */
export const COLORS_JA: readonly string[] = [
  'オレンジは、駅まで 1km より遠く、500m 以内に来る定時のバスが 1 路線だけの場所です。',
  '駅のあるまちでも、駅から 1km より遠い所は、来るバスが 1 路線だけならオレンジになります。',
  '薄い青は駅の近く、青は 2 路線以上のバスが来る所、薄いオレンジは予約制の乗り物か定期船のある所、灰色はバス停の見つからない所です。',
]
export const COLORS_OF_NATION_JA =
  '全国の地図では、四角の中に住む人のうち、バスが 1 路線だけの場所に住む人の割合が高いほど、オレンジが濃くなります。'

const PLACES_JA: Readonly<Record<TransitClassId, string>> = {
  rail: '駅の近く',
  many: '2 路線以上のバスが来る所',
  booked: '予約制の乗り物か定期船のある所',
  one: 'バスが 1 路線だけの所',
  none: 'バス停の見つからない所',
}

/** 5 つの分け方の、人の割合（人のいるものだけ）。 */
export function sharesJa({ nameJa, classes }: TransitMunicipality): readonly string[] {
  const parts = classes
    .filter(({ people }) => people > 0)
    .map(({ id, shareJa }) => `${PLACES_JA[id]}が ${shareJa}`)
  return parts.length === 0
    ? []
    : [`${nameJa}に住む人を、どこに住むかで分けると、${parts.join('・')}です。`]
}

/** まちの色のわけ。オレンジの無いまちなら、そのわけ。 */
export function colorsOfTownJa(town: TransitMunicipality): readonly string[] {
  return town.zeroReason === null
    ? sharesJa(town)
    : [`${town.nameJa}に、オレンジの場所はありません。`, ...town.summaryJa.slice(1, 2)]
}

/** 土曜・日曜のこと。時刻表が無ければ、分からないと言う。 */
export function daysOffJa({ town, nation }: TopicScene): readonly string[] {
  if (town === null) return nation.summaryJa.slice(1, 2)
  const { oneLine, nameJa } = town
  const lines = weekendLinesJa(town)
  if (oneLine.trips === null && lines.length === 0) {
    return [
      `${nameJa}に来るバスは、時刻表のオープンデータが見つからないので、土曜や日曜に来るかどうかは分かりません。`,
    ]
  }
  return [...lines, ...weekendSharesJa(town)]
}

/** 1 路線だけの場所のうち、土曜・日曜に 1 本も来ない所に住む人の割合。 */
function weekendSharesJa({ oneLine }: TransitMunicipality): readonly string[] {
  const { trips } = oneLine
  if (trips === null) return []
  const scope =
    trips.timed.people < oneLine.people ? '時刻表のある所では、' : 'バスが 1 路線だけの場所のうち、'
  return [
    `${scope}日曜に 1 本も来ない所に住む人は ${trips.noSunday.shareJa}、土曜に 1 本も来ない所に住む人は ${trips.noSaturday.shareJa} です。`,
  ]
}

/** 「どの地区から？」：見方ごとの、いちばんの地区（1 つの手本にまとめる——分けると、はじめの文だけを写した）。 */
export function adviceJa({ districts }: TransitMunicipality): readonly string[] {
  const leaders = (['people', 'over75', 'trips'] as const).flatMap((order) =>
    leaderLineJa(order, districts),
  )
  return leaders.length === 0
    ? []
    : [`どの地区から考えるかは、見方で変わります。${leaders.join('')}決めるのは市区町村です。`]
}

/** 船で渡る島のこと。公開データに港の無いまちでは、0 人と言わずに、見つかっていないと言う。 */
export function islandJa({ town }: TopicScene): readonly string[] {
  const aboutJa =
    '船で渡る島は、公開データで船の港が分かる所を「予約制の乗り物か定期船がある」に分けています。島ごとのことは、まちの地図の色で見られます（薄いオレンジの所です）。'
  const booked = town?.classes.find(({ id }) => id === 'booked')
  if (town === null || booked === undefined) return [aboutJa]
  return booked.people === 0
    ? [
        `${town.nameJa}では、公開データで分かる船の港や予約制の乗り場は、見つかっていません。島のバスや船のことは、市町村の案内で確かめてください。`,
      ]
    : [
        aboutJa,
        `${town.nameJa}で、予約制の乗り物か定期船のある場所に住む人は ${booked.peopleJa}（人口の ${booked.shareJa}）です。`,
      ]
}

/** 前とくらべて、どうか。くらべられるのは、全国の、日曜に来ない所の割合だけ。 */
export function sinceJa({ nation }: TopicScene): readonly string[] {
  return [
    'バスが 1 路線だけの場所に住む人が、前より増えたか減ったかは、数えていません（いまの時刻表で数えた数だけです）。',
    `前とくらべて分かるのは、全国の、日曜に来ない所の割合です。全国の${nation.changes.since2010.noSunday.textJa}`,
  ]
}

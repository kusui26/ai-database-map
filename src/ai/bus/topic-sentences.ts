/**
 * 答えの手本（`topics.ts`）に使う文（純関数・2027-01-01・PR-4）。数字は、どれもまちと全国の値から作る。**そのまま答えにできる、短い「です・
 * ます」の文**で書く。**1 行だけ写しても答えになるように分ける**——「分かるのは、住んでいる人の数です。」と、その数とを別の行にすると、AI は
 * 前の行だけを写した。
 */

import { shortLineNameJa } from '@/domain/transit/lines'
import {
  aboutPeopleJa,
  afterShare,
  afterWordJa,
  dateJa,
  peopleJa,
  shareJa,
} from '@/domain/transit/numbers'
import { CLASS_PLACES_JA } from '@/domain/transit/one-line'
import { TRANSIT_FUTURE_YEAR, type TransitMunicipality, type TransitNation } from '@/shared/transit'
import { companiesJa, leaderLineJa, weekendLinesJa, weekendScopeJa } from './facts'
import { nationOutlookSentences } from './nation-sentences'

/** 手本を作るもと。 */
export type TopicScene = {
  /** 聞かれているまち（全国の話なら null）。 */
  readonly town: TransitMunicipality | null
  readonly nation: TransitNation
}

/** 1 路線だけの場所が無いまちで、無いことと、そのわけ（ほかのまちなら空）。 */
export function noneHereJa({ town }: TopicScene): readonly string[] {
  return town === null || town.zeroReason === null ? [] : [town.summaryJa.join('')]
}

/** そこに住んでいる人の数（聞かれたことがデータに無いとき、代わりに分かること）。 */
export function livingHereJa(scene: TopicScene): readonly string[] {
  const { town, nation } = scene
  const noneJa = noneHereJa(scene)
  if (noneJa.length > 0) return noneJa
  const [firstJa = ''] = (town ?? nation).summaryJa
  return [`分かるのは住んでいる人の数で、${town === null ? '全国では、' : ''}${firstJa}`]
}

/** いつの、何のデータか。 */
export function staleJa({ nation }: TopicScene): readonly string[] {
  return [
    `時刻表は、${dateJa(nation.timetablesTakenOn)}に取ったものです。`,
    '時刻表が公開されていない路線は、国の 2022 年度のデータの路線名を使い、多くは市町村や会社の案内で、いまも走っているかを確かめました。',
    'そのあとに変わった路線や、確かめ切れなかった路線が、残っていることがあります。違う所に気づいたら、「数え方と出典・問い合わせ先」から知らせてください。',
  ]
}

/** 例に出す路線（番号ではなく名前のあるもの。`isFit` に合うものから）。無ければ null。 */
function exampleLineOf(
  town: TransitMunicipality | null,
  isFit: (line: TransitMunicipality['lines'][number]) => boolean,
): string | null {
  const found = town?.lines.find((line) => isFit(line) && !/\d/.test(line.nameJa.normalize('NFKC')))
  return found === undefined ? null : shortLineNameJa(found.nameJa)
}

const NO_TIMES_JA = '1 便ずつの発車時刻は、このデータには入っていません。'
/** 何時に来るか・始発と終バス。時刻表のある路線なら、路線の名前で聞くと、時間帯までは分かる。 */
export function timesJa({ town }: TopicScene): readonly string[] {
  const line = exampleLineOf(town, ({ trips }) => trips.weekday !== null)
  if (town === null) {
    return [
      `${NO_TIMES_JA}まちの名前と路線の名前を言うと、平日の本数と、始発から終発までの時間帯をお答えします。`,
    ]
  }
  return line === null
    ? [`${NO_TIMES_JA}バス会社か市町村の案内で確かめてください。`, ...companiesJa(town)]
    : [
        `${NO_TIMES_JA}「${line}は何時まで？」のように、路線の名前で聞くと、平日の本数と、始発から終発までの時間帯が分かります。`,
      ]
}

/** お店や名所をめぐること。場所も行き方もデータに無いので、本数の多い地区までを言う。 */
export function visitJa({ town }: TopicScene): readonly string[] {
  const unknownJa = 'お店や名所の場所と、そこへの行き方は、このデータには入っていません。'
  return [[unknownJa, ...(town === null ? [] : leaderLineJa('mostTrips', town.districts))].join('')]
}

/** 道順と、まちの外との行き来。どのまちを通るかは、路線ごとに持っている。 */
export function routeJa({ town }: TopicScene): readonly string[] {
  const line = exampleLineOf(town, () => true)
  const askJa =
    line === null
      ? '路線の名前で聞くと分かります。'
      : `「${line}はどこを通る？」のように、路線の名前で聞くと分かります。`
  return [
    `道順や停留所の並びは、このデータには入っていません。まちの外から来るか、どのまちを通るかは、${askJa}高速バスと空港の直行バスは、数えていません。`,
    ...(town === null ? [] : companiesJa(town)),
  ]
}

/** 引っ越し先・おすすめ。よしあしは決めず、見られるものを言う。 */
export function moveJa(scene: TopicScene): readonly string[] {
  const { town } = scene
  return town === null
    ? [
        'どのまちがよいかは、この数だけでは決められません。気になる市区町村の名前を言うと、駅やバス停まで歩ける人の割合と、地区ごとのバスの本数をお答えします。',
      ]
    : [
        ['どの地区がよいかは、この数だけでは決められません。', ...sharesJa(town)].join(''),
        ...leaderLineJa('mostTrips', town.districts),
      ]
}

/** 全国の、これから（増えるか減るかを、はじめに言う）。まちを開いていれば、道具で調べる。 */
export function nationFutureJa({ town, nation }: TopicScene): readonly string[] {
  if (town !== null) return []
  const [peopleLineJa = '', over75LineJa = '', assumptionJa = ''] = nationOutlookSentences(nation)
  const future = nation.oneLine.byYear.find(({ year }) => year === TRANSIT_FUTURE_YEAR)
  const isLess = future !== undefined && future.people < nation.oneLine.people
  return [`${isLess ? '減る推計です。' : ''}${peopleLineJa}${assumptionJa}`, over75LineJa]
}

/** なぜ、1 路線だけの場所を見るのか。全国の過去の数で言い、1 つの路線やまちには当てはめない。 */
export function whyOneLineJa({ nation }: TopicScene): readonly string[] {
  const { weekdayMedian = null } = nation.oneLine.trips ?? {}
  const fewJa =
    weekdayMedian === null
      ? ''
      : `全国で見ると、バスが 1 路線だけの場所で、時刻表のある所に来るバスは、平日に片道 ${weekdayMedian} 本ほどです。`
  return [
    `${fewJa}全国で本数が減ったときは、もともと本数の少ない所ほど、1 本も来なくなっていました。だから、まず 1 路線だけの場所を見ています。`,
    `全国では、${nation.changes.since2023.textJa}`,
    '路線の数なら、時刻表が公開されていないまちでも、国のデータで分かります。',
  ]
}

/** 駅の近くに住む人（鉄道の路線ごとには、分けていない）。 */
export function nearRailJa({ town, nation }: TopicScene): readonly string[] {
  const rail = (town ?? nation).classes.find(({ id }) => id === 'rail')
  const nameJa = town === null ? '全国' : town.nameJa
  if (rail === undefined) return []
  const livingJa =
    rail.people === 0
      ? `${nameJa}で、駅の近く（駅まで 1km 以内）に住む人は、見つかりません。`
      : `${nameJa}で、駅の近く（駅まで 1km 以内）に住む人は${afterWordJa(rail.peopleJa)}（人口の ${rail.shareJa}）です。`
  return [`${livingJa}鉄道の路線ごとの数は出していません。`]
}

/** 多い・少ないわけ。わけは分からないので、数で言えることまで。 */
export function whyManyJa(scene: TopicScene): readonly string[] {
  const { town, nation } = scene
  const noneJa = noneHereJa(scene)
  if (noneJa.length > 0) return noneJa
  const { classes, population, oneLine } = town ?? nation
  const far = population - (classes.find(({ id }) => id === 'rail')?.people ?? 0)
  const farJa = town === null ? aboutPeopleJa(far) : peopleJa(far)
  return [
    `${town === null ? '全国' : town.nameJa}では、駅まで 1km より遠い場所に住む人が${afterWordJa(farJa)}（人口の ${shareJa(far, population)}）いて、そのうち${afterWordJa(oneLine.peopleJa)}の所は、歩いて行けるバスが 1 路線だけです。そうなったわけは、このデータでは分かりません。`,
  ]
}

/** 「空白」と言われたとき：この地図の色は、国の「交通空白」とは別のもの。 */
export function notGapJa(scene: TopicScene): readonly string[] {
  const { town, nation } = scene
  const [firstJa = ''] =
    noneHereJa(scene).length > 0 ? noneHereJa(scene) : (town ?? nation).summaryJa
  return [
    `この地図で見ているのは「バスが 1 路線だけ」の場所で、国の「交通空白」とは考え方が違います。${town === null ? '全国では、' : ''}${firstJa}`,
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
  '全国の地図のオレンジは、四角の中に住む人のうち、バスが 1 路線だけの場所に住む人の割合です。割合が高いほど、濃くなります。まちを開くと、どのまちも同じ 5 つの色分けに変わります。'

/** 5 つの分け方の、人の割合（人のいるものだけ）。 */
export function sharesJa({ nameJa, classes }: TransitMunicipality): readonly string[] {
  const parts = classes
    .filter(({ people }) => people > 0)
    .map(({ id, shareJa }) => `${CLASS_PLACES_JA[id]}が ${shareJa}`)
  return parts.length === 0
    ? []
    : [`${nameJa}に住む人を、どこに住むかで分けると、${parts.join('・')}です。`]
}

/** まちの色のわけ。オレンジの無いまちなら、そのわけ。 */
export function colorsOfTownJa(town: TransitMunicipality): readonly string[] {
  const [, whyJa = ''] = town.summaryJa
  return town.zeroReason === null
    ? sharesJa(town)
    : [`${town.nameJa}に、オレンジの場所はありません。${whyJa}`]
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
  return [[...lines, ...askByLineJa(town)].join(''), ...weekendSharesJa(town)].filter(
    (each) => each !== '',
  )
}

/** 路線ごとの曜日の本数は、路線の名前で聞ける（例には、番号ではなく名前のある路線を出す）。 */
function askByLineJa(town: TransitMunicipality): readonly string[] {
  const line = exampleLineOf(town, ({ trips }) => trips.sunday !== null)
  return line === null
    ? []
    : [
        `路線ごとの平日・土曜・日曜の本数は、「${line}は日曜も来る？」のように、路線の名前で聞くと分かります。`,
      ]
}

/** 1 路線だけの場所のうち、土曜・日曜に 1 本も来ない所に住む人の割合。 */
function weekendSharesJa({ oneLine }: TransitMunicipality): readonly string[] {
  const { trips } = oneLine
  if (trips === null) return []
  return [
    `${weekendScopeJa(oneLine)}日曜に 1 本も来ない所に住む人は ${trips.noSunday.shareJa}、土曜に 1 本も来ない所に住む人は ${afterShare(trips.noSaturday.shareJa, 'です。')}`,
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

/** 予約制の交通と、船で渡る島。公開データに乗り場の無いまちでは、0 人と言わずに、見つかっていないと言う。 */
export function bookedJa({ town }: TopicScene): readonly string[] {
  const aboutJa =
    '予約制の交通（デマンド交通・乗合タクシー）の乗り場や船の港が公開データで分かる所は、「予約制の乗り物か定期船がある」に分けています（まちの地図の薄いオレンジの所です）。'
  const booked = town?.classes.find(({ id }) => id === 'booked')
  if (town === null || booked === undefined) return [aboutJa]
  return booked.people === 0
    ? [
        `${town.nameJa}では、公開データで分かる予約制の乗り場や船の港は、見つかっていません。公開データに無いだけかもしれないので、市町村の案内で確かめてください。`,
      ]
    : [
        `${aboutJa}${town.nameJa}で、予約制の乗り物か定期船のある場所に住む人は ${booked.peopleJa}（人口の ${booked.shareJa}）です。`,
      ]
}

/** 前とくらべて、どうか。くらべられるのは、全国の、日曜に来ない所の割合だけ。 */
export function sinceJa({ nation }: TopicScene): readonly string[] {
  return [
    'バスが 1 路線だけの場所に住む人が、前より増えたか減ったかは、数えていません（いまの時刻表で数えた数だけです）。',
    `前とくらべて分かるのは、全国の、日曜に来ない所の割合です。全国の${nation.changes.since2010.noSunday.textJa}`,
  ]
}

/** まちどうしの順位。 */
export function rankingJa({ town }: TopicScene): readonly string[] {
  return [
    'まちどうし・会社どうしの順位は出していません。路線の分け方が会社によって違い、順位にすると誤りになるためです。',
    ...(town === null
      ? ['見たいまちの名前を言うと、そのまちの数をお答えします。']
      : town.summaryJa.slice(0, 1)),
  ]
}

/** 「◯ 人に 1 人」と言ってよい範囲（「1 人に 1 人」「471 人に 1 人」とは言わない）と、割合とのずれの許し。 */
const ONE_IN = { min: 2, max: 50, slack: 0.04 } as const

/** 1 路線だけの場所に住む人の、人口に占める割合（「人口の 9%、およそ 11 人に 1 人」）。 */
function oneInHowMany({ population, oneLine }: TransitMunicipality | TransitNation): string {
  const { share, shareJa } = oneLine
  const people = Math.round(population / oneLine.people)
  const isClose = Math.abs(1 / people - share) <= ONE_IN.slack
  return people >= ONE_IN.min && people <= ONE_IN.max && isClose
    ? `人口の ${shareJa}、およそ ${people} 人に 1 人です。`
    : `人口の ${afterShare(shareJa, 'です。')}`
}

/** 何人に 1 人か。 */
export function oneInJa({ town, nation }: TopicScene): readonly string[] {
  const nationJa = `バスが 1 路線だけの場所に住む人は、全国では${oneInHowMany(nation)}`
  return town === null || town.oneLine.people === 0
    ? [nationJa]
    : [`バスが 1 路線だけの場所に住む人は、${town.nameJa}では${oneInHowMany(town)}`, nationJa]
}

/** 全国とくらべて。 */
export function againstNationJa({ town, nation }: TopicScene): readonly string[] {
  return town === null
    ? []
    : [
        `バスが 1 路線だけの場所に住む人は、${town.nameJa}では人口の ${town.oneLine.shareJa}、全国では人口の ${afterShare(nation.oneLine.shareJa, 'です。')}`,
      ]
}

/** 合併する前の町や村。 */
export const MERGED_JA: readonly string[] = [
  '合併する前の町や村の名前が、地区の名前の頭に付いていれば（釧路市の「阿寒町」など）、その名前で聞くと、まとめて見られます。',
  'それ以外では、合併する前のまちごとの合計は出していません。',
]

/** 一覧に無い地区。 */
export const UNLISTED_JA: readonly string[] = [
  '地区の一覧に載っているのは、バスが 1 路線だけの場所のある地区だけです。',
  '駅の近く・2 路線以上のバスが来る所・予約制の乗り物か定期船のある所・バス停の見つからない所だけの地区は、載っていません（まちの地図の色で分かります）。',
]

/** 歩いて行けるバス停の見つからない場所。地区ごとの数は出していない。 */
export function noStopJa({ town }: TopicScene): readonly string[] {
  const found = town?.classes.find(({ id }) => id === 'none')
  if (town === null || found === undefined) return []
  return [
    `${town.nameJa}で、歩いて行けるバス停が見つからない場所に住む人は ${found.peopleJa}（人口の ${found.shareJa}）です。まちの地図の灰色の所です。`,
    '地区ごとの数と、75 歳以上の数は、バスが 1 路線だけの場所についてだけ出しています。',
  ]
}

/** よしあしを聞かれたとき（「車なしで暮らせるか」「バスが便利かどうか」）：決められないことと、どんな所に住む人が多いか。 */
export function undecidedJa(aboutJa: string): (scene: TopicScene) => readonly string[] {
  const unsureJa = `${aboutJa}は、この数だけでは決められません。`
  return ({ town }) =>
    town === null
      ? [`${unsureJa}まちの名前を言うと、駅やバス停まで歩ける人の割合をお答えします。`]
      : [`${unsureJa}${sharesJa(town).join('')}`, ...leaderLineJa('mostTrips', town.districts)]
}

/** 条件でまちを探すことは、できない。 */
export const FIND_TOWNS_JA: readonly string[] = [
  '人口や割合の条件で、まちを探したり、並べたりすることはできません。バスの画面の全国の地図で、オレンジの濃い所ほど、バスが 1 路線だけの場所に住む人の割合が高い所です。そこを押すか、まちの名前を言うと、そのまちの数が分かります。',
]

/** 市区町村の名前の入れ方（読みがなでは探せない）。 */
export const TYPE_IN_KANJI_JA: readonly string[] = [
  '市区町村の名前は、漢字で入れてください。ひらがなやローマ字では、候補が出ません。',
]

/** 山のほうに住む人。 */
export const MOUNTAIN_JA: readonly string[] = [
  '山の中でも、人の住む所なら数えています。山か平地かは分けていないので、地区の名前で聞くと、そこに住む人の数と、来るバスが分かります。',
]

/** 自分の家や地区のこと。どこかは分からないので、聞き方を言う。 */
export function myPlaceJa({ town }: TopicScene): readonly string[] {
  const example = town?.districts[0]?.nameJa
  return [
    example === undefined
      ? '市区町村と地区の名前を言うと、そこに来る路線と平日の本数をお答えします。'
      : `地区の名前を言うと、そこに来る路線と平日の本数をお答えします（「${example}に来るバスは？」のように）。`,
    '家や建物のまわりのことは、ふだんの地図でその場所を押してから「ここに来るバスは？」と聞くと分かります。',
  ]
}

/** まちの名前を入れても、画面が変わらないとき。 */
export const NOT_OPENING_JA: readonly string[] = [
  '「自分のまちで見る」に市区町村の名前を漢字で入れると、下に候補が出ます。候補か「見る」を押すと、そのまちが開きます。',
  '候補が出ないときは、「島田市」のように、終わりの「市」や「町」まで入れてみてください。全国の地図を押しても、まちを開けます。',
]

/** 画面の使い方。 */
export const HOW_TO_USE_JA: readonly string[] = [
  'まちを開くには、「自分のまちで見る」に市区町村の名前を入れて候補を押すか、全国の地図を押します。',
  'まちを開くと、バスが 1 路線だけの地区の一覧が出ます。地区の名前を押すと、地図がそこへ寄ります。',
  'この欄では、「75 歳以上の割合が高い順に並べて」のように、言葉で頼めます。国の調査の下調べ用に、候補の一覧の下書きも作れます。',
]

/** この地図で分かること。 */
export const WHAT_IS_THIS_JA: readonly string[] = [
  '駅は遠く、歩いて行けるバスが 1 路線だけの場所に、何人が住んでいるかを見る地図です。',
  'まちを開くと、地区ごとに、来るバスの路線・平日の本数・住んでいる人の数・75 歳以上の割合が分かります。',
  '発車の時刻や、学校・病院への行き方は分かりません。',
]

/** AI のしていること。 */
export const ROLE_OF_AI_JA: readonly string[] = [
  'AI は、質問を読んで、地図と同じデータから答えます。言葉で条件を付けて地区を絞ったり、候補の一覧の下書きを作ったりできます。',
  '数は、公開データを決まった手順で数えたもので、AI が作った数ではありません。',
]

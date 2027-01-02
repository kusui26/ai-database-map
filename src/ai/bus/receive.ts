/**
 * `/api/chat` に届いた質問が、バスの質問か（2027-01-01・PR-4）。バスの質問なら、答えるのに要るものをそろえる。
 *
 * 画面が同送するもの：バスの画面（`/bus`）を開いているか・開いているまち・選んでいる駅か地点。ふだんの地図の質問は、バスの言葉があるとき
 * だけバスの質問にする（`question.ts`）。
 */

import { stationByGrp } from '@/db/queries'
import { MAP_POINT_LABEL_JA, mapPointFromTuple } from '@/shared/map-point'
import { MAX_INPUT_CHARS } from '../client'
import { type BusSpot } from './context'
import { knownPresetOf } from './presets'
import { asksAboutBus } from './question'

/** 質問と一緒に届いた、画面の様子。 */
export type ReceivedSituation = {
  /** バスの画面を開いていれば、開いているまち（全国なら null）。開いていなければ undefined。 */
  readonly bus?: { readonly municipality: string | null } | undefined
  readonly selectedGrp?: string | undefined
  readonly selectedPoint?: readonly number[] | undefined
}

/** 会話の中の発話。 */
type Spoken = { readonly role: string; readonly text: string }

/** 駅か地点を選んでいるか（選んでいるあいだは、バスの画面でも、その場所の話として読む）。 */
export function hasSelection({ selectedGrp, selectedPoint }: ReceivedSituation): boolean {
  return (selectedGrp !== undefined && selectedGrp !== '') || selectedPoint !== undefined
}

/**
 * 決まった質問の中の名前を、どのまちの中で読むか（開いているまち）。駅か地点を選んでいるあいだは、その場所のあるまちになるが、ここでは
 * まだ分からないので null（まちの名前そのものだけを読む）。
 */
function readingTown(situation: ReceivedSituation): string | null {
  return hasSelection(situation) ? null : (situation.bus?.municipality ?? null)
}

/** AI を使わずに答えられる質問か（AI の回数の上限に数えない）。確かめられなければ、AI の質問として数える。 */
export async function isPresetQuestion(
  question: string,
  situation: ReceivedSituation,
): Promise<boolean> {
  return knownPresetOf(question, readingTown(situation)).then(
    (preset) => preset !== null,
    () => false,
  )
}

/** 見分けに読む発話の数（新しいものから）。これより前のやりとりは、いまの質問の読み方を変えない。 */
const READ_UTTERANCES = 30

/**
 * 最後の質問が、バスの質問か。1 つ前の質問がバスの質問なら、続きの短い質問と、答えの下の候補（決まった質問）もバスの質問とみる——
 * 候補には「バス」と書いていないものがある（「島田市で、日曜に 1 本も来ない地区は？」）。発話は、入力欄の上限までを読む（送られてくる会話は
 * 長さを選べるので、そのままでは長い文の見分けでサーバが止まる）。
 */
export async function isBusQuestion(
  conversation: readonly Spoken[],
  situation: ReceivedSituation,
): Promise<boolean> {
  const onBusScreen = situation.bus !== undefined && !hasSelection(situation)
  const isBus = async (text: string, afterBusAnswer: boolean): Promise<boolean> =>
    asksAboutBus(text, { onBusScreen, afterBusAnswer }) ||
    (afterBusAnswer && (await isPresetQuestion(text, situation)))
  return conversation
    .filter(({ role }) => role === 'user')
    .slice(-READ_UTTERANCES)
    .map(({ text }) => text.slice(0, MAX_INPUT_CHARS))
    .reduce(async (before, text) => isBus(text, await before), Promise.resolve(false))
}

/** 選んでいる駅か地点（読めなければ null＝場所なしで答える）。 */
export async function spotOf({
  selectedGrp,
  selectedPoint,
}: ReceivedSituation): Promise<BusSpot | null> {
  if (selectedGrp !== undefined && selectedGrp !== '') {
    const station = await stationByGrp(selectedGrp).catch(() => null)
    return station === null
      ? null
      : { nameJa: `${station.stationName}駅`, lon: station.lon, lat: station.lat }
  }
  const point = selectedPoint === undefined ? null : mapPointFromTuple(selectedPoint)
  return point === null ? null : { nameJa: MAP_POINT_LABEL_JA, ...point }
}

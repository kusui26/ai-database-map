'use client'

/**
 * サジェストチップ（plan_fable §2.4）。会話開始後は文脈追従の候補、駅選択中は「その駅」を掘り下げる候補
 * （駅名は不要な汎用表現でクリック→送信）。地図で地点を選んでいる間は「この場所」の候補（2026-12・②-2）。
 *
 * **会話がまだ無く、駅も選んでいないときは出さない**（2026-12・`docs/261128_fix_PLAN_app_description.md` §6.3）。
 * そのときの最初の画面は、ひとこと＋できること 4 つのボタン（`guide/GuideWelcome.tsx`）が担う——以前ここにあった
 * 最初の 4 問（東京駅の人口推移・亀有駅の浸水・神奈川県の乗降・品川駅）は、データの例であって、何ができるかを言っていなかった。
 *
 * **最初の画面（会話の前）は、ボタンが聞く質問をチップに重ねない**（2026-12-19・`docs/261219_user_feedback_chat_station_bug.md` §6）。
 * 駅を選んでいればボタンが「この駅の水害リスクは？」を聞くので、チップからは外す（地点も同じ）。会話が始まれば全部に戻る。
 *
 * ⚠ **災害の問いを必ず 1 つ入れる。** AI は災害に答えられる（`getHazardAtPoint` ほか）のに、
 * サジェストが人口・地価・バスだけだった頃は**そもそも聞かれなかった**。
 * 「何が聞けるか」を示すのがこのチップの役目なので、答えられることは出す（最初の画面は、できることの `hazard` のボタンが担う）。
 */

import { type FocusEvent } from 'react'
import { cn } from '@/lib/utils'
import { type BusPresetId, busQuestionJa } from '@/shared/bus-questions'
import { jobQuestionsJa } from '@/shared/guide'
import { type SelectionSubject } from '@/shared/selection-subject'

// 駅選択中の掘り下げ（「この駅」はサーバの地図文脈が選択駅に解決＝P8e）。
const AFTER_STATION: readonly string[] = [
  'この駅の人口推移は？',
  'この駅の地価の推移は？',
  'この駅の水害リスクは？',
  'この駅の近くの避難場所は？',
  'この駅のバス停の数は？',
  'この駅の事業所数は？',
  'この駅の従業者数は？',
  '半径5kmで詳しく',
]

/**
 * 地図で選んだ地点の掘り下げ（「この場所」はサーバの地図文脈が選んだ地点に解決・2026-12・
 * `docs/261128_fix_PLAN_app_description.md` §7.2 ②-2）。**地点で答えられること**だけを出す：災害・避難場所・近くの駅と、
 * 地点の周りの人口（エリアの要約の「選んだ地点」・2026-12-09・`docs/261208_PLAN_point_area.md` §7.3）。地価・バス停などは
 * 駅のまわりの値しか無い（地点では PR-6）ので、それを思わせる候補は出さない。
 */
export const AFTER_POINT: readonly string[] = [
  'この場所の周りの人口は？',
  'この場所の水害リスクは？',
  'この場所の近くの避難場所は？',
  'この場所に近い駅は？',
]

/** バスの画面の候補（2027-01-01・PR-4）。どれも決まった質問で、AI を使わずにすぐ答えが出る。 */
const AFTER_BUS_TOWN: readonly BusPresetId[] = ['districts', 'draft', 'outlook', 'method']
const AFTER_BUS_NATION: readonly BusPresetId[] = ['nation', 'nationSunday', 'method']

const AFTER_GENERAL: readonly string[] = [
  '全国で人口が増えた駅ランキング',
  '千葉県で地価が上がった駅は？',
  'いま警報は出ていますか？',
]

/** いつもの候補：駅・地点を選んでいる間は会話の有無に依らず掘り下げ（選んですぐ「ポチポチ」探索できる・P8e）、会話後は文脈の候補。 */
function usualChips(subject: SelectionSubject, hasMessages: boolean): readonly string[] {
  if (subject === 'station') return AFTER_STATION
  if (subject === 'point') return AFTER_POINT
  return hasMessages ? AFTER_GENERAL : []
}

/** バスの画面で、まちを開いているか、全国か。 */
export type BusChipScreen = 'town' | 'nation'

/**
 * 出すチップ。**直前の答えに候補があればそれ**（アプリの案内のあとの、できること 4 つの質問・サーバが決める・
 * 2026-12・`docs/261128_fix_PLAN_app_description.md` §6.4）。無ければいつもの候補。会話の前は、最初の画面のボタンが聞く質問を除く。
 */
export function chipsFor(
  subject: SelectionSubject,
  hasMessages: boolean,
  answerSuggestions: readonly string[] = [],
  busScreen: BusChipScreen | null = null,
): readonly string[] {
  if (answerSuggestions.length > 0) return answerSuggestions
  // バスの画面の最初の画面では、質問のボタンが同じことを聞くので、候補は出さない。
  if (busScreen !== null && subject === 'none') {
    const ids = busScreen === 'town' ? AFTER_BUS_TOWN : AFTER_BUS_NATION
    return hasMessages ? ids.map((id) => busQuestionJa(id)) : []
  }
  const chips = usualChips(subject, hasMessages)
  if (hasMessages) return chips
  const askedByButtons = new Set(jobQuestionsJa(subject))
  return chips.filter((chip) => !askedByButtons.has(chip))
}

/**
 * 直前の答えの候補のうち、いま出せるもの（2026-12-19・261219 §7）。候補は、質問を送ったときの選択に合わせてサーバが作る
 * （駅を選んでいれば「この駅…」、何も選んでいなければ駅名の入った例）。そのあと選択が変わったら（駅を外した・駅や地点を
 * 選んだ）出さず、いつもの候補に戻す——選んでいない駅について「この駅…」を聞かせない・選んでいる駅と別の駅の例を押させない。
 * バスの画面でも同じ：答えのあとにまちを移ったら（`sameTown` が false）、前のまちに合わせた候補は出さない（2027-01-01・PR-4）。
 */
export function liveAnswerSuggestions(
  suggestions: readonly string[],
  askedSubject: SelectionSubject,
  subject: SelectionSubject,
  sameTown = true,
): readonly string[] {
  return sameTown && askedSubject === subject ? suggestions : []
}

/**
 * 1 段のチップにキーボードで移ったら、チップ全体を段の中に見せる（2026-12-20・
 * `docs/261219_user_feedback_chat_station_bug.md` §18）。Chrome は少しでも見えているチップへ焦点が移っても送らず、
 * 320×640 では焦点のチップが 23px しか見えないことがあった。指やマウスで押したときは送らない——押す途中で段が
 * 動くと、離した所が別のチップになり、押せないことがある。
 */
function revealKeyboardFocus(event: FocusEvent<HTMLButtonElement>): void {
  if (!event.currentTarget.matches(':focus-visible')) return
  event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

export function SuggestionChips({
  subject,
  hasMessages,
  answerSuggestions,
  busScreen,
  onPick,
  disabled,
  oneRow,
}: {
  /** 地図でいま選んでいるもの（チャットが地図の選択から決める）。 */
  subject: SelectionSubject
  /** バスの画面なら、まちか全国か（ふだんの地図では null）。 */
  busScreen: BusChipScreen | null
  hasMessages: boolean
  /** 直前の答えに付いてきた候補のうち、いま出せるもの（`liveAnswerSuggestions`・無ければ空）。 */
  answerSuggestions: readonly string[]
  onPick: (text: string) => void
  /**
   * 回答を待っている間は押せなくする。**消さない**——消すとスレッドの枠が伸び縮みして、
   * 回答の末尾が隠れる（2026-10-01 実測：602→464px・`docs/261001_fix_user_feedback_ui.md` §3.2）。
   */
  disabled: boolean
  /**
   * 1 段に並べ、指で横に送るか（携帯＝チャットが下のシートのとき・2026-12-20・
   * `docs/261219_user_feedback_chat_station_bug.md` §18）。折り返すと、駅を選んだときの 7 つが 4〜6 段になり、背の低い
   * 携帯ではチャットの最初の画面（ひとこと＋ボタン 4 つ）が 97〜226px に押し込まれていた。広い画面は折り返す（今のまま）。
   */
  oneRow: boolean
}) {
  const chips = chipsFor(subject, hasMessages, answerSuggestions, busScreen)
  if (chips.length === 0) return null

  return (
    <div
      className={cn(
        'flex gap-1.5',
        // 1 段：下の欄の横の余白（px-3）まで広げ、送るとチップが画面の端まで流れる。右の端は 1rem で薄くし、続きがあると
        // 分かるようにする（320px では 2 つでちょうど埋まり、3 つめが覗かない）。右の余白はその 1rem＋焦点の輪（4px）にし、
        // 送りきった最後のチップは薄くしない。上下の 4px は焦点の輪（2px＋間 2px）が切れないため。端まで送っても、その先
        // （Chrome では前のページへ戻る身ぶり）に送りを渡さない。
        oneRow
          ? '-mx-3 overflow-x-auto overscroll-x-contain py-1 pr-5 pl-3 [mask-image:linear-gradient(to_right,black_calc(100%-1rem),transparent)]'
          : 'flex-wrap',
      )}
    >
      {chips.map((chip) => (
        <button
          key={chip}
          type="button"
          onClick={() => onPick(chip)}
          onFocus={oneRow ? revealKeyboardFocus : undefined}
          disabled={disabled}
          className={cn(
            'rounded-full bg-slate-100 px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors enabled:hover:bg-indigo-50 enabled:hover:text-indigo-700 disabled:cursor-not-allowed disabled:opacity-50',
            // 1 段：縮めず、中で折り返さない。キーボードで見せるときは 20px あけ、焦点の輪（4px）が右の端の薄いところ（1rem）に
            // かからないようにする
            oneRow && 'shrink-0 scroll-mx-5 whitespace-nowrap',
          )}
        >
          {chip}
        </button>
      ))}
    </div>
  )
}

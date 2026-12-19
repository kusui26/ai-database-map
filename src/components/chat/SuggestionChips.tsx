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

/**
 * 出すチップ。**直前の答えに候補があればそれ**（アプリの案内のあとの、できること 4 つの質問・サーバが決める・
 * 2026-12・`docs/261128_fix_PLAN_app_description.md` §6.4）。無ければいつもの候補。会話の前は、最初の画面のボタンが聞く質問を除く。
 */
export function chipsFor(
  subject: SelectionSubject,
  hasMessages: boolean,
  answerSuggestions: readonly string[] = [],
): readonly string[] {
  if (answerSuggestions.length > 0) return answerSuggestions
  const chips = usualChips(subject, hasMessages)
  if (hasMessages) return chips
  const askedByButtons = new Set(jobQuestionsJa(subject))
  return chips.filter((chip) => !askedByButtons.has(chip))
}

/**
 * 直前の答えの候補のうち、いま出せるもの（2026-12-19・261219 §7）。候補は、質問を送ったときの選択に合わせてサーバが作る
 * （駅を選んでいれば「この駅…」、何も選んでいなければ駅名の入った例）。そのあと選択が変わったら（駅を外した・駅や地点を
 * 選んだ）出さず、いつもの候補に戻す——選んでいない駅について「この駅…」を聞かせない・選んでいる駅と別の駅の例を押させない。
 */
export function liveAnswerSuggestions(
  suggestions: readonly string[],
  askedSubject: SelectionSubject,
  subject: SelectionSubject,
): readonly string[] {
  return askedSubject === subject ? suggestions : []
}

export function SuggestionChips({
  subject,
  hasMessages,
  answerSuggestions,
  onPick,
  disabled,
}: {
  /** 地図でいま選んでいるもの（チャットが地図の選択から決める）。 */
  subject: SelectionSubject
  hasMessages: boolean
  /** 直前の答えに付いてきた候補のうち、いま出せるもの（`liveAnswerSuggestions`・無ければ空）。 */
  answerSuggestions: readonly string[]
  onPick: (text: string) => void
  /**
   * 回答を待っている間は押せなくする。**消さない**——消すとスレッドの枠が伸び縮みして、
   * 回答の末尾が隠れる（2026-10-01 実測：602→464px・`docs/261001_fix_user_feedback_ui.md` §3.2）。
   */
  disabled: boolean
}) {
  const chips = chipsFor(subject, hasMessages, answerSuggestions)
  if (chips.length === 0) return null

  return (
    <div className="flex flex-wrap gap-1.5">
      {chips.map((chip) => (
        <button
          key={chip}
          type="button"
          onClick={() => onPick(chip)}
          disabled={disabled}
          className="rounded-full bg-slate-100 px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors enabled:hover:bg-indigo-50 enabled:hover:text-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {chip}
        </button>
      ))}
    </div>
  )
}

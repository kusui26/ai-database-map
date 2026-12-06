'use client'

/**
 * サジェストチップ（plan_fable §2.4）。会話開始後は文脈追従の候補、駅選択中は「その駅」を掘り下げる候補
 * （駅名は不要な汎用表現でクリック→送信）。
 *
 * **会話がまだ無く、駅も選んでいないときは出さない**（2026-12・`docs/261128_fix_PLAN_app_description.md` §6.3）。
 * そのときの最初の画面は、ひとこと＋できること 4 つのボタン（`guide/GuideWelcome.tsx`）が担う——以前ここにあった
 * 最初の 4 問（東京駅の人口推移・亀有駅の浸水・神奈川県の乗降・品川駅）は、データの例であって、何ができるかを言っていなかった。
 *
 * ⚠ **災害の問いを必ず 1 つ入れる。** AI は災害に答えられる（`getHazardAtPoint` ほか）のに、
 * サジェストが人口・地価・バスだけだった頃は**そもそも聞かれなかった**。
 * 「何が聞けるか」を示すのがこのチップの役目なので、答えられることは出す（最初の画面は、できることの `hazard` のボタンが担う）。
 */

import { useMapUrlState } from '@/components/map/useMapUrlState'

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

const AFTER_GENERAL: readonly string[] = [
  '全国で人口が増えた駅ランキング',
  '千葉県で地価が上がった駅は？',
  'いま警報は出ていますか？',
]

/**
 * 出すチップ。**直前の答えに候補があればそれ**（アプリの案内のあとの、できること 4 つの代表の質問・サーバが決める・
 * 2026-12・`docs/261128_fix_PLAN_app_description.md` §6.4）。無ければ、駅選択中は会話の有無に依らず掘り下げ
 * （選んですぐ「ポチポチ」探索できる・P8e）、会話後は文脈の候補。
 */
export function chipsFor(
  stationSelected: boolean,
  hasMessages: boolean,
  answerSuggestions: readonly string[] = [],
): readonly string[] {
  if (answerSuggestions.length > 0) return answerSuggestions
  if (stationSelected) return AFTER_STATION
  return hasMessages ? AFTER_GENERAL : []
}

export function SuggestionChips({
  hasMessages,
  answerSuggestions,
  onPick,
  disabled,
}: {
  hasMessages: boolean
  /** 直前の答えに付いてきた候補（`data-suggestions`・無ければ空）。 */
  answerSuggestions: readonly string[]
  onPick: (text: string) => void
  /**
   * 回答を待っている間は押せなくする。**消さない**——消すとスレッドの枠が伸び縮みして、
   * 回答の末尾が隠れる（2026-10-01 実測：602→464px・`docs/261001_fix_user_feedback_ui.md` §3.2）。
   */
  disabled: boolean
}) {
  const { grp } = useMapUrlState()
  const chips = chipsFor(grp !== null, hasMessages, answerSuggestions)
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

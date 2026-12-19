/**
 * 携帯の初回の案内（`GuideHint.tsx`）を出すかどうかと、「もう出さない」の記憶（純関数と保存）。
 *
 * ## いつ出すか（`docs/261128_fix_PLAN_app_description.md` §6.3・D-5）
 *
 * 携帯ではチャットが閉じた状態で始まり、何をするアプリかの手がかりが画面に無かった（名前も出ない・道具は記号だけ・計画 §2.1）。
 * そこで**最初の 1 回だけ**、地図の下に小さな案内（ひとことの短い形＋できること 4 つのボタン）を出す。ほかのものが開いている
 * とき（チャット・駅の詳細・地図で選んだ地点・図・駅の色分け・現在地・災害の警戒中）は出さない——案内がそれを隠すか、
 * それより大事なものがある。
 *
 * **駅か地点を一度選んだら、その訪問では出さない**（閉じたあとも・2026-12-20・`docs/261219_user_feedback_chat_station_bug.md`
 * §4.2）。選んだ人はもう地図を使い始めていて、閉じたあとの地図はその場所のあたりのまま。そこへ例の質問（亀有…）を出すと、
 * 見ていた場所と食い違う。図・色分け・現在地・警戒中は数えない（主語が無いので、閉じればまた出す）。選んだことは
 * ブラウザに覚えない——次の訪問では、選ぶまでは出る。
 *
 * ## いつ覚えるか
 *
 * 閉じた（×）・できることを押した・AI のチャットを開いた、のどれか。チャットの最初の画面は同じ中身（ひとことと
 * できること 4 つ）を出すので、チャットを開いたら案内の役目は済んでいる。記憶は便利のためのもので、読めない・書けない
 * 端末では「覚えていない」に倒す（その端末では、閉じるまで次の訪問でも出る。壊れはしない）。
 */

import { type KeyValueStorage } from '@/lib/browser-storage'

/** この端末に覚えるときのキー（アプリ名で名前空間を切る・`detailTab.ts` と同じ流儀）。 */
export const GUIDE_HINT_STORAGE_KEY = 'ai-database-map:guide-hint'

/** 覚えている値（キーがあって、この値なら「もう出さない」）。 */
const DONE_VALUE = 'done'

/** 案内を出すかどうかを決める状態。 */
export type GuideHintState = {
  /** 携帯の幅（640px 未満）か。広い画面はチャットが最初から開いていて、同じ中身が出ている。 */
  readonly phone: boolean
  /** もう出さない（覚えている・この訪問で閉じた・押した）か。 */
  readonly done: boolean
  /** この訪問で駅か地点を選んだ（いまは閉じていても）か。ブラウザには覚えない（`nextSelectedThisVisit`）。 */
  readonly selectedThisVisit: boolean
  readonly chatOpen: boolean
  readonly stationSelected: boolean
  /** 地図で地点を選んでいる（地点のカードが下を覆う・2026-12・②-2）か。 */
  readonly pointSelected: boolean
  readonly figureOpen: boolean
  /** 駅の色分けを見ている（共有リンク・AI の答え。凡例が下に出る）か。 */
  readonly coloring: boolean
  /** 現在地を見ている（現在地のパネルが下を覆う）か。 */
  readonly locating: boolean
  /** 災害の警戒中（いまの危険度を出している）か。案内より大事なものがある。 */
  readonly warning: boolean
}

/** 案内を出すか。携帯で、まだ済んでいなくて、この訪問で駅も地点も選んでおらず、ほかに何も開いていないときだけ。 */
export function guideHintVisible(state: GuideHintState): boolean {
  const busy = [
    state.chatOpen,
    state.stationSelected,
    state.pointSelected,
    state.figureOpen,
    state.coloring,
    state.locating,
    state.warning,
  ].some(Boolean)
  return state.phone && !state.done && !state.selectedThisVisit && !busy
}

/**
 * この訪問で駅か地点を選んだか（前の値と、いま選んでいるものから）。一度選べば、閉じても選んだまま。
 * 受け取るのは駅と地点だけ——図・色分け・現在地・警戒中は数えない。
 */
export function nextSelectedThisVisit(
  previous: boolean,
  now: Pick<GuideHintState, 'stationSelected' | 'pointSelected'>,
): boolean {
  return previous || now.stationSelected || now.pointSelected
}

/** 前の訪問で済ませたか。無い・知らない値・読めないときは false（＝まだ）。 */
export function readGuideHintDone(storage: KeyValueStorage | null): boolean {
  try {
    return storage?.getItem(GUIDE_HINT_STORAGE_KEY) === DONE_VALUE
  } catch {
    return false // 読めない端末（プライベートモードなど）は「覚えていない」と同じ
  }
}

/** 済んだことを覚える。書けなくても何もしない（この訪問では閉じたまま）。 */
export function rememberGuideHintDone(storage: KeyValueStorage | null): void {
  try {
    storage?.setItem(GUIDE_HINT_STORAGE_KEY, DONE_VALUE)
  } catch {
    // 容量超過・保存の拒否。記憶は便利のためだけのもので、失敗を利用者に見せる理由が無い。
  }
}

/**
 * 地図でいま選んでいるもの（駅・地点・なし）。最初の画面のボタン（できること 4 つ）・チップ・アプリの案内の答えのあとの候補が、
 * これで「何について聞くか」を決める（2026-12-19・`docs/261219_user_feedback_chat_station_bug.md` §5）。
 *
 * 駅と地点は同時に選ばない（`components/map/useMapUrlState.ts`）。両方あれば駅——サーバの地図文脈も駅を先に見る
 * （`/api/chat` の `resolvePointContext`）。
 */

export type SelectionSubject = 'none' | 'station' | 'point'

/** 地図の選択（駅の grp・地点を選んでいるか）→ 選んでいるもの。 */
export function selectionSubjectOf(grp: string | null, pointSelected: boolean): SelectionSubject {
  if (grp !== null) return 'station'
  return pointSelected ? 'point' : 'none'
}

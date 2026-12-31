/**
 * バスが 1 路線だけの場所：読むときの注意（どの応答にも添える・純関数・2026-12-31）。
 *
 * 言葉の決まり：数えているのは**住んでいる人**で、乗っている人ではない。「廃止」「頼っている」「足が無い」とは言わない。
 * 見つからないものは「無い」と言い切らず、「見つからない」と言う（公開データの抜けがある）。
 */

import { STATION_WALK_M, STOP_WALK_M } from '@/shared/transit'
import { distanceLabel } from '@/shared/constants'

/** 表がまだ空のとき（データを入れる前）の断り。 */
export const NOT_LOADED_JA = 'バスの時刻表から数えた値が、まだ入っていません。'

export const PEOPLE_NOTE_JA =
  '住んでいる人の数です。バスに乗っている人の数ではなく、廃止の予定を表すものでもありません。'

export const WALK_NOTE_JA = `歩いて行ける範囲は、250m のマスのまん中から直線で、駅まで ${distanceLabel(STATION_WALK_M)}・バス停まで ${distanceLabel(STOP_WALK_M)} としています。`

export const BOOKED_NOTE_JA = '予約制の交通と船は、公開データで分かるものだけを入れています。'

export const PROJECTION_NOTE_JA =
  '人の数は国の将来推計人口（R6）で、2030 年からの値は、いまの路線が 1 本も変わらなかったときの姿です。'

/** 時刻表の無い路線があるときだけ。 */
export const NATIONAL_LINES_NOTE_JA =
  '時刻表のオープンデータが見つからない路線は、国のデータ（2022 年度）の路線で数えています。本数は分かりません。'

/**
 * 全国の値の幅（路線の分け方で動く・`docs/transit_data.md` §3.2 の表。時刻表を取り直して表を計算し直したら、ここも替える）。
 * `peopleJa` は全国の値の書いた形（「約 1,100 万人」）。
 */
export function rangeNoteJa(peopleJa: string): string {
  return `何を「1 路線」と数えるかの決まりで、全国の値は約 970 万〜1,180 万人のあいだを動きます。「${peopleJa}」までの細かさで使ってください。`
}

/** 国の一覧表との違い。 */
export const OFFICIAL_NOTE_JA =
  '国の一覧表は、市区町村が「何らかの対応が要る」と考えた地区の届けで、距離だけで決めたものではありません。このアプリの数とは、数え方の考えが違います。'

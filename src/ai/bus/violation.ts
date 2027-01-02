/**
 * バスの答えの照合の型（2027-01-01・PR-4・`docs/transit_data.md` §12.4）。見るのは `check.ts`（入口）・`check-numbers.ts`（数）・
 * `check-claims.ts`（数でない主張）。
 */

import { type FactLine } from './facts'

export type AnswerLanguage = 'ja' | 'en'

export type CheckInput = {
  readonly answer: string
  readonly question: string
  readonly facts: readonly FactLine[]
  readonly language: AnswerLanguage
  /** 答えの下に、表か図を出すか（分からなければ省く）。 */
  readonly hasPanel?: boolean
  /** 地図で選んでいる場所の名前（「ここ」が指す所。その場所の値には、この名前が付いている）。 */
  readonly hereJa?: string | undefined
}

/** 合わなかったこと。`kind` は記録に、`detail` は何が合わなかったかに使う。 */
export type Violation = {
  readonly kind:
    | 'empty'
    /** 渡した値に無い数。 */
    | 'number'
    /** 別の地区・路線・まちの数。 */
    | 'subject'
    /** 別の年の数。 */
    | 'year'
    /** 別のもの（人口・75 歳以上・洪水・ふつうの人の数）の数。 */
    | 'measure'
    /** 1 路線だけの場所の人の数を、まち全体の人の数のように（地区の一部の人の数を、地区の全部のように）言う。 */
    | 'set'
    /** 別の曜日の数。 */
    | 'day'
    /** 言った条件（「平日 5 本以下」）の数ではない。 */
    | 'condition'
    /** 別の分け方（駅の近く・2 路線以上…）の数。 */
    | 'group'
    /** まちの数のように言った、全国の数。 */
    | 'nationwide'
    /** 増える・減るの向きが、数と逆。 */
    | 'trend'
    /** いちばんではない地区を、いちばんと言う。 */
    | 'leader'
    /** その地区に来ない路線。 */
    | 'line'
    /** 日曜に来る・来ないが、値と逆。 */
    | 'service'
    /** 数え方の説明が、渡したものと違う（「駅のまん中から測って」）。 */
    | 'method'
    /** 「分かりません」だけで、何が分からないのかも、代わりに分かることも言わない。 */
    | 'bare'
    /** 使わない言葉。 */
    | 'word'
    /** 国の一覧表の、片方だけ。 */
    | 'official'
    /** 渡していない路線の名前。 */
    | 'name'
    /** 地区の並べすぎ・「・」でつないだ長い列挙。 */
    | 'long'
    /** 出していない表や図のことを言う。 */
    | 'panel'
    /** 日本語の書き損じ。 */
    | 'glitch'
    /** 質問と違う言語。 */
    | 'language'
  readonly detail: string
}

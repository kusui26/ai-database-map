/**
 * Step2（AIネイティブ化）: ツール実行の「副産物」を集める型（純データ）。
 *
 * ツール（tools.ts）は domain の結果（StationDetail / RankingResponse / GrowthResponse）を
 * この Effect として収集し、assemble.ts が **既存の Panel ビルダで決定的に** GUI Chat Protocol へ
 * 変換する。LLM はパネルや数値を生成しない（＝幻覚しない）。数値・意味づけは domain が持つ。
 */

import { type AreaSummaryResponse } from '@/shared/area-summary'
import { type Category, type RadiusM } from '@/shared/constants'
import {
  type GrowthResponse,
  type HazardAlertsResponse,
  type HazardEscapeResponse,
  type HazardEvacuationResponse,
  type HazardPointResponse,
  type RankingResponse,
  type StationDetail,
  type StationProfile,
} from '@/shared/api'
import { type Panel } from '@/shared/protocol'

/** 駅詳細ツールの副産物（焦点カテゴリ・集約半径つき）。 */
export type StationDetailEffect = {
  readonly kind: 'stationDetail'
  readonly detail: StationDetail
  /** 焦点タブ（null＝乗降客の概要）。 */
  readonly category: Category | null
  readonly radiusM: RadiusM
}

/**
 * 駅周辺のプロフィールツールの副産物（2026-10-09 B4）。中身は共通 API（`/api/stations/[grp]/profile`）の応答そのもので、
 * 駅詳細の「概要」タブと同じパネルになる。
 */
export type StationProfileEffect = {
  readonly kind: 'stationProfile'
  readonly profile: StationProfile
}

/** ランキングツールの副産物。 */
export type RankingEffect = {
  readonly kind: 'ranking'
  readonly response: RankingResponse
  /** 信頼性の低い値を除外したか（応答には残らない。⤢ の条件に要る）。 */
  readonly excludeLowN: boolean
}

/** 散布（増減率比較）ツールの副産物。 */
export type GrowthEffect = {
  readonly kind: 'growth'
  readonly response: GrowthResponse
  /** 信頼性の低い値を除外したか（応答には除外した件数しか残らない。⤢ の条件に要る）。 */
  readonly excludeLowN: boolean
}

/**
 * 地点ハザードツールの副産物（`docs/260824_flood.md` §6.5）。
 * **意味づけ（危険度・行動・文言）はすべて応答が持っている**ので、ここは運ぶだけ。
 */
export type HazardPointEffect = {
  readonly kind: 'hazardPoint'
  readonly point: HazardPointResponse
}

/**
 * アラートツールの副産物（同 §8.4）。平時の `hazardPoint` とは**別の効果**にしてある——
 * 「もし起きたら」と「今」を混ぜると、片方しか出ていないときに誤読される（§7.4）。
 */
export type HazardAlertsEffect = {
  readonly kind: 'hazardAlerts'
  readonly alerts: HazardAlertsResponse
  /**
   * 市区町村の名前で引いたときに地図を寄せる先（区域の駅の範囲の真ん中・2026-10-15）。印は置かない——警報は区域に出る
   * もので、点を置くと「その点の話」に読める。地点で引いたときと、駅の無い町村は持たない。
   */
  readonly mapCenter?: { readonly lon: number; readonly lat: number } | null
}

/**
 * 避難先ツールの副産物（同 §8.5）。「その場所がどうか」（`hazardPoint`）でも
 * 「今どうなっているか」（`hazardAlerts`）でもなく、**どこへ行くか**の効果。
 */
export type EvacuationEffect = {
  readonly kind: 'evacuation'
  readonly evacuation: HazardEvacuationResponse
}

/**
 * 脱出方向ツールの副産物（同 §8.6）。「どこへ行くか」（`evacuation`）とは別で、
 * **どちらへ動けば区域を出られるか**の効果。混ぜると経路案内だと読まれる。
 */
export type EscapeEffect = {
  readonly kind: 'escape'
  readonly escape: HazardEscapeResponse
}

/**
 * エリアの要約ツールの副産物（2026-10-11 B5d）。中身は共通 API（`/api/areas/summary`）の応答そのもので、
 * パネル（要約・推移・内訳）と地図の色分け（`colorStations`）になる。
 */
export type AreaSummaryEffect = {
  readonly kind: 'areaSummary'
  readonly response: AreaSummaryResponse
}

/**
 * アプリの案内（`getAppGuide`・アプリのチャットだけ・2026-12・`docs/261128_fix_PLAN_app_description.md` §6.4）の副産物。
 * パネルも地図の操作も無く、答えのあとの候補（できること 4 つの代表の質問）だけを運ぶ（`assemble.ts` の `suggestionsFor`）。
 */
export type GuideEffect = {
  readonly kind: 'guide'
  readonly suggestionsJa: readonly string[]
}

/**
 * バスの質問の副産物（2027-01-01・PR-4・`docs/transit_data.md` §12）。表と図は、サーバが共通 API の値から作ったもの（`panel`）。
 * まちが決まっていれば、バスの地図でそのまちを開く。答えのあとの候補（チップ）も、サーバが決める。
 */
export type BusEffect = {
  readonly kind: 'bus'
  /** 答えたまち（市区町村コード）。全国と、まちの決まらない質問では null。 */
  readonly code: string | null
  /** 1 つの地区を聞かれたとき、地図で寄る地区。 */
  readonly districtJa: string | null
  readonly panel: Panel | null
  readonly suggestionsJa: readonly string[]
}

/** ツールが記録しうる副産物（assemble がパネル/地図操作に変換）。 */
export type ToolEffect =
  | StationDetailEffect
  | StationProfileEffect
  | AreaSummaryEffect
  | RankingEffect
  | GrowthEffect
  | HazardPointEffect
  | HazardAlertsEffect
  | EvacuationEffect
  | EscapeEffect
  | GuideEffect
  | BusEffect

/** ツール実行順に副産物を集める収集器（1 リクエストにつき 1 個・クロージャで共有）。 */
export type EffectCollector = {
  push(effect: ToolEffect): void
  /** 収集した副産物を取り出す（読み取り専用のスナップショット）。 */
  drain(): readonly ToolEffect[]
}

/**
 * 空の収集器を生成する。
 *
 * `onPush` を渡すと、ツールが成果を記録するたびに**その時点の全副産物**を通知する。
 * これにより、後段（LLM の本文生成）が中断・失敗しても、成功済みのツールぶんの
 * パネル/地図操作を先に届けられる（docs/260728_chat_scatter_plot_timeout_mitigation.md フェーズ1）。
 */
export function createCollector(
  onPush?: (effects: readonly ToolEffect[]) => void,
): EffectCollector {
  const effects: ToolEffect[] = []
  return {
    push: (effect) => {
      effects.push(effect)
      onPush?.([...effects])
    },
    drain: () => effects,
  }
}

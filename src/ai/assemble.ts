/**
 * ツール副産物 → GUI Chat Protocol（MapResponse）への組立（Step2・純関数）。
 *
 * パネル・地図操作は **既存の domain Panel ビルダ**（P5/P6 とクリックUIで共用）で決定的に作る。
 * LLM はどのツールを呼ぶか／文章だけを担い、数値やパネルは生成しない（幻覚しない・Zod 100% 通過）。
 * → 「クリックでも会話でも、同じ場所に同じ物が出る」（.claude/CLAUDE.md §2・architecture.md §4）。
 */

import { NO_COLORING, radiusLabel, type Category } from '@/shared/constants'
import { formatNumber, type MetricFormat } from '@/shared/format'
import {
  type AreaPromotion,
  type PanelPromotion,
  type PanelPromotions,
  type RankingPromotion,
} from '@/shared/promotion'
import { type GrowthResponse, type RankingResponse } from '@/shared/api'
import {
  type AreaSummaryCard,
  type AreaSummaryResponse,
  type AreaTotalLine,
} from '@/shared/area-summary'
import {
  type AreaSummaryPanel,
  type MapAction,
  type MapResponse,
  type Panel,
  type TrendChartPanel,
} from '@/shared/protocol'
import { MAX_ANSWER_SUGGESTIONS } from '@/shared/suggestions'
import { projectionStartJa, stackTotalAt, summaryXs, trendXs } from '@/shared/trend-stack'
import {
  busPanels,
  employeePanels,
  establishmentPanels,
  incomePanels,
  landPricePanels,
  paxTrendPanel,
  populationPanels,
  salesPanels,
  stationCardPanel,
  stationCardPanelOf,
} from '@/domain/stations/panels'
import { condoPanels } from '@/domain/stations/condo'
import { originColoringOfRanking } from '@/domain/style/origin'
import { stationProfilePanel } from '@/domain/profile/panel'
import { areaSummaryPanels } from '@/domain/area-summary/panel'
import { rankingPanel } from '@/domain/ranking/panel'
import { scatterPanel } from '@/domain/growth/panel'
import {
  escapeDirectionPanel,
  evacuationListPanel,
  hazardAlertCardPanel,
  hazardCardPanel,
} from '@/domain/hazard/panels'
import { hazardLayersToShow } from '@/domain/hazard/catalog'
import { isWarningMode, warningModeLayers } from '@/domain/hazard/warning-mode'
import {
  type AreaSummaryEffect,
  type BusEffect,
  type EscapeEffect,
  type EvacuationEffect,
  type GrowthEffect,
  type HazardAlertsEffect,
  type HazardPointEffect,
  type RankingEffect,
  type StationDetailEffect,
  type StationProfileEffect,
  type ToolEffect,
} from './types'

/** 地図ラベルが出るズーム（P4a と揃える）。 */
const DETAIL_ZOOM = 12
/** 市区町村の名前で引いた警報で、地図を寄せる縮尺（市全体が収まる程度・2026-10-15）。 */
const MUNICIPALITY_ZOOM = 11

/** パネルにチャット内インライン表示のヒントを付す（⤢ で drawer/modal へ昇格・§2.4）。 */
function inline(panel: Panel): Panel {
  return { ...panel, placement: 'inline' }
}

/** 焦点カテゴリ → 本文パネル（駅カードを除く）。population_forecast は人口タブに含む。 */
function categoryPanels(effect: StationDetailEffect): Panel[] {
  const { detail, category, radiusM } = effect
  const focus: Category | null = category
  switch (focus) {
    case null:
    case 'passenger':
      return [paxTrendPanel(detail, 'compact')]
    case 'population':
    case 'population_forecast':
      return populationPanels(detail, radiusM, 'compact')
    case 'income':
      return incomePanels(detail, radiusM, 'compact')
    case 'sales':
      return salesPanels(detail, radiusM, 'compact')
    case 'land_price':
      return landPricePanels(detail, radiusM, 'compact')
    case 'condo':
      return condoPanels(detail, 'compact')
    case 'bus':
      return busPanels(detail, radiusM, 'compact')
    case 'establishment':
      return establishmentPanels(detail, radiusM, 'compact')
    case 'employee':
      return employeePanels(detail, radiusM, 'compact')
  }
}

/** 駅詳細ツール → パネル（駅カード → 焦点カテゴリのチャート・すべて compact/inline）。 */
export function panelsForStationDetail(effect: StationDetailEffect): Panel[] {
  return [stationCardPanel(effect.detail, 'compact'), ...categoryPanels(effect)].map(inline)
}

/**
 * 駅周辺のプロフィールツール → パネル（駅カード → プロフィール・compact/inline）。
 * 駅カードを先頭に置くのは駅詳細と同じ形にするため——会話では 1 つのグループ（⤢ で駅詳細の「概要」タブ）になる。
 */
export function panelsForStationProfile(effect: StationProfileEffect): Panel[] {
  const { profile } = effect
  return [
    stationCardPanelOf(profile.station, 'compact'),
    stationProfilePanel(profile, 'compact'),
  ].map(inline)
}

/**
 * エリアの要約ツール → パネル（要約・推移・内訳の 3 つまで・compact/inline・2026-10-11 B5d）。
 * 画面のエリアの図（B5e）と同じ組み立て（`areaSummaryPanels`）を通す。
 */
export function panelsForAreaSummary(effect: AreaSummaryEffect): Panel[] {
  return areaSummaryPanels(effect.response, 'compact').map(inline)
}

/** ランキングツール → パネル（rankingTable・compact/inline）。 */
export function panelsForRanking(effect: RankingEffect): Panel[] {
  return [inline(rankingPanel(effect.response, 'compact'))]
}

/** 散布ツール → パネル（scatter・compact/inline）。 */
export function panelsForGrowth(effect: GrowthEffect): Panel[] {
  return [inline(scatterPanel(effect.response, 'compact'))]
}

/** 地点ハザードツール → パネル（hazardCard・compact/inline）。 */
export function panelsForHazardPoint(effect: HazardPointEffect): Panel[] {
  return [inline(hazardCardPanel(effect.point, 'compact'))]
}

/** アラートツール → パネル（hazardCard・compact/inline）。 */
export function panelsForHazardAlerts(effect: HazardAlertsEffect): Panel[] {
  return [inline(hazardAlertCardPanel(effect.alerts, 'compact'))]
}

/** 避難先ツール → パネル（evacuationList・compact/inline）。 */
export function panelsForEvacuation(effect: EvacuationEffect): Panel[] {
  return [inline(evacuationListPanel(effect.evacuation, 'compact'))]
}

/** 脱出方向ツール → パネル（escapeDirection・compact/inline）。 */
export function panelsForEscape(effect: EscapeEffect): Panel[] {
  return [inline(escapeDirectionPanel(effect.escape, 'compact'))]
}

/** バスの質問 → パネル（サーバが作った表か図・compact/inline。無ければ空）。 */
export function panelsForBus(effect: BusEffect): Panel[] {
  return effect.panel === null ? [] : [inline(effect.panel)]
}

/** 副産物 → パネル。 */
function panelsFor(effect: ToolEffect): Panel[] {
  switch (effect.kind) {
    case 'stationDetail':
      return panelsForStationDetail(effect)
    case 'stationProfile':
      return panelsForStationProfile(effect)
    case 'areaSummary':
      return panelsForAreaSummary(effect)
    case 'ranking':
      return panelsForRanking(effect)
    case 'growth':
      return panelsForGrowth(effect)
    case 'hazardPoint':
      return panelsForHazardPoint(effect)
    case 'hazardAlerts':
      return panelsForHazardAlerts(effect)
    case 'evacuation':
      return panelsForEvacuation(effect)
    case 'escape':
      return panelsForEscape(effect)
    case 'bus':
      return panelsForBus(effect)
    case 'guide':
      // アプリの案内はパネルを作らない（答えの文と、答えのあとの候補だけ・`suggestionsFor`）。
      return []
  }
}

/**
 * 警報をどこに出すか。地点で引いたら地点に印、市区町村の名前で引いたら区域へ寄せるだけ（印は置かない・2026-10-15）、
 * 名前で場所を決められなかったら地図は動かさない。
 */
function alertsWhereActions(effect: HazardAlertsEffect): MapAction[] {
  const { point } = effect.alerts
  if (point !== null) {
    return [{ type: 'showPoint', lon: point.lon, lat: point.lat, labelJa: point.placeJa }]
  }
  const center = effect.mapCenter ?? null
  return center === null
    ? []
    : [{ type: 'flyTo', lon: center.lon, lat: center.lat, zoom: MUNICIPALITY_ZOOM }]
}

/**
 * 順位表 → 地図操作。起点の駅から N m だけで絞り、値の範囲か近い順を使った順位表は、「よく行く場所にする」と同じ色分け
 * （起点の印・同心円・札・上限より高い駅の白い輪）を開く（2026-12-12・不動産 PR-5・`domain/style/origin.ts`）。ほかは上位の駅を
 * 強調する（今までどおり）。色分けには上位の強調を重ねない——一覧の駅は札とチャットの表で読める。
 */
function rankingMapActions(response: RankingResponse): MapAction[] {
  const coloring = originColoringOfRanking(response)
  if (coloring !== null) return [{ type: 'colorStations', ...coloring }]
  const grps = response.rows.map((row) => row.grp)
  return grps.length > 0 ? [{ type: 'highlightStations', grps }] : []
}

/** 副産物 → 地図操作（詳細＝flyTo＋選択／ランキング＝上位をハイライトか起点の色分け）。 */
export function mapActionsForEffect(effect: ToolEffect): MapAction[] {
  switch (effect.kind) {
    case 'stationDetail': {
      const s = effect.detail.station
      return [
        { type: 'flyTo', lon: s.lon, lat: s.lat, zoom: DETAIL_ZOOM },
        { type: 'selectStation', grp: s.grp, radiusM: effect.radiusM },
      ]
    }
    case 'stationProfile': {
      // 駅詳細と同じく、駅へ寄って選ぶ（半径も合わせる＝「概要」タブがその半径で開く）。
      const { station, radiusM } = effect.profile
      return [
        { type: 'flyTo', lon: station.lon, lat: station.lat, zoom: DETAIL_ZOOM },
        { type: 'selectStation', grp: station.grp, radiusM },
      ]
    }
    case 'areaSummary': {
      // エリアの駅を色分けする（地図はその駅の範囲へ自分で寄せる・B5c）。色分けしなかった（駅が少ない・
      // colorBy:none）ときは送らない——前の色分けを消さず、していない色分けを地図に出さない。
      const { coloring } = effect.response
      return coloring === null
        ? []
        : [{ type: 'colorStations', metricKey: coloring.metricKey, areas: coloring.areas }]
    }
    case 'ranking':
      return rankingMapActions(effect.response)
    case 'growth':
      return []
    case 'hazardPoint': {
      // 地点を指したうえで、**当たったレイヤを地図に出す**——
      // 文章とカードだけでは「どこがどう危ないか」が地図に現れない（§6.5）。
      const { point } = effect
      const layers = hazardLayersToShow(point.hazards.map((item) => item.layerKey))
      return [
        {
          type: 'showPoint',
          lon: point.point.lon,
          lat: point.point.lat,
          labelJa: point.point.placeJa,
        },
        // 出すものが無いときは**送らない**。空配列は「すべて消す」の意味なので（§6.4）、
        // 該当ゼロの地点を聞いただけで、利用者が自分で点けたレイヤを消してしまう。
        ...(layers.length > 0 ? [{ type: 'setHazardLayers' as const, layers: [...layers] }] : []),
      ]
    }
    case 'hazardAlerts': {
      // 地点を指したうえで、**いまの危険度の面（キキクル）と想定区域**を出す（§6.5）。
      // 出すレイヤは警戒モードの UI と**同じドメイン関数**が決める——
      // チャットで聞いたときと画面で警戒モードに入ったときで、地図が違ったら混乱する。
      const { alertLevel, warnings, floodForecasts } = effect.alerts
      const layers = isWarningMode(alertLevel)
        ? warningModeLayers(warnings, floodForecasts.length > 0)
        : []
      return [
        ...alertsWhereActions(effect),
        // 空配列は「すべて消す」の意味なので、出すものが無いときは送らない（§6.4）。
        ...(layers.length > 0 ? [{ type: 'setHazardLayers' as const, layers: [...layers] }] : []),
      ]
    }
    case 'escape': {
      // 起点と、区域の外に出る目標のセルを置く。**線は引かない**——
      // 経路ではないので、道順に見える表現をしない（§8.6）。
      const { point, direction, forDisasterJa } = effect.escape
      return [
        { type: 'showPoint', lon: point.lon, lat: point.lat, labelJa: point.placeJa },
        ...(direction === null
          ? []
          : [
              {
                type: 'highlightPoints' as const,
                points: [
                  {
                    lon: direction.lon,
                    lat: direction.lat,
                    labelJa: `${forDisasterJa}の外（${direction.bearingJa}へ${direction.distanceJa}）`,
                  },
                ],
              },
            ]),
      ]
    }
    case 'evacuation': {
      // 起点（今いる場所）と行き先（候補）を**別の印**で置く。
      // 同じ印にすると「どこからどこへ」が読めない（§8.5）。
      const { point, sites } = effect.evacuation
      return [
        { type: 'showPoint', lon: point.lon, lat: point.lat, labelJa: point.placeJa },
        ...(sites.length === 0
          ? []
          : [
              {
                type: 'highlightPoints' as const,
                points: sites.map((site) => ({
                  lon: site.lon,
                  lat: site.lat,
                  labelJa: site.nameJa,
                })),
              },
            ]),
      ]
    }
    case 'bus':
      // 答えたまちを、バスの地図で開く（ふだんの地図では、受け手が何もしない）。
      return effect.code === null
        ? []
        : [{ type: 'showMunicipality', code: effect.code, districtJa: effect.districtJa }]
    case 'guide':
      // アプリの案内は地図を動かさない（利用者が見ている地図をそのままにする）。
      return []
  }
}

/** ターンの終わり方（本文が空のときの言い換えを決める）。 */
export type ChatOutcome = 'ok' | 'aborted' | 'failed'

/** 本文が空のまま終わったときの代替文（純関数）。 */
const FALLBACK_TEXT: Readonly<Record<ChatOutcome, { withPanels: string; withoutPanels: string }>> =
  {
    ok: {
      withPanels: '地図とグラフを表示しました。',
      withoutPanels: 'うまく取得できませんでした。指標や地域を変えて、もう一度お試しください。',
    },
    aborted: {
      withPanels: '地図とグラフを表示しました（説明の生成は時間内に終わりませんでした）。',
      withoutPanels: '時間内に取得できませんでした。もう一度お試しください。',
    },
    failed: {
      withPanels: '地図とグラフを表示しました（説明の生成に失敗しました）。',
      withoutPanels: 'うまく取得できませんでした。時間をおいて再度お試しください。',
    },
  }

/**
 * LLM 本文が空でも「無言の応答」にしないための文を決める（純関数）。
 *
 * 中断（45s abort）・エラー（429 等）・ステップ上限のいずれで終わっても、
 * ユーザーには必ず状況が伝わるようにする（同上ドキュメント フェーズ1）。
 */
export function textOrFallback(
  text: string,
  panelCount: number,
  outcome: ChatOutcome = 'ok',
): string {
  const trimmed = text.trim()
  if (trimmed.length > 0) return trimmed
  const fallback = FALLBACK_TEXT[outcome]
  return panelCount > 0 ? fallback.withPanels : fallback.withoutPanels
}

/** 図の応答 → ⤢ の絞り込み（ランキング・散布で同じ・路線は路線コード・起点は grp と半径）。 */
function promotionFilters(
  response: RankingResponse | GrowthResponse,
  excludeLowN: boolean,
): Omit<RankingPromotion, 'kind' | 'metricKey' | 'order' | keyof RankingRangePromotion> {
  const { prefectures, operators, routes, routeTypes, lines, municipality, bbox, near } = response
  return {
    prefectures,
    operators,
    routes,
    routeTypes,
    lines: lines.map((line) => line.lineCd),
    municipality: municipality ?? '',
    bbox,
    near: near === null ? null : { grp: near.grp, radiusM: near.radiusM },
    excludeLowN,
  }
}

/** ⤢ の条件のうち、順位表だけが持つ値の範囲と近い順・地図が主役の印。 */
type RankingRangePromotion = Pick<RankingPromotion, 'min' | 'max' | 'sort' | 'mapFirst'>

/**
 * 順位表 → ⤢ の値の範囲と近い順（使ったときだけ・2026-12-12・不動産 PR-5）と、地図に「よく行く場所」の色分けを開いた印
 * （`mapFirst`＝キャンバスへ自動で開かない・地図の操作と同じ判定 `originColoringOfRanking`）。使わない順位表の条件は以前と同じ形。
 */
function rankingRangePromotion(response: RankingResponse): RankingRangePromotion {
  const { bounds } = response
  return {
    ...(bounds === undefined ? {} : { min: bounds.min, max: bounds.max }),
    ...(response.sort === 'distance' ? { sort: response.sort } : {}),
    ...(originColoringOfRanking(response) === null ? {} : { mapFirst: true as const }),
  }
}

/**
 * エリアの要約 → ⤢ の条件（エリアの図・2026-10-15 B5e）。エリアは応答の正規の形、色分けはサーバが決めた指標
 * （既定でも key を載せる）。色分けしなかった（`colorBy:none`）なら `none`——開いた図も同じく色分けしない。
 */
function areaPromotionOf(response: AreaSummaryResponse): AreaPromotion {
  return {
    kind: 'area',
    areas: response.areas.map((area) => area.ref),
    radiusM: response.radiusM,
    colorBy: response.legend?.metricKey ?? NO_COLORING,
  }
}

/**
 * 副産物 → ⤢ の条件。**図を生んだ条件そのもの**（ツールの応答・焦点カテゴリ）から作る。
 * 画面が推し量らない——同じ指標の図が 2 つあっても、それぞれが自分の条件を持つ（`shared/promotion.ts`）。
 * ハザード系は昇格しない（null）。
 */
function promotionOf(effect: ToolEffect): PanelPromotion | null {
  switch (effect.kind) {
    case 'stationDetail':
      return { kind: 'detail', grp: effect.detail.station.grp, category: effect.category }
    case 'stationProfile':
      return { kind: 'detail', grp: effect.profile.station.grp, category: null, tab: 'overview' }
    case 'ranking': {
      const { metric, order } = effect.response
      const filters = promotionFilters(effect.response, effect.excludeLowN)
      const range = rankingRangePromotion(effect.response)
      return { kind: 'ranking', metricKey: metric.key, order, ...filters, ...range }
    }
    case 'growth': {
      const { x, y } = effect.response
      const filters = promotionFilters(effect.response, effect.excludeLowN)
      return { kind: 'scatter', xKey: x.key, yKey: y.key, ...filters }
    }
    case 'areaSummary':
      return areaPromotionOf(effect.response)
    // 種類を足したら、ここで昇格させるかを決める（列挙しておけば型検査が漏れを捕まえる）。
    case 'hazardPoint':
    case 'hazardAlerts':
    case 'evacuation':
    case 'escape':
    case 'bus':
    case 'guide':
      return null
  }
}

/**
 * 答えのあとに出す候補（チップ・2026-12・`docs/261128_fix_PLAN_app_description.md` §6.4）。アプリの案内のとき（できること 4 つの代表の
 * 質問）と、バスの質問のとき（続けて聞けること・2027-01-01）。画面がツールの呼び出しから推し量らないよう、副産物からサーバが決める
 * （⤢ の条件 `promotionsFor` と同じ考え方）。無ければ空（画面はいつもの候補を出す）。重なりは 1 つにまとめる。
 */
export function suggestionsFor(effects: readonly ToolEffect[]): readonly string[] {
  const all = effects.flatMap((effect) =>
    effect.kind === 'guide' || effect.kind === 'bus' ? effect.suggestionsJa : [],
  )
  return [...new Set(all)].slice(0, MAX_ANSWER_SUGGESTIONS)
}

/** 名前で場所を決められなかった警報（地点も区域も無い・カードは「調べていません」と注意書き）。 */
function isUnlocatedAlerts(effect: ToolEffect): boolean {
  return (
    effect.kind === 'hazardAlerts' && effect.alerts.point === null && effect.alerts.area === null
  )
}

/**
 * 画面に出す副産物（2026-10-15）。名前で場所を決められなかった警報のカードは、同じ回答で場所の決まった警報があれば
 * 出さない（モデルが呼び直して引けた）。決まらないままなら最後の 1 枚だけ——何度呼び直しても、注意書きのカードは 1 枚。
 * パネル（`assemble`）と ⤢ の条件（`promotionsFor`）の両方がここを通るので、並びはずれない。
 */
export function shownEffects(effects: readonly ToolEffect[]): readonly ToolEffect[] {
  const located = effects.some(
    (effect) => effect.kind === 'hazardAlerts' && !isUnlocatedAlerts(effect),
  )
  const last = effects.findLastIndex(isUnlocatedAlerts)
  return effects.filter(
    (effect, index) => !isUnlocatedAlerts(effect) || (!located && index === last),
  )
}

/**
 * パネルと**同じ並び**の ⤢ の条件。副産物ごとに、先頭パネル（駅カード・順位表・散布）にだけ条件を付け、
 * 残り（駅詳細の本文のグラフなど）は null。`assemble` と同じ順に副産物を並べるので、添字でそのまま対応する。
 */
export function promotionsFor(effects: readonly ToolEffect[]): PanelPromotions {
  return shownEffects(effects).flatMap((effect) =>
    panelsFor(effect).map((_panel, index) => (index === 0 ? promotionOf(effect) : null)),
  )
}

/**
 * ツール副産物と LLM 本文から MapResponse を組み立てる（Zod で 100% 通過する構造）。
 * ツールを 1 つも呼ばなかった場合でも、本文だけの妥当な応答になる。
 */
export function assemble(effects: readonly ToolEffect[], text: string): MapResponse {
  const panels: Panel[] = []
  const mapActions: MapAction[] = []
  for (const effect of shownEffects(effects)) {
    panels.push(...panelsFor(effect))
    mapActions.push(...mapActionsForEffect(effect))
  }
  const trimmed = text.trim()
  const messages = trimmed.length > 0 ? [{ role: 'assistant' as const, text: trimmed }] : []
  return { messages, mapActions, panels }
}

// --- LLM 向けの要約（パネルと同じ数値を投影＝文章とパネルがズレない） ------

type LinePoint = { readonly x: number; readonly y: number | null; readonly note?: string }
type ValuedPoint = { readonly x: number; readonly y: number; readonly note?: string }

/** 端点 1 つ（「2026年 6,430」・点の補足があれば「（76件・平均築25.3年）」を添える）。 */
function endpointText(point: ValuedPoint, format: MetricFormat | null): string {
  const value = `${point.x}年 ${formatNumber(point.y, format)}`
  return point.note === undefined ? value : `${value}（${point.note}）`
}

/**
 * 最後の点だけ補足がある（作り方がほかの年と違う＝2025 年の人口）ときは、1 つ前の点の値も補足に入れる（「1 つ前の 2020年は 4,248」）。
 * 端点だけでは直近の向きが見えず、30 年で増えて直近の 5 年で減った駅（東京駅：3,239 → 4,248 → 4,027 人）を「増加傾向」と言った。
 * 端点の並びに足す（1995 → 2020 → 2025）と、今度は 2020 年をいまの人口として答えた——最後の値は、いつも端点に置く（2026-12-24 の評価）。
 */
function withPointBefore(
  last: ValuedPoint,
  before: ValuedPoint | undefined,
  format: MetricFormat | null,
): ValuedPoint {
  if (last.note === undefined || before === undefined || before.note !== undefined) return last
  return {
    ...last,
    note: `1 つ前の ${before.x}年は ${formatNumber(before.y, format)}・${last.note}`,
  }
}

/** 折れ線の端点（最初と最後の有効値）を「年 値」に整形。 */
function endpoints(points: readonly LinePoint[], format: MetricFormat | null): string {
  const valid = points.filter((point): point is ValuedPoint => point.y !== null)
  const first = valid[0]
  const last = valid.at(-1)
  if (first === undefined || last === undefined) return '—'
  const head = endpointText(first, format)
  if (last.x === first.x) return head
  // 点が 2 つなら、1 つ前の点は最初の点（もう書いてある）
  const before = valid.length > 2 ? valid.at(-2) : undefined
  return `${head} → ${endpointText(withPointBefore(last, before, format), format)}`
}

const nonEmpty = (part: string): boolean => part.length > 0

/** 点に補足（`note`）のある図か（中古マンション・2026-12-10・2025 年の人口・2026-12-23）。 */
const hasPointNotes = (panel: TrendChartPanel): boolean =>
  panel.series.some((series) => series.points.some((point) => point.note !== undefined))

/**
 * 折れ線の要約（最初の系列の端点）。点に補足のある図は、**系列ごとに名前・端点・補足**を書く——中古マンションは 2 つの情報の
 * 線と今の値（両方の取引の平均）が別の数で、最初の線だけでは今の値と取り違える。件数と平均築年数も点ごとに違う。
 *
 * 推計の線（破線）は、補足のある図でも書かない（前から渡していない）。人口の推移は 2 つの版の推計を重ねて見比べる図で、古い
 * H30 推計の 2050 年の値が、答えに使う R6 推計の 2050 年（年齢別の人口の要約）と並ぶと取り違える（2026-12-23）。
 */
function lineBody(panel: TrendChartPanel): string {
  if (hasPointNotes(panel)) {
    return panel.series
      .filter((series) => series.dashed !== true)
      .map((series) => `${series.label} ${endpoints(series.points, panel.format)}`)
      .join('・')
  }
  const series = panel.series[0]
  return series === undefined ? '—' : endpoints(series.points, panel.format)
}

/**
 * 積み上げの要約（2026-11-25・計画書 261122 §7.4）。2 つの年（推計のある図は最後の実績の年 → 最後の年、無ければ最初 → 最後）の
 * 合計と区分ごとの値、推計の始まり。以前は最初の系列だけを渡していた——売上は小売だけで合計に見え、人口は推計を言えなかった。
 * 数は画面と同じ（合計は宣言された `totals`・`shared/trend-stack.ts`）。
 */
function stackedBody(panel: TrendChartPanel): string {
  const xs = summaryXs(panel, trendXs(panel))
  if (xs.length === 0) return '—'
  const span = (valueAt: (x: number) => number | null): string =>
    xs.map((x) => formatNumber(valueAt(x), panel.format)).join(' → ')
  const notes = [
    panel.unit === null || panel.unit === '%' ? null : panel.unit,
    projectionStartJa(panel),
  ].filter((note): note is string => note !== null)
  const head = `${xs.join('年 → ')}年${notes.length === 0 ? '' : `（${notes.join('・')}）`}`
  const parts = [
    `合計 ${span((x) => stackTotalAt(panel, x))}`,
    ...panel.series.map(
      (series) => `${series.label} ${span((x) => series.points.find((p) => p.x === x)?.y ?? null)}`,
    ),
  ]
  return `${head} ${parts.join('・')}`
}

/** 区域の値 1 系統（見出しの文に年と増減が入っている・作り方とその断り・推計の山・当たり具合を添える）。 */
function areaTotalText(total: AreaTotalLine): string {
  const extras = [
    total.noteJa,
    total.peak === null ? null : `推計の山 ${total.peak.year}年`,
    total.accuracy?.textJa ?? null,
  ].filter((extra): extra is string => extra !== null)
  const tail = extras.length === 0 ? '' : `（${extras.join('・')}）`
  return `${total.labelJa} ${total.headlineJa}［${total.methodJa}］${tail}`
}

/** エリア 1 つ（区域の値・出せない値・駅の周りの中央値。駅の周りはエリア全体の値ではないと書く）。 */
function areaCardText(card: AreaSummaryCard): string {
  const stations = card.stations.stats.map(
    (stat) => `${stat.labelJa}（${stat.periodJa}）中央値 ${stat.medianJa}`,
  )
  const around = `駅の周り（${radiusLabel(card.stations.radiusM)}圏・エリア全体の値ではない）`
  return [
    `${card.labelJa}（${card.kindJa}・駅 ${card.stationCount}）`,
    card.totals.map(areaTotalText).join('、'),
    card.unavailableJa.length === 0 ? '' : `出せない値: ${card.unavailableJa.join(' ')}`,
    stations.length === 0 ? '' : `${around}: ${stations.join('、')}`,
  ]
    .filter(nonEmpty)
    .join(' ｜ ')
}

/** エリアの要約（エリアごとの行・比べる表・色分け。サーバが作った文のまま渡し、LLM に計算させない）。 */
function areaSummaryText(panel: AreaSummaryPanel): string {
  const rows = panel.comparison?.rows ?? []
  const comparison = rows.map((row) => `${row.labelJa} ${row.cells.join(' / ')}`).join('、')
  const legend = panel.legend
  const coloring =
    legend === null
      ? ''
      : (legend.reasonJa ?? `地図の色分け: ${legend.titleJa}。${legend.meaningJa ?? ''}`)
  return [
    `${panel.title}:`,
    ...panel.areas.map(areaCardText),
    comparison === '' ? '' : `比較: ${comparison}`,
    coloring,
  ]
    .filter(nonEmpty)
    .join('\n')
}

/** 1 パネル → 1 行のコンパクト要約（数値はパネルと同一）。 */
function summarizePanel(panel: Panel): string {
  switch (panel.type) {
    case 'stationCard': {
      const ops = panel.operators === null ? '' : `／${panel.operators}`
      const pax = panel.paxLatest === null ? '—' : `${formatNumber(panel.paxLatest, 'int')}人/日`
      return `駅: ${panel.stationName}（${panel.prefecture}${ops}）最新乗降 ${pax}`
    }
    case 'trendChart': {
      const body = panel.stacked === true ? stackedBody(panel) : lineBody(panel)
      const stats = panel.stats?.map((stat) => `${stat.label} ${stat.value}`).join('・') ?? ''
      const flags = panel.flags.map((flag) => `⚠${flag.label}`).join('・')
      return [`${panel.title}: ${body}`, stats, flags]
        .filter((part) => part.length > 0)
        .join(' ｜ ')
    }
    case 'statTable': {
      const rows = panel.rows.map((row) => `${row.label} ${row.value}`).join('・')
      return `${panel.title}: ${rows.length > 0 ? rows : '—'}`
    }
    case 'barChart': {
      const bars = panel.bars.map((bar) => `${bar.label} ${bar.formatted}`).join('・')
      return `${panel.title}: ${bars.length > 0 ? bars : '—'}`
    }
    case 'rankingTable': {
      const shown = panel.rows.slice(0, 5)
      const top = shown
        .map(
          (row) =>
            `${row.rank}位 ${row.name} ${row.formatted}${row.flagged ? '⚠' : ''}${row.noticed === true ? '※' : ''}`,
        )
        .join('、')
      const noticed = shown.some((row) => row.noticed === true) && panel.noticeJa !== undefined
      return `${panel.title}: ${top}${noticed ? ` ｜ ${panel.noticeJa}` : ''}`
    }
    case 'scatter':
      return `${panel.title}: ${panel.points.length}駅・${panel.clusterCount}クラスタ（${panel.xLabel}×${panel.yLabel}）`
    case 'hazardCard': {
      // 危険度・結論・行動はサーバが決めた文字列をそのまま渡す（LLM に判断させない）。
      const items = panel.items.map((item) => `${item.labelJa} ${item.valueJa}`).join('・')
      const evacuation = panel.evacuation === null ? '' : `／${panel.evacuation}`
      return `${panel.placeJa}: ${panel.headlineJa}（${panel.level}${evacuation}）${items}`
    }
    case 'evacuationList': {
      // 行き先はサーバが選び順まで決めている。LLM は説明するだけでよい。
      const items = panel.items
        .map(
          (item, index) =>
            `${index + 1}. ${item.nameJa}（${item.bearingJa}へ${item.distanceJa}・${item.hazardAreaJa}${item.hazardAreaDetailJa === null ? '' : `／${item.hazardAreaDetailJa}`}）`,
        )
        .join('、')
      return `${panel.placeJa}の${panel.siteKindJa}（${panel.forDisasterJa}）: ${panel.headlineJa} ${items}`
    }
    case 'escapeDirection': {
      // 方向はサーバが決めている。**「移動してください」に言い換えさせない**ため、
      // 見出しと限界をそのまま渡す（§8.6）。
      const where =
        panel.direction === null
          ? '方向は出せませんでした'
          : `${panel.direction.bearingJa}へ${panel.direction.distanceJa}`
      return `${panel.placeJa}（${panel.forDisasterJa}の外へ）: ${where}。${panel.headlineJa}`
    }
    case 'stationProfile': {
      // 位置・性格はサーバが決めた文字列のまま渡す（LLM に順位や型を作らせない）。
      const items = panel.sections
        .flatMap((section) => section.items)
        .map((item) => {
          const where = item.positions.map((each) => `${each.scopeJa}${each.shareJa}`).join('・')
          const flag = item.flagged ? '⚠' : ''
          return `${item.labelJa} ${item.valueJa}${flag}${where === '' ? '' : `（${where}）`}`
        })
        .join('、')
      return `${panel.title}: ${panel.character.labelJa}（${panel.character.basisJa}）｜${items}`
    }
    case 'areaSummary':
      return areaSummaryText(panel)
    case 'busDistricts':
      return `${panel.title}: ${panel.rows.map((row) => `${row.nameJa} ${row.reasonJa}`).join('、')}`
    case 'markdown':
      return panel.body
  }
}

/** パネル群 → LLM 向けのコンパクト要約（ツール結果の本文）。 */
export function summarizePanels(panels: readonly Panel[]): string {
  return panels.map(summarizePanel).join('\n')
}

/**
 * src/ai/assemble：ツール副産物 → MapResponse の決定的組立（純関数・DB/LLM 不要）。
 * P8a 受け入れの要：組み立てた MapResponse が **必ず** mapResponseSchema を通ること
 * （パネルは domain ビルダ由来＝LLM は生成しない）＋ 地図操作・要約の正しさ。
 */

import { describe, expect, it } from 'vitest'
import { type StationRow } from '@/shared/api'
import { buildStationDetail } from '@/domain/stations/presenter'
import { buildRanking, type RankRawRow } from '@/domain/ranking/presenter'
import { buildGrowth, type ScatterRow } from '@/domain/growth/presenter'
import { mapResponseSchema, panelSchema } from '@/shared/protocol'
import { panelPromotionsSchema } from '@/shared/promotion'
import {
  assemble,
  mapActionsForEffect,
  promotionsFor,
  panelsForGrowth,
  panelsForHazardPoint,
  panelsForRanking,
  panelsForStationDetail,
  suggestionsFor,
  summarizePanels,
  textOrFallback,
} from '@/ai/assemble'
import { pointHazard } from '@/domain/hazard/point'
import { hazardLayersWithPointAnswer } from '@/domain/hazard/catalog'
import { type GuideEffect, type HazardPointEffect } from '@/ai/types'
import { panelFixture, stackedTrendFixture } from './fixtures/panels'
import { KOSUGI_1KM, KOSUGI_STATION, KOSUGI_VALUES_1KM, ageRowsOf } from './fixtures/age-structure'
import {
  createCollector,
  type GrowthEffect,
  type RankingEffect,
  type StationDetailEffect,
  type ToolEffect,
} from '@/ai/types'

const station: StationRow = {
  grp: '東京#0',
  stationName: '東京',
  label: '東京',
  searchLabel: '東京（東京都）',
  prefecture: '東京都',
  municipality: '千代田区',
  lon: 139.767,
  lat: 35.681,
  nOp: 3,
  operators: '東日本旅客鉄道・東京地下鉄・東海旅客鉄道',
  paxLatest: 1262604,
  lpNearUse: '商業地',
  levelComplete: true,
}

const values = new Map<string, number>([
  ['pax_2011', 920144],
  ['pax_2024', 1262604],
  ['rate_yoy', 7.3],
  ['rate_covid', -5.7],
  ['flag_yoy', 0],
  ['flag_covid', 1],
  ['pop_2015_1km', 90000],
  ['pop_2020_1km', 95000],
  ['pop_gr_2020_2015_1km', 5.5],
  ['pop_lowbase_2015_1km', 0],
])

const detail = buildStationDetail(station, values)

const popEffect: StationDetailEffect = {
  kind: 'stationDetail',
  detail,
  category: 'population',
  radiusM: 1000,
}
const paxEffect: StationDetailEffect = {
  kind: 'stationDetail',
  detail,
  category: null,
  radiusM: 1000,
}

const rankRows: RankRawRow[] = [
  {
    grp: '流山おおたかの森#0',
    stationName: '流山おおたかの森',
    prefecture: '千葉県',
    value: 12.3,
    flagValue: 0,
    rank: 1,
  },
  {
    grp: '柏の葉キャンパス#0',
    stationName: '柏の葉キャンパス',
    prefecture: '千葉県',
    value: 10.1,
    flagValue: 1,
    rank: 2,
  },
]
const rankingEffect: RankingEffect = {
  kind: 'ranking',
  response: buildRanking('pop_gr_2020_2015_1km', ['千葉県'], 'desc', rankRows, 2, 0),
  excludeLowN: false,
}

const valueRows: ScatterRow[] = [
  { grp: 'A#0', stationName: 'A駅', x: 5, y: -3, xFlag: null, yFlag: null },
  { grp: 'B#0', stationName: 'B駅', x: 8, y: -6, xFlag: null, yFlag: null },
]
const growthEffect: GrowthEffect = {
  kind: 'growth',
  response: buildGrowth(valueRows, 'pop_gr_2020_2015_2km', 'rate_covid', { prefectures: [] }),
  excludeLowN: false,
}

/** 年齢別の人口のある駅（武蔵小杉・1km 圏）の人口タブ（2026-11-25）。 */
const kosugiEffect: StationDetailEffect = {
  kind: 'stationDetail',
  detail: buildStationDetail(
    KOSUGI_STATION,
    new Map(Object.entries(KOSUGI_VALUES_1KM)),
    ageRowsOf(1000, KOSUGI_1KM),
  ),
  category: 'population',
  radiusM: 1000,
}

describe('panelsForStationDetail', () => {
  it('駅カード → 焦点カテゴリのパネル（人口＝人口の推移 → 人口増減率の表。表は畳む＝D-5）', () => {
    const panels = panelsForStationDetail(popEffect)
    expect(panels.map((panel) => panel.type)).toEqual(['stationCard', 'trendChart', 'statTable'])
  })

  it('年齢別の人口のある駅は、人口の推移 → 年齢別の人口 → 人口増減率の表（畳む）', () => {
    const panels = panelsForStationDetail(kosugiEffect)
    expect(panels.map((panel) => panel.type)).toEqual([
      'stationCard',
      'trendChart',
      'trendChart',
      'statTable',
    ])
    expect(panels[2]?.type === 'trendChart' ? panels[2].title : '').toBe('年齢別の人口（1km圏）')
    expect(panels[3]?.type === 'statTable' ? panels[3].folded : undefined).toBe(true)
    expect(panels.every((panel) => panel.size === 'compact')).toBe(true)
  })

  it('畳んだ人口増減率の表も AI の要約に残る（増減率を自分で計算させない・main と同じ値）', () => {
    expect(summarizePanels(panelsForStationDetail(popEffect))).toContain(
      '人口増減率: 2015→2020 +5.5%',
    )
    expect(summarizePanels(panelsForStationDetail(kosugiEffect))).toContain(
      '人口増減率: 2015→2020 +11.6%',
    )
  })

  it('すべて compact / inline（チャット内表示・⤢で昇格）', () => {
    for (const panel of panelsForStationDetail(popEffect)) {
      expect(panel.size).toBe('compact')
      expect(panel.placement).toBe('inline')
    }
  })

  it('category 省略（null）＝乗降客の概要：カード → 推移チャート', () => {
    expect(panelsForStationDetail(paxEffect).map((panel) => panel.type)).toEqual([
      'stationCard',
      'trendChart',
    ])
  })

  it('全パネルが panelSchema を満たす', () => {
    for (const panel of panelsForStationDetail(popEffect)) {
      expect(panelSchema.safeParse(panel).success).toBe(true)
    }
  })
})

describe('mapActionsForEffect', () => {
  it('駅詳細＝flyTo（駅座標）＋selectStation（grp・半径）', () => {
    expect(mapActionsForEffect(popEffect)).toEqual([
      { type: 'flyTo', lon: 139.767, lat: 35.681, zoom: 12 },
      { type: 'selectStation', grp: '東京#0', radiusM: 1000 },
    ])
  })

  it('ランキング＝上位駅をハイライト', () => {
    expect(mapActionsForEffect(rankingEffect)).toEqual([
      { type: 'highlightStations', grps: ['流山おおたかの森#0', '柏の葉キャンパス#0'] },
    ])
  })

  it('散布＝地図操作なし', () => {
    expect(mapActionsForEffect(growthEffect)).toEqual([])
  })
})

describe('panelsForRanking / panelsForGrowth', () => {
  it('ランキング → rankingTable（compact/inline）', () => {
    const panels = panelsForRanking(rankingEffect)
    expect(panels).toHaveLength(1)
    expect(panels[0]?.type).toBe('rankingTable')
    expect(panels[0]?.placement).toBe('inline')
  })

  it('散布 → scatter（clusterCount つき）', () => {
    const panels = panelsForGrowth(growthEffect)
    expect(panels[0]?.type).toBe('scatter')
    if (panels[0]?.type === 'scatter') expect(panels[0].points.length).toBe(2)
  })
})

describe('assemble', () => {
  it('複数の副産物と本文から MapResponse を組み立て、必ず Zod を通る', () => {
    const response = assemble([popEffect, rankingEffect], '東京駅の人口推移と千葉県の順位です。')
    expect(mapResponseSchema.safeParse(response).success).toBe(true)
    expect(response.messages).toEqual([
      { role: 'assistant', text: '東京駅の人口推移と千葉県の順位です。' },
    ])
    // 駅詳細のパネル群 + ランキングのパネル
    expect(response.panels.map((panel) => panel.type)).toContain('stationCard')
    expect(response.panels.map((panel) => panel.type)).toContain('rankingTable')
    // 地図操作は flyTo + selectStation + highlightStations
    expect(response.mapActions.map((action) => action.type)).toEqual([
      'flyTo',
      'selectStation',
      'highlightStations',
    ])
  })

  it('ツールを呼ばない／本文空でも妥当な MapResponse（空配列）', () => {
    const empty = assemble([], '')
    expect(mapResponseSchema.safeParse(empty).success).toBe(true)
    expect(empty).toEqual({ messages: [], mapActions: [], panels: [] })
  })

  it('本文は trim され、空なら messages は空', () => {
    expect(assemble([], '   ').messages).toEqual([])
    expect(assemble([], '  こんにちは  ').messages).toEqual([
      { role: 'assistant', text: 'こんにちは' },
    ])
  })

  it('全ツール種を混在させても Zod を通る（純加算の描画パス）', () => {
    const response = assemble([paxEffect, rankingEffect, growthEffect], '結果です。')
    expect(mapResponseSchema.safeParse(response).success).toBe(true)
    expect(response.panels.map((panel) => panel.type)).toContain('scatter')
  })
})

/**
 * ⤢ の条件（data-promotions）。**図を生んだ副産物そのもの**から作る（画面は推し量らない）。
 * 以前は画面がツール呼び出しと照合していたので、同じ指標の図が 2 つあると、どちらも最初の呼び出しの
 * 条件で開いた（2026-09-26）。
 */
describe('promotionsFor（⤢ の条件・パネルと同じ並び）', () => {
  it('パネルと同じ数・同じ並びで、図の先頭パネルにだけ条件が付く', () => {
    const effects = [popEffect, rankingEffect, growthEffect]
    const panels = assemble(effects, '').panels
    const promotions = promotionsFor(effects)
    expect(promotions).toHaveLength(panels.length)
    expect(promotions.map((promotion) => promotion?.kind ?? null)).toEqual(
      panels.map((panel) =>
        panel.type === 'stationCard'
          ? 'detail'
          : panel.type === 'rankingTable'
            ? 'ranking'
            : panel.type === 'scatter'
              ? 'scatter'
              : null,
      ),
    )
    expect(() => panelPromotionsSchema.parse(promotions)).not.toThrow()
  })

  it('駅詳細：駅と焦点カテゴリ（本文のグラフには付けない）', () => {
    const [lead, ...body] = promotionsFor([popEffect])
    expect(lead).toEqual({ kind: 'detail', grp: station.grp, category: 'population' })
    expect(body.every((promotion) => promotion === null)).toBe(true)
    expect(promotionsFor([paxEffect])[0]).toEqual({
      kind: 'detail',
      grp: station.grp,
      category: null,
    })
  })

  it('ランキング：応答が持つ正規化済みの条件（種別は表示名でなくコード）', () => {
    const effect: RankingEffect = {
      kind: 'ranking',
      response: buildRanking('pop_gr_2020_2015_1km', ['千葉県'], 'asc', rankRows, 2, 0, {
        operators: ['東日本旅客鉄道'],
        routes: ['常磐線'],
        routeTypes: [2],
      }),
      excludeLowN: true,
    }
    expect(promotionsFor([effect])).toEqual([
      {
        kind: 'ranking',
        metricKey: 'pop_gr_2020_2015_1km',
        order: 'asc',
        prefectures: ['千葉県'],
        operators: ['東日本旅客鉄道'],
        routes: ['常磐線'],
        routeTypes: [2],
        lines: [],
        municipality: '',
        bbox: null,
        near: null,
        excludeLowN: true,
      },
    ])
  })

  it('路線（運行系統）は路線コードで載る——⤢ で開いた図も同じ駅の集合（2026-10-08 L3）', () => {
    const effect: RankingEffect = {
      kind: 'ranking',
      response: buildRanking('lp_near_price', [], 'desc', rankRows, 2, 0, {
        lines: [{ lineCd: 11302, name: 'JR山手線' }],
      }),
      excludeLowN: false,
    }
    expect(promotionsFor([effect])[0]).toMatchObject({
      kind: 'ranking',
      lines: [11302],
      routes: [],
    })
    const growth: GrowthEffect = {
      kind: 'growth',
      response: buildGrowth([], 'pop_gr_2020_2015_2km', 'rate_covid', {
        lines: [{ lineCd: 28010, name: '東京メトロ副都心線' }],
      }),
      excludeLowN: false,
    }
    expect(promotionsFor([growth])[0]).toMatchObject({ kind: 'scatter', lines: [28010] })
  })

  it('市区町村・範囲・起点の駅と半径も載る——⤢ で開いた図も同じ駅の集合（2026-10-08 B2）', () => {
    const area = {
      municipality: '横浜市',
      bbox: { west: 139.5, south: 35.4, east: 139.8, north: 35.6 },
      near: { grp: '竹橋#0', label: '竹橋', radiusM: 5000 },
    }
    const effect: RankingEffect = {
      kind: 'ranking',
      response: buildRanking('lp_near_price', ['神奈川県'], 'desc', rankRows, 2, 0, { area }),
      excludeLowN: false,
    }
    expect(promotionsFor([effect])[0]).toMatchObject({
      municipality: '横浜市',
      bbox: area.bbox,
      near: { grp: '竹橋#0', radiusM: 5000 },
    })
    const growth: GrowthEffect = {
      kind: 'growth',
      response: buildGrowth([], 'pop_gr_2020_2015_2km', 'rate_covid', { area }),
      excludeLowN: false,
    }
    expect(promotionsFor([growth])[0]).toMatchObject({
      municipality: '横浜市',
      near: { grp: '竹橋#0' },
    })
  })

  it('散布：x/y のキーと絞り込み・除外の指定', () => {
    expect(promotionsFor([growthEffect])).toEqual([
      {
        kind: 'scatter',
        xKey: 'pop_gr_2020_2015_2km',
        yKey: 'rate_covid',
        prefectures: [],
        operators: [],
        routes: [],
        routeTypes: [],
        lines: [],
        municipality: '',
        bbox: null,
        near: null,
        excludeLowN: false,
      },
    ])
  })

  it('同じ指標の図が 2 つあっても、それぞれが**自分の**条件を持つ（以前は両方とも最初の条件で開いた）', () => {
    // 本物の応答で起きた形：事業者名に「新幹線」を渡して 0 件の図 → 絞り込みを外して呼び直し、点のある図
    const zeroMatches: GrowthEffect = {
      kind: 'growth',
      response: buildGrowth([], 'pop_gr_2020_2015_2km', 'rate_covid', {
        operators: ['新幹線'],
        routeTypes: [1],
      }),
      excludeLowN: false,
    }
    const retried: GrowthEffect = {
      kind: 'growth',
      response: buildGrowth(valueRows, 'pop_gr_2020_2015_2km', 'rate_covid', { routeTypes: [1] }),
      excludeLowN: false,
    }
    const [first, second] = promotionsFor([zeroMatches, retried])
    expect(first?.kind === 'scatter' ? first.operators : null).toEqual(['新幹線'])
    expect(second?.kind === 'scatter' ? second.operators : null).toEqual([])
    expect(second?.kind === 'scatter' ? second.routeTypes : null).toEqual([1])
  })

  it('ハザード系は昇格しない（null）', () => {
    const hazard: HazardPointEffect = {
      kind: 'hazardPoint',
      point: pointHazard(
        {
          lon: 139.847,
          lat: 35.7645,
          placeJa: '亀有駅',
          mesh: [],
          tile: [],
          tileNearby: [],
          uncoveredLayerKeys: [],
          unreachedLayerKeys: [],
          rivers: [],
          elevationM: 0.2,
          onlineSourcesReached: true,
          notesJa: [],
        },
        hazardLayersWithPointAnswer(),
      ),
    }
    expect(promotionsFor([hazard])).toEqual([null])
  })

  it('副産物が無ければ空（図も無い）', () => {
    expect(promotionsFor([])).toEqual([])
  })
})

/**
 * アプリの案内（getAppGuide・2026-12・`docs/261128_fix_PLAN_app_description.md` §6.4）。パネルも地図の操作も作らず、
 * 答えのあとの候補（data-suggestions）だけを運ぶ。候補も ⤢ の条件と同じく、副産物からサーバが決める。
 */
describe('アプリの案内（guide）と答えのあとの候補（suggestionsFor）', () => {
  const guide: GuideEffect = { kind: 'guide', suggestionsJa: ['問い A？', '問い B？'] }

  it('パネル・地図の操作・⤢ の条件を作らない（利用者が見ている地図をそのままにする）', () => {
    const response = assemble([guide], '案内です。')
    expect(response.panels).toEqual([])
    expect(response.mapActions).toEqual([])
    expect(mapActionsForEffect(guide)).toEqual([])
    expect(promotionsFor([guide])).toEqual([])
    expect(mapResponseSchema.safeParse(response).success).toBe(true)
  })

  it('案内と図が同じ回にあっても、図はそのまま（案内は図を足しも消しもしない）', () => {
    const withGuide = assemble([guide, rankingEffect], '')
    const without = assemble([rankingEffect], '')
    expect(withGuide.panels).toEqual(without.panels)
    expect(withGuide.mapActions).toEqual(without.mapActions)
    expect(promotionsFor([guide, rankingEffect])).toEqual(promotionsFor([rankingEffect]))
  })

  it('候補は案内の副産物から作り、案内が無ければ空（画面はいつもの候補）', () => {
    expect(suggestionsFor([guide])).toEqual(['問い A？', '問い B？'])
    expect(suggestionsFor([])).toEqual([])
    expect(suggestionsFor([rankingEffect, growthEffect])).toEqual([])
  })

  it('ほかの副産物と混ざっても案内の候補だけを順に返し、重なりは 1 つにまとめる', () => {
    const again: GuideEffect = { kind: 'guide', suggestionsJa: ['問い B？', '問い C？'] }
    expect(suggestionsFor([rankingEffect, guide, growthEffect, again])).toEqual([
      '問い A？',
      '問い B？',
      '問い C？',
    ])
  })
})

describe('summarizePanels', () => {
  it('駅カード・チャートの数値をパネルと同じ値で要約（文章とパネルがズレない）', () => {
    const summary = summarizePanels(panelsForStationDetail(popEffect))
    expect(summary).toContain('駅: 東京（東京都')
    expect(summary).toContain('人口') // トレンド or 表の見出し
  })

  it('年齢別の人口：2020年 → 2050年の合計と区分・推計の始まり・チップ（区分ごとに言える＝§7.4）', () => {
    const summary = summarizePanels(panelsForStationDetail(kosugiEffect))
    expect(summary).toContain(
      // 版の名前（R6）を値の側に付ける——名前が無いと、AI が注意に出る「H30推計」の名前で R6 の値を呼ぶことがあった（2026-12-24）
      '年齢別の人口（1km圏）: 2020年 → 2050年（人・2025年からはR6推計） 合計 75,418 → 81,565・' +
        '0〜14歳 9,965 → 9,175・15〜64歳 55,863 → 51,822・65〜74歳 5,055 → 9,329・75歳以上 4,535 → 11,239',
    )
    expect(summary).toContain(
      '15〜64歳（2020年） 55,863 人・74.1%・高齢化率 2020→2050 12.7%→25.2%・15〜64歳 2020→2050 -7.2%',
    )
  })

  it('積み上げ（売上）：最初の系列だけでなく、合計と全部の区分を言う（以前は小売だけが合計に見えた）', () => {
    const summary = summarizePanels([stackedTrendFixture()])
    expect(summary).toContain(
      '売上の推移: 2016年 → 2021年（百万円） 合計 1,902 → 2,010・小売 1,469 → 1,500・飲食宿泊 263 → 310',
    )
  })

  it('人口の推移：実績の端点と 2025 年の補足だけ。重ねて描く推計の線（R6・H30）は、今までどおり渡さない', () => {
    // 武蔵小杉 1km：実績の 2025 年は 78,961 人、R6 推計の 2025 年は 73,458 人（2026-12-23 の値）。H30 推計の 2050 年は見本の数。
    const values = {
      ...KOSUGI_VALUES_1KM,
      pop_2025_1km: 78961,
      pop_gr_2025_2020_1km: 4.7,
      pop_pred_2018_2025_1km: 71000,
      pop_pred_2018_2050_1km: 66000,
    }
    const effect: StationDetailEffect = {
      kind: 'stationDetail',
      detail: buildStationDetail(KOSUGI_STATION, new Map(Object.entries(values))),
      category: 'population',
      radiusM: 1000,
    }
    const panels = panelsForStationDetail(effect)
    const summary = summarizePanels(panels)
    expect(summary.split('\n')).toContain(
      '人口の推移（実績・将来推計・1km圏）: 実績 2015年 67,587 → 2025年 78,961（1 つ前の 2020年は 75,418・2025年は国勢調査の小地域の人口を当サイトで割り振った値です）',
    )
    expect(summary).toContain('2020→2025 +4.7%')
    // 図には 3 本とも描く（要約だけの決まり）。推計の値・名前は要約に出ない
    const chart = panels.find((panel) => panel.type === 'trendChart')
    expect(chart?.type === 'trendChart' ? chart.series.map((each) => each.label) : []).toEqual([
      '実績',
      'R6推計',
      'H30推計',
    ])
    for (const text of ['R6推計', 'H30推計 20', '73,458', '71,000', '66,000']) {
      expect(summary, text).not.toContain(text)
    }
  })

  it('人口の推移：最後の値はいつも 2025 年。1 つ前（2020 年）の値も補足に入れる——30 年で増えて直近の 5 年で減った駅を「増加傾向」と読ませない', () => {
    const summaryOf = (values: Record<string, number>): string => {
      const detail = buildStationDetail(KOSUGI_STATION, new Map(Object.entries(values)))
      const effect: StationDetailEffect = {
        kind: 'stationDetail',
        detail,
        category: 'population',
        radiusM: 1000,
      }
      return summarizePanels(panelsForStationDetail(effect))
    }
    const note = '2025年は国勢調査の小地域の人口を当サイトで割り振った値です）'
    // 東京駅 1km（1995 年 3,239 人から増えたが、2020→2025 年は −5.2%）
    const tokyo = { pop_1995_1km: 3239, pop_2015_1km: 4126, pop_2020_1km: 4248, pop_2025_1km: 4027 }
    expect(summaryOf(tokyo)).toContain(
      `実績 1995年 3,239 → 2025年 4,027（1 つ前の 2020年は 4,248・${note}`,
    )
    // 点が 2 つなら同じ年を 2 度書かない・1 つなら 1 つだけ
    expect(summaryOf({ pop_2020_1km: 4248, pop_2025_1km: 4027 })).toContain(
      `実績 2020年 4,248 → 2025年 4,027（${note}`,
    )
    expect(summaryOf({ pop_2025_1km: 194 })).toContain(`実績 2025年 194（${note}`)
  })

  it('折れ線は以前のまま（最初の系列の端点）', () => {
    const summary = summarizePanels(panelsForStationDetail(paxEffect))
    expect(summary).toContain('乗降客数の推移: 2011年 920,144 → 2024年 1,262,604')
  })

  it('ランキング要約は順位・駅名・整形値を含む', () => {
    const summary = summarizePanels(panelsForRanking(rankingEffect))
    expect(summary).toContain('1位 流山おおたかの森')
    expect(summary).toContain('⚠') // 2位は lown フラグ
  })

  it('エリアの要約：区域の値は作り方・山・当たり具合つきの文のまま、駅の周りは「エリア全体の値ではない」と書く', () => {
    const summary = summarizePanels([panelFixture('areaSummary')])
    expect(summary).toContain('神奈川県横浜市の要約:')
    expect(summary).toContain(
      '将来推計人口 2050年 3,537,253 人（推計・2020年比 -6.4%）［推計（市区町村ごとの合計）］（推計の山 2025年・2025年の実績は推計より 0.9% 少ない）',
    )
    expect(summary).toContain('出せない値: 人口（1995〜2015年）')
    expect(summary).toContain(
      '駅の周り（1km圏・エリア全体の値ではない）: 人口の増減（2015→2020年）中央値 +2.5%',
    )
    expect(summary).toContain('地図の色分け: 人口増減率（2015→2020年・1km圏）。赤は増加')
  })

  it('エリアの要約：割り振って作った値の断りは、作り方の札のすぐ後に（区域の値の文と同じ括弧）', () => {
    const panel = panelFixture('areaSummary')
    if (panel.type !== 'areaSummary') throw new Error('見本が違う')
    const [card] = panel.areas
    const [total] = card?.totals ?? []
    if (card === undefined || total === undefined) throw new Error('見本が空')
    const population = {
      ...total,
      id: 'population' as const,
      labelJa: '人口',
      methodJa: 'メッシュの按分',
      headlineJa: '770,020 人（2025年）・2020→2025年で +1.3%',
      peak: null,
      accuracy: null,
      noteJa: '2025年は国勢調査の小地域の人口を当サイトで割り振った値です。',
    }
    const summary = summarizePanels([{ ...panel, areas: [{ ...card, totals: [population] }] }])
    expect(summary).toContain(
      '人口 770,020 人（2025年）・2020→2025年で +1.3%［メッシュの按分］（2025年は国勢調査の小地域の人口を当サイトで割り振った値です。）',
    )
  })

  it('エリアの要約：色分けしなかったら理由だけを渡す（「色分けした」と書かせない）', () => {
    const panel = panelFixture('areaSummary')
    if (panel.type !== 'areaSummary' || panel.legend === null) throw new Error('見本が違う')
    const reasonJa = '値のある駅が 3 しかないので色分けしない（5 駅から）。'
    const summary = summarizePanels([
      { ...panel, legend: { ...panel.legend, classes: [], meaningJa: null, reasonJa } },
    ])
    expect(summary).toContain(reasonJa)
    expect(summary).not.toContain('地図の色分け:')
  })
})

/**
 * fail-soft（docs/260728_chat_scatter_plot_timeout_mitigation.md フェーズ1）：
 * 中断・エラー・ステップ上限のいずれでも「無言の応答」にしない。
 */
describe('textOrFallback', () => {
  it('本文があればそのまま返す（前後の空白は落とす）', () => {
    expect(textOrFallback('  結果です。 ', 3, 'aborted')).toBe('結果です。')
    expect(textOrFallback('結果です。', 0, 'failed')).toBe('結果です。')
  })

  it('本文が空でパネルがあるときは「表示した」ことを伝える', () => {
    for (const outcome of ['ok', 'aborted', 'failed'] as const) {
      const text = textOrFallback('', 2, outcome)
      expect(text.length).toBeGreaterThan(0)
      expect(text).toContain('表示しました')
    }
    expect(textOrFallback('', 1, 'aborted')).toContain('時間内')
  })

  it('本文もパネルも無いときは再試行を促す（終わり方で文言が変わる）', () => {
    expect(textOrFallback('', 0, 'aborted')).toContain('時間内に取得できませんでした')
    expect(textOrFallback('', 0, 'failed')).toContain('時間をおいて')
    expect(textOrFallback('', 0, 'ok')).toContain('指標や地域を変えて')
  })

  it('空白のみの本文はフォールバックに置き換える', () => {
    expect(textOrFallback('   \n ', 0, 'ok')).toContain('うまく取得できませんでした')
  })

  it('outcome 省略時は通常終了（ok）として扱う', () => {
    expect(textOrFallback('', 0)).toBe(textOrFallback('', 0, 'ok'))
  })

  it('フォールバック文を入れた MapResponse も Zod を通る', () => {
    const response = assemble([growthEffect], textOrFallback('', 1, 'aborted'))
    expect(mapResponseSchema.safeParse(response).success).toBe(true)
    expect(response.messages).toHaveLength(1)
  })
})

describe('createCollector（部分成果の通知フック）', () => {
  it('push のたびに「その時点の全副産物」を通知する', () => {
    const snapshots: (readonly ToolEffect[])[] = []
    const collector = createCollector((effects) => snapshots.push(effects))
    collector.push(paxEffect)
    collector.push(rankingEffect)
    collector.push(growthEffect)
    expect(snapshots.map((snapshot) => snapshot.length)).toEqual([1, 2, 3])
    expect(snapshots[2]?.map((effect) => effect.kind)).toEqual([
      'stationDetail',
      'ranking',
      'growth',
    ])
  })

  it('通知されるのはスナップショット（後続の push で過去の通知が変わらない）', () => {
    const snapshots: (readonly ToolEffect[])[] = []
    const collector = createCollector((effects) => snapshots.push(effects))
    collector.push(rankingEffect)
    collector.push(growthEffect)
    expect(snapshots[0]).toHaveLength(1) // 2 回目の push で 1 回目の通知が伸びない
    expect(collector.drain()).toHaveLength(2)
  })

  it('通知された副産物からパネルを組み立てられる（途中で中断しても描ける）', () => {
    const partials: number[] = []
    const collector = createCollector((effects) =>
      partials.push(assemble(effects, '').panels.length),
    )
    collector.push(growthEffect)
    expect(partials[0]).toBeGreaterThan(0)
  })

  it('フックなしでも従来どおり動く（後方互換）', () => {
    const collector = createCollector()
    collector.push(growthEffect)
    expect(collector.drain()).toHaveLength(1)
  })
})

describe('assemble: 地点ハザード（Phase 4 前半・§6.5）', () => {
  /** 亀有駅で洪水（想定最大規模・計画規模）と家屋倒壊に当たった状態。 */
  function hazardEffect(): HazardPointEffect {
    const point = pointHazard(
      {
        lon: 139.847,
        lat: 35.7645,
        placeJa: '亀有駅',
        mesh: [],
        tile: [
          { layerKey: 'flood_l2', hex: '#FFB7B7' },
          { layerKey: 'flood_l1', hex: '#FFD8C0' },
          { layerKey: 'flood_kaoku_hanran', hex: '#FF0000' },
        ],
        tileNearby: [],
        uncoveredLayerKeys: [],
        unreachedLayerKeys: [],
        rivers: [{ nameJa: '荒川', maxDepthM: 3.66, arriveMin: 162, continueMin: 5283 }],
        elevationM: 0.2,
        onlineSourcesReached: true,
        notesJa: [],
      },
      hazardLayersWithPointAnswer(),
    )
    return { kind: 'hazardPoint', point }
  }

  it('hazardCard パネルを 1 枚出し、Zod を通る', () => {
    const panels = panelsForHazardPoint(hazardEffect())
    expect(panels).toHaveLength(1)
    expect(panels[0]?.type).toBe('hazardCard')
    expect(() => panelSchema.parse(panels[0])).not.toThrow()
  })

  it('地点を指し、当たったレイヤを地図に出す（カードだけでは面が見えない）', () => {
    const actions = mapActionsForEffect(hazardEffect())
    const point = actions.find((action) => action.type === 'showPoint')
    expect(point).toMatchObject({ lon: 139.847, lat: 35.7645, labelJa: '亀有駅' })
    const layers = actions.find((action) => action.type === 'setHazardLayers')
    expect(layers?.type === 'setHazardLayers' && layers.layers).toEqual(
      expect.arrayContaining(['flood_l2', 'flood_kaoku_hanran']),
    )
    // 同じグループの base は 1 つだけ（想定最大規模と計画規模を重ねない）。
    expect(layers?.type === 'setHazardLayers' && layers.layers).not.toContain('flood_l1')
  })

  it('該当ゼロなら setHazardLayers を送らない（利用者のレイヤを勝手に消さない）', () => {
    const empty: HazardPointEffect = {
      kind: 'hazardPoint',
      point: pointHazard(
        {
          lon: 139.2438,
          lat: 35.6252,
          placeJa: '高尾山',
          mesh: [],
          tile: [],
          tileNearby: [],
          uncoveredLayerKeys: [],
          unreachedLayerKeys: [],
          rivers: [],
          elevationM: 556,
          onlineSourcesReached: true,
          notesJa: [],
        },
        hazardLayersWithPointAnswer(),
      ),
    }
    const types = mapActionsForEffect(empty).map((action) => action.type)
    expect(types).toEqual(['showPoint']) // 空配列は「すべて消す」の意味なので送らない
  })

  it('MapResponse として組み上がる（LLM は数値もパネルも作らない）', () => {
    const response = assemble([hazardEffect()], 'この場所は浸水想定区域に入っています。')
    expect(() => mapResponseSchema.parse(response)).not.toThrow()
    expect(response.panels.map((panel) => panel.type)).toEqual(['hazardCard'])
  })

  it('LLM 向けの要約は、サーバが決めた結論と行動をそのまま運ぶ', () => {
    const summary = summarizePanels(panelsForHazardPoint(hazardEffect()))
    expect(summary).toContain('亀有駅')
    expect(summary).toContain('critical') // 家屋倒壊等氾濫想定区域
    expect(summary).toContain('takeaway') // 立退き避難
    expect(summary).not.toContain('安全')
  })
})

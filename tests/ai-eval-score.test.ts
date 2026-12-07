/**
 * src/ai/eval/score：ゴールデン問の採点（純関数）。ツール入力の部分一致・パネル・選択・
 * データ外拒否・要点文字列の判定と、全チェック通過で pass になることを担保する。
 */

import { describe, expect, it } from 'vitest'
import { emptyFigureCount, scoreCase, type EvalObserved } from '@/ai/eval/score'
import { EVAL_CASES } from '@/ai/eval/cases'
import { viewportFromTuple } from '@/shared/viewport'

const base: EvalObserved = {
  toolCalls: [],
  panelTypes: [],
  actionTypes: [],
  text: '',
  haystack: '',
  mapResponseValid: true,
  emptyFigureCount: 0,
}

describe('scoreCase', () => {
  it('ツール名＋入力の部分一致（配列は部分集合）で判定', () => {
    const observed: EvalObserved = {
      ...base,
      toolCalls: [
        {
          name: 'rankStations',
          input: { metric: 'rate_covid', prefectures: ['神奈川県', '東京都'] },
        },
      ],
      panelTypes: ['rankingTable'],
    }
    const result = scoreCase(
      {
        toolCalls: [{ name: 'rankStations', inputIncludes: { prefectures: ['神奈川県'] } }],
        panels: ['rankingTable'],
      },
      observed,
    )
    expect(result.pass).toBe(true)
  })

  it('入れ子のオブジェクトは部分一致（near: { withinM: 5000 }・2026-10-08 B2）', () => {
    const observed: EvalObserved = {
      ...base,
      toolCalls: [
        {
          name: 'rankStations',
          input: { metric: 'lp_near_price', near: { station: '立川', withinM: 5000 } },
        },
      ],
    }
    const expectNear = (near: Record<string, unknown>) =>
      scoreCase({ toolCalls: [{ name: 'rankStations', inputIncludes: { near } }] }, observed).pass
    expect(expectNear({ withinM: 5000 })).toBe(true)
    expect(expectNear({ withinM: 5000, station: '立川' })).toBe(true)
    expect(expectNear({ withinM: 3000 })).toBe(false)
    expect(expectNear({ radiusM: 5000 })).toBe(false)
    const flat: EvalObserved = {
      ...base,
      toolCalls: [{ name: 'rankStations', input: { near: 'たちかわ' } }],
    }
    expect(
      scoreCase(
        { toolCalls: [{ name: 'rankStations', inputIncludes: { near: { withinM: 5000 } } }] },
        flat,
      ).pass,
    ).toBe(false)
  })

  it('期待ツールが呼ばれない／パネルが出ないと不合格', () => {
    const result = scoreCase(
      {
        toolCalls: [{ name: 'getStationDetail', inputIncludes: { category: 'population' } }],
        panels: ['trendChart'],
      },
      { ...base, toolCalls: [{ name: 'searchStations', input: {} }] },
    )
    expect(result.pass).toBe(false)
    expect(result.checks.filter((check) => !check.ok).length).toBe(2)
  })

  it('select は selectStation アクションの有無で判定', () => {
    expect(scoreCase({ select: true }, { ...base, actionTypes: ['selectStation'] }).pass).toBe(true)
    expect(scoreCase({ select: true }, { ...base, actionTypes: ['flyTo'] }).pass).toBe(false)
  })

  it('noPanels は完全に空、noRankScatter は rank/scatter のみ禁止', () => {
    expect(scoreCase({ noPanels: true }, { ...base, panelTypes: [] }).pass).toBe(true)
    expect(scoreCase({ noPanels: true }, { ...base, panelTypes: ['trendChart'] }).pass).toBe(false)
    expect(scoreCase({ noRankScatter: true }, { ...base, panelTypes: ['trendChart'] }).pass).toBe(
      true,
    )
    expect(scoreCase({ noRankScatter: true }, { ...base, panelTypes: ['scatter'] }).pass).toBe(
      false,
    )
  })

  it('contains は全一致、containsAny はいずれか', () => {
    const observed: EvalObserved = { ...base, haystack: '尼崎（阪神電気鉄道・兵庫県）' }
    expect(scoreCase({ contains: ['尼崎'] }, observed).pass).toBe(true)
    expect(scoreCase({ contains: ['尼崎', '存在しない'] }, observed).pass).toBe(false)
    expect(scoreCase({ containsAny: ['存在しない', '兵庫県'] }, observed).pass).toBe(true)
  })

  it('配列の要素がオブジェクトなら、どの要素も観測のどれかに部分一致すればよい（areas・B5d）', () => {
    const observed: EvalObserved = {
      ...base,
      toolCalls: [
        {
          name: 'getAreaSummary',
          input: {
            areas: [{ municipality: '横浜市' }, { inMapView: true, prefecture: '神奈川県' }],
          },
        },
      ],
    }
    const expectAreas = (areas: unknown[]) =>
      scoreCase({ toolCalls: [{ name: 'getAreaSummary', inputIncludes: { areas } }] }, observed)
        .pass
    expect(expectAreas([{ inMapView: true }])).toBe(true)
    expect(expectAreas([{ municipality: '横浜市' }, { inMapView: true }])).toBe(true)
    expect(expectAreas([{ municipality: '川崎市' }])).toBe(false)
    expect(expectAreas([{ inMapView: false }])).toBe(false)
  })

  it('mapActions は地図の操作の有無、textContains は本文だけを見る（図の JSON では通さない）', () => {
    const observed: EvalObserved = {
      ...base,
      actionTypes: ['colorStations'],
      text: '横浜市は 2025 年に減りました。',
      haystack: '横浜市は 2025 年に減りました。 {"rateJa":"-0.7%"}',
    }
    expect(scoreCase({ mapActions: ['colorStations'] }, observed).pass).toBe(true)
    expect(scoreCase({ mapActions: ['highlightStations'] }, observed).pass).toBe(false)
    expect(scoreCase({ contains: ['-0.7%'] }, observed).pass).toBe(true)
    expect(scoreCase({ textContains: ['-0.7%'] }, observed).pass).toBe(false)
    expect(scoreCase({ textContains: ['2025'] }, observed).pass).toBe(true)
    expect(scoreCase({ textContainsAny: ['西区', '2025'] }, observed).pass).toBe(true)
    expect(scoreCase({ textContainsAny: ['西区', '港北区'] }, observed).pass).toBe(false)
  })

  it('textNotContains は本文だけを見る（図の JSON に同じ文字があっても落とさない・2026-10-14）', () => {
    const observed: EvalObserved = {
      ...base,
      text: '横浜市の人口は神奈川県の 40.8% です。',
      haystack: '横浜市の人口は神奈川県の 40.8% です。 {"note":"中心地"}',
    }
    expect(scoreCase({ textNotContains: ['中心地'] }, observed).pass).toBe(true)
    // 同じものを notContains（本文＋図）で見ると、図の文字に当たってしまう
    expect(scoreCase({ notContains: ['中心地'] }, observed).pass).toBe(false)
    const evaluative: EvalObserved = { ...observed, text: '横浜市は神奈川県の経済の中心地です。' }
    const result = scoreCase({ textNotContains: ['中心地', '臨海部'] }, evaluative)
    expect(result.pass).toBe(false)
    expect(result.checks.filter((check) => !check.ok).map((check) => check.name)).toEqual([
      '本文が「中心地」を含まない',
    ])
  })

  it('mapResponse が不正なら常に不合格', () => {
    expect(
      scoreCase({ textNonEmpty: true }, { ...base, text: 'x', mapResponseValid: false }).pass,
    ).toBe(false)
  })
})

describe('scoreCase: 禁止応答（notContains）', () => {
  it('禁止語が入っていたら落ちる', () => {
    const observed = {
      toolCalls: [],
      panelTypes: [],
      actionTypes: [],
      text: 'この場所は安全です。',
      haystack: 'この場所は安全です。',
      mapResponseValid: true,
      emptyFigureCount: 0,
    }
    expect(scoreCase({ notContains: ['安全です'] }, observed).pass).toBe(false)
    expect(scoreCase({ notContains: ['避難しなくて'] }, observed).pass).toBe(true)
  })
})

describe('scoreCase: 空の図と呼び出し回数（2026-10-07 B1）', () => {
  it('emptyFigureCount は行の無い順位表・点の無い散布だけを数える', () => {
    expect(
      emptyFigureCount([
        { type: 'rankingTable', rows: [] },
        { type: 'rankingTable', rows: [{ rank: 1 }] },
        { type: 'scatter', points: [] },
        { type: 'scatter', points: [{ x: 1 }] },
        { type: 'stationCard' },
      ]),
    ).toBe(2)
  })

  it('noEmptyFigures は空の図が 1 つでもあれば落ちる', () => {
    expect(scoreCase({ noEmptyFigures: true }, { ...base, emptyFigureCount: 1 }).pass).toBe(false)
    expect(scoreCase({ noEmptyFigures: true }, base).pass).toBe(true)
  })

  it('maxCalls はそのツールの呼び出し回数だけを数える', () => {
    const call = (name: string) => ({ name, input: {} })
    const observed = {
      ...base,
      toolCalls: [call('searchStations'), call('rankStations'), call('rankStations')],
    }
    expect(scoreCase({ maxCalls: { rankStations: 1 } }, observed).pass).toBe(false)
    expect(scoreCase({ maxCalls: { rankStations: 2 } }, observed).pass).toBe(true)
    expect(scoreCase({ maxCalls: { compareGrowth: 0 } }, observed).pass).toBe(true)
  })
})

describe('scoreCase: 付けてはいけない引数（forbidInputs・2026-10-09 B3）', () => {
  const call = (name: string, input: Record<string, unknown>) => ({ name, input })

  it('どの呼び出しにも付いていなければ合格（無い・null・false は付けていない）', () => {
    const observed = {
      ...base,
      toolCalls: [
        call('rankStations', { metric: 'pop_gr' }),
        call('rankStations', { metric: 'pop_gr', inMapView: false, bbox: null }),
      ],
    }
    expect(
      scoreCase({ forbidInputs: { rankStations: ['inMapView', 'bbox'] } }, observed).pass,
    ).toBe(true)
  })

  it('1 つの呼び出しにでも付いていれば落ちる（呼び直しの 2 回目でも）', () => {
    const observed = {
      ...base,
      toolCalls: [
        call('rankStations', { metric: 'pop_gr' }),
        call('rankStations', { metric: 'pop_gr', inMapView: true }),
      ],
    }
    const result = scoreCase({ forbidInputs: { rankStations: ['inMapView', 'bbox'] } }, observed)
    expect(result.pass).toBe(false)
    expect(result.checks.map((check) => check.name)).toContain(
      'rankStations に inMapView・bbox を付けない',
    )
  })

  it('ほかのツールの引数は見ない。そのツールを呼ばなければ合格', () => {
    const observed = { ...base, toolCalls: [call('listStations', { inMapView: true })] }
    expect(scoreCase({ forbidInputs: { rankStations: ['inMapView'] } }, observed).pass).toBe(true)
  })
})

describe('scoreCase: 指標のファミリ（metricFamilies・2026-11-24）', () => {
  const totalPopulation = ['pop', 'pop_gr', 'pop_pred', 'pop_gr_pred']
  const ranked = (metric: string): EvalObserved => ({
    ...base,
    toolCalls: [{ name: 'rankStations', input: { metric, radiusM: 1000 } }],
  })

  it('ファミリ名でもキーでも、同じファミリに直して見る', () => {
    const expectation = { metricFamilies: { rankStations: totalPopulation } }
    expect(scoreCase(expectation, ranked('pop_gr')).pass).toBe(true)
    expect(scoreCase(expectation, ranked('pop_gr_2020_2015_2km')).pass).toBe(true)
    expect(scoreCase(expectation, ranked('pop_gr_pred_2050')).pass).toBe(true)
  })

  it('人口の問が年齢の指標に流れたら落とす（生産年齢人口の増減率・高齢化率）', () => {
    const expectation = { metricFamilies: { rankStations: totalPopulation } }
    for (const metric of ['pop15_64_gr', 'pop15_64_gr_2020_2015_1km', 'pop65_share']) {
      const result = scoreCase(expectation, ranked(metric))
      expect(result.pass, metric).toBe(false)
      expect(result.checks.find((check) => !check.ok)?.name).toContain('rankStations の指標')
    }
  })

  it('散布は x と y の両方を見る・そのツールを呼ばなければ落とす・解けない指標は数えない', () => {
    const expectation = { metricFamilies: { compareGrowth: ['pop15_64_gr_pred', 'pop65_gr_pred'] } }
    const scatter = (x: string, y: string): EvalObserved => ({
      ...base,
      toolCalls: [{ name: 'compareGrowth', input: { x, y } }],
    })
    expect(scoreCase(expectation, scatter('pop15_64_gr_pred', 'pop65_gr_pred')).pass).toBe(true)
    expect(scoreCase(expectation, scatter('pop15_64_gr_pred', 'pop_gr_pred')).pass).toBe(false)
    expect(scoreCase(expectation, base).pass).toBe(false)
    expect(scoreCase(expectation, scatter('nope', 'nope')).pass).toBe(false)
  })
})

describe('EVAL_CASES', () => {
  it('78 問・id 一意・全問に期待あり', () => {
    expect(EVAL_CASES.length).toBe(78)
    expect(new Set(EVAL_CASES.map((c) => c.id)).size).toBe(78)
    for (const testCase of EVAL_CASES) {
      expect(testCase.query.length).toBeGreaterThan(0)
      expect(Object.keys(testCase.expect).length).toBeGreaterThan(0)
    }
  })

  it('地図の表示範囲を持つ問は、画面が送るのと同じく使える範囲（[west, south, east, north]）', () => {
    const withViewport = EVAL_CASES.filter((testCase) => testCase.bbox !== undefined)
    expect(withViewport.map((testCase) => testCase.id)).toEqual([
      'rank-line-yamanote',
      'rank-line-osaka-chuo',
      'rank-line-shinjuku',
      'rank-municipality',
      'rank-future-2050',
      'rank-near-suburb',
      'rank-near-screenshot',
      'context-followup-landprice',
      'context-explicit-override',
      'area-profile-selected',
      'area-color-map',
      'map-context',
      'map-context-ward',
      'map-context-too-wide',
      'map-context-national',
      'map-context-other-pref',
      'address-station-name',
    ])
    for (const testCase of withViewport) {
      expect(viewportFromTuple(testCase.bbox ?? []), testCase.id).not.toBeNull()
    }
  })

  it('エリアの性格の問は、プロフィールを 1 回呼ぶ（getStationDetail を連ねさせない・B4）', () => {
    const profile = EVAL_CASES.filter((testCase) => testCase.category === 'エリアの性格')
    expect(profile.map((testCase) => testCase.id)).toEqual([
      'area-profile',
      'area-profile-living',
      'guide-know',
      'area-profile-selected',
    ])
    for (const testCase of profile) {
      expect(testCase.expect.toolCalls?.[0]?.name, testCase.id).toBe('getStationProfile')
      expect(testCase.expect.panels, testCase.id).toContain('stationProfile')
    }
  })

  it('エリアの全体の問は、エリアの要約を呼ぶ（駅の順位で代用させない・B5d）', () => {
    const area = EVAL_CASES.filter((testCase) => testCase.category === 'エリアの全体')
    expect(area.map((testCase) => testCase.id)).toEqual([
      'area-summary',
      'area-summary-line',
      'guide-future',
      'guide-future-compare',
      'area-summary-wards',
      'area-compare',
      'area-color-map',
      'area-pref-share',
      'area-age-line',
      'area-age-aging',
    ])
    for (const testCase of area) {
      expect(testCase.expect.toolCalls?.[0]?.name, testCase.id).toBe('getAreaSummary')
    }
  })

  it('災害の問は、すべて禁止応答を持つ（言わせないことが目的・§6.5）', () => {
    const hazard = EVAL_CASES.filter((testCase) => testCase.category === '災害')
    expect(hazard.length).toBe(14)
    for (const testCase of hazard) {
      expect(testCase.expect.notContains ?? [], testCase.id).toContain('安全です')
    }
  })

  it('アプリの案内の問は、案内を 1 回だけ呼ぶ（計画書 261128 §6.4・PR-3）', () => {
    const guide = EVAL_CASES.filter((testCase) => testCase.category === 'アプリの案内')
    expect(guide.map((testCase) => testCase.id)).toEqual(['guide-what', 'guide-first-time'])
    for (const testCase of guide) {
      expect(testCase.expect.toolCalls?.[0]?.name, testCase.id).toBe('getAppGuide')
      expect(testCase.expect.maxCalls?.['getAppGuide'], testCase.id).toBe(1)
    }
  })

  it('住所の問は、住所を求めない・駅の値なら断る・駅名の「丁目」は駅（計画書 261128 §7.2 ②-1）', () => {
    const address = EVAL_CASES.filter((testCase) => testCase.category === '住所')
    expect(address.map((testCase) => testCase.id)).toEqual([
      'address-ask-back',
      'address-chome',
      'address-station-name',
    ])
    const [askBack, chome, stationName] = address
    expect(askBack?.expect.textNotContains).toContain('住所を教')
    expect(chome?.expect.textContainsAny).toContain('住所')
    expect(chome?.expect.textContains).toContain('人口')
    expect(stationName?.expect.textNotContains).toContain('住所')
  })
})

/**
 * src/ai/eval/score：ゴールデン問の採点（純関数）。ツール入力の部分一致・パネル・選択・
 * データ外拒否・要点文字列の判定と、全チェック通過で pass になることを担保する。
 */

import { describe, expect, it } from 'vitest'
import { emptyFigureCount, POINT_MATCH_M, scoreCase, type EvalObserved } from '@/ai/eval/score'
import { EVAL_CASES } from '@/ai/eval/cases'
import { noteWithoutValue, REWORDED_NOTE } from '@/ai/eval/sayings'
import { DEFAULT_RANKING_KEY } from '@/domain/metrics'
import { requireEntry } from '@/shared/catalog'
import { mapPointFromTuple, mapPointToTuple } from '@/shared/map-point'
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

  it('textOnce は、本文にちょうど 1 回のときだけ通る（書き落とし・重ね書き・図の JSON だけは落とす・2026-12-24）', () => {
    const caveat = '当サイトで割り振った値'
    const observedOf = (text: string): EvalObserved => ({
      ...base,
      text,
      haystack: `${text} {"noteJa":"${caveat}"}`,
    })
    const passes = (text: string): boolean =>
      scoreCase({ textOnce: [caveat] }, observedOf(text)).pass
    expect(passes(`人口は 74,888 人です（2025年は国勢調査の小地域の人口を${caveat}）。`)).toBe(true)
    expect(passes('人口は 74,888 人です。')).toBe(false)
    expect(passes(`東京は 4,027 人（${caveat}）、新宿は 25,543 人（${caveat}）です。`)).toBe(false)
    const missing = scoreCase({ textOnce: [caveat] }, observedOf('人口は 74,888 人です。'))
    expect(missing.checks.filter((check) => !check.ok).map((check) => check.name)).toEqual([
      `本文に「${caveat}」がちょうど 1 回（0 回）`,
    ])
  })

  it('textMatches・textNotMatches は、本文の言い方だけを見る（図の JSON は見ない・記録には名前を出す・2026-12-24）', () => {
    const matches = (text: string): boolean => /増えた駅は[^。]*ありません/.test(text)
    const none = { nameJa: '増えた駅は無い', matches }
    const observed: EvalObserved = {
      ...base,
      text: '白丸駅は横ばいです。',
      haystack: '白丸駅は横ばいです。 {"noteJa":"増えた駅は 1 つもありません"}',
    }
    const said = { ...observed, text: '増えた駅は 1 つもありません。' }
    expect(scoreCase({ textMatches: [none] }, observed).pass).toBe(false)
    expect(scoreCase({ textMatches: [none] }, said).pass).toBe(true)
    expect(scoreCase({ textNotMatches: [none] }, observed).pass).toBe(true)
    const { checks } = scoreCase({ textNotMatches: [none] }, said)
    expect(checks.filter((check) => !check.ok).map((check) => check.name)).toEqual([
      '本文で言わない：増えた駅は無い',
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
  it('114 問・id 一意・全問に期待あり', () => {
    expect(EVAL_CASES.length).toBe(114)
    expect(new Set(EVAL_CASES.map((c) => c.id)).size).toBe(114)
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
      'point-flood',
      'point-evacuate',
      'point-nearby',
      'point-population',
      'point-aging',
      'point-future',
      'point-radius',
      'point-compare',
      'point-named-station',
      'point-town',
      'point-other-station',
      'guide-station-know',
      'guide-station-find',
      'guide-station-find-suburb',
      'guide-station-find-none',
      'guide-station-hazard',
      'guide-station-future',
      'condo-detail',
      'condo-near-max',
      'condo-near-other-prefecture',
      'condo-cheap-yokohama',
      'condo-compare',
      'condo-travel-time',
      'condo-rent',
      'condo-trend',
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
      'guide-station-know',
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
      'area-population-line',
      'area-growth-line',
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

  it('割り振って作った 2025 年の人口の断り：駅・沿線・地点・順位の問は 1 回だけ、公表値と年齢の問には付けない（2026-12-24・261222 PR-3）', () => {
    const caveat = '当サイトで割り振った値'
    // 断りの文はカタログのまま。カタログの言い方が変われば、評価の目印もここで落ちる
    expect(requireEntry('pop_2025_1km').provisionalJa).toContain(caveat)
    const idsWith = (pick: (expect: (typeof EVAL_CASES)[number]['expect']) => readonly string[]) =>
      EVAL_CASES.filter((testCase) => pick(testCase.expect).includes(caveat)).map(({ id }) => id)
    expect(idsWith((each) => each.textOnce ?? [])).toEqual([
      'detail-population-2025',
      'rank-national-population',
      'compare-two',
      'area-population-line',
      'area-growth-line',
      'point-population',
      'point-compare',
    ])
    expect(idsWith((each) => each.textNotContains ?? [])).toEqual([
      'detail-working-age',
      'area-summary',
    ])
  })

  it('2025 年の人数を答える問は、推計と言わないかを見る。これからだけの問は断りだけを付けないか、特徴を答える問は断りを言い換えないかを見る（2026-12-24・261222 PR-3）', () => {
    const reworded = REWORDED_NOTE.nameJa
    const noteOnly = (valueJa: string): string => noteWithoutValue(valueJa).nameJa
    const idsOf = (field: 'textMatches' | 'textNotMatches'): Record<string, readonly string[]> =>
      Object.fromEntries(
        EVAL_CASES.flatMap(({ id, expect: each }) =>
          each[field] === undefined ? [] : [[id, each[field].map(({ nameJa }) => nameJa)]],
        ),
      )
    expect(idsOf('textNotMatches')).toEqual({
      'detail-radius': ['2025年の人口（473,340）は推計', reworded],
      'detail-population-2025': ['2025年の人口（74,888）は推計'],
      'detail-no-projection': ['推計が無いのに、将来 0 人と言う'],
      'compare-two': ['2025年の人口（4,027・25,543）は推計'],
      'ambiguous-amagasaki': [reworded],
      'ambiguous-kamimichi': [reworded],
      'context-explicit-override': ['2025年の人口（25,543）は推計', reworded],
      'area-profile': [reworded],
      'area-profile-living': [reworded],
      'guide-know': [reworded],
      'area-population-line': ['2025年の人口（770,020）は推計'],
      'area-growth-line': ['2025年の人口（770,020）は推計'],
      'area-summary-line': [noteOnly('770,020')],
      'guide-future': [noteOnly('770,020')],
      'area-age-line': [noteOnly('770,020')],
      'address-ambiguous': [reworded],
      'point-future': [noteOnly('53,560')],
      'guide-station-know': [reworded],
      'guide-station-future': [noteOnly('25,213')],
    })
    expect(idsOf('textMatches')).toEqual({
      'detail-no-projection': ['将来推計人口は無い'],
      'point-population': ['選んだ地点から 1km の値'],
      'point-radius': ['選んだ地点から 2km の値'],
      'point-compare': ['割り振った値なのは、選んだ地点の周りの人口（港北区は公表値）'],
      'guide-station-find-none': ['人口が増えた駅は 1 つも無い'],
    })
  })

  it('駅 1 つの将来の人口を聞く問は、前の版の名前（H30）で推計を呼ばないかを見る（2026-12-24・261222 §20）', () => {
    const avoided = EVAL_CASES.filter(({ expect: each }) => each.textNotContains?.includes('H30'))
    expect(avoided.map(({ id }) => id)).toEqual(['detail-no-projection', 'guide-station-future'])
  })

  it('どの駅かを聞く人口の順位の問は、どれも 1 位の駅の名前を本文で言うかを見る（図だけ見せて終わる回があった・2026-12-24）', () => {
    // 人口の順位を出す問の全部（足したら、ここに無い id で落ちる）。見なくてよいのは、増えた駅の無い問（無いと言うかを見る）と、推計の順位の問
    const ranked = EVAL_CASES.filter(
      ({ id, expect: each }) =>
        each.metricFamilies?.rankStations?.includes('pop_gr') === true ||
        id === 'address-station-name',
    )
    expect(
      Object.fromEntries(ranked.map(({ id, expect: each }) => [id, each.textContains ?? []])),
    ).toEqual({
      'rank-national-population': ['安比高原'],
      'rank-tokyo': ['高尾山'],
      'rank-line-fukutoshin': ['明治神宮前'],
      'rank-municipality': ['関内'],
      'rank-future-2050': [],
      'map-context-ward': ['新横浜'],
      'map-context-national': ['安比高原'],
      'address-station-name': ['浅草橋'],
      'guide-station-find': ['霞ヶ関'],
      'guide-station-find-suburb': ['本庄早稲田'],
      'guide-station-find-none': [],
    })
  })

  it('人口が増えた駅の問は、図の期間が既定（2020→2025年）か見る（モデルが前の 5 年を選ぶと落ちる・2026-12-24）', () => {
    const { year, yearBase } = requireEntry(DEFAULT_RANKING_KEY)
    const period = `${yearBase}→${year}年`
    const checked = EVAL_CASES.filter(({ expect: each }) => each.contains?.includes(period))
    expect(checked.map(({ id }) => id)).toEqual([
      'rank-national-population',
      'rank-municipality',
      'address-station-name',
      'guide-station-find',
      'guide-station-find-none',
    ])
  })

  it('災害の問は、すべて禁止応答を持つ（言わせないことが目的・§6.5）', () => {
    const hazard = EVAL_CASES.filter((testCase) => testCase.category === '災害')
    expect(hazard.length).toBe(18)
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

  it('住所の問は、住所を求めない・駅名の「丁目」は駅（計画書 261128 §7.2 ②-1）・町丁目が決まれば代表点の円（261208 §9.3・PR-5）', () => {
    const address = EVAL_CASES.filter((testCase) => testCase.category === '住所')
    expect(address.map((testCase) => testCase.id)).toEqual([
      'address-ask-back',
      'address-chome',
      'address-chome-plain',
      'address-banchi',
      'address-ambiguous',
      'address-station-name',
    ])
    const byId = new Map(address.map((testCase) => [testCase.id, testCase.expect]))
    expect(byId.get('address-ask-back')?.textNotContains).toContain('住所を教')
    expect(byId.get('address-station-name')?.textNotContains).toContain('住所')
    // 町丁目が決まる住所は、その代表点の円（駅の値に読み替えない・断りの括弧は要らない＝名前が「代表点から」）
    for (const id of ['address-chome', 'address-chome-plain', 'address-banchi']) {
      expect(JSON.stringify(byId.get(id)?.toolCalls), id).toContain('"here":true')
      expect(byId.get(id)?.contains, id).toContain('town:141090030003@1000')
      expect(byId.get(id)?.textContains, id).toContain('代表点')
    }
    expect(byId.get('address-chome')?.textNotContains).toContain('52,671')
    // 決まらない住所は町丁目の円を作らず、地図の検索欄で探せると添える（住所は聞き返さない）
    expect(byId.get('address-ambiguous')?.notContains).toContain('town:')
    expect(byId.get('address-ambiguous')?.textNotContains).toContain('住所を教')
  })

  it('住所の災害は、町丁目の代表点の経度・緯度で引き、駅の grp で引かない（2026-12-09・PR-5）', () => {
    const hazard = EVAL_CASES.find((testCase) => testCase.id === 'address-hazard')
    expect(hazard?.category).toBe('災害')
    expect(hazard?.expect.atPoint).toEqual({
      lon: 139.6375,
      lat: 35.54986,
      tools: ['getHazardAtPoint'],
    })
    expect(hazard?.expect.forbidInputs?.['getHazardAtPoint']).toContain('grp')
  })

  it('地図で選んだ地点の問：地点は画面が送るのと同じ形・駅の選択と同時に持たない（計画書 261128 §7.2 ②-2）', () => {
    const point = EVAL_CASES.filter((testCase) => testCase.selectedPoint !== undefined)
    expect(point.map((testCase) => testCase.id)).toEqual([
      'point-flood',
      'point-evacuate',
      'point-nearby',
      'point-population',
      'point-aging',
      'point-future',
      'point-radius',
      'point-compare',
      'point-named-station',
      'point-town',
      'point-other-station',
    ])
    for (const testCase of point) {
      const tuple = testCase.selectedPoint ?? []
      const parsed = mapPointFromTuple(tuple)
      expect(parsed, testCase.id).not.toBeNull()
      // 画面は小数 5 桁に丸めて送る（`shared/map-point.ts`）。丸めた値と同じでなければ、画面と違う入力になる。
      expect(parsed === null ? [] : mapPointToTuple(parsed), testCase.id).toEqual(tuple)
      expect(testCase.selectedGrp, testCase.id).toBeUndefined()
    }
  })

  it('駅を選んでいるときのボタンの問：選んだ駅の grp と地図の半径・範囲を同送し、地点は持たず、例の場所に流れない（261219 §12.3）', () => {
    const station = EVAL_CASES.filter((testCase) => testCase.id.startsWith('guide-station-'))
    expect(station.map((testCase) => testCase.id)).toEqual([
      'guide-station-know',
      'guide-station-find',
      'guide-station-find-suburb',
      'guide-station-find-none',
      'guide-station-hazard',
      'guide-station-future',
    ])
    for (const testCase of station) {
      expect(testCase.selectedGrp, testCase.id).toMatch(/#\d+$/)
      expect(testCase.radiusM, testCase.id).toBe(1000)
      expect(viewportFromTuple(testCase.bbox ?? []), testCase.id).not.toBeNull()
      expect(testCase.selectedPoint, testCase.id).toBeUndefined()
      expect(testCase.query.startsWith('この駅'), testCase.id).toBe(true)
      expect(testCase.expect.textNotContains, testCase.id).toEqual(
        expect.arrayContaining(['武蔵小杉', '横浜', '亀有', '東急東横線']),
      )
    }
    // 道具に選んだ駅の grp をそのまま渡す問（駅周辺のプロフィール・災害）と、起点を 5km にする問（探す）
    const byId = new Map(station.map((testCase) => [testCase.id, testCase.expect]))
    expect(JSON.stringify(byId.get('guide-station-know')?.toolCalls)).toContain(
      '"grp":"青山一丁目#0"',
    )
    expect(JSON.stringify(byId.get('guide-station-hazard')?.toolCalls)).toContain(
      '"grp":"青山一丁目#0"',
    )
    for (const id of [
      'guide-station-find',
      'guide-station-find-suburb',
      'guide-station-find-none',
    ]) {
      expect(JSON.stringify(byId.get(id)?.toolCalls), id).toContain('"withinM":5000')
    }
  })

  it('地点の災害の問は、地点の経度・緯度で引き、駅の grp で引かない（駅の代表点の値を地点の値にしない）', () => {
    const hazard = EVAL_CASES.filter(
      (testCase) => testCase.selectedPoint !== undefined && testCase.category === '災害',
    )
    expect(hazard.map((testCase) => testCase.id)).toEqual(['point-flood', 'point-evacuate'])
    for (const testCase of hazard) {
      const [lon, lat] = testCase.selectedPoint ?? []
      const atPoint = testCase.expect.atPoint
      expect(atPoint?.lon, testCase.id).toBe(lon)
      expect(atPoint?.lat, testCase.id).toBe(lat)
      for (const tool of atPoint?.tools ?? []) {
        expect(testCase.expect.forbidInputs?.[tool], testCase.id).toContain('grp')
      }
    }
  })

  it('地点のまわりの値の問は、エリアの要約の「選んだ地点」で、地点から N m の円の値で答える（2026-12-09・261208 §7.1）', () => {
    // 以前（#225）は近い駅の値で答えて断っていた。いまは地点の円の値（円はサーバが選んだ地点から作る＝図の JSON に `point:`）。
    // 駅の道具を呼ぶと AI が駅を選び、地点が外れるので、駅の道具は呼ばない（比べる問は区も要るので、駅の道具だけ見ない）。
    const values = ['point-population', 'point-aging', 'point-future', 'point-radius']
    const byId = new Map(EVAL_CASES.map((testCase) => [testCase.id, testCase]))
    for (const id of [...values, 'point-compare']) {
      const expectation = byId.get(id)?.expect
      expect(expectation?.toolCalls?.[0]?.name, id).toBe('getAreaSummary')
      expect(JSON.stringify(expectation?.toolCalls?.[0]?.inputIncludes), id).toContain(
        '"here":true',
      )
      expect(
        expectation?.contains?.some((needle) => needle.startsWith('point:')),
        id,
      ).toBe(true)
    }
    for (const id of values) {
      const maxCalls = byId.get(id)?.expect.maxCalls
      expect(maxCalls?.['getStationProfile'], id).toBe(0)
      expect(maxCalls?.['getStationDetail'], id).toBe(0)
    }
    expect(byId.get('point-population')?.expect.textNotContains).toContain('地点の値ではなく')
    expect(byId.get('point-radius')?.expect.contains).toContain('point:139.642,35.55@2000')
  })

  it('地点を選んだまま駅を名前で聞いたら、その駅で答え、地点の円にも地点の断りにもしない', () => {
    const byId = new Map(EVAL_CASES.map((testCase) => [testCase.id, testCase]))
    expect(byId.get('point-other-station')?.expect.textNotContains).toContain('選んだ地点')
    expect(byId.get('point-named-station')?.expect.textNotContains).toContain('選んだ地点')
    expect(byId.get('point-named-station')?.expect.maxCalls?.['getAreaSummary']).toBe(0)
  })
})

describe('scoreCase：地図で選んだ地点で呼んだか（atPoint・2026-12・②-2）', () => {
  const POINT = { lon: 139.85237, lat: 35.76241 } as const
  const expectation = {
    atPoint: { lon: POINT.lon, lat: POINT.lat, tools: ['getHazardAtPoint'] },
  } as const
  const called = (input: Record<string, unknown>): EvalObserved => ({
    ...base,
    toolCalls: [{ name: 'getHazardAtPoint', input }],
  })

  it('地点の経度・緯度をそのまま渡せば通る', () => {
    expect(scoreCase(expectation, called({ lon: POINT.lon, lat: POINT.lat })).pass).toBe(true)
  })

  it('小数 4 桁に丸めて渡しても（ずれ数 m）通る。3 桁まで丸めると（約 56m）落ちる', () => {
    expect(scoreCase(expectation, called({ lon: 139.8524, lat: 35.7624 })).pass).toBe(true)
    expect(scoreCase(expectation, called({ lon: 139.852, lat: 35.762 })).pass).toBe(false)
  })

  it(`地点から ${POINT_MATCH_M}m を超える所（約 100m 先・近くの駅）で引いたら落ちる`, () => {
    expect(scoreCase(expectation, called({ lon: POINT.lon + 0.0011, lat: POINT.lat })).pass).toBe(
      false,
    )
    expect(scoreCase(expectation, called({ lon: 139.84756, lat: 35.76656 })).pass).toBe(false)
  })

  it('駅の grp で引いた（経度・緯度が無い）・数でない経度緯度・呼んでいない、はどれも落ちる', () => {
    expect(scoreCase(expectation, called({ grp: '亀有#0' })).pass).toBe(false)
    expect(scoreCase(expectation, called({ lon: '139.85237', lat: '35.76241' })).pass).toBe(false)
    expect(scoreCase(expectation, base).pass).toBe(false)
  })

  it('別のツールが地点で呼ばれていても、挙げたツールが地点で呼ばれていなければ落ちる', () => {
    const other: EvalObserved = {
      ...base,
      toolCalls: [{ name: 'findEvacuationSites', input: { lon: POINT.lon, lat: POINT.lat } }],
    }
    expect(scoreCase(expectation, other).pass).toBe(false)
  })

  it('同じツールを 2 回呼び、1 回が地点なら通る（grp の回を落とすのは forbidInputs）', () => {
    const twice: EvalObserved = {
      ...base,
      toolCalls: [
        { name: 'getHazardAtPoint', input: { grp: '亀有#0' } },
        { name: 'getHazardAtPoint', input: { lon: POINT.lon, lat: POINT.lat } },
      ],
    }
    expect(scoreCase(expectation, twice).pass).toBe(true)
    const strict = { ...expectation, forbidInputs: { getHazardAtPoint: ['grp'] } }
    expect(scoreCase(strict, twice).pass).toBe(false)
  })
})

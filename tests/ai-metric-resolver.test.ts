/**
 * src/ai/metric-resolver：指標キーの決定的な解決（純関数・カタログのみ参照）。
 *
 * LLM の往復（getMetricsCatalog 4〜6 回）を消すための中核。
 * 「近いが無効なキー」を吸収しつつ、**誤った指標を黙って出さない**ことを担保する。
 */

import { describe, expect, it } from 'vitest'
import { getEntry, isRankableKey, rankableEntries } from '@/shared/catalog'
import { RADII_M } from '@/shared/constants'
import { FUTURE_LEAD_YEAR } from '@/domain/area-summary/totals'
import { defaultKeyForBaseMetric, resolveMetricKey } from '@/ai/metric-resolver'

/** 成功を前提にキーだけ取り出す（失敗ならテストを落とす）。 */
function resolvedKey(spec: Parameters<typeof resolveMetricKey>[0]): string {
  const resolution = resolveMetricKey(spec)
  if (!resolution.ok) throw new Error(`解決できませんでした: ${resolution.error}`)
  return resolution.key
}

describe('resolveMetricKey：完全一致', () => {
  it('正確なキーはそのまま採用し、注記も付けない', () => {
    const resolution = resolveMetricKey({ metric: 'pop_gr_2020_2015_2km' })
    expect(resolution).toEqual({ ok: true, key: 'pop_gr_2020_2015_2km', note: null })
  })

  it('半径非依存の指標（rate_covid）もそのまま採用', () => {
    expect(resolvedKey({ metric: 'rate_covid' })).toBe('rate_covid')
  })

  it('前後の空白は無視する', () => {
    expect(resolvedKey({ metric: '  rate_yoy  ' })).toBe('rate_yoy')
  })

  it('キーと食い違う半径指定はキーを優先し、注記で明示する', () => {
    const resolution = resolveMetricKey({ metric: 'pop_gr_2020_2015_1km', radiusM: 2000 })
    expect(resolution.ok).toBe(true)
    if (!resolution.ok) return
    expect(resolution.key).toBe('pop_gr_2020_2015_1km')
    expect(resolution.note).toContain('1km')
  })
})

describe('resolveMetricKey：ファミリ名からの解決（往復削減の本体）', () => {
  it('人口増減率は「最新年・スパン5年・半径1km」を既定にする', () => {
    const resolution = resolveMetricKey({ metric: 'pop_gr' })
    expect(resolution.ok).toBe(true)
    if (!resolution.ok) return
    expect(resolution.key).toBe('pop_gr_2025_2020_1km')
    expect(resolution.note).toContain('2020→2025年')
    expect(resolution.note).toContain('1km')
  })

  it('半径を指定すればその半径で解決する（注記なし＝既定を使っていない）', () => {
    const resolution = resolveMetricKey({ metric: 'pop_gr', radiusM: 2000 })
    expect(resolution.ok).toBe(true)
    if (!resolution.ok) return
    expect(resolution.key).toBe('pop_gr_2025_2020_2km')
    expect(resolution.note).not.toContain('半径1km')
  })

  it('各ファミリの既定キーがカタログに実在し rankable である', () => {
    for (const base of [
      'pop_gr',
      'lp_gr',
      'bus_gr',
      'estab_gr',
      'emp_gr',
      'pop_gr_pred',
      'pop',
      'lp_med',
      'estab_n',
      'emp_n',
      'bus_n',
    ]) {
      const key = defaultKeyForBaseMetric(base)
      expect(key, `${base} の既定キー`).not.toBeNull()
      if (key === null) continue
      expect(getEntry(key)?.baseMetric).toBe(base)
      expect(isRankableKey(key)).toBe(true)
    }
  })

  it('地価増減率は 5 年スパン（2021→2026）を既定にする', () => {
    expect(defaultKeyForBaseMetric('lp_gr')).toBe('lp_gr_2026_2021_1km')
  })

  it('事業所・従業者の増減率は 2016→2021（5年）を既定にする', () => {
    expect(defaultKeyForBaseMetric('estab_gr')).toBe('estab_gr_2021_2016_1km')
    expect(defaultKeyForBaseMetric('emp_gr')).toBe('emp_gr_2021_2016_1km')
  })

  it('水準指標は最新年を既定にする（人口＝2025年）', () => {
    expect(defaultKeyForBaseMetric('pop')).toBe('pop_2025_1km')
  })

  it('人口は年を指定すればその年（2020 年も 2025 年も）・増減率は終点の年の、期間 5 年の組', () => {
    expect(resolvedKey({ metric: 'pop', year: 2020 })).toBe('pop_2020_1km')
    expect(resolvedKey({ metric: 'pop', year: 2025, radiusM: 500 })).toBe('pop_2025_500m')
    expect(resolvedKey({ metric: 'pop_gr', year: 2020 })).toBe('pop_gr_2020_2015_1km')
    expect(resolvedKey({ metric: 'pop_gr', year: 2025 })).toBe('pop_gr_2025_2020_1km')
    expect(resolvedKey({ metric: 'pop_gr', year: 2025, yearBase: 1995 })).toBe(
      'pop_gr_2025_1995_1km',
    )
  })

  it('2025 年の人口は、実績（pop）と推計（pop_pred）を取り違えない', () => {
    expect(resolvedKey({ metric: 'pop_2025' })).toBe('pop_2025_1km')
    expect(resolvedKey({ metric: 'pop_pred', year: 2025 })).toBe('pop_pred_2024_2025_1km')
  })

  it('使える年の案内は 2025 年から始まる', () => {
    const missing = resolveMetricKey({ metric: 'pop', year: 2018 })
    expect(missing.ok).toBe(false)
    if (missing.ok) return
    expect(missing.hint).toContain('利用できる年: 2025・2020・2015')
  })

  it('将来推計は最新の推計時点を既定にする', () => {
    const key = defaultKeyForBaseMetric('pop_pred')
    expect(key).not.toBeNull()
    if (key === null) return
    expect(getEntry(key)?.vintage).toBe(2024)
  })
})

describe('resolveMetricKey：将来推計の増減率は 2050 年を既定にする（260728 §10.8）', () => {
  it('年を付けないファミリ名は 2020→2050 年（5 年の規則だと、もう過ぎた 2020→2025 年になる）', () => {
    expect(resolveMetricKey({ metric: 'pop_gr_pred' })).toEqual({
      ok: true,
      key: 'pop_gr_pred_2024_2050_1km',
      note: '半径1km（既定）・2020→2050年（既定）',
    })
  })

  it('既定の終点はエリアの要約が先に言う年と同じ（同じ「将来」が道具ごとに別の年を指さない）', () => {
    const key = defaultKeyForBaseMetric('pop_gr_pred')
    expect(key === null ? null : getEntry(key)?.year).toBe(FUTURE_LEAD_YEAR)
  })

  it('半径を指定しても終点は 2050 年', () => {
    expect(resolvedKey({ metric: 'pop_gr_pred', radiusM: 500 })).toBe('pop_gr_pred_2024_2050_500m')
    expect(resolvedKey({ metric: 'pop_gr_pred', radiusM: 2000 })).toBe('pop_gr_pred_2024_2050_2km')
  })

  it('年を指定すればその年（既定で上書きしない・2040 年なら年の注記も付けない）', () => {
    expect(resolveMetricKey({ metric: 'pop_gr_pred', year: 2040 })).toEqual({
      ok: true,
      key: 'pop_gr_pred_2024_2040_1km',
      note: '半径1km（既定）',
    })
    expect(resolvedKey({ metric: 'pop_gr_pred', year: 2025 })).toBe('pop_gr_pred_2024_2025_1km')
    expect(resolvedKey({ metric: 'pop_gr_pred', year: 2070 })).toBe('pop_gr_pred_2024_2070_1km')
  })

  it('基準年（2020）だけなら、終点は既定の 2050 年', () => {
    expect(resolvedKey({ metric: 'pop_gr_pred', yearBase: 2020 })).toBe('pop_gr_pred_2024_2050_1km')
  })

  it('キーの形で渡しても同じ（年だけ書けばその年・年が無ければ 2050 年）', () => {
    expect(resolvedKey({ metric: 'pop_gr_pred_2040' })).toBe('pop_gr_pred_2024_2040_1km')
    expect(resolvedKey({ metric: 'pop_gr_pred_2km' })).toBe('pop_gr_pred_2024_2050_2km')
  })

  it('推計時点（2024）を年として渡すと、今までどおりエラーで 2050 年も候補に挙げる', () => {
    const resolution = resolveMetricKey({ metric: 'pop_gr_pred', year: 2024 })
    expect(resolution.ok).toBe(false)
    if (resolution.ok) return
    expect(resolution.hint).toContain('2020→2050')
  })

  it('実績の増減率は今までどおり 5 年（例外は将来推計だけ・所得は同じ 2020→2025 年のまま）', () => {
    expect(defaultKeyForBaseMetric('pop_gr')).toBe('pop_gr_2025_2020_1km')
    expect(defaultKeyForBaseMetric('inc_gr')).toBe('inc_gr_2025_2020_1km')
  })
})

/** 将来推計（推計時点を持つ・2050 年の値がある）のファミリと、その半径。 */
const PROJECTIONS = [
  ...new Set(
    rankableEntries
      .filter(({ vintage, year }) => vintage === 2024 && year === FUTURE_LEAD_YEAR)
      .map(({ baseMetric }) => baseMetric),
  ),
]

describe('resolveMetricKey：将来推計の人数も 2050 年を既定にする（260728 §10.9）', () => {
  it('年を付けないファミリ名は 2050 年（以前は、いちばん先の 2070 年だった）', () => {
    expect(resolveMetricKey({ metric: 'pop_pred' })).toEqual({
      ok: true,
      key: 'pop_pred_2024_2050_1km',
      note: '2024年推計（既定）・半径1km（既定）・2050年（既定）',
    })
  })

  it('どの将来推計のファミリも、どの半径でも、既定は 2050 年（同じ「将来」が指標ごとに別の年を指さない）', () => {
    expect(PROJECTIONS).toEqual(expect.arrayContaining(['pop_pred', 'pop_gr_pred']))
    for (const metric of PROJECTIONS) {
      for (const radiusM of RADII_M) {
        const entry = getEntry(resolvedKey({ metric, radiusM }))
        expect([entry?.year, entry?.radiusM], `${metric} ${radiusM}m`).toEqual([2050, radiusM])
      }
    }
  })

  it('半径だけを付けたキー・日本語の名前・前の版の推計でも同じ', () => {
    expect(resolvedKey({ metric: 'pop_pred_2km' })).toBe('pop_pred_2024_2050_2km')
    expect(resolvedKey({ metric: '将来推計人口' })).toBe('pop_pred_2024_2050_1km')
    expect(resolvedKey({ metric: 'pop_pred', vintage: 2018 })).toBe('pop_pred_2018_2050_1km')
  })

  it('年を指定すればその年（2070 年も、起点の 2020 年も）', () => {
    expect(resolveMetricKey({ metric: 'pop_pred', year: 2070 })).toEqual({
      ok: true,
      key: 'pop_pred_2024_2070_1km',
      // 2070 年は R6 推計だけなので、どの版の推計かは既定で選んでいない
      note: '半径1km（既定）',
    })
    expect(resolvedKey({ metric: 'pop_pred', year: 2020 })).toBe('pop_pred_2024_2020_1km')
    expect(resolvedKey({ metric: 'pop_pred_2040' })).toBe('pop_pred_2024_2040_1km')
  })

  it('実績の水準は今までどおり最新年', () => {
    expect(defaultKeyForBaseMetric('pop')).toBe('pop_2025_1km')
    expect(defaultKeyForBaseMetric('lp_med')).toBe('lp_med_2026_1km')
    expect(defaultKeyForBaseMetric('emp_n')).toBe('emp_n_2021_1km')
  })

  it('2050 年の無い将来推計（H30 推計の誤差）は、今までどおりある年', () => {
    expect(resolveMetricKey({ metric: 'pop_err' })).toEqual({
      ok: true,
      key: 'pop_err_2020_pred_2018_1km',
      note: '半径1km（既定）',
    })
  })
})

describe('resolveMetricKey：モデルが年を渡し忘れたら、質問に書かれた年（askedYears・260728 §10.9）', () => {
  it('人数も増減率も、質問の年', () => {
    expect(resolveMetricKey({ metric: 'pop_pred', askedYears: [2070] })).toEqual({
      ok: true,
      key: 'pop_pred_2024_2070_1km',
      note: '2024年推計（既定）・半径1km（既定）・2070年',
    })
    expect(resolveMetricKey({ metric: 'pop_gr_pred', askedYears: [2040] })).toEqual({
      ok: true,
      key: 'pop_gr_pred_2024_2040_1km',
      note: '半径1km（既定）・2020→2040年',
    })
    expect(resolvedKey({ metric: '将来推計人口', askedYears: [2060] })).toBe(
      'pop_pred_2024_2060_1km',
    )
    expect(resolvedKey({ metric: 'pop_pred_2km', askedYears: [2060] })).toBe(
      'pop_pred_2024_2060_2km',
    )
  })

  it('2 つ以上なら、値のある、いちばん先の年にして、入れなかった年を言う', () => {
    expect(resolveMetricKey({ metric: 'pop_pred', askedYears: [2030, 2040] })).toMatchObject({
      key: 'pop_pred_2024_2040_1km',
      note: expect.stringMatching(/・2040年（聞かれた 2030年は入っていない）$/),
    })
    // 値の無い年（入居の 2028 年など）は、値のある年と一緒なら言わない
    expect(resolveMetricKey({ metric: 'pop_pred', askedYears: [2045, 2028] })).toMatchObject({
      key: 'pop_pred_2024_2045_1km',
      note: expect.stringMatching(/・2045年$/),
    })
  })

  it('推計にある実績の年（2025 年）も、聞かれればその年', () => {
    expect(resolvedKey({ metric: 'pop_pred', askedYears: [2025] })).toBe('pop_pred_2024_2025_1km')
    expect(resolvedKey({ metric: 'pop_gr_pred', askedYears: [2025] })).toBe(
      'pop_gr_pred_2024_2025_1km',
    )
  })

  it('基準年だけを渡した回も、終点は質問の年', () => {
    expect(resolvedKey({ metric: 'pop_gr_pred', yearBase: 2020, askedYears: [2040] })).toBe(
      'pop_gr_pred_2024_2040_1km',
    )
  })

  it('道具に渡された年が勝つ（引数の年・キーの中の年・キーの丸ごと）', () => {
    expect(resolveMetricKey({ metric: 'pop_pred', year: 2050, askedYears: [2070] })).toEqual({
      ok: true,
      key: 'pop_pred_2024_2050_1km',
      note: '2024年推計（既定）・半径1km（既定）',
    })
    expect(resolvedKey({ metric: 'pop_pred', year: 2040, askedYears: [2070] })).toBe(
      'pop_pred_2024_2040_1km',
    )
    expect(resolvedKey({ metric: 'pop_pred_2040', askedYears: [2070] })).toBe(
      'pop_pred_2024_2040_1km',
    )
    expect(resolveMetricKey({ metric: 'pop_pred_2050', askedYears: [2070] })).toEqual(
      resolveMetricKey({ metric: 'pop_pred_2050' }),
    )
    expect(resolveMetricKey({ metric: 'pop_pred_2024_2040_1km', askedYears: [2070] })).toEqual({
      ok: true,
      key: 'pop_pred_2024_2040_1km',
      note: null,
    })
  })

  it('その年の値が無ければ、いちばん近い年にして、無いと言う（黙って別の年にしない）', () => {
    const near = (metric: string, year: number): readonly (string | null)[] => {
      const resolution = resolveMetricKey({ metric, askedYears: [year] })
      return resolution.ok ? [resolution.key, resolution.note?.split('・').at(-1) ?? null] : []
    }
    expect(near('pop_pred', 2036)).toEqual(['pop_pred_2024_2035_1km', '2035年（2036年の値は無い）'])
    expect(near('pop_pred', 2038)[0]).toBe('pop_pred_2024_2040_1km')
    expect(near('pop_pred', 2100)[0]).toBe('pop_pred_2024_2070_1km')
    // これからの年だけから選ぶ（2027 年に近いのは 2025 年だが、もう過ぎた年）
    expect(near('pop_pred', 2027)[0]).toBe('pop_pred_2024_2030_1km')
    // 同じ近さなら先の年（2030 年と 2040 年のまん中）
    expect(near('pop15_64_gr_pred', 2035)).toEqual([
      'pop15_64_gr_pred_2024_2040_1km',
      '2020→2040年（2035年の値は無い）',
    ])
    // 2050 年しか無い指標（将来の高齢化率）
    expect(near('pop65_share_pred', 2040)).toEqual([
      'pop65_share_pred_2024_2050_1km',
      '2050年（2040年の値は無い）',
    ])
  })

  it.each([2040, 2026])(
    '実績の指標には効かない（%s 年の話でも、期間の決め方は変わらない）',
    (year) => {
      // 地価は 2026 年の値がある。質問の年で選ぶと、増減率が 5 年（2021→2026 年）でない組になる
      const actual = ['pop', 'pop_gr', 'lp_med', 'lp_gr', 'emp_n', 'bus_n', 'rate_covid', 'pop_err']
      for (const metric of actual) {
        expect(resolveMetricKey({ metric, askedYears: [year] }), metric).toEqual(
          resolveMetricKey({ metric }),
        )
      }
    },
  )

  it('質問に年が無ければ（空・渡さない）既定のまま', () => {
    expect(resolveMetricKey({ metric: 'pop_pred', askedYears: [] })).toEqual(
      resolveMetricKey({ metric: 'pop_pred' }),
    )
  })
})

describe('resolveMetricKey：表記ゆれの吸収', () => {
  it('年ペアの順序が逆でも解決する（pop_gr_2015_2020_2km）', () => {
    expect(resolvedKey({ metric: 'pop_gr_2015_2020_2km' })).toBe('pop_gr_2020_2015_2km')
  })

  it('年ペアが無いキー（pop_gr_2km）は既定の年ペアで補う', () => {
    expect(resolvedKey({ metric: 'pop_gr_2km' })).toBe('pop_gr_2025_2020_2km')
  })

  it('半径の表記ゆれ（2000m 表記）を吸収する', () => {
    expect(resolvedKey({ metric: 'bus_gr_2000m' })).toBe('bus_gr_2km')
  })

  it('半径を km 数で渡しても解決する（radiusM=2 → 2km）', () => {
    expect(resolvedKey({ metric: 'pop_gr', radiusM: 2 })).toBe('pop_gr_2025_2020_2km')
  })

  it('大文字混じりでも解決する', () => {
    expect(resolvedKey({ metric: 'POP_GR', radiusM: 5000 })).toBe('pop_gr_2025_2020_5km')
  })

  it('年を1つだけ渡した場合は終点年として扱う', () => {
    expect(resolvedKey({ metric: 'pop_gr', year: 2015, radiusM: 1000 })).toBe(
      'pop_gr_2015_2010_1km',
    )
  })

  it('年ペアを明示すればその組合せを使う', () => {
    expect(resolvedKey({ metric: 'pop_gr', year: 2020, yearBase: 1995, radiusM: 1000 })).toBe(
      'pop_gr_2020_1995_1km',
    )
  })
})

describe('resolveMetricKey：半径の扱い', () => {
  it('非対応の半径は最も近い対応半径へ丸め、注記する（地価は 20km 非対応）', () => {
    const resolution = resolveMetricKey({ metric: 'lp_gr', radiusM: 20000 })
    expect(resolution.ok).toBe(true)
    if (!resolution.ok) return
    expect(getEntry(resolution.key)?.radiusM).toBe(10000)
    expect(resolution.note).toContain('20km')
    expect(resolution.note).toContain('10km')
  })

  it('半径非依存の指標に半径を渡しても解決し、無視した旨を注記する', () => {
    const resolution = resolveMetricKey({ metric: 'rate_covid', radiusM: 2000 })
    expect(resolution.ok).toBe(true)
    if (!resolution.ok) return
    expect(resolution.key).toBe('rate_covid')
  })

  it('ファミリ指定＋半径非依存でも同じ（rate ファミリ）', () => {
    const resolution = resolveMetricKey({ metric: 'rate_yoy', radiusM: 5000 })
    expect(resolution.ok).toBe(true)
    if (!resolution.ok) return
    expect(resolution.key).toBe('rate_yoy')
  })
})

describe('resolveMetricKey：確定させないケース（誤った指標を黙って出さない）', () => {
  it('未知のファミリはエラー＋候補を返す', () => {
    const resolution = resolveMetricKey({ metric: 'gdp_growth' })
    expect(resolution.ok).toBe(false)
    if (resolution.ok) return
    expect(resolution.error).toContain('未知')
    expect(resolution.hint).toContain('getMetricsCatalog')
  })

  it('ランキング不可の指標（フラグ）はエラー', () => {
    const resolution = resolveMetricKey({ metric: 'pop_lowbase_2015_1km' })
    expect(resolution.ok).toBe(false)
    if (resolution.ok) return
    expect(resolution.error).toContain('使えない')
  })

  it('基準年だけ（yearBase＝古い方の年）なら、その年から始まる組に解く（その年で終わる組ではない・2026-12-23）', () => {
    // 評価の「本郷三丁目から 3km 以内」で、モデルが yearBase:2015 だけを渡し、2010→2015 年の順位で答えた
    expect(resolvedKey({ metric: 'pop_gr', yearBase: 2015 })).toBe('pop_gr_2020_2015_1km')
    expect(resolvedKey({ metric: 'pop_gr', yearBase: 2020 })).toBe('pop_gr_2025_2020_1km')
    expect(resolvedKey({ metric: 'pop_gr', yearBase: 1995 })).toBe('pop_gr_2000_1995_1km')
    // その年から始まる組が無ければ（2025 年・水準の指標）、今までどおりその年の値を探す
    expect(resolvedKey({ metric: 'pop_gr', yearBase: 2025 })).toBe('pop_gr_2025_2020_1km')
    expect(resolvedKey({ metric: 'pop', yearBase: 2015 })).toBe('pop_2015_1km')
    // year（新しい方の年）だけのときと、両方のときは変わらない
    expect(resolvedKey({ metric: 'pop_gr', year: 2015 })).toBe('pop_gr_2015_2010_1km')
    expect(resolvedKey({ metric: 'pop_gr', year: 2025, yearBase: 2015 })).toBe(
      'pop_gr_2025_2015_1km',
    )
    // ほかの増減率は、その年で終わる組が無いので前と同じ
    expect(resolvedKey({ metric: 'emp_gr', yearBase: 2016 })).toBe('emp_gr_2021_2016_1km')
  })

  it('使える年の案内は全部の組を並べる（途中で切ると、ある組を無いと読ませる）', () => {
    const resolution = resolveMetricKey({ metric: 'pop_gr', year: 2018, yearBase: 2013 })
    if (resolution.ok) throw new Error('確定してしまった')
    const pairs = resolution.hint.replace('利用できる年: ', '').split('・')
    expect(pairs).toHaveLength(15)
    expect(pairs).toEqual(expect.arrayContaining(['2020→2025', '1995→2025', '1995→2000']))
  })

  it('存在しない年を明示したらエラー＋利用可能な年を返す', () => {
    const resolution = resolveMetricKey({ metric: 'pop_gr', year: 2018, yearBase: 2013 })
    expect(resolution.ok).toBe(false)
    if (resolution.ok) return
    expect(resolution.error).toContain('年')
    expect(resolution.hint).toContain('2020')
  })

  it('空文字はエラー', () => {
    expect(resolveMetricKey({ metric: '   ' }).ok).toBe(false)
  })
})

describe('resolveMetricKey：人口の年齢（2026-11-24・計画書 261122 §7.2）', () => {
  it('年齢のファミリは既定の年と半径で解ける（実績は 2020 年・増減率は 2015→2020・将来は 2050 年）', () => {
    expect(defaultKeyForBaseMetric('pop15_64')).toBe('pop15_64_2020_1km')
    expect(defaultKeyForBaseMetric('pop65_share')).toBe('pop65_share_2020_1km')
    expect(defaultKeyForBaseMetric('pop15_64_gr')).toBe('pop15_64_gr_2020_2015_1km')
    expect(defaultKeyForBaseMetric('pop15_64_gr_pred')).toBe(
      `pop15_64_gr_pred_2024_${FUTURE_LEAD_YEAR}_1km`,
    )
    expect(defaultKeyForBaseMetric('pop65_gr_pred')).toBe('pop65_gr_pred_2024_2050_1km')
    expect(defaultKeyForBaseMetric('pop65_share_pred')).toBe('pop65_share_pred_2024_2050_1km')
  })

  it('最長一致：pop15_64_gr_pred を pop15_64_gr や pop15_64 に解かない', () => {
    expect(resolvedKey({ metric: 'pop15_64_gr_pred_2040_2km' })).toBe(
      'pop15_64_gr_pred_2024_2040_2km',
    )
    expect(resolvedKey({ metric: 'pop15_64_gr_2km' })).toBe('pop15_64_gr_2020_2015_2km')
    expect(resolvedKey({ metric: 'pop65_share_pred' })).toBe('pop65_share_pred_2024_2050_1km')
  })

  it('前方一致の守り：pop_ のあとに年・半径でない語が続く指定は、総数の pop に解かず候補を返す', () => {
    for (const metric of ['pop_15_64_2020_1km', 'pop_young', 'pop_65_share', 'pop_lowbase']) {
      const resolution = resolveMetricKey({ metric })
      expect(resolution.ok, metric).toBe(false)
      if (resolution.ok) continue
      expect(resolution.error).toContain('年・半径でない語')
    }
    const typo = resolveMetricKey({ metric: 'pop_15_64_2020_1km' })
    expect(typo.ok).toBe(false)
    if (typo.ok) return
    expect(typo.didYouMean[0]).toBe('pop15_64')
    expect(typo.hint).toContain('生産年齢人口')
  })

  it('前方一致の守りの候補：前方の一致のあとに、同じカテゴリのファミリ（年齢を含む）を並べる（8 件まで）', () => {
    const young = resolveMetricKey({ metric: 'pop_young_2020_1km' })
    expect(young.ok).toBe(false)
    if (young.ok) return
    expect(young.didYouMean[0]).toBe('pop')
    expect(young.didYouMean).toEqual(expect.arrayContaining(['pop0_14_share', 'pop65_share']))
    expect(young.didYouMean.length).toBeLessThanOrEqual(8)
    expect(young.hint).toContain('年少人口の割合')
    const future = resolveMetricKey({ metric: 'pop_pred_young_2024_2050_1km' })
    expect(future.ok).toBe(false)
    if (future.ok) return
    expect(future.didYouMean.slice(0, 2)).toEqual(['pop_pred', 'pop'])
    expect(future.didYouMean).toEqual(
      expect.arrayContaining(['pop_gr_pred', 'pop15_64_gr_pred', 'pop65_share_pred']),
    )
  })

  it('年・半径・推計の時点だけが続く指定は、今までどおり解く', () => {
    expect(resolvedKey({ metric: 'pop_2020' })).toBe('pop_2020_1km')
    expect(resolvedKey({ metric: 'pop_pred_r6_2050' })).toBe('pop_pred_2024_2050_1km')
    expect(resolvedKey({ metric: 'pop_2020年' })).toBe('pop_2020_1km')
    expect(resolvedKey({ metric: 'pop_gr__2km' })).toBe('pop_gr_2025_2020_2km')
  })

  it('日本語名と同じ指定は、そのファミリで解く（括弧の前でも・全角の括弧でも）。解いたことを注記に書く', () => {
    const aging = resolveMetricKey({ metric: '高齢化率' })
    expect(aging.ok).toBe(true)
    if (!aging.ok) return
    expect(aging.key).toBe('pop65_share_2020_1km')
    expect(aging.note).toContain('「高齢化率」＝pop65_share')
    expect(resolvedKey({ metric: '生産年齢人口' })).toBe('pop15_64_2020_1km')
    expect(resolvedKey({ metric: '生産年齢人口の将来増減率', radiusM: 2000 })).toBe(
      'pop15_64_gr_pred_2024_2050_2km',
    )
    expect(resolvedKey({ metric: '将来の高齢化率' })).toBe('pop65_share_pred_2024_2050_1km')
    expect(resolvedKey({ metric: '高齢化率（65歳以上の割合）' })).toBe('pop65_share_2020_1km')
    expect(resolvedKey({ metric: '人口増減率' })).toBe('pop_gr_2025_2020_1km')
  })

  it('あいまいな日本語は解かず、近いファミリを候補に返す（高齢者・働く世代）', () => {
    const elderly = resolveMetricKey({ metric: '高齢者' })
    expect(elderly.ok).toBe(false)
    if (elderly.ok) return
    expect(elderly.didYouMean).toEqual(expect.arrayContaining(['pop65_share', 'pop65_gr_pred']))
    expect(elderly.hint).toContain('高齢化率')
    const workers = resolveMetricKey({ metric: '働く世代の増え方' })
    expect(workers.ok).toBe(false)
    if (workers.ok) return
    expect(workers.didYouMean).toContain('pop15_64_gr')
  })

  it('日本語の候補：語の字が名前に同じ順で現れるものも拾う。語が名前を含むものは長い名前から', () => {
    const future = resolveMetricKey({ metric: '将来人口' })
    expect(future.ok).toBe(false)
    if (future.ok) return
    expect(future.didYouMean).toEqual(expect.arrayContaining(['pop_pred', 'pop_gr_pred']))
    expect(future.hint).toContain('将来推計人口')
    const shares = resolveMetricKey({ metric: '人口の割合' })
    expect(shares.ok).toBe(false)
    if (shares.ok) return
    expect(shares.didYouMean).toEqual(expect.arrayContaining(['pop15_64_share', 'pop0_14_share']))
    const working = resolveMetricKey({ metric: '2050年の生産年齢人口' })
    expect(working.ok).toBe(false)
    if (working.ok) return
    expect(working.didYouMean.indexOf('pop15_64')).toBeLessThan(working.didYouMean.indexOf('pop'))
  })

  it('日本語の名前がどの指標にも近くなければ、今までどおりカタログを案内する', () => {
    const resolution = resolveMetricKey({ metric: '気温' })
    expect(resolution.ok).toBe(false)
    if (resolution.ok) return
    expect(resolution.hint).toContain('getMetricsCatalog')
    expect(resolution.didYouMean).toEqual([])
  })
})

describe('resolveMetricKey：中古マンション（2026-12-10・計画書 261210 §3.11）', () => {
  it('70㎡換算は半径に依らない 1 つのキー（半径を渡しても同じ）', () => {
    expect(resolvedKey({ metric: 'condo70' })).toBe('condo70')
    expect(resolvedKey({ metric: 'condo70', radiusM: 1000 })).toBe('condo70')
  })

  it('増減率は既定 5 年（最新の点と 5 年前の点）・基準の年で 10・15 年', () => {
    const growth = resolveMetricKey({ metric: 'condo70_gr' })
    expect(growth.ok).toBe(true)
    if (!growth.ok) return
    expect(growth.key).toBe('condo70_gr_5y')
    expect(growth.note).toContain('（既定）')
    expect(resolvedKey({ metric: 'condo70_gr', yearBase: 2016 })).toBe('condo70_gr_10y')
    expect(resolvedKey({ metric: 'condo70_gr', yearBase: 2011 })).toBe('condo70_gr_15y')
  })

  it('日本語名で解く（取引価格・その増減率）。「中古マンション」「マンション価格」は 2 つの候補を返す', () => {
    expect(resolvedKey({ metric: '中古マンションの取引価格' })).toBe('condo70')
    expect(resolvedKey({ metric: '中古マンションの取引価格の増減率' })).toBe('condo70_gr_5y')
    for (const word of ['中古マンション', 'マンション価格', '70㎡換算']) {
      const resolution = resolveMetricKey({ metric: word })
      expect(resolution.ok, word).toBe(false)
      if (resolution.ok) continue
      expect(resolution.didYouMean, word).toEqual(['condo70', 'condo70_gr'])
    }
  })

  it('推移の点・中央値・件数は順位に使えない（候補に 70㎡換算と増減率を返す）', () => {
    for (const metric of ['condo70_t_2020', 'condo70_med', 'condo_n']) {
      const resolution = resolveMetricKey({ metric })
      expect(resolution.ok, metric).toBe(false)
      if (resolution.ok) continue
      expect(resolution.didYouMean, metric).toContain('condo70')
    }
  })
})

describe('resolveMetricKey：不変条件', () => {
  it('成功時のキーは必ずカタログに実在し rankable', () => {
    const specs: Parameters<typeof resolveMetricKey>[0][] = [
      { metric: 'pop_gr' },
      { metric: 'pop_gr', radiusM: 500 },
      { metric: 'lp_gr', radiusM: 20000 },
      { metric: 'rate_covid', radiusM: 2000 },
      { metric: 'bus_gr_2000m' },
      { metric: 'pop_gr_2015_2020_2km' },
      { metric: 'emp_n', radiusM: 10000 },
      { metric: 'pop_pred', year: 2050, radiusM: 2000 },
    ]
    for (const spec of specs) {
      const resolution = resolveMetricKey(spec)
      expect(resolution.ok, `${spec.metric} が解決できる`).toBe(true)
      if (!resolution.ok) continue
      expect(isRankableKey(resolution.key), `${resolution.key} は rankable`).toBe(true)
    }
  })

  it('同じ入力は常に同じキーになる（決定的）', () => {
    for (let i = 0; i < 3; i += 1) {
      expect(resolvedKey({ metric: 'pop_gr', radiusM: 2000 })).toBe('pop_gr_2025_2020_2km')
    }
  })
})

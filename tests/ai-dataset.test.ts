import { describe, expect, it } from 'vitest'
import {
  columnsFromKeys,
  DATASET_MAX_VALUE_COLUMNS,
  resolveDatasetColumns,
  type DatasetColumn,
} from '@/ai/dataset/columns'
import { buildDatasetCsv, datasetNotes, datasetPreview, datasetRowCount } from '@/ai/dataset/csv'
import {
  noProjectionNotes,
  passengerColumnNotes,
  projectionBaseKeys,
  provisionalColumnNotes,
} from '@/ai/dataset/column-notes'
import {
  DATASET_URL_TTL_MS,
  datasetQuerySchema,
  signDatasetToken,
  verifyDatasetToken,
} from '@/ai/dataset/token'
import { entries } from '@/shared/catalog'
import { type StationListItem } from '@/shared/api'

/**
 * **build_dataset の純粋部**（`docs/260828_research_claude_auth.md` §5.3 PR-5）。
 *
 * 固定するのは、①列解決がカタログだけを参照し決定的であること（ファミリ×年の展開・
 * 重複排除・上限・フラグ列の自動同伴）、②CSV の欠損の非対称（値=空欄／フラグ=0）と
 * RFC 4180 の引用、③署名 URL の検証（改竄・期限切れ・別鍵を区別して落とす）。
 */

describe('resolveDatasetColumns（列解決＝カタログが単一の真実）', () => {
  it('完全一致キーはそのまま採用する', () => {
    const result = resolveDatasetColumns(['pop_2020_1km'], undefined, undefined)
    if (!result.ok) throw new Error(result.error)
    expect(result.valueKeys).toEqual(['pop_2020_1km'])
  })

  it('ファミリは既定（1km・直近）で確定し、埋めた事実を notes に残す', () => {
    const result = resolveDatasetColumns(['pop_gr'], undefined, undefined)
    if (!result.ok) throw new Error(result.error)
    expect(result.valueKeys).toEqual(['pop_gr_2025_2020_1km'])
    expect(result.notes.length).toBeGreaterThan(0)
    // 増減率の信頼性フラグ列が自動で同伴する（§5.4-4 を CSV の形で強制）。
    expect(result.flagKeys).toContain('pop_lowbase_2020_1km')
    const flagColumn = result.columns.find((column) => column.key === 'pop_lowbase_2020_1km')
    expect(flagColumn?.role).toBe('flag')
  })

  it('2025 年の人口には参考値の印の列が同伴し、どの値の印か・注意だけ（行を除外しない）と分かる', () => {
    const result = resolveDatasetColumns(['pop', 'pop_gr'], undefined, undefined)
    if (!result.ok) throw new Error(result.error)
    expect(result.valueKeys).toEqual(['pop_2025_1km', 'pop_gr_2025_2020_1km'])
    expect(result.flagKeys).toEqual(['pop_pooled_2025_1km', 'pop_lowbase_2020_1km'])
    const columnOf = (key: string) => result.columns.find((column) => column.key === key)
    expect(columnOf('pop_2025_1km')).toMatchObject({
      reliabilityFlagKey: null,
      noticeFlagKey: 'pop_pooled_2025_1km',
    })
    expect(columnOf('pop_pooled_2025_1km')?.noticeOnly).toBe(true)
    // 除外に使うフラグと値の列には、注意だけの印を付けない（JSON にも出さない）
    for (const key of ['pop_lowbase_2020_1km', 'pop_2025_1km', 'pop_gr_2025_2020_1km']) {
      expect(columnOf(key), key).not.toHaveProperty('noticeOnly')
    }
  })

  it('注意だけのフラグは、どの指標の除外にも使わないもの（年齢不詳・コロナの被覆・所得の政令市も同じ扱い）', () => {
    const noticeOnlyOf = (metric: string): readonly string[] => {
      const result = resolveDatasetColumns([metric], undefined, undefined)
      if (!result.ok) throw new Error(result.error)
      return result.columns
        .filter((column) => column.noticeOnly === true)
        .map((column) => column.key)
    }
    expect(noticeOnlyOf('pop65_share_2020_1km')).toEqual(['pop_ageunk_2020_1km'])
    expect(noticeOnlyOf('rate_covid')).toEqual(['flag_covid'])
    expect(noticeOnlyOf('inc_total_2025_1km')).toEqual(['inc_city_only_1km'])
    expect(noticeOnlyOf('condo70')).toEqual([])
    expect(noticeOnlyOf('pop_gr_2020_2015_1km')).toEqual([])
  })

  it('years 配列はファミリ×各年に展開される', () => {
    const result = resolveDatasetColumns(['pop'], undefined, [2015, 2020])
    if (!result.ok) throw new Error(result.error)
    expect(result.valueKeys).toEqual(['pop_2015_1km', 'pop_2020_1km'])
  })

  it('radiusM でファミリの半径が確定する', () => {
    const result = resolveDatasetColumns(['pop'], 2000, undefined)
    if (!result.ok) throw new Error(result.error)
    expect(result.valueKeys).toEqual(['pop_2025_2km'])
  })

  it('重複（ファミリと完全一致キーが同じ列）を落とす', () => {
    const result = resolveDatasetColumns(['pop', 'pop_2025_1km'], undefined, undefined)
    if (!result.ok) throw new Error(result.error)
    expect(result.valueKeys).toEqual(['pop_2025_1km'])
  })

  it('重複は最初に出た順で落とす（値の列も、既定の注記も 1 つずつ）', () => {
    const result = resolveDatasetColumns(
      ['pop_2025_1km', 'pax_2024', 'pop', 'pax_2024', 'pop_gr', 'pop_gr'],
      undefined,
      undefined,
    )
    if (!result.ok) throw new Error(result.error)
    expect(result.valueKeys).toEqual(['pop_2025_1km', 'pax_2024', 'pop_gr_2025_2020_1km'])
    const popGrNotes = result.notes.filter((note) => note.startsWith('pop_gr: '))
    expect(popGrNotes).toHaveLength(1)
  })

  it('未知の指標は確定させず候補を返す', () => {
    const result = resolveDatasetColumns(['xyz_abc'], undefined, undefined)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain('未知の指標')
  })

  it('フラグ列の直接指定は弾く（自動で同伴するため）', () => {
    const flagEntry = entries.find((entry) => entry.kind === 'flag')
    expect(flagEntry).toBeDefined()
    if (flagEntry === undefined) return
    const result = resolveDatasetColumns([flagEntry.key], undefined, undefined)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain('フラグ列')
  })

  it('70㎡換算には件数と平均築年数の列を、そのすぐ後に添えて notes に書く（2026-12-12・不動産 PR-5・D-12）', () => {
    const result = resolveDatasetColumns(['pax', 'condo70', 'pop'], undefined, undefined)
    if (!result.ok) throw new Error(result.error)
    const [pax, pop] = result.valueKeys.filter((key) => !key.startsWith('condo'))
    expect(result.valueKeys).toEqual([pax, 'condo70', 'condo_n', 'condo_age', pop])
    expect(result.notes).toContain(
      'condo70: 件数と平均築年数の列（condo_n・condo_age）を添えた——値は築年数で動くので一緒に見る',
    )
    // 件数が少ない（⚠）フラグ列は 1 回だけ（70㎡換算と平均築年数で同じ列）
    expect(result.flagKeys.filter((key) => key === 'condo_lown')).toHaveLength(1)
    expect(result.columns.find((column) => column.key === 'condo_age')?.role).toBe('value')
  })

  it('頼まれた列は重ねず、頼まれた列には「添えた」と書かない（順は頼まれた順のまま）', () => {
    const result = resolveDatasetColumns(['condo_age', 'condo70'], undefined, undefined)
    if (!result.ok) throw new Error(result.error)
    expect(result.valueKeys).toEqual(['condo_age', 'condo70', 'condo_n'])
    expect(result.notes).toEqual([
      'condo70: 件数と平均築年数の列（condo_n）を添えた——値は築年数で動くので一緒に見る',
    ])
    const both = resolveDatasetColumns(['condo70', 'condo_n', 'condo_age'], undefined, undefined)
    if (!both.ok) throw new Error(both.error)
    expect(both.valueKeys).toEqual(['condo70', 'condo_n', 'condo_age'])
    expect(both.notes).toEqual([])
  })

  it('添える列の無い指標（増減率・人口）は以前と同じ列', () => {
    const result = resolveDatasetColumns(['condo70_gr_10y', 'pop_2020_1km'], undefined, undefined)
    if (!result.ok) throw new Error(result.error)
    expect(result.valueKeys).toEqual(['condo70_gr_10y', 'pop_2020_1km'])
    expect(result.notes).toEqual([])
  })

  it(`上限（${DATASET_MAX_VALUE_COLUMNS}）は頼まれた列で数える（添える列のせいで断らない）`, () => {
    const others = entries
      .filter((entry) => entry.kind !== 'flag' && entry.category !== 'condo')
      .slice(0, DATASET_MAX_VALUE_COLUMNS - 1)
      .map((entry) => entry.key)
    const result = resolveDatasetColumns([...others, 'condo70'], undefined, undefined)
    if (!result.ok) throw new Error(result.error)
    expect(result.valueKeys).toHaveLength(DATASET_MAX_VALUE_COLUMNS + 2)
  })

  it(`値列が上限（${DATASET_MAX_VALUE_COLUMNS}）を超えたら確定させない`, () => {
    const keys = entries
      .filter((entry) => entry.kind !== 'flag')
      .slice(0, DATASET_MAX_VALUE_COLUMNS + 1)
      .map((entry) => entry.key)
    expect(keys.length).toBe(DATASET_MAX_VALUE_COLUMNS + 1)
    const result = resolveDatasetColumns(keys, undefined, undefined)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain('列が多すぎます')
  })
})

/**
 * 確定できない指定は**全部**まとめて返す（2026-12-13・プラグイン 0.8.26）。以前は最初の 1 つで止めていたので、無い年の
 * 指標を 2〜3 個頼んだモデルは、1 つ直すたびに build_dataset を呼び直していた（東急東横線の需要分析で最大 4 回）。
 */
describe('resolveDatasetColumns：確定できない指定は全部まとめて返す', () => {
  // 黄金テストの 1 回目の呼び出しから（2026-12-13 の main・「今後 10 年」に合わせて 2035 年を頼んだ）。
  const ASKED = [
    'pax_2019',
    'pax_2024',
    'rate_covid',
    'pop_gr_pred_2024_2035_1km', // 総人口の将来は 2035 年がある（5 年ごと）
    'pop15_64_gr_pred_2024_2035_1km', // 15〜64 歳は 2030・2040・2050 年だけ
    'pop65_gr_pred_2024_2035_1km', // 65 歳以上は 2050 年だけ
    'pop65_share_2020_1km',
  ]

  it('無い年の指標が 2 つ → 1 つのエラーで両方を言い、指定ごとの失敗を problems に並べる', () => {
    const result = resolveDatasetColumns(ASKED, undefined, undefined)
    if (result.ok) throw new Error('確定してしまった')
    expect(result.problems?.map((each) => each.metric)).toEqual([
      'pop15_64_gr_pred_2024_2035_1km',
      'pop65_gr_pred_2024_2035_1km',
    ])
    expect(result.error).toContain('指標を 2 件確定できませんでした')
    expect(result.error).toContain('pop15_64_gr_pred_2024_2035_1km（2024・2035）')
    expect(result.error).toContain('pop65_gr_pred_2024_2035_1km（2024・2035）')
    // 使える年は指定ごとに言う
    expect(result.hint).toContain(
      'pop15_64_gr_pred_2024_2035_1km: 利用できる年: 2020→2030・2020→2040・2020→2050',
    )
    expect(result.hint).toContain('pop65_gr_pred_2024_2035_1km: 利用できる年: 2020→2050')
    expect(result.hint).toContain('1 回で呼び直す')
    // 確定できた指標（2035 年のある総人口の将来など）は失敗に入れない
    expect(result.error).not.toContain(' pop_gr_pred_2024_2035_1km')
  })

  it('まとめた候補は指定ごとに交互に並べる（上限で切っても、どちらの指標の候補も残る）', () => {
    const result = resolveDatasetColumns(ASKED, undefined, undefined)
    if (result.ok) throw new Error('確定してしまった')
    expect(result.didYouMean).toContain('pop15_64_gr_pred_2024_2030_1km')
    expect(result.didYouMean).toContain('pop65_gr_pred_2024_2050_1km')
    expect(result.didYouMean[0]?.startsWith('pop15_64_gr_pred')).toBe(true)
    expect(result.didYouMean[1]?.startsWith('pop65_gr_pred')).toBe(true)
    expect(result.didYouMean.length).toBeLessThanOrEqual(16)
    expect(new Set(result.didYouMean).size).toBe(result.didYouMean.length)
    // 指定ごとの候補は problems に全部残る
    expect(result.problems?.[1]?.didYouMean).toContain('pop65_gr_pred_2024_2050_20km')
  })

  it('1 つだけなら以前と同じ形（problems は付けない）', () => {
    const result = resolveDatasetColumns(
      ['pax_2024', 'pop15_64_gr_pred_2024_2035_1km'],
      undefined,
      undefined,
    )
    if (result.ok) throw new Error('確定してしまった')
    expect(result.error).toBe(
      '指定した年の指標がありません: pop15_64_gr_pred_2024_2035_1km（2024・2035）',
    )
    expect(result.hint).toBe('利用できる年: 2020→2030・2020→2040・2020→2050')
    expect(result).not.toHaveProperty('problems')
  })

  it('years 配列で展開した年も、無い年を全部言う（最初の年で止めず・同じ指標の年は 1 件にまとめる）', () => {
    const result = resolveDatasetColumns(['pop65_gr_pred', 'pop'], undefined, [2030, 2040])
    if (result.ok) throw new Error('確定してしまった')
    // pop は 2030・2040 年が無い・pop65_gr_pred も 2050 年だけ＝指標ごとに 1 件（年ごとの 4 件にしない）
    expect(result.problems?.map((each) => each.error)).toEqual([
      expect.stringContaining('（pop65_gr_pred × 2030年。同じ理由で 2040年も）'),
      expect.stringContaining('（pop × 2030年。同じ理由で 2040年も）'),
    ])
    expect(result.error).toContain('指標を 2 件確定できませんでした')
    // 使える年は指標ごとに 1 回だけ
    expect(result.hint.match(/pop65_gr_pred: 利用できる年/gu)).toHaveLength(1)
    expect(result.hint.match(/(^|／ )pop: 利用できる年/gu)).toHaveLength(1)
  })

  it('years に 2011〜2024 年を渡して pop（5 年ごと）を頼んでも、使える年を 1 回だけ言う（以前と同じ形）', () => {
    // 2026-11-25 の輸送計画で実際にあった頼み方（pax の年ごとの列を作るつもりで、years が pop にも効いた）
    const years = Array.from({ length: 14 }, (_, index) => 2011 + index)
    const result = resolveDatasetColumns(['pax', 'pop'], 1000, years)
    if (result.ok) throw new Error('確定してしまった')
    expect(result).not.toHaveProperty('problems')
    expect(result.error).toBe(
      '指定した年の指標がありません: pop（2011）（pop × 2011年。同じ理由で ' +
        '2012・2013・2014・2016・2017・2018・2019・2021・2022・2023・2024年も）',
    )
    expect(result.hint.match(/利用できる年/gu)).toHaveLength(1)
  })

  it('種類の違う失敗（未知の指標・フラグ列の直接指定）も一緒に言う', () => {
    const flagEntry = entries.find((entry) => entry.kind === 'flag')
    if (flagEntry === undefined) throw new Error('フラグ列がカタログに無い')
    const result = resolveDatasetColumns(
      ['xyz_abc', 'pop_2020_1km', flagEntry.key],
      undefined,
      undefined,
    )
    if (result.ok) throw new Error('確定してしまった')
    expect(result.problems?.map((each) => each.metric)).toEqual(['xyz_abc', flagEntry.key])
    expect(result.error).toContain('未知の指標')
    expect(result.error).toContain('フラグ列は直接指定できません')
  })
})

describe('columnsFromKeys（署名トークンからの再構成）', () => {
  it('実在キーはカタログの kind から role を導く', () => {
    const result = columnsFromKeys(['pop_2020_1km', 'pop_lowbase_2015_1km'])
    if (!result.ok) throw new Error('missing')
    expect(result.columns.map((column) => column.role)).toEqual(['value', 'flag'])
  })

  it('カタログに無いキーは missing で返す（黙って欠けさせない）', () => {
    const result = columnsFromKeys(['pop_2020_1km', 'gone_key'])
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.missing).toEqual(['gone_key'])
  })
})

// --- CSV（形の固定・カタログ非依存の合成フィクスチャ） ---------------------

const stationA: StationListItem = {
  grp: 'A#0',
  stationName: 'エー',
  label: 'エー',
  prefecture: '東京都',
  municipality: '千代田区',
  municipalityCode: '13101',
  lon: 139.7,
  lat: 35.6,
  nOp: 2,
  operators: '東急電鉄・東京地下鉄',
  paxLatest: 100,
}
const stationB: StationListItem = {
  ...stationA,
  grp: 'B#0',
  label: 'ビー,"引用"', // RFC 4180 の引用が要る駅名
  municipality: null,
  municipalityCode: null,
  operators: null, // 会社の分からない駅は空欄（値の欠損と同じ）
}
const valueColumn: DatasetColumn = {
  key: 'pop_2020_1km',
  role: 'value',
  labelJa: '人口',
  unit: '人',
  kind: 'level',
  category: 'population',
  radiusM: 1000,
  year: 2020,
  yearBase: null,
  vintage: null,
  reliabilityFlagKey: 'pop_flag',
  noticeFlagKey: 'pop_flag',
  source: 'S',
  license: 'L',
}
const flagColumn: DatasetColumn = {
  ...valueColumn,
  key: 'pop_flag',
  role: 'flag',
  kind: 'flag',
  reliabilityFlagKey: null,
  noticeFlagKey: null,
}
const columns = [valueColumn, flagColumn]
const values = { 'A#0': { pop_2020_1km: 5000, pop_flag: 1 } } // B は両列とも欠損

describe('buildDatasetCsv（欠損の非対称と引用）', () => {
  it('wide：値の欠損は空欄・フラグの欠損は 0・引用符とカンマは RFC 4180', () => {
    const csv = buildDatasetCsv([stationA, stationB], values, columns, 'wide')
    expect(csv).toBe(
      [
        'grp,station_name,prefecture,municipality,municipality_code,lon,lat,operators,pop_2020_1km,pop_flag',
        'A#0,エー,東京都,千代田区,13101,139.7,35.6,東急電鉄・東京地下鉄,5000,1',
        'B#0,"ビー,""引用""",東京都,,,139.7,35.6,,,0',
        '',
      ].join('\n'),
    )
    expect(datasetRowCount([stationA, stationB], values, columns, 'wide')).toBe(2)
  })

  it('operators に「,」が入っていても引用して 1 列のまま（識別列も RFC 4180）', () => {
    const csv = buildDatasetCsv(
      [{ ...stationA, operators: '会社A,会社B' }],
      values,
      columns,
      'wide',
    )
    expect(csv.split('\n')[1]).toBe(
      'A#0,エー,東京都,千代田区,13101,139.7,35.6,"会社A,会社B",5000,1',
    )
  })

  it('long：識別列は以前のまま（operators は wide だけ）', () => {
    const csv = buildDatasetCsv([stationA], values, columns, 'long')
    expect(csv.split('\n')[0]).toBe('grp,station_name,prefecture,key,value')
    expect(csv).not.toContain('東急電鉄')
  })

  it('long：値の欠損は行を作らない・フラグは 0 の行を作る', () => {
    const csv = buildDatasetCsv([stationA, stationB], values, columns, 'long')
    const lines = csv.trimEnd().split('\n')
    expect(lines[0]).toBe('grp,station_name,prefecture,key,value')
    expect(lines).toHaveLength(1 + 3) // A の値・A のフラグ・B のフラグ（B の値は欠損＝行なし）
    expect(lines).toContain('B#0,"ビー,""引用""",東京都,pop_flag,0')
    expect(datasetRowCount([stationA, stationB], values, columns, 'long')).toBe(3)
  })

  it('プレビューは先頭 5 行まで（ヘッダは別枠）', () => {
    const preview = datasetPreview([stationA, stationB], values, columns, 'wide')
    expect(preview.header[0]).toBe('grp')
    expect(preview.rows).toHaveLength(2)
    expect(preview.rows[0]?.[0]).toBe('A#0')
  })

  it('notes：欠損セル数・フラグの意味・フラグ該当数を全部言う', () => {
    const notes = datasetNotes([stationA, stationB], values, columns)
    expect(notes.join('\n')).toContain('1 セル')
    expect(notes.join('\n')).toContain('pop_2020_1km=1')
    expect(notes.join('\n')).toContain('1=注意')
    expect(notes.join('\n')).toContain('pop_flag=1')
    expect(notes.join('\n')).toContain('該当行は除外するか注記して使うこと')
    expect(notes.join('\n')).not.toContain('除外せず')
  })

  it('notes：注意だけのフラグ列は「除外せず、注記して使う」（除外に使うフラグの文とは分ける）', () => {
    const notice = { ...flagColumn, key: 'pop_notice', noticeOnly: true as const }
    const both = datasetNotes([stationA], values, [...columns, notice])
    expect(both).toContain(
      'フラグ列は 1=注意（低分母・極端値など）・0=該当なし。該当行は除外するか注記して使うこと。',
    )
    expect(both).toContain(
      '注意だけのフラグ列（pop_notice）は 1=注意・0=該当なし。これだけが 1 の行は値を使えるので、除外せず、注記して使うこと（除外のフラグ列も 1 の行は、そちらに従う）。',
    )
    // 注意だけのフラグしか無ければ「除外するか」とも「除外のフラグ列」とも言わない
    const only = datasetNotes([stationA], values, [valueColumn, notice]).join('\n')
    expect(only).toContain('これだけが 1 の行は値を使えるので、除外せず、注記して使うこと。')
    expect(only).not.toMatch(/除外するか|除外のフラグ列/)
  })
})

/**
 * 乗降客数は駅にある全社・全路線の合計（2026-12-13・プラグイン 0.8.26）。それを言わずにいたら、沿線の需要を見るモデルは
 * 乗換駅を見分けようと駅ごとに詳細を引いた（東急東横線で 6 回中 5 回・1 回に 6〜9 駅）。会社は CSV の operators 列にある。
 */
describe('passengerColumnNotes（乗降客数は駅の全社の合計・会社は operators 列）', () => {
  function columnsOf(metrics: readonly string[]): readonly DatasetColumn[] {
    const result = resolveDatasetColumns(metrics, undefined, undefined)
    if (!result.ok) throw new Error(result.error)
    return result.columns
  }

  it('wide：乗降客数の列があれば、合計であることと operators 列を言う（1 行だけ）', () => {
    const notes = passengerColumnNotes(columnsOf(['pax_2019', 'pax_2024', 'rate_covid']), 'wide')
    expect(notes).toHaveLength(1)
    expect(notes[0]).toContain('駅にある全社・全路線の合計')
    expect(notes[0]).toContain('会社別・路線別の内訳は無い')
    expect(notes[0]).toContain('operators 列（乗降の多い順')
    expect(notes[0]).toContain('getStationDetail で駅ごとに確かめても、同じ値と会社名しか返らない')
  })

  it('long：会社の列は wide にあると言う（long には無い列を指さない）', () => {
    const [note] = passengerColumnNotes(columnsOf(['pax_2024']), 'long')
    expect(note).toContain('駅にある全社・全路線の合計')
    expect(note).toContain('shape: "wide" の operators 列')
    expect(note).not.toContain('getStationDetail')
  })

  it('乗降客数の値の列が無ければ何も言わない（人口だけ・乗降のフラグ列だけ）', () => {
    expect(passengerColumnNotes(columnsOf(['pop_2020_1km', 'pop_gr']), 'wide')).toEqual([])
    const flagsOnly = columnsOf(['rate_covid', 'pop_2020_1km']).filter(
      (column) => column.key !== 'rate_covid',
    )
    expect(flagsOnly.some((column) => column.category === 'passenger')).toBe(true) // flag_covid が残る
    expect(passengerColumnNotes(flagsOnly, 'wide')).toEqual([])
  })
})

describe('datasetNotes：コロナ前後比（注意のフラグが、除外に使う極端値の行でも 1 になる）', () => {
  it('除外と注意の両方が 1 の行を「除外せず」と言わない（御厨 +4,778% などの 85 駅）', () => {
    const result = resolveDatasetColumns(['rate_covid'], undefined, undefined)
    if (!result.ok) throw new Error(result.error)
    expect(result.flagKeys).toEqual(['flag_covid_lown', 'flag_covid'])
    const values = { 'A#0': { rate_covid: 4777.9, flag_covid: 1, flag_covid_lown: 1 } }
    const notes = datasetNotes([stationA], values, result.columns)
    const excluding = notes.findIndex((note) => note.includes('該当行は除外するか注記して使うこと'))
    const notice = notes.findIndex((note) => note.startsWith('注意だけのフラグ列（flag_covid）'))
    expect(excluding).toBeGreaterThanOrEqual(0)
    expect(notice).toBe(excluding + 1)
    expect(notes[notice]).toContain('これだけが 1 の行は')
    expect(notes[notice]).toContain('除外のフラグ列も 1 の行は、そちらに従う')
  })
})

describe('provisionalColumnNotes（2025 年の人口の作り方・2026-12-23）', () => {
  function notesOf(metrics: readonly string[]): readonly string[] {
    const result = resolveDatasetColumns(metrics, undefined, undefined)
    if (!result.ok) throw new Error(result.error)
    return provisionalColumnNotes(result.columns)
  }

  it('2025 年の人口・増減率の列を並べて、カタログの文で 1 行（印の列は並べない）', () => {
    expect(notesOf(['pop', 'pax_2024', 'pop_gr', 'pop_2020_1km'])).toEqual([
      'pop_2025_1km・pop_gr_2025_2020_1km：2025年は国勢調査の小地域の人口を当サイトで割り振った値です。',
    ])
  })

  it('2020 年までの人口・推計・ほかの指標だけなら何も言わない', () => {
    expect(notesOf(['pop_2020_1km', 'pop_gr_2020_2015_1km', 'pop_pred', 'pax_2024'])).toEqual([])
  })
})

describe('noProjectionNotes（将来推計の無い駅・2026-12-24。DB の 0 を消したのは 2026-12-26）', () => {
  const R6 = 'pop_pred_2024_2050_1km'
  const H30 = 'pop_pred_2018_2050_1km'
  const ERROR = 'pop_err_2020_pred_2018_1km'
  const R6_BASE = 'pop_pred_2024_2020_1km'
  const H30_BASE = 'pop_pred_2018_2015_1km'
  const columnsOf = (metrics: readonly string[]): readonly DatasetColumn[] => {
    const result = resolveDatasetColumns(metrics, undefined, undefined)
    if (!result.ok) throw new Error(result.error)
    return result.columns
  }
  const notesOf = (
    metrics: readonly string[],
    values: Readonly<Record<string, Record<string, number>>>,
  ): readonly string[] => {
    const stations = Object.keys(values).map((grp) => ({ grp, label: grp.replace(/#\d+$/, '') }))
    return noProjectionNotes(columnsOf(metrics), stations, values)
  }

  it('もとの年の列（版 × 半径のいちばん古い年）を、頼んだ推計ごとに 1 つずつ引く。推計でない列には要らない', () => {
    expect(projectionBaseKeys(columnsOf([R6, 'pop_pred_2024_2030_1km', H30, ERROR]))).toEqual([
      R6_BASE,
      H30_BASE,
    ])
    expect(projectionBaseKeys(columnsOf([ERROR]))).toEqual([H30_BASE])
    expect(projectionBaseKeys(columnsOf(['pop_2020_1km', 'pop_gr_pred', 'pax_2024']))).toEqual([])
  })

  it('推計の無い駅の名前と理由を、版ごとに言う。0 人になる推計の駅（土合）は挙げない', () => {
    // 推計の無い駅には、もとの年の行も無い
    const values = {
      '双葉#0': {},
      '押角#0': { [H30]: 2, [H30_BASE]: 3 },
      '土合#0': { [R6]: 0, [R6_BASE]: 2, [H30]: 0, [H30_BASE]: 2 },
      '富岡#0': { [R6]: 526, [R6_BASE]: 834 },
    }
    const r6Note = `${R6}：双葉・押角 には推計が無い（R6推計のもとになる2020年の人口が 0 人）ので、値は入っていない。「0 人になる」という推計ではない。ほかの駅の 0 は推計の値。`
    expect(notesOf([R6, 'pop_2020_1km'], values)).toEqual([r6Note])
    expect(notesOf([R6, H30, ERROR], values)).toEqual([
      r6Note,
      `${H30}・${ERROR}：双葉・富岡 には推計が無い（H30推計のもとになる2015年の人口が 0 人）ので、値は入っていない。「0 人になる」という推計ではない。ほかの駅の 0 は推計の値。`,
    ])
    // 0 で入っていたころの DB でも、挙げる駅は同じ
    const asZero = { ...values, '双葉#0': { [R6]: 0, [R6_BASE]: 0 } }
    expect(notesOf([R6], asZero)).toEqual([r6Note])
  })

  it('推計の無い駅が無ければ、0 人になる推計があっても何も言わない', () => {
    expect(notesOf([R6], { '土合#0': { [R6]: 0, [R6_BASE]: 2 } })).toEqual([])
    expect(notesOf([R6], { '富岡#0': { [R6]: 526, [R6_BASE]: 834 } })).toEqual([])
    expect(notesOf(['pop_2020_1km', 'pop_gr_pred'], { '双葉#0': { pop_2020_1km: 0 } })).toEqual([])
  })

  it('誤差（pop_err）の空欄は、推計が無いときだけ挙げる（2020 年の実績が 0 人の駅も空欄になる）', () => {
    const values = { '押角#0': { [H30_BASE]: 3 }, '双葉#0': {} }
    expect(notesOf([ERROR], values)[0]).toMatch(/：双葉 には推計が無い/)
  })

  it('列は 10 までを並べて残りは数で言う。駅の名前は全部挙げる（値だけでは見分けられない）', () => {
    const values = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`駅${i + 1}#0`, {}]))
    const keysUpTo = (count: number): readonly string[] =>
      Array.from({ length: count }, (_, i) => `pop_pred_2024_${2020 + i * 5}_1km`)
    const [note = ''] = notesOf(keysUpTo(11), values)
    expect(note).toContain('・pop_pred_2024_2065_1km ほか 1 列：駅1・')
    expect(note).toContain('・駅11・駅12 には推計が無い')
    expect(notesOf(keysUpTo(10), values)[0]).toContain('・pop_pred_2024_2065_1km：駅1・')
  })
})

describe('署名トークン（短命 URL の検証）', () => {
  const query = datasetQuerySchema.parse({ grps: ['A#0'], keys: ['pop_2020_1km'], shape: 'wide' })
  const secret = 'test-secret'

  it('往復：署名 → 検証でクエリが同値・期限は now + TTL', () => {
    const signed = signDatasetToken(query, { secret, now: 1_000 })
    expect(signed.expiresAtMs).toBe(1_000 + DATASET_URL_TTL_MS)
    const verified = verifyDatasetToken(signed.token, { secret, now: 2_000 })
    expect(verified.ok).toBe(true)
    if (!verified.ok) return
    expect(verified.query).toEqual(query)
  })

  it('期限切れは expired（410 の材料）', () => {
    const signed = signDatasetToken(query, { secret, now: 1_000 })
    const verified = verifyDatasetToken(signed.token, { secret, now: 1_000 + DATASET_URL_TTL_MS })
    expect(verified).toEqual({ ok: false, reason: 'expired' })
  })

  it('別の鍵・本文改竄は signature で落ちる', () => {
    const signed = signDatasetToken(query, { secret, now: 1_000 })
    expect(verifyDatasetToken(signed.token, { secret: 'other', now: 2_000 })).toEqual({
      ok: false,
      reason: 'signature',
    })
    expect(verifyDatasetToken(`X${signed.token}`, { secret, now: 2_000 })).toEqual({
      ok: false,
      reason: 'signature',
    })
  })

  it('形になっていない文字列は malformed', () => {
    expect(verifyDatasetToken('zzzz', { secret, now: 2_000 })).toEqual({
      ok: false,
      reason: 'malformed',
    })
  })

  it('クエリ定義は grps と selector のどちらか一方だけ', () => {
    expect(datasetQuerySchema.safeParse({ keys: ['k'], shape: 'wide' }).success).toBe(false)
    expect(
      datasetQuerySchema.safeParse({
        grps: ['A#0'],
        selector: { municipality: '横浜市' },
        keys: ['k'],
        shape: 'wide',
      }).success,
    ).toBe(false)
    expect(
      datasetQuerySchema.safeParse({
        selector: { municipality: '横浜市' },
        keys: ['k'],
        shape: 'long',
      }).success,
    ).toBe(true)
  })
})

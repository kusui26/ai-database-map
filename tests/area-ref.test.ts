/**
 * エリアの文字列（`src/shared/area-ref.ts`）と、その並びの読み方・駅の絞り込みへの写し方（`src/domain/area-summary/refs.ts`）
 * ——2026-10-10 B5b・`docs/261001_fix_user_feedback_ui.md` §6.12.3。
 *
 * 見ること：
 * - 7 つの書き方が往復する（読んで書くと正規の形・範囲の数は桁の 0 を落とす）。地点から N m（2026-12-09）は小数 5 桁に丸め、
 *   日本の範囲と半径 100〜20,000m の外を断る（DB の関数と同じ数か、migration の文字と照合する）
 * - 壊れた形は**直し方つき**の理由で断る（都道府県 00・48、5 桁でない市区町村、幅が 500/1000/2000 でない沿線、
 *   100 m 未満・100 km 超の距離、西＞東の範囲、知らない頭——「constructor:」のような既定のプロパティ名も）
 * - 並び：0 個・5 個・同じエリア 2 度（書き方が違っても正規の形で同じなら同じ）を断る
 * - 駅の絞り込み：政令市は名前の前方一致、東京 23 区は区のコードの頭 3 桁、区・市町村は 5 桁、都道府県は名前、全国は絞らない
 */

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  AREA_REF_FORMATS_JA,
  formatAreaRef,
  isPointAreaRef,
  LINE_WIDTHS_M,
  MAX_AREAS,
  parseAreaRef,
  POINT_AREA_BOUNDS,
  type AreaRef,
} from '@/shared/area-ref'
import {
  NEAR_MAX_RADIUS_M,
  NEAR_MIN_RADIUS_M,
  POINT_MAX_RADIUS_M,
  POINT_MIN_RADIUS_M,
} from '@/shared/constants'
import { adminStationFilter, areaKeyOf, parseAreaRefs } from '@/domain/area-summary/refs'

function refOf(text: string): AreaRef {
  const parsed = parseAreaRef(text)
  if (!parsed.ok) throw new Error(parsed.messageJa)
  return parsed.ref
}

function reasonOf(text: string): string {
  const parsed = parseAreaRef(text)
  if (parsed.ok) throw new Error(`読めてしまった: ${text}`)
  return parsed.messageJa
}

describe('エリアの文字列を読む・書く', () => {
  it.each([
    ['jp', { type: 'country' }],
    ['pref:14', { type: 'prefecture', code: '14' }],
    ['pref:01', { type: 'prefecture', code: '01' }],
    ['pref:47', { type: 'prefecture', code: '47' }],
    ['muni:14100', { type: 'municipality', code: '14100' }],
    ['muni:13100', { type: 'municipality', code: '13100' }],
    ['line:26001@1000', { type: 'line', lineCd: 26001, widthM: 1000 }],
    ['line:26001', { type: 'line', lineCd: 26001, widthM: null }],
    ['near:竹橋#0@5000', { type: 'near', grp: '竹橋#0', withinM: 5000 }],
    [
      'bbox:139.55,35.4,139.72,35.53',
      { type: 'bbox', bbox: { west: 139.55, south: 35.4, east: 139.72, north: 35.53 } },
    ],
  ])('%s', (text, expected) => {
    expect(refOf(text)).toEqual(expected)
    expect(formatAreaRef(refOf(text))).toBe(text)
  })

  it('前後の空白は落とし、範囲の数は正規の形（35.40 → 35.4）で書く', () => {
    expect(formatAreaRef(refOf('  muni:14100 '))).toBe('muni:14100')
    expect(formatAreaRef(refOf('bbox:139.55, 35.40 ,139.72,35.53'))).toBe(
      'bbox:139.55,35.4,139.72,35.53',
    )
  })

  it('沿線の幅は 3 つ（500・1000・2000 m）すべて読める', () => {
    expect(LINE_WIDTHS_M.map((width) => refOf(`line:11302@${width}`))).toEqual(
      LINE_WIDTHS_M.map((widthM) => ({ type: 'line', lineCd: 11302, widthM })),
    )
  })

  it('駅から N m は境目（100 m・100 km）を含み、grp に「#」があっても最後の「@」で分ける', () => {
    expect(refOf(`near:日吉#1@${NEAR_MIN_RADIUS_M}`)).toEqual({
      type: 'near',
      grp: '日吉#1',
      withinM: NEAR_MIN_RADIUS_M,
    })
    expect(refOf(`near:日吉#1@${NEAR_MAX_RADIUS_M}`)).toMatchObject({ withinM: NEAR_MAX_RADIUS_M })
  })

  it.each([
    ['pref:00', '都道府県は 01〜47 の 2 桁'],
    ['pref:48', '都道府県は 01〜47 の 2 桁'],
    ['pref:1', '都道府県は 01〜47 の 2 桁'],
    ['muni:1410', '市区町村は JIS の 5 桁'],
    ['muni:141000', '市区町村は JIS の 5 桁'],
    ['muni:yokoh', '市区町村は JIS の 5 桁'],
    ['line:abc@1000', '路線コードは正の整数'],
    ['line:026001@1000', '路線コードは正の整数'],
    ['line:26001@1000@2000', '路線コードは正の整数'],
    ['line:26001@1500', '沿線の幅は 500・1000・2000 m のどれか'],
    ['line:26001@', '沿線の幅は 500・1000・2000 m のどれか'],
    ['near:竹橋#0', '起点の駅の grp＠m'],
    ['near:@5000', '起点の駅の grp＠m'],
    ['near:竹橋#0@5km', '起点の駅の grp＠m'],
    [`near:竹橋#0@${NEAR_MIN_RADIUS_M - 1}`, '距離は 100〜100000 m'],
    [`near:竹橋#0@${NEAR_MAX_RADIUS_M + 1}`, '距離は 100〜100000 m'],
    ['bbox:139.72,35.40,139.55,35.53', '範囲は「西,南,東,北」の 4 つの数'],
    ['bbox:139.55,35.40,139.72', '範囲は「西,南,東,北」の 4 つの数'],
    ['bbox:139.55,,139.72,35.53', '範囲は「西,南,東,北」の 4 つの数'],
    ['bbox:200,35,201,36', '範囲は「西,南,東,北」の 4 つの数'],
    ['JP', '頭は jp・pref・muni・line・near・point・town・bbox のどれか'],
    ['city:14100', '頭は jp・pref・muni・line・near・point・town・bbox のどれか'],
    ['constructor:x', '頭は jp・pref・muni・line・near・point・town・bbox のどれか'],
    ['', '頭は jp・pref・muni・line・near・point・town・bbox のどれか'],
  ])('%s は読まない（%s）', (text, why) => {
    const reason = reasonOf(text)
    expect(reason).toContain(why)
    // 直し方（書き方の一覧）を必ず添える
    expect(reason).toContain(AREA_REF_FORMATS_JA.join('／'))
  })
})

describe('エリアの並び（1〜4・重なりなし）', () => {
  it('1〜4 つは読める（指定の順のまま）', () => {
    const parsed = parseAreaRefs(['muni:14100', 'muni:14130', 'line:26001@1000', 'jp'])
    expect(parsed.ok && parsed.refs.map(formatAreaRef)).toEqual([
      'muni:14100',
      'muni:14130',
      'line:26001@1000',
      'jp',
    ])
  })

  it('0 個・5 個は断る', () => {
    expect(parseAreaRefs([])).toEqual({
      ok: false,
      messageJa: 'エリア（area）を 1 つ以上指定してください。',
    })
    const five = ['jp', 'pref:13', 'pref:14', 'pref:11', 'pref:12']
    expect(five).toHaveLength(MAX_AREAS + 1)
    expect(parseAreaRefs(five)).toEqual({ ok: false, messageJa: 'エリアは 4 つまでです（5 個）。' })
  })

  it('同じエリアを 2 度書くと断る（書き方が違っても正規の形で同じなら同じ）', () => {
    expect(parseAreaRefs(['jp', 'jp'])).toEqual({
      ok: false,
      messageJa: '同じエリアが 2 度あります: jp',
    })
    expect(
      parseAreaRefs(['bbox:139.55,35.40,139.72,35.53', 'bbox:139.55,35.4,139.72,35.53']),
    ).toEqual({ ok: false, messageJa: '同じエリアが 2 度あります: bbox:139.55,35.4,139.72,35.53' })
  })

  it('幅の違う同じ路線の沿線は別のエリア', () => {
    expect(parseAreaRefs(['line:26001@500', 'line:26001@2000']).ok).toBe(true)
  })

  it('壊れた形が 1 つでもあれば、その理由を返す', () => {
    const parsed = parseAreaRefs(['muni:14100', 'pref:99'])
    expect(parsed.ok).toBe(false)
    expect(!parsed.ok && parsed.messageJa).toContain('pref:99')
  })
})

describe('地点から N m（point:経度,緯度@m・2026-12-09・計画書 261208 §5）', () => {
  const { west, south, east, north } = POINT_AREA_BOUNDS

  it('読んで書くと同じ（地図の ?pt と同じ小数 5 桁・末尾の 0 は落とす）', () => {
    expect(refOf('point:139.6375,35.54986@1000')).toEqual({
      type: 'point',
      point: { lon: 139.6375, lat: 35.54986 },
      withinM: 1000,
    })
    expect(formatAreaRef(refOf('point:139.6375,35.54986@1000'))).toBe(
      'point:139.6375,35.54986@1000',
    )
    expect(formatAreaRef(refOf('point:139.63750,35.54986@1000'))).toBe(
      'point:139.6375,35.54986@1000',
    )
  })

  it('6 桁より細かい地点は 5 桁に丸め、丸めた地点が正規の形（同じ地点は同じ文字列＝キャッシュが効く）', () => {
    expect(formatAreaRef(refOf('point:139.637497,35.549862@1000'))).toBe(
      'point:139.6375,35.54986@1000',
    )
    expect(
      parseAreaRefs(['point:139.637497,35.549862@1000', 'point:139.6375,35.54986@1000']),
    ).toEqual({ ok: false, messageJa: '同じエリアが 2 度あります: point:139.6375,35.54986@1000' })
    expect(parseAreaRefs(['point:139.6375,35.54986@1000', 'point:139.6375,35.54986@800']).ok).toBe(
      true,
    )
  })

  it('範囲の境目（経度 122・154、緯度 20・46、半径 100・20,000m）は読め、半径は 6 段でなくてよい', () => {
    expect(refOf(`point:${west},${south}@${POINT_MIN_RADIUS_M}`)).toMatchObject({
      point: { lon: west, lat: south },
      withinM: POINT_MIN_RADIUS_M,
    })
    expect(refOf(`point:${east},${north}@${POINT_MAX_RADIUS_M}`)).toMatchObject({
      point: { lon: east, lat: north },
      withinM: POINT_MAX_RADIUS_M,
    })
    expect(refOf('point:139.642,35.55@800')).toMatchObject({ withinM: 800 })
  })

  it('境目のすぐ外でも、5 桁に丸めて範囲の内なら読む（DB に送るのは丸めた地点）', () => {
    expect(formatAreaRef(refOf('point:121.999996,35@1000'))).toBe('point:122,35@1000')
  })

  it.each([
    ['point:121.99999,35@1000', '地点は日本の範囲（経度 122〜154・緯度 20〜46）'],
    ['point:154.00001,35@1000', '地点は日本の範囲（経度 122〜154・緯度 20〜46）'],
    ['point:139,19.99999@1000', '地点は日本の範囲（経度 122〜154・緯度 20〜46）'],
    ['point:139,46.00001@1000', '地点は日本の範囲（経度 122〜154・緯度 20〜46）'],
    ['point:-139,35@1000', '地点は日本の範囲（経度 122〜154・緯度 20〜46）'],
    [`point:139.6,35.5@${POINT_MIN_RADIUS_M - 1}`, '距離は 100〜20000 m'],
    [`point:139.6,35.5@${POINT_MAX_RADIUS_M + 1}`, '距離は 100〜20000 m'],
    ['point:139.6,35.5@1000.5', '地点は「経度,緯度＠m」'],
    ['point:139.6,35.5@1e3', '地点は「経度,緯度＠m」'],
    ['point:139.6,35.5@01000', '地点は「経度,緯度＠m」'],
    ['point:139.6,35.5@', '地点は「経度,緯度＠m」'],
    ['point:139.6,35.5', '地点は「経度,緯度＠m」'],
    ['point:@1000', '地点は「経度,緯度＠m」'],
    ['point:139.6@1000', '地点は「経度,緯度＠m」'],
    ['point:139.6,35.5,1@1000', '地点は「経度,緯度＠m」'],
    ['point:1.396e2,35.5@1000', '地点は「経度,緯度＠m」'],
    ['point:139.6, 35.5@1000', '地点は「経度,緯度＠m」'],
    ['point:Infinity,35.5@1000', '地点は「経度,緯度＠m」'],
    ['point:NaN,35.5@1000', '地点は「経度,緯度＠m」'],
  ])('%s は読まない（%s）', (text, why) => {
    const reason = reasonOf(text)
    expect(reason).toContain(why)
    expect(reason).toContain(AREA_REF_FORMATS_JA.join('／'))
  })

  it('書き方の一覧に地点がある（自己記述・誤りの直し方）', () => {
    expect(AREA_REF_FORMATS_JA.some((format) => format.startsWith('point:'))).toBe(true)
    const example = AREA_REF_FORMATS_JA.find((format) => format.startsWith('point:'))?.split(
      '（',
    )[0]
    expect(example === undefined ? false : parseAreaRef(example).ok).toBe(true)
  })

  it('回数の上限を掛けるのは、形の正しい地点の文字列だけ', () => {
    expect(isPointAreaRef('point:139.6375,35.54986@1000')).toBe(true)
    expect(isPointAreaRef(' point:139.6375,35.54986@1000 ')).toBe(true)
    expect(isPointAreaRef('point:139.6375,35.54986@50')).toBe(false)
    expect(isPointAreaRef('near:竹橋#0@1000')).toBe(false)
    expect(isPointAreaRef('muni:14100')).toBe(false)
  })

  it('範囲と半径は DB のいまの関数（point_mesh_values を定義する、いちばん新しい migration）の入力の確かめと同じ数', () => {
    const folder = join(process.cwd(), 'supabase/migrations')
    const definitions = readdirSync(folder)
      .sort()
      .map((name) => ({ name, sql: readFileSync(join(folder, name), 'utf8') }))
      .filter(({ sql }) => /create (or replace )?function public\.point_mesh_values\(/.test(sql))
    // 作った migration（2026-12-08）と、2025 年の人口を足した migration（2026-12-23）。古いほうだけを見ていると、いまの関数が違っても通る
    expect(definitions.length).toBeGreaterThanOrEqual(2)
    const sql = definitions.at(-1)?.sql ?? ''
    expect(sql).toContain(
      `in_lon between ${west} and ${east} and in_lat between ${south} and ${north}`,
    )
    expect(sql).toContain(`in_radius_m between ${POINT_MIN_RADIUS_M} and ${POINT_MAX_RADIUS_M}`)
  })
})

describe('町丁目の代表点から N m（town:大字町丁目コード@m・2026-12-09・計画書 261208 §9・PR-5）', () => {
  it('読んで書くと同じ（コード 12 桁・半径は地点と同じ 100〜20,000m）', () => {
    expect(refOf('town:141090030003@1000')).toEqual({
      type: 'town',
      code: '141090030003',
      withinM: 1000,
    })
    expect(formatAreaRef(refOf('town:141090030003@1000'))).toBe('town:141090030003@1000')
    expect(refOf(`town:141090030003@${POINT_MIN_RADIUS_M}`)).toMatchObject({
      withinM: POINT_MIN_RADIUS_M,
    })
    expect(refOf(`town:141090030003@${POINT_MAX_RADIUS_M}`)).toMatchObject({
      withinM: POINT_MAX_RADIUS_M,
    })
    expect(refOf('town:141090030003@800')).toMatchObject({ withinM: 800 })
  })

  it.each([
    ['town:14109003000@1000', '町丁目は「大字町丁目コード 12 桁＠m」'],
    ['town:1410900300031@1000', '町丁目は「大字町丁目コード 12 桁＠m」'],
    ['town:14109003000a@1000', '町丁目は「大字町丁目コード 12 桁＠m」'],
    ['town:141090030003', '町丁目は「大字町丁目コード 12 桁＠m」'],
    ['town:141090030003@1000@2', '町丁目は「大字町丁目コード 12 桁＠m」'],
    ['town:@1000', '町丁目は「大字町丁目コード 12 桁＠m」'],
    [`town:141090030003@${POINT_MIN_RADIUS_M - 1}`, '距離は 100〜20000 m'],
    [`town:141090030003@${POINT_MAX_RADIUS_M + 1}`, '距離は 100〜20000 m'],
    ['town:141090030003@1000.5', '距離は 100〜20000 m'],
  ])('%s は読まない（%s）', (text, why) => {
    const reason = reasonOf(text)
    expect(reason).toContain(why)
    expect(reason).toContain(AREA_REF_FORMATS_JA.join('／'))
  })

  it('書き方の一覧に町丁目がある（例は読める）', () => {
    const example = AREA_REF_FORMATS_JA.find((format) => format.startsWith('town:'))?.split('（')[0]
    expect(example).toBe('town:141090030003@1000')
    expect(example === undefined ? false : parseAreaRef(example).ok).toBe(true)
  })

  it('同じ町丁目を 2 度書くと断る・半径が違えば別のエリア', () => {
    expect(parseAreaRefs(['town:141090030003@1000', 'town:141090030003@1000']).ok).toBe(false)
    expect(parseAreaRefs(['town:141090030003@1000', 'town:141090030003@2000']).ok).toBe(true)
  })

  it('回数の上限は町丁目にも掛ける（中身は地点の円と同じく、その場で数える）', () => {
    expect(isPointAreaRef('town:141090030003@1000')).toBe(true)
    expect(isPointAreaRef('town:141090030003@50')).toBe(false)
    expect(isPointAreaRef('town:abc@1000')).toBe(false)
  })

  it('区域の値を DB で引く鍵は無い（地点の円と同じ）', () => {
    expect(areaKeyOf(refOf('town:141090030003@1000'))).toBeNull()
  })
})

describe('区域の値を DB で引く鍵', () => {
  it('行政区域と沿線は正規の形、駅から N m・地点から N m・範囲は null（DB に区域の行が無い）', () => {
    expect(areaKeyOf(refOf('jp'))).toBe('jp')
    expect(areaKeyOf(refOf('pref:14'))).toBe('pref:14')
    expect(areaKeyOf(refOf('muni:14100'))).toBe('muni:14100')
    expect(areaKeyOf(refOf('line:26001@500'))).toBe('line:26001@500')
    expect(areaKeyOf(refOf('near:竹橋#0@5000'))).toBeNull()
    expect(areaKeyOf(refOf('point:139.6375,35.54986@1000'))).toBeNull()
    expect(areaKeyOf(refOf('bbox:139.55,35.4,139.72,35.53'))).toBeNull()
  })
})

describe('行政区域 → 駅の絞り込み（一覧・ランキングと同じ述語）', () => {
  const area = (kind: string, code: string | null, nameJa: string, prefecture: string | null) => ({
    kind,
    code,
    nameJa,
    prefecture,
  })

  it('全国は絞らない・都道府県は名前', () => {
    expect(adminStationFilter(area('country', null, '全国', null))).toEqual({})
    expect(adminStationFilter(area('prefecture', '14', '神奈川県', '神奈川県'))).toEqual({
      prefectures: ['神奈川県'],
    })
  })

  it('政令市は名前の前方一致（「横浜市」で 18 区の駅）', () => {
    expect(adminStationFilter(area('city', '14100', '横浜市', '神奈川県'))).toEqual({
      municipality: '横浜市',
    })
  })

  it('東京 23 区は区のコードの頭 3 桁（13101〜13123）', () => {
    expect(adminStationFilter(area('special_wards', '13100', '東京23区', '東京都'))).toEqual({
      municipality: '131',
    })
  })

  it('区・市町村は JIS の 5 桁（同じ名前の区〔中区〕を取り違えない）', () => {
    expect(adminStationFilter(area('ward', '14104', '横浜市中区', '神奈川県'))).toEqual({
      municipality: '14104',
    })
    expect(adminStationFilter(area('municipality', '13101', '千代田区', '東京都'))).toEqual({
      municipality: '13101',
    })
  })
})

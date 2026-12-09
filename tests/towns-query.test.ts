/**
 * 検索欄の住所 → 町丁目の探し方（`domain/towns/query.ts`・2026-12-09・`docs/261208_PLAN_point_area.md` §9.2・PR-5）。
 *
 * - 市区町村の呼び方の索引：正式名・政令市の市と区・郡を外した町村。**市の名前の中の「郡」（小郡市・蒲郡市・大和郡山市）は
 *   郡と読まない**（読むと「市」「山市」という呼び方ができ、「市ケ谷」の頭を小郡市と読む・2026-12-09 に実データで見つけた）
 * - 町丁目の鍵：丁目まで・「3-1-1」（丁目とみた鍵 → 数のまま → 数を外す）・番地・号・末尾の数・町の名前が無い数は探さない
 * - 読み方の順：頭の都道府県・市区町村で絞る読み方 → 絞らない読み方（市区町村の名前が町の名前でもある：府中町）
 */

import { describe, expect, it } from 'vitest'
import { type TownMunicipality } from '@/db/queries'
import { buildMunicipalityIndex, townAttempts, townKeysOf } from '@/domain/towns/query'

const MUNICIPALITIES: readonly TownMunicipality[] = [
  { prefCode: '14', prefName: '神奈川県', muniCode: '14109', muniName: '横浜市港北区' },
  { prefCode: '14', prefName: '神奈川県', muniCode: '14104', muniName: '横浜市中区' },
  { prefCode: '23', prefName: '愛知県', muniCode: '23106', muniName: '名古屋市中区' },
  { prefCode: '10', prefName: '群馬県', muniCode: '10464', muniName: '佐波郡玉村町' },
  { prefCode: '34', prefName: '広島県', muniCode: '34302', muniName: '安芸郡府中町' },
  { prefCode: '13', prefName: '東京都', muniCode: '13206', muniName: '府中市' },
  { prefCode: '40', prefName: '福岡県', muniCode: '40216', muniName: '小郡市' },
  { prefCode: '23', prefName: '愛知県', muniCode: '23214', muniName: '蒲郡市' },
  { prefCode: '29', prefName: '奈良県', muniCode: '29203', muniName: '大和郡山市' },
  { prefCode: '13', prefName: '東京都', muniCode: '13101', muniName: '千代田区' },
  { prefCode: '11', prefName: '埼玉県', muniCode: '11241', muniName: '鶴ヶ島市' },
]
const INDEX = buildMunicipalityIndex(MUNICIPALITIES)

function codesOf(name: string): string[] {
  return (INDEX.municipalities.get(name) ?? []).map((each) => each.muniCode)
}

describe('buildMunicipalityIndex（住所の頭の市区町村の呼び方）', () => {
  it('正式名・政令市の市と区・郡を外した町村', () => {
    expect(codesOf('横浜市港北区')).toEqual(['14109'])
    expect(codesOf('港北区')).toEqual(['14109'])
    expect(codesOf('横浜市')).toEqual(['14109', '14104'])
    expect(codesOf('佐波郡玉村町')).toEqual(['10464'])
    expect(codesOf('玉村町')).toEqual(['10464'])
    expect(codesOf('府中町')).toEqual(['34302'])
    expect(codesOf('府中市')).toEqual(['13206'])
    expect(codesOf('千代田区')).toEqual(['13101'])
  })

  it('同じ呼び方の区は全部（「中区」は横浜市と名古屋市）', () => {
    expect(codesOf('中区')).toEqual(['14104', '23106'])
  })

  it('市の名前の中の「郡」は郡と読まない（「市」「山市」という呼び方を作らない）', () => {
    expect(codesOf('小郡市')).toEqual(['40216'])
    expect(codesOf('蒲郡市')).toEqual(['23214'])
    expect(codesOf('大和郡山市')).toEqual(['29203'])
    expect(INDEX.municipalities.has('市')).toBe(false)
    expect(INDEX.municipalities.has('山市')).toBe(false)
  })

  it('名前は鍵の形（ゆれる字をそろえる：鶴ヶ島市 → 鶴ケ島市）。都道府県も鍵の形', () => {
    expect(codesOf('鶴ケ島市')).toEqual(['11241'])
    expect(INDEX.prefectures.get('神奈川県')).toBe('14')
    expect(INDEX.prefectures.get('北海道')).toBeUndefined()
  })
})

describe('townKeysOf（町丁目の部分 → 探す鍵・優先の順）', () => {
  it.each([
    ['日吉本町3丁目', ['日吉本町三丁目']],
    ['日吉本町三丁目', ['日吉本町三丁目']],
    ['日吉本町３丁目', ['日吉本町三丁目']],
    ['日吉本町3丁目1-1', ['日吉本町三丁目']],
    ['日吉本町三丁目1番1号', ['日吉本町三丁目']],
  ])('丁目まで：「%s」→ %j', (text, keys) => {
    expect(townKeysOf(text)).toEqual(keys)
  })

  it.each([
    ['日吉本町3-1-1'],
    ['日吉本町３－１－１'],
    ['日吉本町3の1'],
    ['日吉本町3ー1'],
    ['日吉本町3-1'],
  ])('「%s」：丁目とみた鍵 → 数のまま → 数を外した鍵', (text) => {
    expect(townKeysOf(text)).toEqual(['日吉本町三丁目', '日吉本町三', '日吉本町'])
  })

  it('丁目とみた鍵が先（「北1条西2-3」は二丁目を、前方一致の「北一条西二」で二十丁目より先に）', () => {
    expect(townKeysOf('北1条西2-3')).toEqual(['北一条西二丁目', '北一条西二', '北一条西'])
  })

  it('町の名前が無い数は探さない（「1-1-1」「5号」「3番地」）', () => {
    expect(townKeysOf('1-1-1')).toEqual([])
    expect(townKeysOf('5号')).toEqual([])
    expect(townKeysOf('3番地')).toEqual([])
  })

  it('番地・番・号は数から後ろを外す（「大字」も外す）', () => {
    expect(townKeysOf('大字宇貫123番地')).toEqual(['宇貫'])
    expect(townKeysOf('宇貫123番地')).toEqual(['宇貫'])
    expect(townKeysOf('上田12番3号')).toEqual(['上田'])
    expect(townKeysOf('上田5号')).toEqual(['上田'])
  })

  it('「番町」「番丁」は町の名前（数の後ろでも外さない）', () => {
    expect(townKeysOf('二番町5番')).toEqual(['二番町'])
    expect(townKeysOf('一番町')).toEqual(['一番町'])
    expect(townKeysOf('3番町')).toEqual(['三番町'])
  })

  it('末尾の数（「上田1234」）：丁目とみた鍵・数のまま・数を外した鍵', () => {
    expect(townKeysOf('上田12')).toEqual(['上田十二丁目', '上田十二', '上田'])
  })

  it('数の無い名前はそのまま（ゆれる字はそろえる）', () => {
    expect(townKeysOf('日吉本町')).toEqual(['日吉本町'])
    expect(townKeysOf('霞が関')).toEqual(['霞ケ関'])
  })

  it('空は探さない', () => {
    expect(townKeysOf('')).toEqual([])
  })
})

describe('townAttempts（検索欄の言葉 → 読み方の順）', () => {
  it('頭の市区町村で絞る読み方が先、絞らない読み方が後', () => {
    expect(townAttempts('横浜市港北区日吉本町3丁目', INDEX)).toEqual([
      { key: '日吉本町三丁目', prefCode: null, muniCodes: ['14109'] },
      { key: '横浜市港北区日吉本町三丁目', prefCode: null, muniCodes: null },
    ])
  })

  it('いちばん長い市区町村の名前で読む（「横浜市港北区」＞「横浜市」）', () => {
    expect(townAttempts('横浜市日吉本町', INDEX)[0]).toEqual({
      key: '日吉本町',
      prefCode: null,
      muniCodes: ['14109', '14104'],
    })
  })

  it('頭の都道府県を外して絞る（同じ呼び方の区は、その都道府県のものだけ）', () => {
    expect(townAttempts('神奈川県中区本町1丁目', INDEX)[0]).toEqual({
      key: '本町一丁目',
      prefCode: '14',
      muniCodes: ['14104'],
    })
    expect(townAttempts('中区本町1丁目', INDEX)[0]?.muniCodes).toEqual(['14104', '23106'])
  })

  it('都道府県と合わない市区町村は、市区町村で絞らない（「愛知県港北区…」）', () => {
    expect(townAttempts('愛知県港北区日吉', INDEX)).toEqual([
      { key: '港北区日吉', prefCode: '23', muniCodes: null },
    ])
  })

  it('市区町村の名前が町の名前でもある（「府中町1丁目」）：絞らない読み方も後ろに足す', () => {
    expect(townAttempts('府中町1丁目', INDEX)).toEqual([
      { key: '一丁目', prefCode: null, muniCodes: ['34302'] },
      { key: '府中町一丁目', prefCode: null, muniCodes: null },
    ])
  })

  it('「市ケ谷」の頭を小郡市と読まない（市の名前の中の「郡」・2026-12-09 に直した）', () => {
    expect(townAttempts('市ヶ谷1丁目', INDEX)).toEqual([
      { key: '市ケ谷一丁目', prefCode: null, muniCodes: null },
    ])
  })

  it('全角・空白・番地は、軽くそろえてから読む', () => {
    expect(townAttempts('横浜市港北区　日吉本町３－１－１', INDEX).slice(0, 3)).toEqual([
      { key: '日吉本町三丁目', prefCode: null, muniCodes: ['14109'] },
      { key: '日吉本町三', prefCode: null, muniCodes: ['14109'] },
      { key: '日吉本町', prefCode: null, muniCodes: ['14109'] },
    ])
  })

  it('市区町村だけ（「港北区」）は、市区町村で絞る読み方を作らず、言葉のままの前方一致だけ（「栄町」は町の名前でもある）', () => {
    expect(townAttempts('港北区', INDEX)).toEqual([
      { key: '港北区', prefCode: null, muniCodes: null },
    ])
  })

  it('都道府県だけ・空は探さない', () => {
    expect(townAttempts('神奈川県', INDEX)).toEqual([])
    expect(townAttempts('', INDEX)).toEqual([])
    expect(townAttempts('   ', INDEX)).toEqual([])
  })
})

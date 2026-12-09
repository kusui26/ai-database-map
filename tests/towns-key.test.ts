/**
 * 町丁目の名前のそろえ方（`domain/towns/key.ts`・2026-12-09・`docs/261208_PLAN_point_area.md` §9.2・§12・PR-5）。
 *
 * 表の鍵（`pipeline/build_towns.ts`）と、利用者が打った住所の両方に同じ関数を当てる。境目：
 * - 数：「3丁目」「３丁目」「三丁目」は同じ鍵。位どり（十を入れる：「二十一」）・0・先頭の 0・大きな数
 * - ゆれる字：「ケ」「ヶ」「ヵ」「が」・「ノ」「の」「之」・半角カナ
 * - 「大字」「字」：空白で区切った頭だけ外す。名前そのものが「大字」なら外さない
 * - 空白（半角・全角）・空の文字列
 */

import { describe, expect, it } from 'vitest'
import { foldedText, kanjiNumber, townKey } from '@/domain/towns/key'

describe('kanjiNumber（位置参照情報の丁目・条・地割の書き方＝十を入れる）', () => {
  it.each([
    [0, '〇'],
    [1, '一'],
    [9, '九'],
    [10, '十'],
    [11, '十一'],
    [20, '二十'],
    [21, '二十一'],
    [99, '九十九'],
    [100, '百'],
    [101, '百一'],
    [110, '百十'],
    [111, '百十一'],
    [1000, '千'],
    [1001, '千一'],
    [2025, '二千二十五'],
    [9999, '九千九百九十九'],
  ])('%i → %s', (value, expected) => {
    expect(kanjiNumber(value)).toBe(expected)
  })

  it('位どりで書ける上限（9999）より大きい数は 1 桁ずつ（町丁目の名前には出ない）', () => {
    expect(kanjiNumber(10000)).toBe('一〇〇〇〇')
    expect(kanjiNumber(12345)).toBe('一二三四五')
  })
})

describe('townKey：数のそろえ方（計画 §12 の境目）', () => {
  it.each([
    ['日吉本町3丁目', '算用数字'],
    ['日吉本町３丁目', '全角の数字'],
    ['日吉本町三丁目', '漢数字（原典の書き方）'],
    ['日吉本町 3 丁目', '半角の空白'],
    ['日吉本町　３丁目', '全角の空白'],
  ])('「%s」（%s）→ 日吉本町三丁目', (name) => {
    expect(townKey(name)).toBe('日吉本町三丁目')
  })

  it('十を入れる書き方（「北1条西21丁目」→「北一条西二十一丁目」）', () => {
    expect(townKey('北1条西21丁目')).toBe('北一条西二十一丁目')
    expect(townKey('北一条西二十一丁目')).toBe('北一条西二十一丁目')
  })

  it('先頭の 0 は数の値で読む（「01」→「一」）・地割（「第10地割」→「第十地割」）', () => {
    expect(townKey('01丁目')).toBe('一丁目')
    expect(townKey('第10地割')).toBe('第十地割')
  })

  it('番地の区切り（「３－１－１」）は数を 1 つずつ漢数字にする（番地は鍵にしない側で捨てる：query.ts・address.ts）', () => {
    expect(townKey('日吉本町３－１－１')).toBe('日吉本町三-一-一')
  })
})

describe('townKey：ゆれる字', () => {
  it.each([['旭ヶ丘'], ['旭ケ丘'], ['旭ヵ丘'], ['旭が丘'], ['旭ｹ丘']])(
    '「%s」→ 旭ケ丘（ケ・ヶ・ヵ・が・半角カナ）',
    (name) => {
      expect(townKey(name)).toBe('旭ケ丘')
    },
  )

  it.each([['下之宮'], ['下ノ宮'], ['下の宮']])('「%s」→ 下ノ宮（の・之・ノ）', (name) => {
    expect(townKey(name)).toBe('下ノ宮')
  })

  it('自由が丘（目黒区の原典の書き方）と自由ケ丘・自由ヶ丘は同じ鍵', () => {
    expect(townKey('自由が丘一丁目')).toBe(townKey('自由ヶ丘1丁目'))
    expect(townKey('自由が丘一丁目')).toBe('自由ケ丘一丁目')
  })

  it('ほかのゆれ（旧字・「ツ」と「ッ」）はそろえない（計画 §9.2 に挙げたものだけ）', () => {
    expect(townKey('四ツ谷')).not.toBe(townKey('四ッ谷'))
    expect(townKey('澤田')).not.toBe(townKey('沢田'))
  })
})

describe('townKey：大字・字', () => {
  it('頭の「大字」「字」を外す', () => {
    expect(townKey('大字宇貫')).toBe('宇貫')
    expect(townKey('字今津乙')).toBe('今津乙')
  })

  it('空白で区切った区切りごとの頭（「西与賀町 字今津乙」→「西与賀町今津乙」）', () => {
    expect(townKey('西与賀町 字今津乙')).toBe('西与賀町今津乙')
    expect(townKey('西与賀町　大字今津乙')).toBe('西与賀町今津乙')
  })

  it('区切りの途中の「大字」「字」は外さない（名前の一部）', () => {
    expect(townKey('上大字町')).toBe('上大字町')
    expect(townKey('西与賀町字今津乙')).toBe('西与賀町字今津乙')
  })

  it('名前そのものが「大字」「字」なら外さない（外すと空になる）', () => {
    expect(townKey('大字')).toBe('大字')
    expect(townKey('字')).toBe('字')
  })
})

describe('townKey：空', () => {
  it('空の文字列・空白だけは空の鍵（探さない）', () => {
    expect(townKey('')).toBe('')
    expect(townKey('   ')).toBe('')
    expect(townKey('　')).toBe('')
  })
})

describe('foldedText（番地を読み分ける前の軽いそろえ方・数はそのまま）', () => {
  it('全角を半角に、空白を外し、ゆれる字をそろえる。数は算用数字のまま', () => {
    expect(foldedText('日吉本町３－１－１')).toBe('日吉本町3-1-1')
    expect(foldedText('横浜市港北区　日吉本町 3丁目')).toBe('横浜市港北区日吉本町3丁目')
    expect(foldedText('自由が丘1丁目')).toBe('自由ケ丘1丁目')
    expect(foldedText('3の1')).toBe('3ノ1')
  })

  it('「大字」は外さない（頭の市区町村を読むのは query.ts・鍵にするのは townKey）', () => {
    expect(foldedText('玉村町大字宇貫')).toBe('玉村町大字宇貫')
  })

  it('townKey の鍵と、頭を比べられる（名前に数も「大字」も無い都道府県・市区町村）', () => {
    expect(foldedText('鶴ヶ島市').startsWith(townKey('鶴ヶ島市'))).toBe(true)
    expect(foldedText('神奈川県横浜市').startsWith(townKey('神奈川県'))).toBe(true)
  })
})

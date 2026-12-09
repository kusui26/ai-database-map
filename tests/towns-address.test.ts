/**
 * 問いの文の住所 → 町丁目の候補の鍵（`domain/towns/address.ts`・2026-12-09・`docs/261208_PLAN_point_area.md` §9.3・PR-5）。
 *
 * - 住所の数の言い方：丁目（算用数字・漢数字）・「3-1-1」「3の1」・番地・番号。最初に出たもの
 * - 鍵：数の前の文字の後ろの部分を全部（どこまでが町の名前か分からない）。同じ鍵は長い名前の方の「前の文字」を持つ
 * - 「3-1-1」の形（`hasDashedAddress`）：単位の付く範囲（「2015-2020年」「1-2km」「20-30代」）は住所ではない
 */

import { describe, expect, it } from 'vitest'
import { addressKeysOf, addressNumberOf, hasDashedAddress } from '@/domain/towns/address'
import { foldedText } from '@/domain/towns/key'

describe('addressNumberOf（軽くそろえた問いの、最初の住所の数）', () => {
  it('丁目（算用数字は漢数字に・漢数字はそのまま）', () => {
    expect(addressNumberOf('日吉本町3丁目の周り')).toEqual({ kind: 'chome', index: 4, chome: '三' })
    expect(addressNumberOf('日吉本町十二丁目')).toEqual({ kind: 'chome', index: 4, chome: '十二' })
  })

  it('「3-1-1」「3ノ1」（先頭の数を覚える）', () => {
    expect(addressNumberOf('日吉本町3-1-1')).toEqual({ kind: 'dashed', index: 4, first: '3' })
    expect(addressNumberOf(foldedText('日吉本町3の1'))).toEqual({
      kind: 'dashed',
      index: 4,
      first: '3',
    })
  })

  it('番地・番号', () => {
    expect(addressNumberOf('宇貫123番地')).toEqual({ kind: 'banchi', index: 2 })
    expect(addressNumberOf('上田12番3号')).toEqual({ kind: 'banchi', index: 2 })
  })

  it('いちばん前に出たもの（丁目より前の番地の並び）', () => {
    expect(addressNumberOf('本町2-3新町3丁目')?.kind).toBe('dashed')
    expect(addressNumberOf('本町3丁目新町2-3')?.kind).toBe('chome')
  })

  it('住所のすぐ後ろの名前の頭（「本社」「本町」）で、住所の数を落とさない（「本」は単位に入れない）', () => {
    expect(addressNumberOf('日吉本町3-1-1本社ビル')).toEqual({
      kind: 'dashed',
      index: 4,
      first: '3',
    })
    expect(addressNumberOf('本町2-3本町3丁目')?.kind).toBe('dashed')
  })

  it('建物の階（「3-1-1 5階」は空白を外すと「3-1-15階」）でも、数の並びの頭を住所として読む', () => {
    expect(addressNumberOf(foldedText('日吉本町3-1-1 5階'))).toEqual({
      kind: 'dashed',
      index: 4,
      first: '3',
    })
  })

  it('住所の数が無ければ null（「3番線」「12番目」は番地ではない）', () => {
    expect(addressNumberOf('日吉駅の人口')).toBeNull()
    expect(addressNumberOf('3番線に止まる')).toBeNull()
  })
})

describe('addressKeysOf（問いの文 → 候補の鍵と、鍵ごとの前の文字）', () => {
  it('数の前の文字の後ろの部分を全部（「日吉本町三丁目」の前は「横浜市港北区」）', () => {
    const parsed = addressKeysOf('横浜市港北区日吉本町3丁目の周り1kmの人口は？')
    expect(parsed?.keys).toEqual(
      expect.arrayContaining(['町三丁目', '本町三丁目', '日吉本町三丁目', '港北区日吉本町三丁目']),
    )
    expect(parsed?.prefixOf.get('日吉本町三丁目')).toBe('横浜市港北区')
    expect(parsed?.prefixOf.get('本町三丁目')).toBe('横浜市港北区日吉')
  })

  it('文の途中の住所（前の文字はそろえた形：「の」→「ノ」）', () => {
    const parsed = addressKeysOf('家を買う予定の日吉本町3丁目の周りは？')
    expect(parsed?.prefixOf.get('日吉本町三丁目')).toBe('家を買う予定ノ')
  })

  it('「3-1-1」：丁目とみた鍵と、数を外した鍵', () => {
    const parsed = addressKeysOf('日吉本町3-1-1の周り')
    expect(parsed?.keys).toEqual(expect.arrayContaining(['日吉本町三丁目', '日吉本町']))
  })

  it('番地：数を外した鍵。「大字」の付く名前は「大字」の前を前の文字にする（市区町村を読める）', () => {
    const parsed = addressKeysOf('玉村町大字宇貫123番地の周り')
    expect(parsed?.keys).toContain('宇貫')
    expect(parsed?.prefixOf.get('宇貫')).toBe('玉村町')
  })

  it('全角の住所（「日吉本町３－１－１」）も同じ鍵', () => {
    expect(addressKeysOf('日吉本町３－１－１')?.keys).toEqual(addressKeysOf('日吉本町3-1-1')?.keys)
  })

  it('後ろの部分は 24 文字まで（鍵は DB の 1 回の上限 100 を超えない）', () => {
    const parsed = addressKeysOf(`${'あ'.repeat(60)}日吉本町3-1-1`)
    expect(parsed?.keys.length).toBeLessThanOrEqual(48)
    expect([...(parsed?.keys ?? [])].every((key) => [...key].length <= 24 + 4)).toBe(true)
  })

  it('住所の数が無い・文の頭が数なら null（町の名前が無い）', () => {
    expect(addressKeysOf('日吉駅の人口は？')).toBeNull()
    expect(addressKeysOf('3丁目の人口は？')).toBeNull()
    expect(addressKeysOf('1-1-1の周り')).toBeNull()
  })
})

describe('hasDashedAddress（丁目・番地の言い方の無い「3-1-1」の住所）', () => {
  it.each([
    ['横浜市港北区日吉本町3-1-1の周りの人口は？'],
    ['日吉本町3-1の周り'],
    ['日吉本町３－１－１'],
    ['日吉本町3ー1ー1'],
    ['日吉本町3の1'],
  ])('「%s」は住所の数', (question) => {
    expect(hasDashedAddress(question)).toBe(true)
  })

  it.each([
    ['2015-2020年の人口増減', '年'],
    ['1-2kmの範囲の駅', 'km'],
    ['新宿1-2km圏', 'km'],
    ['半径500-1000mの駅', 'm'],
    ['3-5分で行ける駅', '分'],
    ['東横線の2-3駅目', '駅'],
    ['10-20人', '人'],
    ['5.1-6.2%', '小数・%'],
    ['横浜市で20-30代が多い駅', '代'],
    ['3-5階建て', '階'],
    ['1-2か月', 'か月'],
    ['1-2番線', '番線'],
  ])('「%s」は住所ではない（%s）', (question) => {
    expect(hasDashedAddress(question)).toBe(false)
  })

  it('文の頭の数・数の無い文は住所ではない', () => {
    expect(hasDashedAddress('3-1-1の周り')).toBe(false)
    expect(hasDashedAddress('日吉駅の周り')).toBe(false)
    expect(hasDashedAddress('A-1地区')).toBe(false)
  })

  it('単位の無い数の並び（「第1-2期」）は形では住所——数の前が実在する町丁目の名前かは DB で見る（resolve.ts）', () => {
    expect(hasDashedAddress('第1-2期')).toBe(true)
  })
})

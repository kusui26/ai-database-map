/**
 * 聞かれた名前の路線の選び方（`src/domain/transit/line-name.ts`・2027-01-01・PR-4）。
 *
 * 路線は番号でも呼ばれ、データの名前の書き方はまちまち。**別の番号の路線を、黙って選ばない**（「5系統」で「15系統」）・書き方が違うだけの
 * 路線を「見つからない」と言わない（「40番」で「40仙台港線」）。名前の例は、どれも本当にあるもの。
 */

import { describe, expect, it } from 'vitest'
import { linesAsked } from '@/domain/transit/line-name'

/** 会社と名前（会社を書かなければ「市営」）。 */
function found(asked: string, ...names: readonly string[]): readonly string[] {
  const lines = names.map((each) => {
    const [operator = '', name] = each.split('：')
    return name === undefined ? { operator: '市営', name: operator } : { operator, name }
  })
  return linesAsked(lines, asked).map(({ name }) => name)
}

describe('名前で聞かれたとき', () => {
  it('名前の一部・会社の名前・会社と名前で当たる', () => {
    const lines = ['高知西南交通：足摺線', '高知西南交通：窪津線', '清水市民バス：西回り'] as const
    expect(found('足摺', ...lines)).toEqual(['足摺線'])
    expect(found('高知西南交通', ...lines)).toEqual(['足摺線', '窪津線'])
    expect(found('高知西南交通 足摺', ...lines)).toEqual(['足摺線'])
    expect(found('高知西南交通の足摺線', ...lines)).toEqual(['足摺線'])
    expect(found('西南交通足摺線', ...lines)).toEqual(['足摺線'])
    expect(found('ない線', ...lines)).toEqual([])
  })

  it('名前がぴったり同じものがあれば、それだけ', () => {
    expect(found('市街線', '市街線', '市街線（急行）')).toEqual(['市街線'])
    expect(found('市街', '市街線', '市街線（急行）')).toEqual(['市街線', '市街線（急行）'])
  })

  it('全角・半角・空白・大文字と小文字・ゆれる字をそろえて比べる', () => {
    expect(found('k43 観光通り線', 'Ｋ４３　観光通り線')).toEqual(['Ｋ４３　観光通り線'])
    expect(found('袖ヶ浦線', '袖ケ浦線')).toEqual(['袖ケ浦線'])
  })

  it('番号の付いた名前は、番号を言わなくても当たる', () => {
    expect(found('仙台港線', '40仙台港線', '41岡田線')).toEqual(['40仙台港線'])
    expect(found('40仙台港線', '40仙台港線', '140仙台港線')).toEqual(['40仙台港線'])
  })

  it('記号の入った名前も、そのまま読む', () => {
    expect(found('あじさい号（右回り）', 'あじさい号(右回り)', 'あじさい号(左回り)')).toEqual([
      'あじさい号(右回り)',
    ])
    expect(found('線[58]', '北5条線[58]', '北5条線[59]')).toEqual(['北5条線[58]'])
  })
})

describe('番号で聞かれたとき', () => {
  it.each(['205系統', '205番', '205番系統', '205号系統', '205番線', '205', '２０５系統'])(
    '「%s」は、205 番の路線（書き方はまちまち）',
    (asked) => {
      expect(found(asked, '市バス２０５号系統')).toEqual(['市バス２０５号系統'])
      expect(found(asked, '205循環線')).toEqual(['205循環線'])
      expect(found(asked, '山手線[205]')).toEqual(['山手線[205]'])
      expect(found(asked, '204・205系統')).toEqual(['204・205系統'])
    },
  )

  it('数の途中では切らない（「5系統」は、15系統でも 205系統でも 50系統でもない）', () => {
    const lines = ['15系統', '205系統', '50系統', '5001'] as const
    expect(found('5系統', ...lines)).toEqual([])
    expect(found('5', ...lines)).toEqual([])
    expect(found('20', ...lines)).toEqual([])
    expect(found('50番', ...lines)).toEqual(['50系統'])
  })

  it('番号がぴったりのものがあれば、それだけ（特205・205甲・39-2 は、別の番号）', () => {
    expect(found('205系統', '特205系統', '205甲系統', '205系統')).toEqual(['205系統'])
    expect(found('39', '39-2', '39-1', '39')).toEqual(['39'])
    expect(found('19番', '19A新水線', '19新水線')).toEqual(['19新水線'])
    expect(found('4系統', '市バス4号系統／市バス特4号系統', '市バス特4号系統')).toEqual([
      '市バス4号系統／市バス特4号系統',
    ])
  })

  it.each([
    '12循環',
    '市バス12',
    '系統12',
    'かもしか号12コース',
    '市内線12',
    '循環[12]',
    '11・12循環',
  ])('「%s」の 12 は、ぴったりの番号（特12 と並べて聞き返さない）', (name) =>
    expect(found('12番', name, '特12')).toEqual([name]),
  )

  it('ぴったりのものが無ければ、その番号の付くものを全部', () => {
    expect(found('205系統', '特205系統', '205甲系統', '206系統')).toEqual([
      '特205系統',
      '205甲系統',
    ])
    expect(found('32系統', '高32', '高33')).toEqual(['高32'])
  })

  it('字の付いた番号は、字もふくめて比べる', () => {
    expect(found('高32', '高32', '渋32')).toEqual(['高32'])
    expect(found('高32系統', '高32', '渋32')).toEqual(['高32'])
    expect(found('高3', '高32')).toEqual([])
    expect(found('特205系統', '205系統', '市バス特205号系統')).toEqual(['市バス特205号系統'])
    expect(found('d45', 'D45', 'D456', 'AD45')).toEqual(['D45'])
    expect(found('19A', '19A新水線', '19B新水線')).toEqual(['19A新水線'])
  })

  it('路線の番号ではない数は、番号とは見ない（枝番・第◯便・◯条・◯丁目・◯周）', () => {
    expect(found('2系統', '39-2')).toEqual([])
    expect(found('1番', '村営バス第1便', '団地線（3周）')).toEqual([])
    expect(found('3番', '団地線（3周）')).toEqual([])
    expect(found('1番', '第1団地線')).toEqual([])
    expect(found('5系統', '北5条線[58]')).toEqual([])
    expect(found('5系統', '北5条線[58]', '米里線[5]')).toEqual(['米里線[5]'])
    expect(found('3系統', '生目台西3丁目線')).toEqual([])
    // 名前のとおりに聞かれたら、当たる
    expect(found('第1便', '村営バス第1便', '村営バス第2便')).toEqual(['村営バス第1便'])
    expect(found('1便', '村営バス第1便', '村営バス第11便')).toEqual(['村営バス第1便'])
  })

  it('会社の名前やバスの呼び名と一緒に聞かれても', () => {
    const lines = ['京都市：市バス205号系統', '京阪バス：205高槻線'] as const
    expect(found('京阪バス205', ...lines)).toEqual(['205高槻線'])
    expect(found('京阪バスの205番', ...lines)).toEqual(['205高槻線'])
    expect(found('市バス205系統', ...lines)).toEqual(['市バス205号系統'])
    expect(found('205系統', ...lines)).toEqual(['市バス205号系統', '205高槻線'])
    // 呼び名がデータの名前に無ければ、外して探す
    expect(found('都バスの都01', '東京都：都01', '東京都：都02')).toEqual(['都01'])
  })
})

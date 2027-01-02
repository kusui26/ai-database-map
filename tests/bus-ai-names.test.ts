/**
 * AI が道具に入れた地区の名前（`src/ai/bus/{asked-names,unlisted}.ts`・2027-01-02・PR-4）。数が本当でも、**どこの数かが AI の思い込み**では
 * 誤りになる：「アウトレットのあたりは？」に、覚えている近くの町の数を足した。
 */

import { describe, expect, it } from 'vitest'
import { conversationText, usedNames } from '@/ai/bus/asked-names'
import { unlistedFacts } from '@/ai/bus/unlisted'
import { municipalityOf } from '@/domain/transit/municipality'
import { townDistrict, townRow } from './fixtures/transit'

describe('使う名前', () => {
  it('会話に出てきた名前があれば、それだけを使う（AI が足した名前は外す）', () => {
    const given = ['アウトレット', '佐野プレミアム・アウトレット', '高萩町']
    expect(usedNames(given, 'アウトレットのあたりに住む人いる？')).toEqual({
      names: ['アウトレット'],
      noteJa: null,
    })
    expect(usedNames(['中浜', '松尾'], '中浜と松尾は？').names).toEqual(['中浜', '松尾'])
  })

  it('書き方の違い（全角・丁目の数字・字）は、同じ名前とみる', () => {
    expect(usedNames(['豊島五丁目'], '豊島５丁目は？')).toEqual({
      names: ['豊島五丁目'],
      noteJa: null,
    })
  })

  it('1 つも出てきていなければ、使うが、何という名前で調べたかを断る', () => {
    expect(usedNames(['上甑町', '下甑町'], '甑島は入っとる？')).toEqual({
      names: ['上甑町', '下甑町'],
      noteJa: '地区は、「上甑町」「下甑町」という名前で調べました（質問の言葉とは違う名前です）。',
    })
    const many = Array.from({ length: 10 }, (_, index) => `字${'あいうえおかきくけこ'[index]}`)
    expect(usedNames(many, '北のほうは？').noteJa).toBe(
      '地区は、「字あ」「字い」「字う」「字え」「字お」「字か」など 10 の名前で調べました（質問の言葉とは違う名前です）。',
    )
  })

  it('1 字の地区の名前は、書いたとおりに出てきたときだけ、出てきたとみる（「上」は「北上」にもある）', () => {
    expect(usedNames(['字上'], '北上のほうは？').noteJa).toContain('「字上」という名前で調べました')
    expect(usedNames(['字上'], '字上は何人？').noteJa).toBeNull()
  })

  it('名前が無ければ、何もしない', () => {
    expect(usedNames([], '何人？')).toEqual({ names: [], noteJa: null })
  })

  it('やりとりの全文は、前の答えと質問の両方（「2 番目の地区は？」に、前の答えの名前を使える）', () => {
    const conversation = conversationText([
      { role: 'user', content: '地区は？' },
      { role: 'assistant', content: [{ type: 'text', text: 'グリーンハイツと松尾です。' }] },
      { role: 'user', content: [{ type: 'text', text: '2 番目の地区は？' }] },
    ])
    expect(conversation).toBe('地区は？\nグリーンハイツと松尾です。\n2 番目の地区は？')
    expect(usedNames(['松尾'], conversation).noteJa).toBeNull()
  })
})

describe('一覧に無い名前で聞かれたとき', () => {
  const town = municipalityOf(townRow())
  const texts = (districts: readonly string[] | undefined): readonly string[] =>
    unlistedFacts(town, { districts: districts === undefined ? undefined : [...districts] }).map(
      ({ textJa }) => textJa,
    )

  it('本当の地区の名前の全部を、AI に見せる（地域の呼び名を、地区の名前に直せるように）', () => {
    expect(texts(['足摺半島'])).toEqual([
      'この一覧にある地区の名前（のはじめ）の全部：グリーンハイツ・中浜・松尾',
    ])
  })

  it('旧町村の名前が頭に付いた地区は、1 つにまとめて見せる（全部並べると、AI が選び落とした）', () => {
    const names = ['上甑町平良', '上甑町中甑', '里町里', '山古志虫亀', '村上町一丁目', '田町', '上']
    const old = municipalityOf(
      townRow({
        districts: names.map((district, at) => townDistrict({ district, people: 300 - at })),
      }),
    )
    expect(unlistedFacts(old, { districts: ['甑島'] })[0]?.textJa).toBe(
      'この一覧にある地区の名前（のはじめ）の全部：上甑町・里町・山古志虫亀・村上町・田町・上',
    )
  })

  it('当たる地区があるか、名前で聞かれていなければ、見せない', () => {
    expect(texts(['中浜'])).toEqual([])
    expect(texts(['足摺半島', '中浜'])).toEqual([])
    expect(texts(undefined)).toEqual([])
    const none = municipalityOf(townRow({ zero: 'served', districts: [], oneTimed: 0 }))
    expect(unlistedFacts(none, { districts: ['三国'] })).toEqual([])
  })

  it.each(['アウトレット', '秋田犬の里', '市民病院', '第一小学校', '中央公園', '道の駅', '高知城'])(
    '「%s」は施設の名前なので、見せない（場所はデータに無いので、近くの町を選ばせない）',
    (name) => expect(texts([name])).toEqual([]),
  )

  it.each(['甑島', '五箇山', '門前', '湖北', '城下', '港町'])(
    '「%s」は、地域の呼び名かもしれないので、見せる',
    (name) => expect(texts([name])).toHaveLength(1),
  )

  it('1 字の地区しか無いまちでも、名前の一覧を作れる', () => {
    const tiny = municipalityOf(townRow({ districts: [townDistrict({ district: '上' })] }))
    expect(unlistedFacts(tiny, { districts: ['山のほう'] })[0]?.textJa).toBe(
      'この一覧にある地区の名前（のはじめ）の全部：上',
    )
  })
})

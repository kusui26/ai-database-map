/**
 * 住所らしい言い方のある問いか（`src/ai/address-question.ts`・`docs/261128_fix_PLAN_app_description.md` §7.2 ②-1・PR-3）。
 *
 * 真の回だけ、システムプロンプトに断り方（`addressQuestionPrompt`）を足し、値を返す道具の結果に断り方（`addressNote`・
 * 答え方の先頭）を添える。ほかの問いのプロンプトと道具の結果は 1 文字も変えない（「この区」の守り〔`ward-question.test.ts`〕と同じ作り）。
 *
 * 見ること：
 * - **境目**：「丁目」「番地」「◯番◯号」で当たる。「〜町駅」「〜番線」「〜番目」「丁目駅」は当たらない（計画 §9）
 * - 駅名にも「丁目」が入る（新宿三丁目）。駅のあとに「駅」が続けば数えず、続かなければ全駅の索引の駅名を先に外す
 * - **評価の問で当たるのは住所の 1 問だけ**（駅名を外したあと）——ほかの 77 問のプロンプトは、この節で変わらない
 */

import { describe, expect, it } from 'vitest'
import {
  ADDRESS_GUIDE_LEAD_JA,
  ADDRESS_NOTE_JA,
  addressLikeStationNames,
  asksAboutAddress,
  withAddressNote,
} from '@/ai/address-question'
import { addressQuestionPrompt, buildSystemPrompt } from '@/ai/system-prompt'
import { EVAL_CASES } from '@/ai/eval/cases'

describe('asksAboutAddress：住所らしい言い方', () => {
  it.each([
    ['横浜市港北区日吉本町3丁目の周り1kmの人口は？', '算用数字の丁目（計画 §2.2 の問）'],
    ['日吉本町３丁目の地価は？', '全角数字の丁目'],
    ['日吉本町三丁目のあたりはどんな所？', '漢数字の丁目'],
    ['北区十条仲原二十丁目', '漢数字の二桁'],
    ['港北区日吉2番3号の周りの人口', '◯番◯号'],
    ['港北区日吉２番３号', '全角の◯番◯号'],
    ['日吉本町1234番地の周りは？', '番地'],
    ['新宿三丁目駅から日吉本町3丁目まで', '駅名の丁目のあとに、住所の丁目がある'],
    ['西11丁目の周りの人口は？', '駅名か住所か分からない（足す側に倒す）'],
    [
      '本郷三丁目から 3km 以内で人口が増えている駅は？',
      '「駅」の付かない駅名（足す側に倒す・評価の境目の問）',
    ],
  ])('「%s」は住所らしい（%s）', (question) => {
    expect(asksAboutAddress(question)).toBe(true)
  })

  it.each([
    ['新宿三丁目駅の人口は？', '「丁目駅」は駅名'],
    ['本郷三丁目駅の乗降客数の推移を見せて', '「丁目駅」は駅名'],
    ['日吉本町駅の人口は？', '「〜町駅」は駅'],
    ['3番線のホームがある駅', '「番線」'],
    ['人口が1番目に多い駅は？', '「番目」'],
    ['上位10番まで並べて', '号の無い「番」'],
    ['日吉本町の何丁目あたりが便利？', '数の無い「丁目」'],
    ['このアプリで何ができますか？', '住所の言葉が無い'],
    ['', '空'],
  ])('「%s」は住所らしくない（%s）', (question) => {
    expect(asksAboutAddress(question)).toBe(false)
  })
})

describe('駅名の「丁目」は住所ではない（全駅の索引の駅名を先に外す）', () => {
  /** 本物の駅名から（`search_stations` の「丁目」）。 */
  const STATION_NAMES = ['新宿三丁目', '本郷三丁目', '谷町四丁目', '西11丁目', '西新宿五丁目']

  it.each([
    ['本郷三丁目から 3km 以内で人口が増えている駅は？', '「駅」の付かない駅名'],
    ['谷町四丁目の乗降客数は？', '「駅」の付かない駅名'],
    ['西１１丁目の周りの人口は？', '全角の数字で書いた駅名'],
    ['新宿三丁目と本郷三丁目の人口を比べて', '駅名が 2 つ'],
  ])('「%s」は住所らしくない（%s）', (question) => {
    expect(asksAboutAddress(question, addressLikeStationNames(STATION_NAMES))).toBe(false)
  })

  it.each([
    ['横浜市港北区日吉本町3丁目の周り1kmの人口は？', '駅名ではない丁目'],
    ['新宿三丁目から日吉本町3丁目までの人口は？', '駅名を外しても、住所の丁目が残る'],
    ['谷町四丁目3番5号の周りは？', '駅名を外しても、◯番◯号が残る'],
  ])('「%s」は住所らしい（%s）', (question) => {
    expect(asksAboutAddress(question, addressLikeStationNames(STATION_NAMES))).toBe(true)
  })

  it('住所らしい言い方を含む駅名だけを、重なりなく、長い順に（「西新宿五丁目」を「新宿…」より先に外す）', () => {
    const names = addressLikeStationNames([
      '日吉本町',
      ...STATION_NAMES,
      '新宿三丁目',
      '西１１丁目',
      '東京',
    ])
    expect([...names].sort()).toEqual([...STATION_NAMES].sort())
    expect(names[0]).toBe('西新宿五丁目')
  })
})

describe('評価の問で当たるのは住所の問いだけ（ほかの問のプロンプトと道具の結果は変わらない）', () => {
  it('言い方だけで見ると、address-chome（住所の丁目）と address-station-name（駅名の丁目の境目）', () => {
    const hits = EVAL_CASES.filter((testCase) => asksAboutAddress(testCase.query))
    expect(hits.map((testCase) => testCase.id)).toEqual(['address-chome', 'address-station-name'])
  })

  it('駅名を外すと、address-chome だけ（本郷三丁目は駅名）', () => {
    const names = addressLikeStationNames(['本郷三丁目', '新宿三丁目'])
    const hits = EVAL_CASES.filter((testCase) => asksAboutAddress(testCase.query, names))
    expect(hits.map((testCase) => testCase.id)).toEqual(['address-chome'])
  })
})

describe('断り方（addressQuestionPrompt）', () => {
  const prompt = addressQuestionPrompt()

  it('見出しつきの節で、住所の地点の値が無いことを言う', () => {
    expect(prompt.startsWith('\n# 住所らしい言い方のある質問')).toBe(true)
    expect(prompt).toContain('住所の地点のまわりの値はありません')
  })

  it('駅のまわりの値でいつもどおりに答え、値を言う最初の文に括弧で断る（黙って読み替えない・断りだけで終えない）', () => {
    expect(prompt).toContain('いつもどおりに答え')
    expect(prompt).toContain(
      '**値を言う最初の文に**「（住所の地点の値ではなく、◯◯駅から N km の範囲の値です）」と括弧で必ず添える',
    )
    expect(prompt).toContain('addressNote')
    expect(prompt).toContain('断らずに住所の代わりにしない')
  })

  it('住所を聞き返さない（駅名は聞いてよい）', () => {
    expect(prompt).toContain('住所を聞き返さない')
    expect(prompt).toContain('駅名を聞くのはよい')
  })

  it('断るかどうかの条件を書かない（駅名の「丁目」はルートが先に外す）', () => {
    expect(prompt).not.toContain('聞いているなら')
    expect(prompt).not.toContain('駅名**を言っているだけなら')
    expect(prompt).not.toContain('住所のような')
  })
})

describe('いつものプロンプト（全部の問いに入る）', () => {
  const base = buildSystemPrompt()

  it('場所を聞き返すときは駅名（または市区町村名）を聞き、住所・番地は求めない', () => {
    expect(base).toContain('場所を聞き返すときは**駅名**（または市区町村名）を聞く')
    expect(base).toContain('**住所・番地は求めない**')
  })

  it('住所の問いの節は入らない（住所らしい問いの回だけ足す）', () => {
    expect(base).not.toContain('# 住所らしい言い方のある質問')
  })
})

describe('道具の結果に添える断り方（addressNote）', () => {
  it('いつもどおりに値を答え、値を言う最初の文に括弧で必ず断る。区域の値の言い方も言う', () => {
    expect(ADDRESS_NOTE_JA).toContain('住所の地点の値ではない')
    expect(ADDRESS_NOTE_JA).toContain(
      'いつもどおりに値を答え（answerGuide があれば、その答え方で）',
    )
    expect(ADDRESS_NOTE_JA).toContain(
      '値を言う最初の文に「（住所の地点の値ではなく、◯◯駅から N km の範囲の値です）」',
    )
    expect(ADDRESS_NOTE_JA).toContain('（住所の地点の値ではなく、◯◯区全体の値です）')
    expect(ADDRESS_NOTE_JA).toContain('と括弧で必ず添える。')
  })

  it('断るかどうかの条件を書かない（夕方の Gemini は、条件つきの断り方を 4 回中 3 回落とした・2026-12-06）', () => {
    expect(ADDRESS_NOTE_JA).not.toContain('聞いているなら')
    expect(ADDRESS_NOTE_JA).not.toContain('駅名を言っているだけなら')
    expect(ADDRESS_NOTE_JA).not.toContain('書かない')
  })

  it('断りの文の型（「1 文目を…にする」）を書かない（5 回中 5 回、断りの 1 文で答えを終えた・2026-12-06）', () => {
    expect(ADDRESS_NOTE_JA).not.toContain('1 文目')
    expect(ADDRESS_NOTE_JA).not.toContain('2 文目')
  })

  it('オブジェクトの結果に添え、元の項目はそのまま（答え方の欄の無い結果に、答え方を足さない）', () => {
    expect(withAddressNote({ name: '日吉本町', value: 52671 })).toEqual({
      name: '日吉本町',
      value: 52671,
      addressNote: ADDRESS_NOTE_JA,
    })
  })

  it('答え方（answerGuide）を持つ結果は、その先頭に括弧の 1 文を置く（元の答え方はそのまま後ろに）', () => {
    const guide = '答え方：性格の目安 → 目立つ位置 → 災害 → 見ていないこと'
    expect(withAddressNote({ value: 1, answerGuide: guide })).toEqual({
      value: 1,
      answerGuide: `${ADDRESS_GUIDE_LEAD_JA}${guide}`,
      addressNote: ADDRESS_NOTE_JA,
    })
  })

  it('答え方の先頭の 1 文は、addressNote と同じ括弧を「必ず」で言い、条件を書かない', () => {
    expect(ADDRESS_GUIDE_LEAD_JA.startsWith('住所の問い：値を言う最初の文に')).toBe(true)
    expect(ADDRESS_GUIDE_LEAD_JA).toContain(
      '（住所の地点の値ではなく、◯◯駅から N km の範囲の値です）',
    )
    expect(ADDRESS_GUIDE_LEAD_JA).toContain('（住所の地点の値ではなく、◯◯区全体の値です）')
    expect(ADDRESS_GUIDE_LEAD_JA.endsWith('と括弧で必ず添える。')).toBe(true)
    expect(ADDRESS_GUIDE_LEAD_JA).not.toContain('なら、')
  })

  it.each([
    ['数', 3],
    ['null', null],
    ['配列', ['答え方']],
  ])('答え方の欄が文字列でない（%s）ときは、その欄に触らない', (_label, answerGuide) => {
    expect(withAddressNote({ answerGuide })).toEqual({ answerGuide, addressNote: ADDRESS_NOTE_JA })
  })

  it('失敗の結果（error）には添えない（謝って言い直す回に、値の断りは要らない）', () => {
    expect(withAddressNote({ error: '見つかりません' })).toEqual({ error: '見つかりません' })
  })

  it.each([
    ['配列', [1, 2]],
    ['文字列', '結果'],
    ['null', null],
    ['数', 3],
  ])('オブジェクトでない結果（%s）はそのまま', (_label, result) => {
    expect(withAddressNote(result)).toEqual(result)
  })

  it('元のオブジェクトを書き換えない', () => {
    const result = { value: 1 }
    withAddressNote(result)
    expect(result).toEqual({ value: 1 })
  })
})

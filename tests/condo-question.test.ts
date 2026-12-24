/**
 * 中古マンションの値を聞いている問いか（`src/ai/condo-question.ts`・2026-12-10）と、関係する回だけ見せるカタログの行
 * （`catalog-digest.ts` の `ON_DEMAND_CATEGORIES`）。
 *
 * 全問の A/B（2026-12-10 17 時台）で、中古マンションの行を毎回見せると「東京駅の人口推移を教えて」が駅周辺のプロフィールへ
 * 流れた（7/7・main 4/4・行を外すと 4/4 で戻る）。評価の問いのうち中古マンションを聞かない問いには、行を見せない。
 */

import { describe, expect, it } from 'vitest'
import { asksAboutCondo } from '@/ai/condo-question'
import { ON_DEMAND_CATEGORIES, systemCatalogSummary } from '@/ai/catalog-digest'
import { buildSystemPrompt } from '@/ai/system-prompt'
import { EVAL_CASES } from '@/ai/eval/cases'

describe('asksAboutCondo', () => {
  it.each([
    '日吉駅の中古マンションの価格は？',
    '横浜市でマンションが安い駅は？',
    '70㎡換算って何？',
    '７０㎡で 6,000 万円以下の駅',
    '70平米の価格の推移',
    '武蔵小杉の不動産の値段',
    'この駅の物件価格は？',
    '取引価格が上がっている駅',
    '成約価格の推移',
    '住宅の価格が高い駅は？',
    '家の値段が安いところ',
    '中古の価格は？',
  ])('当てる：%s', (question) => {
    expect(asksAboutCondo(question)).toBe(true)
  })

  it.each([
    '東京駅の人口推移を教えて',
    '新宿駅の地価はどう推移してる？',
    'この駅の家賃は？',
    '横浜市で高齢化が進んでいる駅は？',
    '大手町から 30km 以内の駅',
    '7 0 年代の人口',
  ])('当てない：%s', (question) => {
    expect(asksAboutCondo(question)).toBe(false)
  })

  it('評価の問いで当てるのは中古マンションの問いだけ（ほかの問いのプロンプトは中古マンションを足す前と同じ）', () => {
    const hits = EVAL_CASES.filter((testCase) => asksAboutCondo(testCase.query)).map(
      (testCase) => testCase.id,
    )
    // 2026-12-12（不動産 PR-5）に足した中古マンションの問い。所要時間（condo-travel-time）と家賃（condo-rent）の問いは
    // 中古マンションの言い方を含まない（所要時間の行・いつもの断り方で答える）
    expect(hits).toEqual([
      'condo-detail',
      'condo-near-max',
      'condo-near-other-prefecture',
      'condo-cheap-yokohama',
      'condo-compare',
      'condo-what',
      'condo-trend',
    ])
  })
})

describe('関係する回だけ見せるカタログの行', () => {
  it('中古マンションは関係する回だけ', () => {
    expect([...ON_DEMAND_CATEGORIES]).toEqual(['condo'])
  })

  it('既定は載せない・指定した回だけ載せる（ほかの行は同じ）', () => {
    const base = systemCatalogSummary()
    const shown = systemCatalogSummary(new Set(['condo']))
    expect(base).not.toContain('(condo)')
    expect(shown).toContain(
      '- 中古マンション(condo)：中古マンションの取引価格（70㎡換算）[condo70｜半径非依存]',
    )
    expect(shown.split('\n').filter((line) => !line.includes('(condo)'))).toEqual(base.split('\n'))
  })

  it('中古マンションの行の末尾に、値の作り方の一言（「70㎡換算って何？」は道具を呼ばずに答える・2026-12-12・PR-5）', () => {
    const line = systemCatalogSummary(new Set(['condo']))
      .split('\n')
      .find((each) => each.includes('(condo)'))
    expect(
      line?.endsWith(
        '（70㎡換算＝最寄駅ごとに、取引の 1㎡あたりの価格を平均して 70 倍した値。個々の物件の価格ではない）',
      ),
    ).toBe(true)
    // ほかのカテゴリの行には何も足さない
    expect(systemCatalogSummary()).not.toContain('70㎡換算＝')
  })

  it('システムプロンプト：中古マンションの回だけ行が 1 つ増える', () => {
    const base = buildSystemPrompt()
    const condo = buildSystemPrompt({ condoQuestion: true })
    expect(base).not.toContain('中古マンション')
    expect(condo.split('\n').length).toBe(base.split('\n').length + 1)
    expect(buildSystemPrompt({ condoQuestion: false })).toBe(base)
  })
})

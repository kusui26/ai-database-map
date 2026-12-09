/**
 * 最初の画面（チャットの会話がまだ無いとき・`docs/261128_fix_PLAN_app_description.md` §6.3・PR-2）。
 *
 * 以前は「駅周辺のデータ（乗降客数、人口…）について質問してください。」の 1 文と、例のチップ 4 つだった。
 * いまは、ひとこと＋できること 4 つのボタン（`guide/GuideWelcome.tsx`）が担い、チップは会話のあと・駅を選んだときだけ出す。
 *
 * 部品は React で、このリポジトリの単体（node）では描けない。見え方と動きは実ブラウザ（`tests/ui.first-screen.smoke.py`）が見て、
 * ここは**チップの決まり**と、**前の文に戻していないこと**をソースで固定する（`screen-text-density.test.ts` と同じ作法）。
 */

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { AFTER_POINT, chipsFor } from '@/components/chat/SuggestionChips'
import { guideSuggestionsJa } from '@/ai/guide/tool'
import { EVAL_CASES } from '@/ai/eval/cases'
import { appGuide } from '@/shared/guide'

/** 画面に出る側だけ（コメントと import を落とす・`screen-text-density.test.ts` と同じ）。 */
function rendered(path: string): string {
  return readFileSync(path, 'utf-8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/^import[\s\S]*?from '[^']+'$/gm, '')
}

const CHAT = rendered('src/components/chat/ChatPanel.tsx')
const CHIPS = rendered('src/components/chat/SuggestionChips.tsx')

describe('チップ（会話のあと・駅を選んだときだけ）', () => {
  it('会話がまだ無く、駅も選んでいないときは出さない（最初の画面はできること 4 つのボタン）', () => {
    expect(chipsFor('none', false)).toEqual([])
  })

  it('駅を選んでいれば、会話の前でもその駅を掘り下げる候補（災害の問いを含む）', () => {
    const chips = chipsFor('station', false)
    expect(chips.length).toBeGreaterThan(0)
    expect(chips.every((chip) => chip.startsWith('この駅') || chip.includes('半径'))).toBe(true)
    expect(chips.some((chip) => chip.includes('水害'))).toBe(true)
    expect(chipsFor('station', true)).toEqual(chips)
  })

  it('会話のあとは文脈の候補（災害の問いを含む）', () => {
    const chips = chipsFor('none', true)
    expect(chips.length).toBeGreaterThan(0)
    expect(chips.some((chip) => chip.includes('警報'))).toBe(true)
  })

  it('地図で地点を選んでいれば、会話の前でも「この場所」の候補（2026-12・②-2）', () => {
    const chips = chipsFor('point', false)
    expect(chips).toEqual(AFTER_POINT)
    expect(chipsFor('point', true)).toEqual(chips)
    expect(chips.every((chip) => chip.startsWith('この場所'))).toBe(true)
    expect(chips.some((chip) => chip.includes('水害'))).toBe(true)
    expect(chips.some((chip) => chip.includes('避難場所'))).toBe(true)
    expect(chips.some((chip) => chip.includes('駅'))).toBe(true)
  })

  it('地点の候補に、地点の周りの人口を聞く問いがある（エリアの要約の「選んだ地点」・2026-12-09・261208 §7.3）', () => {
    expect(AFTER_POINT).toContain('この場所の周りの人口は？')
  })

  it('地点の候補は、地点では数えない値（地価・バスなど＝駅ごとの値しか無い）を思わせない', () => {
    // 地点で数えるのはメッシュの値（人口・年齢・将来の人口・事業所・従業者）。地価・バス停は地点では PR-6、所得・売上は数えない
    const stationOnlyWords = ['地価', '所得', '売上', 'バス', '乗降']
    expect(
      AFTER_POINT.filter((chip) => stationOnlyWords.some((word) => chip.includes(word))),
    ).toEqual([])
  })

  it('地点の候補はどれも評価の問にある（地点を選んだ文脈で答えを確かめている）', () => {
    const pointQueries = EVAL_CASES.filter((testCase) => testCase.selectedPoint !== undefined).map(
      (testCase) => testCase.query,
    )
    expect(AFTER_POINT.filter((chip) => !pointQueries.includes(chip))).toEqual([])
  })

  it('最初の画面の災害の入口は、できることの「災害リスクを確かめる」が担う', () => {
    expect(appGuide.jobs.some((job) => job.id === 'hazard')).toBe(true)
  })

  it('直前の答えに候補があれば、それを出す（アプリの案内のあと・駅や地点の選択や会話の有無より優先・PR-3）', () => {
    const answer = guideSuggestionsJa()
    expect(chipsFor('none', true, answer)).toEqual(answer)
    expect(chipsFor('station', true, answer)).toEqual(answer)
    expect(chipsFor('station', false, answer)).toEqual(answer)
    expect(chipsFor('point', false, answer)).toEqual(answer)
  })

  it('直前の答えに候補が無ければ（空）、いつもの決まりのまま', () => {
    expect(chipsFor('none', false, [])).toEqual(chipsFor('none', false))
    expect(chipsFor('station', true, [])).toEqual(chipsFor('station', true))
    expect(chipsFor('none', true, [])).toEqual(chipsFor('none', true))
  })

  it('チャットは、会話の最後の答えの候補をチップに渡す（見え方と動きは tests/ui.guide-answer.smoke.py）', () => {
    expect(CHAT).toContain('answerSuggestions={answerSuggestionsOf(messages)}')
    expect(CHIPS).toContain(
      'chipsFor(chipSubjectOf(grp, point !== null), hasMessages, answerSuggestions)',
    )
  })
})

describe('前の最初の画面に戻していない', () => {
  it('チャットの最初は、ガイドのひとことと できること 4 つ（データの名前を並べた 1 文ではない）', () => {
    expect(CHAT).toContain('<GuideWelcome')
    expect(CHAT).not.toContain('について質問してください')
    expect(CHAT).not.toContain('例：新宿駅の地価は？')
  })

  it('前の最初の 4 問（データの例）をチップに戻していない', () => {
    ;[
      '東京駅の人口推移を見せて',
      '亀有駅は浸水しますか？',
      '神奈川県の乗降客の増加が大きい駅は？',
      '品川駅について教えて',
    ].forEach((question) => expect(CHIPS).not.toContain(question))
  })
})

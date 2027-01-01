/**
 * 吹き出しに出す本文（`src/components/chat/messageParts.ts` の `displayTextOf`）。
 *
 * サーバは本文が空で終わったターンに、状況を言う一文を data-map の `messages` に載せている
 * （fail-soft F2・`assemble.ts` の `textOrFallback`）。ところが画面は text パートしか描いておらず、
 * **打ち切りのターンは本文もエラーも出ない無言**になっていた（2026-09-25 に判明）。
 */

import { describe, expect, it } from 'vitest'
import {
  answeredTownOf,
  answerOriginOf,
  answerSuggestionsOf,
  displayTextOf,
  panelPromotionsOf,
} from '@/components/chat/messageParts'
import { type ChatUIMessage } from '@/components/chat/types'
import { type RankingPromotion } from '@/shared/promotion'

type Part = ChatUIMessage['parts'][number]

function dataMap(text: string | null): Part {
  return {
    type: 'data-map',
    id: 'map',
    data: {
      messages: text === null ? [] : [{ role: 'assistant', text }],
      mapActions: [],
      panels: [],
    },
  }
}

const textPart = (text: string): Part => ({ type: 'text', text })

describe('吹き出しの本文', () => {
  it('モデルの本文があれば、それを出す（サーバの一文より優先）', () => {
    expect(displayTextOf([textPart('横浜駅は…'), dataMap('横浜駅は…')])).toBe('横浜駅は…')
  })

  it('本文が無ければ、サーバが用意した一文を出す（打ち切り・本文なしの終了）', () => {
    const fallback = '時間内に取得できませんでした。もう一度お試しください。'
    expect(displayTextOf([dataMap(fallback)])).toBe(fallback)
  })

  it('途中経過の data-map（一文がまだ無い）は、最後のものを見る', () => {
    const fallback = '地図とグラフを表示しました。'
    expect(displayTextOf([dataMap(null), dataMap(fallback)])).toBe(fallback)
  })

  it('どちらも無ければ空（吹き出しを出さない）', () => {
    expect(displayTextOf([])).toBe('')
    expect(displayTextOf([dataMap(null)])).toBe('')
  })
})

/**
 * ⤢ の条件（data-promotions）。サーバが図を生んだ副産物から作り、パネルと同じ並びで送る。
 * 画面は形を確かめてから使う——合わなければ使わない（推し量った条件で開くより安全）。
 */
describe('⤢ の条件（data-promotions）', () => {
  const ranking: RankingPromotion = {
    kind: 'ranking',
    metricKey: 'pax_2024',
    order: 'desc',
    prefectures: ['千葉県'],
    operators: [],
    routes: [],
    routeTypes: [],
    lines: [],
    municipality: '',
    bbox: null,
    near: null,
    excludeLowN: false,
  }

  it('最後の data-promotions を読む（途中経過は段階的に上書きされる）', () => {
    const parts = [
      { type: 'data-promotions', data: [null] },
      { type: 'data-promotions', data: [ranking] },
    ]
    expect(panelPromotionsOf(parts)).toEqual([ranking])
  })

  it('届いていなければ空（⤢ を出さない）', () => {
    expect(panelPromotionsOf([textPart('こんにちは'), dataMap(null)])).toEqual([])
  })

  it('形が合わなければ空（壊れた条件で開かない）', () => {
    const broken = [{ type: 'data-promotions', data: [{ kind: 'ranking', metricKey: 1 }] }]
    expect(panelPromotionsOf(broken)).toEqual([])
  })
})

/**
 * 答えのあとの候補（data-suggestions・2026-12・`docs/261128_fix_PLAN_app_description.md` §6.4）。
 * **直前の答え**（会話の最後が AI の答え）に付いてきたものだけを使う。前の答えの候補を、あとの答えの下に残さない。
 */
describe('答えのあとの候補（data-suggestions）', () => {
  type LoosePart = { readonly type: string; readonly data?: unknown }
  type LooseMessage = { readonly role: string; readonly parts: readonly LoosePart[] }

  const SUGGESTIONS = ['武蔵小杉駅の周辺はどんなエリア？', '亀有駅は浸水しますか？']
  const user = (text: string): LooseMessage => ({ role: 'user', parts: [textPart(text)] })
  const answer = (parts: readonly LoosePart[]): LooseMessage => ({ role: 'assistant', parts })
  const suggestionsPart = (data: unknown): LoosePart => ({ type: 'data-suggestions', data })

  it('最後が候補つきの答えなら、その候補', () => {
    const messages = [
      user('このアプリで何ができますか？'),
      answer([textPart('…'), suggestionsPart(SUGGESTIONS)]),
    ]
    expect(answerSuggestionsOf(messages)).toEqual(SUGGESTIONS)
  })

  it('最後が利用者の質問（答えを待っている）なら空', () => {
    const messages = [
      user('このアプリで何ができますか？'),
      answer([suggestionsPart(SUGGESTIONS)]),
      user('武蔵小杉駅の周辺はどんなエリア？'),
    ]
    expect(answerSuggestionsOf(messages)).toEqual([])
  })

  it('前の答えに候補があっても、最後の答えに無ければ空（前の候補を残さない）', () => {
    const messages = [
      user('このアプリで何ができますか？'),
      answer([suggestionsPart(SUGGESTIONS)]),
      user('武蔵小杉駅の周辺はどんなエリア？'),
      answer([textPart('武蔵小杉駅は…'), dataMap('武蔵小杉駅は…')]),
    ]
    expect(answerSuggestionsOf(messages)).toEqual([])
  })

  it('会話が無ければ空', () => {
    expect(answerSuggestionsOf([])).toEqual([])
  })

  it('同じ答えに複数あれば最後のもの', () => {
    const messages = [answer([suggestionsPart(['古い？']), suggestionsPart(SUGGESTIONS)])]
    expect(answerSuggestionsOf(messages)).toEqual(SUGGESTIONS)
  })

  it.each([
    ['文字列でない', [1, 2]],
    ['空の文字列', ['']],
    ['配列でない', '武蔵小杉駅の周辺はどんなエリア？'],
    ['多すぎる（7 つ）', Array.from({ length: 7 }, (_, index) => `問い ${index}？`)],
  ])('形が合わなければ空（%s）', (_label, data) => {
    expect(answerSuggestionsOf([answer([suggestionsPart(data)])])).toEqual([])
  })
})

describe('バスの答え（2027-01-01・PR-4）', () => {
  const shows = (code: string | null): Part => ({
    type: 'data-map',
    id: 'map',
    data: {
      messages: [],
      mapActions: code === null ? [] : [{ type: 'showMunicipality', code, districtJa: null }],
      panels: [],
    },
  })

  it('だれが書いた文か（最後のもの）。ほかの答え・知らない値では、何も出さない', () => {
    const origin = (data: unknown) => ({ type: 'data-origin', data })
    expect(answerOriginOf([origin('data')])).toBe('data')
    expect(answerOriginOf([origin('data'), origin('ai')])).toBe('ai')
    expect(answerOriginOf([textPart('横浜駅は…')])).toBeNull()
    expect(answerOriginOf([origin('human')])).toBeNull()
  })

  it('直前の答えが開いたまち。まちに限らない答え・答えを待っている間は無い', () => {
    const question = { parts: [textPart('このまちは？')] }
    const answer = { parts: [shows('39209'), textPart('…')] }
    expect(answeredTownOf([question, answer])).toBe('39209')
    expect(answeredTownOf([question, answer, question])).toBeNull()
    expect(answeredTownOf([question, { parts: [shows(null)] }])).toBeNull()
    expect(answeredTownOf([])).toBeNull()
  })
})

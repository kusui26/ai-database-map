/** 日本語の折り返し（canvas のツールチップ・`shared/wrap-ja.ts`・2026-12-23）。 */

import { describe, expect, it } from 'vitest'
import { provisionalPointNote } from '@/domain/metrics/provisional'
import { wrapJa } from '@/shared/wrap-ja'

const LINE_CHARS = 20

describe('wrapJa', () => {
  it('2025 年の人口の補足は 2 行（助詞の後ろで折り返す・括弧つき）', () => {
    expect(wrapJa(`（${provisionalPointNote('pop_2025_1km')}）`, LINE_CHARS)).toEqual([
      '（2025年は国勢調査の小地域の人口を',
      '当サイトで割り振った値です）',
    ])
  })

  it('字を落とさず・増やさず、行は上限まで（どの上限でも）', () => {
    const text = '半径内の対象従業者が少なく、推計は参考値です。町の番号や区切りが変わりました'
    for (const max of [8, 12, 20, 100]) {
      const lines = wrapJa(text, max)
      expect(lines.join(''), `${max}`).toBe(text)
      expect(
        lines.every((line) => line.length <= max || wrapJa(line, max).length === 1),
        `${max}`,
      ).toBe(true)
    }
    expect(wrapJa(text, 100)).toEqual([text])
  })

  it('折り返す所の無い長い語は、その行だけ超える（途中で割らない）', () => {
    expect(wrapJa('国立社会保障人口問題研究所の推計', 6)).toEqual([
      '国立社会保障人口問題研究所の',
      '推計',
    ])
  })

  it('ちょうど上限の行は折り返さない・1 字超えたら折り返す', () => {
    expect(wrapJa('人口は増加', 5)).toEqual(['人口は増加'])
    expect(wrapJa('人口は増加中', 5)).toEqual(['人口は', '増加中'])
  })

  it('空の文は 0 行・ひらがなで始まる文・読点と中黒の後ろでも折り返す', () => {
    expect(wrapJa('', 5)).toEqual([])
    expect(wrapJa('この駅の周り', 4)).toEqual(['この駅の', '周り'])
    expect(wrapJa('地価・人口、増減', 3)).toEqual(['地価・', '人口、', '増減'])
  })
})

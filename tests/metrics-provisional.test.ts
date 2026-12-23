/**
 * 作り方の断りの出し方（`domain/metrics/provisional.ts`・2026-12-23・`docs/261222_PLAN_population_2025_update.md` §7.2・D-4）。
 * 文はカタログのまま——ここは、どの指標に・どう出すかだけを見る。
 */

import { describe, expect, it } from 'vitest'
import { entries, requireEntry } from '@/shared/catalog'
import {
  provisionalFlagLabel,
  provisionalNoteJa,
  provisionalPointNote,
} from '@/domain/metrics/provisional'

const MADE_HOW = '2025年は国勢調査の小地域の人口を当サイトで割り振った値です。'
const REFERENCE = 'この駅の周りは町の番号や区切りが変わったため、参考値です。'

describe('値の下の 1 行（provisionalNoteJa）', () => {
  it('2025 年の人口：作り方の文。印の立っている駅だけ、参考値であることを続ける', () => {
    const entry = requireEntry('pop_2025_1km')
    expect(provisionalNoteJa(entry, false)).toBe(MADE_HOW)
    expect(provisionalNoteJa(entry, true)).toBe(`${MADE_HOW}${REFERENCE}`)
  })

  it('増減率の ⚠ は母数のフラグなので、「町の番号や区切りが変わった」とは言わない', () => {
    expect(provisionalNoteJa(requireEntry('pop_gr_2025_2020_1km'), true)).toBe(MADE_HOW)
  })

  it('断りの無い指標は null（⚠ が付いていても）', () => {
    for (const key of ['pop_2020_1km', 'pop_pred_2024_2025_1km', 'pop65_share_2020_1km']) {
      expect(provisionalNoteJa(requireEntry(key), true), key).toBeNull()
    }
  })
})

describe('図の点の補足と、注意の札', () => {
  it('補足は括弧の中に入るので、文末の「。」を除く。断りの無い指標・知らない key は undefined', () => {
    expect(provisionalPointNote('pop_2025_5km')).toBe(MADE_HOW.slice(0, -1))
    expect(provisionalPointNote('pop_2020_5km')).toBeUndefined()
    expect(provisionalPointNote('no_such_key')).toBeUndefined()
  })

  it('札はどの年の値かを言う。印の断りの無い指標（増減率・ほかの年）は null', () => {
    expect(provisionalFlagLabel('pop_2025_1km')).toBe(`2025年の人口：${REFERENCE.slice(0, -1)}`)
    for (const key of ['pop_gr_2025_2020_1km', 'pop_2020_1km', 'no_such_key']) {
      expect(provisionalFlagLabel(key), key).toBeNull()
    }
  })
})

describe('カタログの断りの文（どこにでもそのまま置ける形）', () => {
  it('1 文ずつ「。」で終わる（続けて書ける・括弧に入れるときは 1 字だけ落とす）', () => {
    const sentences = entries.flatMap((entry) =>
      [entry.provisionalJa, entry.provisionalFlagJa].filter((text) => text !== null),
    )
    expect(new Set(sentences)).toEqual(new Set([MADE_HOW, REFERENCE]))
    for (const sentence of new Set(sentences)) expect(sentence).toMatch(/^[^。]+。$/)
  })

  it('印の断りを持つ項目は、注意だけのフラグを持つ（除外のフラグではない・D-10）', () => {
    for (const entry of entries.filter((each) => each.provisionalFlagJa !== null)) {
      expect(entry.reliabilityFlagKey, entry.key).toBeNull()
      expect(entry.noticeFlagKey, entry.key).not.toBeNull()
      expect(entry.provisionalJa, entry.key).not.toBeNull()
    }
  })
})

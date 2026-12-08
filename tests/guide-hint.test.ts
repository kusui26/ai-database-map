/**
 * 携帯の初回の案内（`src/components/guide/hint.ts`・`docs/261128_fix_PLAN_app_description.md` §6.3・D-5）。
 *
 * 見ること：
 * - **出すのは携帯で、まだ済んでいなくて、ほかに何も開いていないときだけ**（チャット・駅の詳細・図・駅の色分け・現在地・
 *   災害の警戒中のどれか 1 つでも開いていれば出さない）。広い画面には出さない（チャットが最初から開いている）
 * - 記憶：済ませたら覚え、次の訪問では出さない。読めない・書けない端末では「覚えていない」に倒し、投げない
 * - キー名は変えない（変えると、閉じた案内が全員に出直す）
 */

import { describe, expect, it } from 'vitest'
import {
  GUIDE_HINT_STORAGE_KEY,
  guideHintVisible,
  readGuideHintDone,
  rememberGuideHintDone,
  type GuideHintState,
} from '@/components/guide/hint'
import { type KeyValueStorage } from '@/lib/browser-storage'

/** 案内を出す状態（携帯・まだ・何も開いていない）。ここから 1 つずつ変える。 */
const OPEN: GuideHintState = {
  phone: true,
  done: false,
  chatOpen: false,
  stationSelected: false,
  pointSelected: false,
  figureOpen: false,
  coloring: false,
  locating: false,
  warning: false,
}

/** 読み書きを記録する偽の置き場。 */
function memoryStorage(initial: Readonly<Record<string, string>> = {}): {
  readonly storage: KeyValueStorage
  readonly values: Map<string, string>
} {
  const values = new Map(Object.entries(initial))
  return {
    values,
    storage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => {
        values.set(key, value)
      },
    },
  }
}

/** 触っただけで投げる置き場（プライベートモード・保存の拒否・容量超過）。 */
const throwingStorage: KeyValueStorage = {
  getItem: () => {
    throw new Error('SecurityError: The operation is insecure.')
  },
  setItem: () => {
    throw new Error('QuotaExceededError')
  },
}

describe('案内を出すか', () => {
  it('携帯で、まだ済んでいなくて、何も開いていなければ出す', () => {
    expect(guideHintVisible(OPEN)).toBe(true)
  })

  it('広い画面には出さない（チャットが最初から開いていて、同じ中身が出ている）', () => {
    expect(guideHintVisible({ ...OPEN, phone: false })).toBe(false)
  })

  it('済んでいたら出さない（閉じた・押した・前の訪問で済ませた）', () => {
    expect(guideHintVisible({ ...OPEN, done: true })).toBe(false)
  })

  it.each([
    ['チャット', 'chatOpen'],
    ['駅の詳細', 'stationSelected'],
    ['地図で選んだ地点のカード（2026-12・②-2）', 'pointSelected'],
    ['図', 'figureOpen'],
    ['駅の色分け', 'coloring'],
    ['現在地', 'locating'],
    ['災害の警戒中', 'warning'],
  ] as const)('%s が開いていれば出さない', (_label, key) => {
    expect(guideHintVisible({ ...OPEN, [key]: true })).toBe(false)
  })

  it('ほかのものを閉じれば、また出す（まだ済んでいなければ）', () => {
    const busy = { ...OPEN, stationSelected: true }
    expect(guideHintVisible(busy)).toBe(false)
    expect(guideHintVisible({ ...busy, stationSelected: false })).toBe(true)
  })
})

describe('記憶', () => {
  it('何も覚えていなければ、まだ（出す）', () => {
    expect(readGuideHintDone(memoryStorage().storage)).toBe(false)
  })

  it('済ませたら覚え、次に読むと済んでいる', () => {
    const { storage, values } = memoryStorage()
    rememberGuideHintDone(storage)
    expect(values.get(GUIDE_HINT_STORAGE_KEY)).toBe('done')
    expect(readGuideHintDone(storage)).toBe(true)
  })

  it('知らない値は「まだ」（覚えた値だけを信じる）', () => {
    expect(readGuideHintDone(memoryStorage({ [GUIDE_HINT_STORAGE_KEY]: 'yes' }).storage)).toBe(
      false,
    )
    expect(readGuideHintDone(memoryStorage({ [GUIDE_HINT_STORAGE_KEY]: '' }).storage)).toBe(false)
  })

  it('ほかのキーは触らない', () => {
    const { storage, values } = memoryStorage({ 'ai-database-map:detail-tab': 'hazard' })
    rememberGuideHintDone(storage)
    expect(values.get('ai-database-map:detail-tab')).toBe('hazard')
  })

  it('読めない・書けない端末では投げずに「覚えていない」（その訪問では閉じたまま）', () => {
    expect(readGuideHintDone(throwingStorage)).toBe(false)
    expect(() => rememberGuideHintDone(throwingStorage)).not.toThrow()
  })

  it('置き場が無い（サーバ・使えない端末）ときも同じ', () => {
    expect(readGuideHintDone(null)).toBe(false)
    expect(() => rememberGuideHintDone(null)).not.toThrow()
  })

  it('キー名は変えない（変えると、閉じた案内が全員に出直す）', () => {
    expect(GUIDE_HINT_STORAGE_KEY).toBe('ai-database-map:guide-hint')
  })
})

/**
 * 携帯の初回の案内（`src/components/guide/hint.ts`・`docs/261128_fix_PLAN_app_description.md` §6.3・D-5）。
 *
 * 見ること：
 * - **出すのは携帯で、まだ済んでいなくて、ほかに何も開いていないときだけ**（チャット・駅の詳細・図・駅の色分け・現在地・
 *   災害の警戒中のどれか 1 つでも開いていれば出さない）。広い画面には出さない（チャットが最初から開いている）
 * - **駅か地点を一度選んだら、閉じても、その訪問では出さない**（2026-12-20・`docs/261219_user_feedback_chat_station_bug.md`
 *   §4.2・§12.1）。図・色分け・現在地・警戒中は、閉じればまた出す。選んだことはブラウザに覚えない
 * - 記憶：済ませたら覚え、次の訪問では出さない。読めない・書けない端末では「覚えていない」に倒し、投げない
 * - キー名は変えない（変えると、閉じた案内が全員に出直す）
 *
 * 部品（`GuideHint.tsx`）は React で、このリポジトリの単体（node）では描けない。動きは実ブラウザ（`tests/ui.first-screen.smoke.py`）
 * が見て、ここは決まり（純関数）と、部品がそれをどうつないでいるかをソースで固定する（`tests/first-screen.test.ts` と同じ作法）。
 */

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  GUIDE_HINT_STORAGE_KEY,
  guideHintVisible,
  nextSelectedThisVisit,
  readGuideHintDone,
  rememberGuideHintDone,
  type GuideHintState,
} from '@/components/guide/hint'
import { type KeyValueStorage } from '@/lib/browser-storage'

/** 案内を出す状態（携帯・まだ・この訪問で何も選んでいない・何も開いていない）。ここから 1 つずつ変える。 */
const OPEN: GuideHintState = {
  phone: true,
  done: false,
  selectedThisVisit: false,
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

  it('この訪問で駅か地点を選んだあとは出さない（いまは何も開いていなくても）', () => {
    expect(guideHintVisible({ ...OPEN, selectedThisVisit: true })).toBe(false)
  })

  it.each([
    ['駅（シート）', 'stationSelected'],
    ['地点（カード）', 'pointSelected'],
  ] as const)(
    '%s を選んで閉じても、その訪問では出さない（閉じたあとの地図は、その場所のあたりのまま・261219 §4.2）',
    (_label, key) => {
      const picking = { ...OPEN, [key]: true }
      const selectedThisVisit = nextSelectedThisVisit(OPEN.selectedThisVisit, picking)
      expect(guideHintVisible({ ...picking, selectedThisVisit })).toBe(false)
      const closed = { ...OPEN, selectedThisVisit: nextSelectedThisVisit(selectedThisVisit, OPEN) }
      expect(guideHintVisible(closed)).toBe(false)
    },
  )

  it.each([
    ['図', 'figureOpen'],
    ['駅の色分け', 'coloring'],
    ['現在地', 'locating'],
    ['災害の警戒中', 'warning'],
  ] as const)(
    '%s は、閉じればまた出す（選んだことにならない・まだ済んでいなければ）',
    (_label, key) => {
      const busy = { ...OPEN, [key]: true }
      expect(guideHintVisible(busy)).toBe(false)
      const selectedThisVisit = nextSelectedThisVisit(OPEN.selectedThisVisit, busy)
      expect(guideHintVisible({ ...OPEN, selectedThisVisit })).toBe(true)
    },
  )
})

describe('この訪問で駅か地点を選んだか（閉じても残る・261219 §4.2）', () => {
  const NOTHING = { stationSelected: false, pointSelected: false }

  it('まだ何も選んでいなければ false', () => {
    expect(nextSelectedThisVisit(false, NOTHING)).toBe(false)
  })

  it('駅か地点を選べば true', () => {
    expect(nextSelectedThisVisit(false, { ...NOTHING, stationSelected: true })).toBe(true)
    expect(nextSelectedThisVisit(false, { ...NOTHING, pointSelected: true })).toBe(true)
  })

  it('一度選べば、閉じても・選び直しても true のまま', () => {
    const visit = [
      { ...NOTHING, stationSelected: true }, // 駅を選ぶ
      NOTHING, // シートを閉じる
      { ...NOTHING, pointSelected: true }, // 地点を選ぶ
      NOTHING, // カードを閉じる
    ]
    const afterEach = visit.reduce<readonly boolean[]>(
      (values, now) => [...values, nextSelectedThisVisit(values.at(-1) ?? false, now)],
      [],
    )
    expect(afterEach).toEqual([true, true, true, true])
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

/** 部品のコード（コメントと import を落とす・`tests/first-screen.test.ts` と同じ）。 */
function rendered(path: string): string {
  return readFileSync(path, 'utf-8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/^import[\s\S]*?from '[^']+'$/gm, '')
}

describe('部品のつなぎ（GuideHint.tsx・動きは tests/ui.first-screen.smoke.py の 18〜21）', () => {
  const HINT = rendered('src/components/guide/GuideHint.tsx')

  it('選んだことは、駅と地点の選択から作り、出すかの決まりに渡す', () => {
    expect(HINT).toContain(
      'const selectedThisVisit = useSelectedThisVisit(stationSelected, pointSelected)',
    )
    expect(HINT).toContain('nextSelectedThisVisit(previous, { stationSelected, pointSelected })')
    expect(HINT).toMatch(/const state = \{[^}]*\bselectedThisVisit,/)
  })

  it('選んだことは部品の中だけに持つ（ブラウザに覚えない）。記憶に書くのは済ませたときだけ', () => {
    expect(HINT).toMatch(
      /function useSelectedThisVisit\([^)]*\): boolean \{\s*const \[selected, setSelected\] = useState\(false\)/,
    )
    expect(HINT.match(/rememberGuideHintDone\(/g)).toHaveLength(1)
    expect(HINT).toMatch(
      /const finish = useCallback\(\(\) => \{\s*setDone\(true\)\s*rememberGuideHintDone\(browserStorage\(\)\)/,
    )
    expect(HINT).not.toMatch(/localStorage|sessionStorage/)
  })
})

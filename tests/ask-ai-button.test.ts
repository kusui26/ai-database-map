/**
 * 携帯の駅のシートの「✦ AI に聞く」（2026-12-20・`docs/261219_user_feedback_chat_station_bug.md` §8.2・§12.4・PR-3）。
 *
 * シートが開いている間は覆いがあり、ヘッダの ✦ AI を押せない（閉じると駅も外れる）。このボタンは、駅は選んだままシートを閉じ
 * （`?sheet=closed` を履歴に積む）、チャットを開く。質問は送らない。携帯だけに出し、「よく行く場所にする」と同じ行に置く。
 *
 * 試験の環境は node で部品を描かないので、型で守れないつなぎを**ソースを読んで**固定する。動き（URL・戻る・開いたチャットの
 * 最初の画面・見出しの高さ・幅の境目）は `tests/ui.first-screen.smoke.py` の 23〜29 で確かめる。
 */

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/** 部品のコード（コメントと import を落とす・`tests/guide-hint.test.ts` と同じ）。 */
function rendered(path: string): string {
  return readFileSync(path, 'utf-8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/^import[\s\S]*?from '[^']+'$/gm, '')
}

/** 関数 1 つのコード（`function 名前(` から、行頭の `}` まで）。 */
function functionSource(source: string, name: string): string {
  const start = source.indexOf(`function ${name}(`)
  return start < 0 ? '' : source.slice(start, source.indexOf('\n}\n', start) + 2)
}

const BUTTON = rendered('src/components/detail/AskAiButton.tsx')
const PANEL = rendered('src/components/detail/StationDetailPanel.tsx')
const HEADER_ACTIONS = functionSource(PANEL, 'HeaderActions')

describe('「AI に聞く」のボタン（AskAiButton.tsx）', () => {
  it('言葉は「AI に聞く」。これより長くしない（320px で「よく行く場所にする」と 1 行に並ぶ・計画 §14）', () => {
    expect(BUTTON).toContain("export const ASK_AI_JA = 'AI に聞く'")
  })

  it('押すと、シートを閉じる印を履歴に積む（push）——戻る 1 回で、シートが開いた形に戻る', () => {
    expect(BUTTON).toContain("keepSheetClosed({ history: 'push' })")
  })

  it('押すとチャットを開く（切り替えない：開いているチャットを閉じない）', () => {
    expect(BUTTON).toContain('useChatStore((state) => state.setOpen)')
    expect(BUTTON).toContain('openChat(true)')
    expect(BUTTON).not.toContain('toggle')
  })

  it('駅の選択を外さない・質問を送らない（開いたチャットの最初の画面が、選んだ駅について聞く）', () => {
    for (const forbidden of ['setGrp', 'setPoint', 'askInChat', 'queuedQuestion', 'sendMessage']) {
      expect(BUTTON).not.toContain(forbidden)
    }
  })

  it('ボタンの中で折り返さない・縮まない（収まらなければ、行ごと次の段へ）', () => {
    expect(BUTTON).toContain('whitespace-nowrap')
    expect(BUTTON).toContain('shrink-0')
  })
})

describe('置き場所（StationDetailPanel.tsx の見出し）', () => {
  it('見出しの下のボタンの行に、「よく行く場所にする」と並べる（新しい段を作らない）', () => {
    expect(PANEL.slice(PANEL.indexOf('<header'), PANEL.indexOf('</header>'))).toContain(
      '<HeaderActions grp={detail.station.grp} showAskAi={showAskAi} />',
    )
    expect(HEADER_ACTIONS).toContain('<div className="mt-2 flex flex-wrap items-center gap-2">')
    expect(HEADER_ACTIONS).toContain('<OriginButton grp={grp} />')
    expect(HEADER_ACTIONS).toContain('{showAskAi && <AskAiButton />}')
  })

  it('携帯の形だけに出す（広い画面はチャットが左に開いていて、駅を選んだまま聞ける）', () => {
    expect(PANEL).toContain('showAskAi={!isDesktop}')
    expect(PANEL.match(/showAskAi=\{/g)).toHaveLength(2)
  })
})

describe('AI の印 ✦ は 1 つの絵（chat/SparkleIcon.tsx）', () => {
  it.each([
    'src/components/AppHeader.tsx',
    'src/components/chat/ChatPanel.tsx',
    'src/components/detail/AskAiButton.tsx',
  ])('%s は同じ絵を使い、写しを持たない', (path) => {
    const source = rendered(path)
    expect(source).toContain('<SparkleIcon')
    expect(source).not.toContain('function SparkleIcon')
  })
})

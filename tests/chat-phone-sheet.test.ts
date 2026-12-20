/**
 * 携帯のチャット（下のシート）を開いたまま、ヘッダと地図を使える（2026-12-20・`docs/261219_user_feedback_chat_station_bug.md` §18）。
 *
 * vaul 1.1.2 は Root の `modal` を Radix の Dialog に渡さない。`modal={false}` のチャットでも Radix はモーダルのままで、
 * 焦点をチャットに閉じ込め（ヘッダの検索欄に打った字がチャットの入力欄に入った）、ヘッダと地図に aria-hidden を付けた。
 * 上流は直した（vaul#580）が版が出ていないので、同じ 1 行をパッチで当てる（`patches/vaul@1.1.2.patch`）。
 *
 * ここは、**入っている vaul が `modal` を Radix に渡すこと**（パッチが当たっていること）・**ほかのシートはモーダルのまま**・
 * チャットの Esc の決まりを固定する。動きは実ブラウザ（`tests/ui.first-screen.smoke.py` の場面 30〜33）が見る。
 */

import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/** 画面に出る側だけ（コメントと import を落とす・`first-screen.test.ts` と同じ）。 */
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
  const end = source.indexOf('\n}\n', start)
  return start < 0 || end < 0 ? '' : source.slice(start, end)
}

/** vaul の Root が Radix の Dialog.Root に渡す props（`createElement(…Root, {` から、子を渡す `}, ` まで）。 */
function dialogRootProps(source: string): string {
  const start = source.search(/createElement\(DialogPrimitive(?:__namespace)?\.Root, \{/)
  const end = source.indexOf('\n    }, ', start)
  return start < 0 || end < 0 ? '' : source.slice(start, end)
}

const VAUL_BUILDS = ['node_modules/vaul/dist/index.mjs', 'node_modules/vaul/dist/index.js']
const PATCH = 'patches/vaul@1.1.2.patch'
const CHAT = rendered('src/components/chat/ChatPanel.tsx')

describe('vaul のパッチ（Root の modal を Radix の Dialog に渡す・上流 vaul#580 と同じ 1 行）', () => {
  it.each(VAUL_BUILDS)('%s：Dialog.Root に modal を渡す（パッチが当たっている）', (path) => {
    const props = dialogRootProps(readFileSync(path, 'utf-8'))
    expect(props).toContain('open: isOpen')
    expect(props).toMatch(/\bmodal: modal\b/)
  })

  it('パッチは pnpm の設定にあり、足すのは modal の 1 行だけ（両方のビルドに）', () => {
    expect(readFileSync('pnpm-workspace.yaml', 'utf-8')).toContain(`vaul@1.1.2: ${PATCH}`)
    expect(existsSync(PATCH)).toBe(true)
    const lines = readFileSync(PATCH, 'utf-8').split('\n')
    const added = lines.filter((line) => line.startsWith('+') && !line.startsWith('+++'))
    const removed = lines.filter((line) => line.startsWith('-') && !line.startsWith('---'))
    expect(removed.map((line) => line.slice(1).trim())).toEqual(['open: isOpen', 'open: isOpen'])
    expect(added.map((line) => line.slice(1).trim())).toEqual([
      'open: isOpen,',
      'modal: modal',
      'open: isOpen,',
      'modal: modal',
    ])
  })
})

describe('携帯のチャットのシート', () => {
  it('modal={false}：地図とヘッダを触れるまま開く（パッチで Radix にも届く）', () => {
    const root = CHAT.slice(CHAT.indexOf('<Drawer.Root'), CHAT.indexOf('<Drawer.Portal>'))
    expect(root).toContain('modal={false}')
  })

  it('Esc で閉じるのは、焦点がシートの中にあるときだけ（ヘッダの検索欄の Esc は候補だけを閉じる）', () => {
    expect(CHAT).toContain('ref={sheetRef}')
    expect(CHAT).toContain(
      'onEscapeKeyDown={(event) => keepOpenUnlessFocusInside(event, sheetRef.current)}',
    )
    const rule = functionSource(CHAT, 'keepOpenUnlessFocusInside')
    expect(rule).toContain('!sheet.contains(target)')
    expect(rule).toContain('event.preventDefault()')
  })
})

describe('ほかのシートはモーダルのまま（パッチは modal を渡すだけで、既定の true は変えない）', () => {
  it.each([
    'src/components/detail/StationDetailPanel.tsx',
    'src/components/hazard/CurrentPositionPanel.tsx',
  ])('%s は modal={false} にしない（覆いのあるシート）', (path) => {
    const source = rendered(path)
    expect(source).toContain('<Drawer.Root')
    expect(source).not.toContain('modal={false}')
  })
})

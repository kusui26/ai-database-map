/**
 * 携帯のチャット（下のシート）を開いたまま、ヘッダと地図を使える（2026-12-20・`docs/261219_user_feedback_chat_station_bug.md` §18）。
 *
 * vaul 1.1.2 は Root の `modal` を Radix の Dialog に渡さない。`modal={false}` のチャットでも Radix はモーダルのままで、
 * 焦点をチャットに閉じ込め（ヘッダの検索欄に打った字がチャットの入力欄に入った）、ヘッダと地図に aria-hidden を付けた。
 * 上流は直した（vaul#580）が版が出ていないので、同じ 1 行をパッチで当てる（`patches/vaul@1.1.2.patch`）。
 *
 * ここは、**入っている vaul が `modal` を Radix に渡すこと**（パッチが当たっていること）・**ほかのシートはモーダルのまま**・
 * チャットの Esc の決まりを固定する。動きは実ブラウザ（`tests/ui.first-screen.smoke.py` の場面 30〜33）が見る。
 *
 * **開くたびに上から出す**（2026-12-20・§19）：シートは開くたびに作り直し（開いた回数が key）、スナップはシートの部品が
 * 持つ。以前は、半分まで下げて閉じたときや、Esc・指で払って閉じたとき（vaul が 500ms 後にスナップを半分へ戻す）に、
 * 開き直すと半分から出て、入力欄が画面の外にあった。動きは場面 39〜44 が見る。
 */

import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { HALF_SNAP, nextOpenCount, TOP_SNAP } from '@/components/chat/phoneSheet'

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

describe('携帯のチャットは開くたびに上から出る（§19）', () => {
  it('開いた回数は、閉じていた → 開いた、のときだけ 1 つ増える', () => {
    expect(nextOpenCount(0, false, true)).toBe(1)
    expect(nextOpenCount(5, false, true)).toBe(6)
  })

  it('閉じたとき・開いたまま・閉じたままは増えない（閉じたときに作り直すと、閉じる動きが消える）', () => {
    expect(nextOpenCount(1, true, false)).toBe(1)
    expect(nextOpenCount(1, true, true)).toBe(1)
    expect(nextOpenCount(1, false, false)).toBe(1)
  })

  it('スナップは半分と上の 2 つ（vaul は見える量の少ない順）。上は 1（入力欄まで見える）', () => {
    expect(TOP_SNAP).toBe(1)
    expect(HALF_SNAP).toBe(0.5)
    const sheet = functionSource(CHAT, 'PhoneChatSheet')
    expect(sheet).toContain('snapPoints={[HALF_SNAP, TOP_SNAP]}')
  })

  it('シートは開いた回数を key にして、開くたびに作り直す', () => {
    const panel = functionSource(CHAT, 'ChatPanel')
    expect(panel).toContain('const openCount = useOpenCount(open)')
    expect(panel).toContain('<PhoneChatSheet key={openCount} open={open} onOpenChange={setOpen} />')
  })

  it('スナップはシートの部品が持ち、上から始める（ChatPanel が持つと、vaul が閉じたあとに戻す半分が届く）', () => {
    const sheet = functionSource(CHAT, 'PhoneChatSheet')
    expect(sheet).toContain('useState<number | string | null>(TOP_SNAP)')
    expect(sheet).toContain('activeSnapPoint={snap}')
    expect(sheet).toContain('setActiveSnapPoint={setSnap}')
    expect(functionSource(CHAT, 'ChatPanel')).not.toContain('useState')
  })

  it('開いた回数は描くときに決める（効果で決めると、閉じかけの前のシートに 1 度 open が届く）', () => {
    const counter = functionSource(CHAT, 'useOpenCount')
    expect(counter).toContain('if (open !== wasOpen)')
    expect(counter).toContain('setCount(nextOpenCount(count, wasOpen, open))')
    expect(counter).not.toContain('useEffect')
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

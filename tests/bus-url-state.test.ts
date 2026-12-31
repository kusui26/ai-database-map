/**
 * バスの画面の URL（`/bus?m=市区町村のコード`・`src/components/transit/useBusUrlState.ts`・2026-12-31・PR-3）の読み方。
 * 選ぶ・戻る・進むの動きは `tests/ui.bus.smoke.py`。
 */

import { NuqsTestingAdapter } from 'nuqs/adapters/testing'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { useBusUrlState } from '@/components/transit/useBusUrlState'

const page = vi.hoisted(() => ({ path: '/bus' }))
vi.mock('next/navigation', () => ({ usePathname: () => page.path }))

/** その URL を開いたときの、バスの画面の状態。 */
function opened(path: string, searchParams: string): string {
  page.path = path
  const Probe = () => {
    const { active, code } = useBusUrlState()
    return `${active ? '開いている' : '開いていない'}・${code ?? '全国'}`
  }
  return renderToStaticMarkup(
    createElement(NuqsTestingAdapter, { searchParams, children: createElement(Probe) }),
  )
}

describe('バスの画面の URL', () => {
  it('まちのコードがあればそのまち、無ければ全国', () => {
    expect(opened('/bus', '?m=39209')).toBe('開いている・39209')
    expect(opened('/bus', '?m=01101')).toBe('開いている・01101')
    expect(opened('/bus', '')).toBe('開いている・全国')
  })

  it('5 桁の数字でないコードは、選んでいないのと同じ', () => {
    for (const code of ['abc', '3920', '392090', '39209x', ''])
      expect(opened('/bus', `?m=${code}`)).toBe('開いている・全国')
  })

  it('バスの画面でなければ、?m= があっても何もしない', () => {
    expect(opened('/', '?m=39209')).toBe('開いていない・全国')
    expect(opened('/guide', '?m=39209')).toBe('開いていない・全国')
  })
})

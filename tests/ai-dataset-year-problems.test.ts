/**
 * build_dataset の years 配列の誤りのまとめ方（2026-12-13・プラグイン 0.8.26）。同じ指標の年の失敗は「直し方」（hint と候補）
 * ごとに 1 件にまとめる。今のカタログでは、1 つの指標の年の失敗はどれも同じ直し方（利用できる年）になるので、直し方の違う
 * 失敗を別々に残すことは、解決器を差し替えて確かめる。
 */
import { describe, expect, it, vi } from 'vitest'
import { resolveDatasetColumns } from '@/ai/dataset/columns'

const fake = vi.hoisted(() => ({
  metric: 'mixed_family',
  /** 2035 年だけ別の直し方で落ちる（ほかの年は同じ直し方）。 */
  failureFor: (year: number | undefined) =>
    year === 2035
      ? { ok: false as const, error: '別の失敗', hint: '直し方 B', didYouMean: ['key_b'] }
      : { ok: false as const, error: `無い年 ${year}`, hint: '直し方 A', didYouMean: ['key_a'] },
}))

vi.mock('@/ai/metric-resolver', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/ai/metric-resolver')>()
  return {
    ...actual,
    resolveMetricKey: (spec: Parameters<typeof actual.resolveMetricKey>[0]) =>
      spec.metric === fake.metric ? fake.failureFor(spec.year) : actual.resolveMetricKey(spec),
  }
})

describe('resolveDatasetColumns：years 配列の失敗を直し方ごとにまとめる', () => {
  it('直し方の違う年の失敗は、同じ指標でも別々に残す（最初の直し方だけにしない）', () => {
    const result = resolveDatasetColumns([fake.metric], undefined, [2030, 2035, 2040])
    if (result.ok) throw new Error('確定してしまった')
    expect(result.problems).toEqual([
      {
        metric: fake.metric,
        error: `無い年 2030（${fake.metric} × 2030年。同じ理由で 2040年も）`,
        hint: '直し方 A',
        didYouMean: ['key_a'],
      },
      {
        metric: fake.metric,
        error: `別の失敗（${fake.metric} × 2035年）`,
        hint: '直し方 B',
        didYouMean: ['key_b'],
      },
    ])
    expect(result.error).toContain('指標を 2 件確定できませんでした')
  })

  it('直し方が 1 つなら、以前と同じ形（problems を付けない）で年を添える', () => {
    const result = resolveDatasetColumns([fake.metric], undefined, [2030, 2040])
    if (result.ok) throw new Error('確定してしまった')
    expect(result).toEqual({
      ok: false,
      error: `無い年 2030（${fake.metric} × 2030年。同じ理由で 2040年も）`,
      hint: '直し方 A',
      didYouMean: ['key_a'],
    })
  })
})

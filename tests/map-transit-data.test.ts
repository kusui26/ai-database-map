/**
 * バスの地図（`/bus`）の作り置きのファイルの読み方（`src/components/map/transitData.ts`・2026-12-31・PR-3）。
 *
 * - 1 回だけ読む（同時に呼ばれても 1 回）
 * - 通信の失敗は、少し待って、あと 2 回まで取り直す（途切れただけで、全国の図が出ないままにしない）
 * - ファイルが無い（4xx）ときは取り直さない。どちらも、失敗は覚えず、次に呼ばれたときに読み直す
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SQUARE_LEVELS } from '@/shared/transit-map'

const PLACES = {
  takenOn: '2026-12-27',
  municipalities: { '22209': ['静岡県', '島田市', 138.17, 34.83, 92] },
  closedStations: [],
}
/** 2 回の待ち時間の合計（ms）より長い時間。 */
const LONG_MS = 10_000

const answer = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status })

/** 毎回、読み込みの入口を作り直す（前のテストが読んだものを、引き継がない）。 */
async function freshLoaders() {
  vi.resetModules()
  return import('@/components/map/transitData')
}

const fetchMock = vi.fn<(url: string) => Promise<Response>>()

beforeEach(() => {
  vi.useFakeTimers()
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('作り置きのファイル', () => {
  it('同時に呼ばれても、あとから呼ばれても、読むのは 1 回', async () => {
    fetchMock.mockImplementation(async () => answer(200, PLACES))
    const { loadPlaces } = await freshLoaders()
    const [first, second] = await Promise.all([loadPlaces(), loadPlaces()])
    expect(first).toEqual(PLACES)
    expect(second).toBe(first)
    expect(await loadPlaces()).toBe(first)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('途切れても、待って取り直せば届く（待っているあいだに呼ばれても、読み直しは 1 本）', async () => {
    fetchMock
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(answer(502, null))
      .mockResolvedValueOnce(answer(200, PLACES))
    const { loadPlaces } = await freshLoaders()
    const loading = loadPlaces()
    await vi.advanceTimersByTimeAsync(500)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    void loadPlaces()
    await vi.advanceTimersByTimeAsync(LONG_MS)
    await expect(loading).resolves.toEqual(PLACES)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('3 回とも失敗したら投げる。失敗は覚えず、次に呼ばれたときに読み直す', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    const { loadPlaces } = await freshLoaders()
    const failed = expect(loadPlaces()).rejects.toThrow('Failed to fetch')
    await vi.advanceTimersByTimeAsync(LONG_MS)
    await failed
    expect(fetchMock).toHaveBeenCalledTimes(3)
    fetchMock.mockResolvedValue(answer(200, PLACES))
    await expect(loadPlaces()).resolves.toEqual(PLACES)
  })

  it('ファイルが無いとき（404）は、取り直さない', async () => {
    fetchMock.mockImplementation(async () => answer(404, null))
    const { loadPlaces } = await freshLoaders()
    await expect(loadPlaces()).rejects.toThrow('404')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('四角は、細かさごとに別のファイルを読む', async () => {
    const [coarse, middle] = SQUARE_LEVELS
    if (coarse === undefined || middle === undefined) throw new Error('四角の細かさが足りない')
    const squares = { takenOn: '2026-12-27', cellsPerSide: 40, municipalities: {} }
    fetchMock.mockImplementation(async () => answer(200, squares))
    const { loadSquares } = await freshLoaders()
    await loadSquares(coarse)
    await loadSquares(coarse)
    await loadSquares(middle)
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([coarse.path, middle.path])
  })
})

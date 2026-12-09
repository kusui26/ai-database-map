/**
 * 検索欄の町丁目の探し方（`domain/towns/search.ts`・2026-12-09・`docs/261208_PLAN_point_area.md` §9.2・PR-5）。
 * DB（`searchTowns`・`townMunicipalities`・`townsByCodes`）を差し替えて確かめる。
 *
 * - 読み方を順に試し、見つかった最初の読み方の結果を返す（見つかったら後ろの読み方は引かない）
 * - 地図の中心と件数の上限（10）を渡す
 * - 市区町村の索引はキャッシュする。読めなかったときは持たない（次の検索で読み直す）
 * - コード → 町丁目（無ければ null）
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { type TownMunicipality, type TownRow, type TownSearch } from '@/db/queries'

const db = vi.hoisted(() => ({
  searchTowns: vi.fn(),
  townMunicipalities: vi.fn(),
  townsByCodes: vi.fn(),
}))

vi.mock('@/db/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/db/queries')>()
  return { ...actual, ...db }
})

const { searchTownCandidates, townByCode, clearTownCache, TOWN_RESULTS_LIMIT } =
  await import('@/domain/towns/search')

const MUNICIPALITIES: readonly TownMunicipality[] = [
  { prefCode: '14', prefName: '神奈川県', muniCode: '14109', muniName: '横浜市港北区' },
]

const HONCHO3: TownRow = {
  code: '141090030003',
  prefName: '神奈川県',
  muniCode: '14109',
  muniName: '横浜市港北区',
  name: '日吉本町三丁目',
  lon: 139.637497,
  lat: 35.549862,
}

function isTownSearch(value: unknown): value is TownSearch {
  return typeof value === 'object' && value !== null && 'key' in value && 'limit' in value
}

/** searchTowns に渡った条件（順に）。 */
function searches(): TownSearch[] {
  return db.searchTowns.mock.calls.map((call: unknown[]) => call[0]).filter(isTownSearch)
}

beforeEach(() => {
  clearTownCache()
  db.searchTowns.mockReset()
  db.searchTowns.mockResolvedValue([])
  db.townMunicipalities.mockReset()
  db.townMunicipalities.mockResolvedValue([...MUNICIPALITIES])
  db.townsByCodes.mockReset()
})

describe('searchTownCandidates', () => {
  it('見つかった最初の読み方で返す（後ろの読み方は引かない）・共通の形にする', async () => {
    db.searchTowns.mockImplementation(async (search: TownSearch) =>
      search.key === '日吉本町三丁目' && search.muniCodes !== null ? [HONCHO3] : [],
    )
    const towns = await searchTownCandidates('横浜市港北区日吉本町3-1-1', {
      lon: 139.64,
      lat: 35.55,
    })
    expect(towns).toEqual([
      {
        code: '141090030003',
        nameJa: '日吉本町三丁目',
        municipalityJa: '横浜市港北区',
        prefectureJa: '神奈川県',
        lon: 139.637497,
        lat: 35.549862,
      },
    ])
    expect(searches()).toEqual([
      {
        key: '日吉本町三丁目',
        prefCode: null,
        muniCodes: ['14109'],
        center: { lon: 139.64, lat: 35.55 },
        limit: TOWN_RESULTS_LIMIT,
      },
    ])
  })

  it('見つからなければ、読み方を順に全部試して空（丁目とみた鍵 → 数のまま → 数を外す・市区町村で絞る → 絞らない）', async () => {
    const towns = await searchTownCandidates('横浜市港北区日吉本町3-1-1', null)
    expect(towns).toEqual([])
    expect(searches().map((search) => [search.key, search.muniCodes])).toEqual([
      ['日吉本町三丁目', ['14109']],
      ['日吉本町三', ['14109']],
      ['日吉本町', ['14109']],
      ['横浜市港北区日吉本町三丁目', null],
      ['横浜市港北区日吉本町三', null],
      ['横浜市港北区日吉本町', null],
    ])
    expect(searches().every((search) => search.center === null)).toBe(true)
  })

  it('件数の上限を渡せる', async () => {
    await searchTownCandidates('日吉', null, 3)
    expect(searches()[0]?.limit).toBe(3)
  })

  it('町丁目の部分が無い言葉（都道府県だけ）は DB を引かない', async () => {
    expect(await searchTownCandidates('神奈川県', null)).toEqual([])
    expect(db.searchTowns).not.toHaveBeenCalled()
  })

  it('市区町村の索引はキャッシュする（2 回探しても 1 回読む）・捨てれば読み直す', async () => {
    await searchTownCandidates('日吉', null)
    await searchTownCandidates('綱島', null)
    expect(db.townMunicipalities).toHaveBeenCalledTimes(1)
    clearTownCache()
    await searchTownCandidates('日吉', null)
    expect(db.townMunicipalities).toHaveBeenCalledTimes(2)
  })

  it('索引を読めなかったときは持たない（次の検索で読み直す）', async () => {
    db.townMunicipalities.mockRejectedValueOnce(new Error('DB に届かない'))
    await expect(searchTownCandidates('日吉', null)).rejects.toThrow('DB に届かない')
    await expect(searchTownCandidates('日吉', null)).resolves.toEqual([])
    expect(db.townMunicipalities).toHaveBeenCalledTimes(2)
  })
})

describe('townByCode', () => {
  it('コード → 町丁目（無ければ null）', async () => {
    db.townsByCodes.mockResolvedValueOnce([HONCHO3])
    expect((await townByCode('141090030003'))?.nameJa).toBe('日吉本町三丁目')
    db.townsByCodes.mockResolvedValueOnce([])
    expect(await townByCode('999999999999')).toBeNull()
    expect(db.townsByCodes).toHaveBeenLastCalledWith(['999999999999'])
  })
})

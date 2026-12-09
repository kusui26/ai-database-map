/**
 * 問いの文の住所 → 町丁目（`domain/towns/resolve.ts`・2026-12-09・`docs/261208_PLAN_point_area.md` §9.3・D-7・PR-5）。
 * DB（`townsByKeys`・`townMunicipalities`）を差し替えて確かめる。
 *
 * - いちばん長く一致した名前（「本町三丁目」より「日吉本町三丁目」）
 * - その名前の前に書かれた市区町村（無ければ都道府県）で絞る。**書かれた市区町村と合わなければ見つからない**
 *   （書き間違いのほかの区の町を、黙ってその町として答えない）
 * - 1 つなら town・何か所かなら ambiguous（候補は 5 つまで）・無ければ none。住所の数が無い問いは DB を読まない
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { type TownMunicipality, type TownRow } from '@/db/queries'

const db = vi.hoisted(() => ({
  townsByKeys: vi.fn(),
  townMunicipalities: vi.fn(),
}))

vi.mock('@/db/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/db/queries')>()
  return { ...actual, ...db }
})

const { resolveAddressTown } = await import('@/domain/towns/resolve')
const { clearTownCache } = await import('@/domain/towns/search')

const MUNICIPALITIES: readonly TownMunicipality[] = [
  { prefCode: '14', prefName: '神奈川県', muniCode: '14109', muniName: '横浜市港北区' },
  { prefCode: '14', prefName: '神奈川県', muniCode: '14104', muniName: '横浜市中区' },
  { prefCode: '23', prefName: '愛知県', muniCode: '23106', muniName: '名古屋市中区' },
  { prefCode: '01', prefName: '北海道', muniCode: '01204', muniName: '旭川市' },
  { prefCode: '10', prefName: '群馬県', muniCode: '10464', muniName: '佐波郡玉村町' },
]

function row(code: string, muniCode: string, name: string, key: string): TownRow & { key: string } {
  const municipality = MUNICIPALITIES.find((each) => each.muniCode === muniCode)
  return {
    code,
    prefName: municipality?.prefName ?? '',
    muniCode,
    muniName: municipality?.muniName ?? '',
    name,
    lon: 139.6,
    lat: 35.5,
    key,
  }
}

/** 鍵 → 行（DB の完全一致の代わり）。 */
const ROWS: readonly (TownRow & { key: string })[] = [
  row('141090030003', '14109', '日吉本町三丁目', '日吉本町三丁目'),
  row('141040001003', '14104', '本町三丁目', '本町三丁目'),
  row('231060001003', '23106', '本町三丁目', '本町三丁目'),
  row('141040001001', '14104', '本町一丁目', '本町一丁目'),
  row('231060001001', '23106', '本町一丁目', '本町一丁目'),
  row('012040001001', '01204', '本町一丁目', '本町一丁目'),
  row('104640012000', '10464', '大字宇貫', '宇貫'),
]

beforeEach(() => {
  clearTownCache()
  db.townsByKeys.mockReset()
  db.townsByKeys.mockImplementation(async (keys: readonly string[]) =>
    ROWS.filter((each) => keys.includes(each.key)),
  )
  db.townMunicipalities.mockReset()
  db.townMunicipalities.mockResolvedValue([...MUNICIPALITIES])
})

describe('1 つに決まる', () => {
  it('市区町村つき（いちばん長く一致した「日吉本町三丁目」を、書かれた港北区で）', async () => {
    const resolved = await resolveAddressTown('横浜市港北区日吉本町3丁目の周り1kmの人口は？')
    expect(resolved).toEqual({
      kind: 'town',
      town: {
        code: '141090030003',
        nameJa: '日吉本町三丁目',
        municipalityJa: '横浜市港北区',
        prefectureJa: '神奈川県',
        lon: 139.6,
        lat: 35.5,
      },
    })
  })

  it('市区町村が無くても、全国で 1 つの名前なら決まる', async () => {
    const resolved = await resolveAddressTown('日吉本町3丁目の周りの人口は？')
    expect(resolved.kind === 'town' && resolved.town.code).toBe('141090030003')
  })

  it('「3-1-1」・全角・文の途中でも同じ', async () => {
    for (const question of [
      '横浜市港北区日吉本町3-1-1の周りの人口は？',
      '日吉本町３－１－１の周り',
      '家を買う予定の日吉本町3丁目の周りはどう？',
    ]) {
      const resolved = await resolveAddressTown(question)
      expect(resolved.kind === 'town' && resolved.town.code, question).toBe('141090030003')
    }
  })

  it('同じ名前は書かれた市区町村で絞る（「横浜市中区本町1丁目」）', async () => {
    const resolved = await resolveAddressTown('横浜市中区本町1丁目の人口は？')
    expect(resolved.kind === 'town' && resolved.town.code).toBe('141040001001')
  })

  it('市区町村が無ければ都道府県で絞る（「北海道本町1丁目」）', async () => {
    const resolved = await resolveAddressTown('北海道本町1丁目の人口は？')
    expect(resolved.kind === 'town' && resolved.town.code).toBe('012040001001')
  })

  it('「大字」の付く名前（「玉村町大字宇貫123番地」）', async () => {
    const resolved = await resolveAddressTown('玉村町大字宇貫123番地の周り')
    expect(resolved.kind === 'town' && resolved.town.code).toBe('104640012000')
  })
})

describe('決まらない', () => {
  it('同じ名前が何か所もある（市区町村が無い）→ ambiguous（候補つき）', async () => {
    const resolved = await resolveAddressTown('本町一丁目の周りの人口は？')
    expect(resolved.kind).toBe('ambiguous')
    expect(resolved.kind === 'ambiguous' && resolved.candidates.map((town) => town.code)).toEqual([
      '141040001001',
      '231060001001',
      '012040001001',
    ])
  })

  it('同じ呼び方の区（「中区」は横浜市と名古屋市）→ ambiguous', async () => {
    const resolved = await resolveAddressTown('中区本町1丁目の人口は？')
    expect(resolved.kind === 'ambiguous' && resolved.candidates.length).toBe(2)
  })

  it('候補は 5 つまで', async () => {
    const many = Array.from({ length: 8 }, (_, index) =>
      row(`1410400010${String(index).padStart(2, '0')}`, '14104', '栄町二丁目', '栄町二丁目'),
    )
    db.townsByKeys.mockResolvedValue(many)
    const resolved = await resolveAddressTown('栄町2丁目の人口は？')
    expect(resolved.kind === 'ambiguous' && resolved.candidates.length).toBe(5)
  })

  it('書かれた市区町村に、その名前が無い（「横浜市中区日吉本町3丁目」）→ none（ほかの区の町として答えない）', async () => {
    expect(await resolveAddressTown('横浜市中区日吉本町3丁目の人口は？')).toEqual({ kind: 'none' })
  })

  it('どの鍵も DB に無い → none', async () => {
    expect(await resolveAddressTown('架空町9丁目の人口は？')).toEqual({ kind: 'none' })
  })

  it('住所の数が無い問いは DB を読まない', async () => {
    expect(await resolveAddressTown('日吉駅の周りの人口は？')).toEqual({ kind: 'none' })
    expect(db.townsByKeys).not.toHaveBeenCalled()
    expect(db.townMunicipalities).not.toHaveBeenCalled()
  })
})

describe('DB に渡すもの', () => {
  it('鍵は 1 回で 100 まで（`towns_by_keys` の上限）', async () => {
    await resolveAddressTown(`${'あ'.repeat(80)}日吉本町3-1-1の周り`)
    const keys: unknown = db.townsByKeys.mock.calls[0]?.[0]
    expect(Array.isArray(keys) && keys.length).toBeGreaterThan(0)
    expect(Array.isArray(keys) && keys.length <= 100).toBe(true)
  })

  it('市区町村の索引は読み込んだものを使い回す（1 時間）', async () => {
    await resolveAddressTown('横浜市港北区日吉本町3丁目')
    await resolveAddressTown('横浜市中区本町1丁目')
    expect(db.townMunicipalities).toHaveBeenCalledTimes(1)
  })

  it('DB の失敗は投げる（呼び手のチャットが「決まらなかった」と同じに扱う）', async () => {
    db.townsByKeys.mockRejectedValue(new Error('DB に届かない'))
    await expect(resolveAddressTown('日吉本町3丁目')).rejects.toThrow('DB に届かない')
  })
})

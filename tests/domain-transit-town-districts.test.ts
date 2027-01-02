/**
 * 旧町村の名前で聞かれた、一覧の地区（`src/domain/transit/town-districts.ts`・2027-01-02・PR-4）。名前が似ているだけの、よその町を入れない。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

const queries = vi.hoisted(() => ({ searchTowns: vi.fn() }))
vi.mock('@/db/queries', () => queries)

import { townKey } from '@/domain/towns/key'
import {
  conditionsJa,
  districtNamed,
  namedDistrictsJa,
  startingWith,
} from '@/domain/transit/district-conditions'
import { districtListOf } from '@/domain/transit/district-list'
import {
  coreOf,
  districtsOfOldTown,
  isInTown,
  namesForQuery,
} from '@/domain/transit/town-districts'
import {
  DISTRICT_NAME_MAX_CHARS,
  districtQueryOf,
  districtQueryString,
} from '@/shared/transit-query'
import { townRow } from './fixtures/transit'

/** 緯度 0.01 度は、およそ 1.1km。 */
const KM = 0.01 / 1.112
const LAT = 39
const townAt = (name: string, km: number) => ({ name, lon: 141, lat: LAT + km * KM })
const districtAt = (nameJa: string, km: number) => ({ nameJa, lon: 141, lat: LAT + km * KM })

/** まちの中の町の全部（DB の `search_towns` と同じく、鍵の始まりで返す）。 */
const withTowns = (towns: readonly ReturnType<typeof townAt>[]): void => {
  queries.searchTowns.mockImplementation(async ({ key }: { readonly key: string }) =>
    towns.filter(({ name }) => townKey(name).startsWith(key)),
  )
}
/** その呼び名で始まる町から、地区を当てる。 */
const found = async (
  askedJa: string,
  towns: readonly ReturnType<typeof townAt>[],
  districts: readonly ReturnType<typeof districtAt>[],
): Promise<readonly string[]> => {
  withTowns(towns)
  const named = towns.filter(({ name }) => townKey(name).startsWith(townKey(askedJa)))
  const ours = await districtsOfOldTown('03215', { askedJa, towns: named, districts })
  return ours.map(({ nameJa, coreJa }) => `${nameJa}（${coreJa}）`)
}

beforeEach(() => {
  queries.searchTowns.mockReset()
})

describe('町の名前から、旧町村の名前を除いた部分', () => {
  it('地区の名前が、それで始まれば当てる（うしろに字の名前が付いていてもよい）', () => {
    expect(coreOf('宇奈月町愛本新', '愛本新')).toBe('愛本新')
    expect(coreOf('江刺田原', '田原字大日')).toBe('田原')
    expect(coreOf('山香町大字小武', '小武字小武')).toBe('小武')
    // いちばん長い終わり
    expect(coreOf('信楽町長野長野', '長野長野字広芝')).toBe('長野長野')
  })

  it('別の町の名前になる字が前に付くもの・1 字だけのものは、当てない', () => {
    expect(coreOf('上尾幌', '尾幌')).toBeNull()
    expect(coreOf('今羽坂', '羽坂')).toBeNull()
    expect(coreOf('南方町新中山', '中山')).toBeNull()
    expect(coreOf('赤城町上三原田', '三原田')).toBeNull()
    expect(coreOf('三国町崎', '崎')).toBeNull()
    expect(coreOf('神郷一丁目', '郷一丁目')).toBeNull()
    expect(coreOf('江刺田原', '伊手字御堂')).toBeNull()
    expect(coreOf('', '')).toBeNull()
  })

  it('その町の中の地区か：名前が同じ・うしろに字の名前・旧町村の名前を除いたもの', () => {
    expect(isInTown('大字中浜', '中浜')).toBe(true)
    expect(isInTown('字崎', '崎')).toBe(true)
    expect(isInTown('蒜山下見', '蒜山下見大下見')).toBe(true)
    expect(isInTown('宇奈月町内山', '内山')).toBe(true)
    expect(isInTown('蒜山下見', '蒜山下')).toBe(false)
    expect(isInTown('泊', '泊川')).toBe(false)
    expect(isInTown('上尾幌', '尾幌')).toBe(false)
  })
})

describe('旧町村の名前で聞かれた地区', () => {
  const ESASHI = [townAt('江刺田原', 0), townAt('江刺伊手', 6), townAt('水沢佐倉河', 3)]

  it('その呼び名で始まる町の地区だけを、字ごとに当てる', async () => {
    const districts = [
      ...[districtAt('田原字大日', 2), districtAt('田原字土公', 1), districtAt('伊手字御堂', 7)],
      ...[districtAt('佐倉河字竃神', 3), districtAt('江刺大通り', 1), districtAt('羽田町', 1)],
      // 一覧の名前にも呼び名が付いていれば、名前で当たるので、ここでは数えない
      districtAt('伊手字江刺境', 6),
    ]
    expect(await found('江刺', ESASHI, districts)).toEqual([
      ...['田原字大日（田原）', '田原字土公（田原）', '伊手字御堂（伊手）'],
    ])
  })

  it('その名前の町が、もっと近くに別にあれば、そちらの地区（「北条正木」と「正木」）', async () => {
    const towns = [townAt('北条正木', 0), townAt('正木', 2)]
    expect(await found('北条', towns, [districtAt('正木', 1.2)])).toEqual([])
    expect(await found('北条', towns, [districtAt('正木', 0.8)])).toEqual(['正木（正木）'])
    // うしろに字の付いた地区の町も、地区の名前の町も見る
    const nitta = [townAt('南方町新田', 0), townAt('新田字東坂戸', 5), townAt('新田前', 4)]
    expect(await found('南方', nitta, [districtAt('新田字東坂戸', 4)])).toEqual([])
    expect(await found('南方', nitta, [districtAt('新田字西', 4)])).toEqual(['新田字西（新田）'])
  })

  it('その名前の町が近くにあっても、当てた言葉より短い名前なら、別の町（「佐倉」と「佐倉河」）', async () => {
    const towns = [townAt('水沢佐倉河', 0), townAt('水沢佐倉', 6), townAt('佐倉', 2.9)]
    const districts = [districtAt('佐倉河字竃神', 3), districtAt('佐倉字上', 3)]
    expect(await found('水沢', towns, districts)).toEqual(['佐倉河字竃神（佐倉河）'])
  })

  it('名前だけでは、よその地区と分けられないものは、入れない（「新田」で始まる、よその「新田字東坂戸」がある）', async () => {
    const towns = [townAt('南方町新田', 0), townAt('新田字東坂戸', 9)]
    const districts = [districtAt('新田', 1), districtAt('新田字東坂戸', 9)]
    expect(await found('南方', towns, districts)).toEqual([])
    expect(await found('南方', towns, districts.slice(0, 1))).toEqual(['新田（新田）'])
  })

  it('いちばん近い町から 8km を超えれば、名前が似ているだけとみる', async () => {
    const towns = [townAt('本渡町馬場', 0), townAt('本渡町下馬場', 9)]
    expect(await found('本渡', towns, [districtAt('馬場', 7.9)])).toEqual(['馬場（馬場）'])
    expect(await found('本渡', towns, [districtAt('馬場', 8.1)])).toEqual([])
    const two = [townAt('江刺田原', 20), townAt('江刺東田原', 0), townAt('江刺区田原', 5)]
    expect(await found('江刺', two, [districtAt('田原字大日', 0)])).toEqual(['田原字大日（田原）'])
  })

  it('当たりそうな地区が無ければ、ほかの町とのまぎれを調べにいかない。調べるのは、言葉ごとに 1 回', async () => {
    await found('江刺', ESASHI, [districtAt('羽田町', 1)])
    expect(queries.searchTowns).not.toHaveBeenCalled()
    await found('江刺', ESASHI, [districtAt('田原字大日', 2), districtAt('田原字土公', 1)])
    expect(queries.searchTowns).toHaveBeenCalledTimes(1)
    expect(queries.searchTowns).toHaveBeenCalledWith(
      expect.objectContaining({ key: '田原', muniCodes: ['03215'] }),
    )
  })
})

describe('当てた地区だけが出る条件', () => {
  const ours = (nameJa: string, coreJa: string) => ({ nameJa, coreJa })
  const listed = (...names: readonly string[]) => names.map((nameJa) => ({ nameJa }))

  it('同じ言葉で始まる地区が全部そうなら、その言葉 1 つ。よその町も混ざるなら、地区の名前を 1 つずつ', () => {
    const esashi = [ours('田原字大日', '田原'), ours('田原字土公', '田原'), ours('伊手', '伊手')]
    const all = listed('田原字大日', '田原字土公', '伊手', '羽田町')
    expect(namesForQuery(esashi, all)).toEqual(['^田原', '^伊手'])
    expect(namesForQuery(esashi, [...all, { nameJa: '田原本町' }])).toEqual([
      ...['^田原字大日', '^田原字土公', '^伊手'],
    ])
  })

  it('長い名前は、CSV のリンクに書ける長さまで。途中まででも、その地区に当たる', () => {
    const long = `田原字${'一二三四五六七八九十'.repeat(4)}`
    const [name = '', ...others] = namesForQuery([ours(long, '田原')], listed(long, '田原本町'))
    expect(others).toEqual([])
    expect(name).toHaveLength(DISTRICT_NAME_MAX_CHARS)
    expect([districtNamed(long, name), districtNamed('田原本町', name)]).toEqual([true, false])
    const query = { districts: [name] }
    expect(districtQueryOf(new URLSearchParams(districtQueryString(query)))).toMatchObject(query)
  })
})

describe('「で始まる」の条件', () => {
  it('始まりが同じ地区だけに当てる（ふつうは、名前の一部でも当てる）', () => {
    const names = ['飯田', '大字飯田', '飯田字上', '八本松町飯田']
    const matched = (asked: string) => names.filter((name) => districtNamed(name, asked))
    expect(matched('飯田')).toEqual(names)
    expect(matched(startingWith('飯田'))).toEqual(['飯田', '大字飯田', '飯田字上'])
    // 1 字でも、始まりで当てる。言葉が無ければ、どれにも当てない
    expect(districtNamed('崎山', startingWith('崎'))).toBe(true)
    expect(districtNamed('崎山', startingWith(''))).toBe(false)
  })

  it('一覧に無いときの文にも、印を出さない', () => {
    const { summaryJa } = districtListOf(townRow(), { districts: ['^田原', '伊手'] })
    expect(summaryJa[0]).toMatch(/^「田原・伊手」は、高知県土佐清水市の、/)
  })

  it('言い方に、印を出さない', () => {
    expect(namedDistrictsJa(['中浜', '松尾'])).toBe('名前に「中浜」か「松尾」の付く')
    expect(namedDistrictsJa(['^田原', '^伊手'])).toBe('名前が「田原」か「伊手」で始まる')
    expect(namedDistrictsJa(['江刺', '^田原', '^伊手'])).toBe(
      '名前に「江刺」が付くか、「田原」か「伊手」で始まる',
    )
    expect(conditionsJa({ districts: ['中浜', '松尾'] })).toBe('地区の名前が「中浜」「松尾」')
    expect(conditionsJa({ districts: ['^田原', '^伊手'] })).toBe(
      '地区の名前が「田原」「伊手」で始まる',
    )
    expect(conditionsJa({ districts: ['江刺', '^田原'], sunday: 'none' })).toBe(
      '地区の名前が「江刺」か、「田原」で始まる・日曜に 1 本も来ない',
    )
    const many = Array.from({ length: 8 }, (_, index) => `^町${index + 1}`)
    expect(namedDistrictsJa(many)).toBe(
      '名前が「町1」か「町2」か「町3」か「町4」など 8 のどれかで始まる',
    )
    expect(namedDistrictsJa(many.map((each) => each.slice(1)))).toMatch(
      /か「町6」など 8 のどれかの付く$/,
    )
  })
})

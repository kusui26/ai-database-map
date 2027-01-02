/**
 * 1 路線だけの地区の一覧に無い、まちの中の町（`src/domain/transit/town-places.ts`・2027-01-02・PR-4）。「本通は？」に「一覧に見つかりません」だけで
 * 終わらず、その町のまん中あたりの値で答える。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

const queries = vi.hoisted(() => ({ searchTowns: vi.fn(), searchStations: vi.fn() }))
vi.mock('@/db/queries', () => queries)
const transit = vi.hoisted(() => ({ transitPoint: vi.fn() }))
vi.mock('@/db/transit', () => transit)

import { type TransitPointRow } from '@/db/transit'
import {
  stationPlaceNamed,
  townPlaceNotes,
  townPlacesNamed,
  townPlaceSentences,
} from '@/domain/transit/town-places'
import { pointLine, pointRow } from './fixtures/transit'

const town = (name: string, lon: number) => ({
  ...{ code: '222090001001', prefName: '静岡県', muniCode: '22209', muniName: '島田市' },
  ...{ name, lon, lat: 34.83 },
})
type Kind = NonNullable<TransitPointRow['cell']>['kind']
const cellOf = (kind: Kind, lines: number): TransitPointRow =>
  pointRow({
    cell: { kind, lines, booked: kind === 'booked', inhabited: true },
    lines: Array.from({ length: lines }, (_, index) =>
      pointLine({ id: `l${index}`, name: `${index + 1}番線` }),
    ),
    stations: [{ grp: '島田#0', stationName: '島田', prefecture: '静岡県', distM: 320 }],
  })

beforeEach(() => {
  queries.searchTowns.mockReset()
  queries.searchStations.mockReset()
  transit.transitPoint.mockReset()
})

describe('まちの中の町を探す', () => {
  it('そのまちの中だけから、名前のそろえ方をそろえて探す', async () => {
    queries.searchTowns.mockResolvedValue([])
    expect(await townPlacesNamed('22209', '大字本通１丁目')).toBeNull()
    expect(queries.searchTowns).toHaveBeenCalledWith(
      expect.objectContaining({ key: '本通一丁目', muniCodes: ['22209'] }),
    )
  })

  it('1 字の言葉なら、名前がそのものの町だけ（「泊」を、泊川町のことにしない）', async () => {
    transit.transitPoint.mockResolvedValue(cellOf('many', 2))
    queries.searchTowns.mockResolvedValue([town('泊川町', 138), town('大字泊', 139)])
    const found = await townPlacesNamed('02411', '大字泊')
    expect(found?.places.map(({ nameJa }) => nameJa)).toEqual(['大字泊'])
    expect(found?.total).toBe(1)
    queries.searchTowns.mockResolvedValue([town('上町', 138), town('上本町', 139)])
    expect(await townPlacesNamed('22209', '上')).toBeNull()
  })

  it('空の言葉では探さない', async () => {
    expect(await townPlacesNamed('22209', ' ')).toBeNull()
    expect(queries.searchTowns).not.toHaveBeenCalled()
  })

  it('値を見るのは 12 か所まで。全部の数も持つ。値の無い所は外す', async () => {
    queries.searchTowns.mockResolvedValue(
      Array.from({ length: 20 }, (_, index) => town(`三国町${index}`, 136 + index / 100)),
    )
    transit.transitPoint.mockImplementation(async (lon: number) =>
      lon === 136 ? null : cellOf('many', 2),
    )
    const found = await townPlacesNamed('18210', '三国')
    expect(transit.transitPoint).toHaveBeenCalledTimes(12)
    expect(found).toMatchObject({ askedJa: '三国', total: 20 })
    expect(found?.places).toHaveLength(11)
  })
})

describe('「駅」を付けずに、駅の名前で聞かれたとき', () => {
  const station = (stationName: string, municipality: string | null) => ({
    ...{ stationName, municipality, prefecture: '埼玉県', lon: 139.72, lat: 35.89 },
  })

  it('そのまちの中の、同じ名前の駅のまわりで答える（駅まで 0m とは言わない）', async () => {
    queries.searchStations.mockResolvedValue([station('浦和美園', 'さいたま市緑区')])
    transit.transitPoint.mockResolvedValue(cellOf('rail', 4))
    const found = await stationPlaceNamed('さいたま市緑区', '浦和美園')
    expect(found === null ? [] : townPlaceSentences(found)).toEqual([
      '浦和美園駅のまわりは、駅の近くです。歩いて行けるバス停には、平日に 4 路線が来ます。',
    ])
    expect(found === null ? null : townPlaceNotes([found])).toEqual([])
  })

  it('よそのまちの駅・似た名前の駅・まちの分からない駅は、使わない', async () => {
    const others = [
      station('浦和美園', '川口市'),
      station('東浦和', 'さいたま市緑区'),
      station('浦和美園', null),
    ]
    queries.searchStations.mockResolvedValue(others)
    expect(await stationPlaceNamed('さいたま市緑区', '浦和美園')).toBeNull()
    expect(transit.transitPoint).not.toHaveBeenCalled()
  })

  it('値が無ければ、駅も無いものとする', async () => {
    queries.searchStations.mockResolvedValue([station('浦和美園', 'さいたま市緑区')])
    transit.transitPoint.mockResolvedValue(null)
    expect(await stationPlaceNamed('さいたま市緑区', '浦和美園')).toBeNull()
  })
})

describe('町の文', () => {
  const places = async (asked: string, cells: readonly TransitPointRow[], total = cells.length) => {
    queries.searchTowns.mockResolvedValue(
      Array.from({ length: total }, (_, index) => town(`${asked}${index + 1}丁目`, 138 + index)),
    )
    transit.transitPoint.mockImplementation(async (lon: number) => cells[lon - 138] ?? cells[0])
    const found = await townPlacesNamed('22209', asked)
    return found === null ? [] : townPlaceSentences(found)
  }

  it.each([
    [
      'rail' as const,
      5,
      '本通1丁目のまん中あたりは、駅の近くです。歩いて行けるバス停には、平日に 5 路線が来ます。',
    ],
    ['many' as const, 3, '本通1丁目のまん中あたりでは、駅は遠く、歩いて行けるバスは 3 路線です。'],
    [
      'one' as const,
      1,
      '本通1丁目のまん中あたりでは、駅は遠く、歩いて行けるバスは 1 路線だけです（高知西南交通「1番線」',
    ],
    ['none' as const, 0, '本通1丁目のまん中あたりでは、歩いて行ける駅もバス停も見つかりません。'],
  ])('1 か所なら、その所の様子（%s）', async (kind, lines, expected) => {
    const [text] = await places('本通', [cellOf(kind, lines)])
    expect(text?.startsWith(expected), text).toBe(true)
  })

  it('いくつもあれば、分け方ごとの数（多い順）と、来る路線の数の幅', async () => {
    const cells = [cellOf('many', 2), cellOf('rail', 5), cellOf('rail', 7)]
    expect(await places('本通', cells)).toEqual([
      '名前が「本通」で始まる町は 3 か所あり、それぞれのまん中あたりで見ると、駅の近くが 2 か所・2 路線以上のバスが来る所が 1 か所です。歩いて行けるバス停に来るのは、平日に 2〜7 路線です。',
    ])
  })

  it('来る路線の数が同じなら幅にしない。どこにも来なければ、言わない', async () => {
    expect((await places('本通', [cellOf('many', 2), cellOf('many', 2)]))[0]).toContain(
      '平日に 2 路線です。',
    )
    expect((await places('本通', [cellOf('none', 0), cellOf('none', 0)]))[0]).toMatch(
      /バス停の見つからない所が 2 か所です。$/,
    )
  })

  it('途中までしか見ていなければ、そう言う。上限まで見つかれば「より多く」', async () => {
    expect((await places('三国', [cellOf('many', 2)], 20))[0]).toContain(
      '始まる町は 20 か所あり、はじめの 12 か所を、それぞれのまん中あたりで見ると、',
    )
    expect((await places('三国', [cellOf('many', 2)], 50))[0]).toContain('50 か所より多くあり')
  })
})

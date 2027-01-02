/**
 * 質問に名前の出てくる駅（`src/ai/bus/named-stations.ts`・2027-01-01・PR-4）。「横浜駅と大宮駅、どっちがバスの便がいい？」に、地図で選んで
 * いなくても、それぞれの駅から歩いて行けるバス停の値で答える。駅どうしの数を、取り違えさせない。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({
  transitOverview: vi.fn(),
  transitMunicipality: vi.fn(),
  transitMunicipalityList: vi.fn(),
  transitPoint: vi.fn(),
}))
vi.mock('@/db/transit', () => db)
const queries = vi.hoisted(() => ({ searchStations: vi.fn() }))
vi.mock('@/db/queries', () => queries)

import { checkAnswer } from '@/ai/bus/check'
import { busContext, clearBusContextCache } from '@/ai/bus/context'
import { stationsIn } from '@/ai/bus/named-stations'
import { busSystemPrompt } from '@/ai/bus/prompt'
import { NO_HINTS } from '@/ai/bus/topics'
import { clearMunicipalityCache } from '@/domain/transit/search'
import { overviewRow, pointLine, pointRow, townRow } from './fixtures/transit'

const STATIONS = [
  { stationName: '横浜', prefecture: '神奈川県', lon: 139.62, lat: 35.46 },
  { stationName: '新横浜', prefecture: '神奈川県', lon: 139.61, lat: 35.5 },
  { stationName: '大宮', prefecture: '埼玉県', lon: 139.62, lat: 35.9 },
  { stationName: '御茶ノ水', prefecture: '東京都', lon: 139.76, lat: 35.69 },
  { stationName: '新宿', prefecture: '東京都', lon: 139.7, lat: 35.69 },
  // 同じ名前の駅（検索では、乗る人の多い順）
  { stationName: '橋本', prefecture: '神奈川県', lon: 139.34, lat: 35.59 },
  { stationName: '橋本', prefecture: '和歌山県', lon: 135.61, lat: 34.31 },
  { stationName: '橋本', prefecture: '京都府', lon: 135.68, lat: 34.89 },
  { stationName: '福島', prefecture: '大阪府', lon: 135.48, lat: 34.69 },
  { stationName: '福島', prefecture: '福島県', lon: 140.46, lat: 37.75 },
]

beforeEach(() => {
  clearBusContextCache()
  clearMunicipalityCache()
  for (const each of [...Object.values(db), queries.searchStations]) each.mockReset()
  db.transitOverview.mockResolvedValue(overviewRow())
  db.transitMunicipality.mockResolvedValue(townRow())
  db.transitMunicipalityList.mockResolvedValue([])
  queries.searchStations.mockImplementation(async (q: string) =>
    STATIONS.filter(({ stationName }) => stationName.includes(q.replace('の', 'ノ'))),
  )
})

describe('質問に出てくる駅', () => {
  const names = async (question: string): Promise<readonly string[]> =>
    (await stationsIn(question, null)).map(({ nameJa }) => nameJa)

  it('「◯◯駅」を、2 つまで読む。前に付いた言葉と、書き方の違いは外す', async () => {
    expect(await names('横浜駅と大宮駅どっちがバスの便いい？')).toEqual(['横浜駅', '大宮駅'])
    expect(await names('神奈川の横浜駅に来るバスは何本？')).toEqual(['横浜駅'])
    expect(await names('御茶の水駅のバスは？')).toEqual(['御茶ノ水駅'])
    expect(await names('横浜駅、大宮駅、新宿駅を比べて')).toEqual(['横浜駅', '大宮駅'])
  })

  it('駅の名前ではない言葉・似ているだけの駅は、読まない', async () => {
    for (const question of [
      '最寄りの駅は？',
      'この駅は？',
      '新幹線の駅があるのに',
      '浜駅は？',
      '駅は遠い？',
    ]) {
      expect(await names(question), question).toEqual([])
    }
  })

  it('駅を調べられなくても、答えは止めない', async () => {
    queries.searchStations.mockRejectedValue(new Error('つながらない'))
    expect(await names('横浜駅のバスは？')).toEqual([])
  })
})

describe('同じ名前の駅', () => {
  const at = async (question: string, openCode: string | null = null) => {
    const [spot] = await stationsIn(question, openCode)
    const found = STATIONS.find(({ lon, lat }) => lon === spot?.lon && lat === spot.lat)
    return { prefecture: found?.prefecture, othersJa: spot?.othersJa }
  }

  it('質問に都道府県があれば、その駅', async () => {
    expect(await at('和歌山の橋本駅のバスは？')).toEqual({ prefecture: '和歌山県', othersJa: [] })
    expect(await at('大阪の福島駅のバスは？')).toEqual({ prefecture: '大阪府', othersJa: [] })
  })

  it('まちを開いていれば、そのまちに近い駅（橋本市を開いて、神奈川県の橋本駅を答えた）', async () => {
    // 高知県の土佐清水市から、いちばん近い橋本駅は和歌山県
    expect(await at('橋本駅のバスは？', '39209')).toEqual({ prefecture: '和歌山県', othersJa: [] })
    // 都道府県を言っていれば、そちらが先
    expect((await at('神奈川の橋本駅のバスは？', '39209')).prefecture).toBe('神奈川県')
  })

  it('決め手が無ければ、ほかの駅のある都道府県も持つ。都道府県と同じ名前の駅は、その都道府県のもの', async () => {
    expect(await at('橋本駅のバスは？')).toEqual({
      prefecture: '神奈川県',
      othersJa: ['和歌山県', '京都府'],
    })
    expect(await at('福島駅のバスは？')).toEqual({ prefecture: '福島県', othersJa: ['大阪府'] })
    expect(await at('横浜駅のバスは？')).toEqual({ prefecture: '神奈川県', othersJa: [] })
  })

  it('質問の都道府県に 2 つ以上あれば、それだけでは決めない', async () => {
    queries.searchStations.mockResolvedValue([
      { stationName: '平野', prefecture: '大阪府', lon: 135.55, lat: 34.62 },
      { stationName: '平野', prefecture: '大阪府', lon: 135.54, lat: 34.63 },
      { stationName: '平野', prefecture: '兵庫県', lon: 135.41, lat: 34.84 },
    ])
    const [spot] = await stationsIn('大阪の平野駅のバスは？', null)
    expect(spot?.othersJa).toEqual(['大阪府', '兵庫県'])
  })

  it('開いているまちを読めなければ、決め手が無いものとして答える', async () => {
    db.transitMunicipality.mockResolvedValue(null)
    expect((await at('橋本駅のバスは？', '39209')).othersJa).toEqual(['和歌山県', '京都府'])
  })
})

describe('駅から歩いて行けるバス停の値', () => {
  const pointOf = (count: number) =>
    pointRow({
      cell: { kind: 'rail', lines: count, booked: false, inhabited: true },
      lines: Array.from({ length: count }, (_, index) =>
        pointLine({ id: `p${count}-${index}`, name: `${count}番線路${index}` }),
      ),
    })
  const both = async () => {
    db.transitPoint.mockImplementation(async (_lon: number, lat: number) =>
      lat > 35.6 ? pointOf(3) : pointOf(25),
    )
    return busContext(null, null, await stationsIn('横浜駅と大宮駅どっちがバスの便いい？', null))
  }

  it('駅ごとに、分けて渡す（路線は、本数の多いものから 20 まで）', async () => {
    const context = await both()
    expect(context.stations).toHaveLength(2)
    const prompt = busSystemPrompt({ ...context, language: 'ja', hints: NO_HINTS })
    expect(prompt).toContain('# わかっていること（横浜駅')
    expect(prompt).toContain('# わかっていること（大宮駅')
    expect(prompt).toContain('25番線路19')
    expect(prompt).not.toContain('25番線路20')
  })

  it('選んでいる駅と、そのまちの数を取り違えたら、止める。「ここ」は、選んでいる駅のこと', async () => {
    db.transitPoint.mockResolvedValue(pointOf(12))
    const { here, town, knowledge } = await busContext(null, {
      ...{ nameJa: '島田駅', lon: 138.17, lat: 34.83 },
    })
    // まちに来るのは 2 路線・1,303 人、駅に来るのは 12 路線
    const facts = [...knowledge, ...(town?.facts ?? []), ...(here?.facts ?? [])]
    const kinds = (answer: string, question = 'ここに来るバスは？'): readonly string[] =>
      checkAnswer({ answer, question, facts, language: 'ja', hereJa: '島田駅' }).map(
        ({ kind }) => kind,
      )
    expect(kinds('ここに来るバスは、平日に 12 路線です。')).toEqual([])
    expect(kinds('平日に 12 路線が来ます。')).toEqual([])
    expect(kinds('島田駅には、平日に 12 路線が来ます。')).toEqual([])
    expect(kinds('12 路線です。', '何路線ある？')).toEqual([])
    expect(kinds('土佐清水市には 12 路線が来ます。')).toEqual(['subject'])
    expect(kinds('この駅には、バスが 1 路線だけの場所に 1,303 人が住んでいます。')).toEqual([
      'subject',
    ])
    expect(
      kinds('土佐清水市では、バスが 1 路線だけの場所に 1,303 人が住んでいます。', 'このまちは？'),
    ).toEqual([])
    // 「1 路線だけ」「2 路線以上」は分け方の名前なので、だれの数かは見ない
    expect(kinds('この駅は、バスが 1 路線だけの場所ではありません。')).toEqual([])
    // 12 路線を並べるのは、聞かれたことの答え
    const lines = Array.from({ length: 12 }, (_, index) => `12番線路${index}`)
    expect(kinds(`ここに来るバスは、${lines.join('・')}です。`)).toEqual([])
    expect(kinds('12番線路3は、日曜も来ます。')).toEqual([])
    expect(kinds('12番線路3は、日曜には来ません。')).toEqual(['service'])
    // 1 つの文で、まちと「ここ」を並べても
    expect(kinds('土佐清水市には 2 路線、ここには 12 路線が来ます。')).toEqual([])
    expect(kinds('土佐清水市には 12 路線、ここには 2 路線が来ます。')).toEqual([
      'subject',
      'subject',
    ])
  })

  it('駅どうしの数を取り違えたら、止める', async () => {
    const { stations, knowledge } = await both()
    const facts = [...knowledge, ...stations.flatMap((each) => each.facts)]
    const kinds = (answer: string): readonly string[] =>
      checkAnswer({
        answer,
        question: '横浜駅と大宮駅どっちがバスの便いい？',
        facts,
        language: 'ja',
      }).map(({ kind }) => kind)
    expect(kinds('横浜駅から歩いて行けるバス停には、平日に 25 路線が来ます。')).toEqual([])
    expect(kinds('大宮駅から歩いて行けるバス停には、平日に 3 路線が来ます。')).toEqual([])
    expect(kinds('大宮駅から歩いて行けるバス停には、平日に 99 路線が来ます。')).toEqual(['number'])
    expect(kinds('大宮駅から歩いて行けるバス停には、平日に 25 路線が来ます。')).toEqual(['subject'])
    expect(kinds('横浜駅は 25 路線、大宮駅は 3 路線です。')).toEqual([])
    expect(kinds('横浜駅は 3 路線、大宮駅は 25 路線です。')).toEqual(['subject', 'subject'])
  })
})

/**
 * 1 路線だけの地区の一覧に無い町を聞かれたとき、AI と照合に渡す値（`src/ai/bus/unlisted.ts` の `elsewhereOf`・2027-01-02・PR-4）。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

const queries = vi.hoisted(() => ({ searchTowns: vi.fn(), searchStations: vi.fn() }))
vi.mock('@/db/queries', () => queries)
const db = vi.hoisted(() => ({
  transitMunicipality: vi.fn(),
  transitMunicipalityList: vi.fn(),
  transitPoint: vi.fn(),
}))
vi.mock('@/db/transit', () => db)

import { answerBus } from '@/ai/bus/answer'
import { checkAnswer } from '@/ai/bus/check'
import { elsewhereOf } from '@/ai/bus/unlisted'
import { municipalityOf } from '@/domain/transit/municipality'
import { clearMunicipalityCache } from '@/domain/transit/search'
import { pointLine, pointRow, townRow } from './fixtures/transit'

const TOWN = municipalityOf(townRow())
const town = (name: string) => ({
  ...{ code: '392090001001', prefName: '高知県', muniCode: '39209', muniName: '土佐清水市' },
  ...{ name, lon: 132.9, lat: 32.8 },
})
const POINT = pointRow({
  cell: { kind: 'many', lines: 2, booked: false, inhabited: true },
  lines: [pointLine({ id: 'a', name: '205系統' }), pointLine({ id: 'b', name: '足摺線' })],
})

beforeEach(() => {
  clearMunicipalityCache()
  for (const each of [...Object.values(queries), ...Object.values(db)]) each.mockReset()
  queries.searchStations.mockResolvedValue([])
  db.transitMunicipality.mockResolvedValue(townRow())
  db.transitMunicipalityList.mockResolvedValue([])
  db.transitPoint.mockResolvedValue(POINT)
})

describe('一覧に無い町の値', () => {
  it('1 つの町なら、来る路線の 1 つ 1 つまで渡す。値は、その町のもの', async () => {
    queries.searchTowns.mockResolvedValue([town('本通')])
    const found = await elsewhereOf(TOWN, { districts: ['本通'] })
    const texts = found?.facts.map(({ textJa }) => textJa) ?? []
    expect(texts.some((each) => each.includes('「205系統」：'))).toBe(true)
    const subjects = new Set(found?.facts.map(({ subjectJa }) => subjectJa))
    expect(subjects).toEqual(new Set([null, '本通', '205系統', '足摺線']))
  })

  it('いくつもの町なら、町ごとの 1 行だけ（路線を全部渡すと、長すぎる）', async () => {
    queries.searchTowns.mockResolvedValue([town('本通一丁目'), town('本通二丁目')])
    const found = await elsewhereOf(TOWN, { districts: ['本通'] })
    expect(found?.facts.filter(({ subjectJa }) => subjectJa !== null)).toHaveLength(2)
    expect(found?.facts.some(({ textJa }) => textJa.includes('「205系統」：'))).toBe(false)
  })

  it('いくつもの町でも、路線の名前の中の数字を、値と取り違えない', async () => {
    queries.searchTowns.mockResolvedValue([town('本通一丁目'), town('本通二丁目')])
    const cell = { kind: 'one' as const, lines: 1, booked: false, inhabited: true }
    db.transitPoint.mockResolvedValue(
      pointRow({ cell, lines: [pointLine({ id: 'a', name: '205系統' })] }),
    )
    const ask = { view: 'districts' as const, placeJa: null, year: null }
    const { facts } = await answerBus(
      { ...ask, query: { districts: ['本通'] } },
      { openCode: '39209', onBusScreen: true },
    )
    const kinds = (answer: string): readonly string[] =>
      checkAnswer({ answer, question: '本通は？', facts, language: 'ja' }).map(({ kind }) => kind)
    expect(kinds('本通一丁目に来るのは、高知西南交通「205系統」だけです。')).toEqual([])
    // 名前の中の 205 は、値ではない
    expect(kinds('本通一丁目には、205 路線が来ます。')).toEqual(['number'])
  })

  it('町の名前に無ければ、まちの中の駅の名前から探す（「浦和美園の近くは？」）', async () => {
    queries.searchTowns.mockResolvedValue([])
    const station = { stationName: '清水港', municipality: '土佐清水市', lon: 132.9, lat: 32.8 }
    queries.searchStations.mockResolvedValue([station])
    const found = await elsewhereOf(TOWN, { districts: ['清水港'] })
    expect(found?.sentencesJa.at(-1)).toMatch(/^清水港駅のまわりでは、駅は遠く/)
  })

  it('一覧にある名前でも、町のまん中が 1 路線だけでなければ、そのことも言う（はずれの 8 人を、足助の全部のように答えた）', async () => {
    queries.searchTowns.mockResolvedValue([town('中浜')])
    const wider = await elsewhereOf(TOWN, { districts: ['中浜'] })
    expect(wider?.query).toEqual({ districts: ['中浜'] })
    expect(wider?.sentencesJa[0]).toMatch(
      /^中浜のまん中あたりでは、駅は遠く、歩いて行けるバスは 2 路線/,
    )
    // まん中も 1 路線だけなら、一覧の数で足りる
    const cell = { kind: 'one' as const, lines: 1, booked: false, inhabited: true }
    db.transitPoint.mockResolvedValue(pointRow({ cell, lines: [pointLine()] }))
    expect(await elsewhereOf(TOWN, { districts: ['中浜'] })).toBeNull()
  })

  it('旧町村の名前で聞かれたら、住所の町の名前から、一覧の地区に当てる（「宇奈月」→「宇奈月町愛本新」→「愛本新」）', async () => {
    queries.searchTowns.mockResolvedValue([
      town('足摺町中浜'),
      town('足摺町松尾'),
      town('足摺町山'),
    ])
    const found = await elsewhereOf(TOWN, { districts: ['足摺'] })
    expect(found?.query).toEqual({ districts: ['中浜', '松尾'] })
    expect(found?.sentencesJa[0]).toBe(
      '「足摺」で始まる町の地区は、一覧では「中浜」「松尾」という名前です。',
    )
    expect(found?.sentencesJa.join('')).not.toContain('一覧にはありません')
    expect(found?.notesJa[0]).toBe(found?.sentencesJa[0])
    // 一覧にある名前と一緒に聞かれたら、両方
    const both = await elsewhereOf(TOWN, { districts: ['グリーンハイツ', '足摺'] })
    expect(both?.query).toEqual({ districts: ['グリーンハイツ', '中浜', '松尾'] })
    const ask = { view: 'districts' as const, placeJa: null, year: null }
    const answer = await answerBus(
      { ...ask, query: { districts: ['足摺'] } },
      { openCode: '39209', onBusScreen: true },
    )
    expect(answer.sentencesJa[0]).toContain('バスが 1 路線だけの地区は 2 か所あり、合わせて 600 人')
    expect(answer.effect.panel).toMatchObject({ type: 'busDistricts', total: 2 })
    const text = answer.sentencesJa.join('')
    expect(
      checkAnswer({ answer: text, question: '足摺は？', facts: answer.facts, language: 'ja' }),
    ).toEqual([])
  })

  it('名前をいくつも入れられても、見にいくのは 3 つまで（名前 1 つで、DB を何度も読む）', async () => {
    queries.searchTowns.mockResolvedValue([town('本通')])
    const names = ['本通', '西通', '東通', '北通', '南通']
    await elsewhereOf(TOWN, { districts: names })
    expect(queries.searchTowns).toHaveBeenCalledTimes(3)
    queries.searchTowns.mockClear()
    const listed = ['グリーンハイツ', '中浜', '松尾', 'グリーン']
    expect(await elsewhereOf(TOWN, { districts: listed })).toBeNull()
    expect(queries.searchTowns).not.toHaveBeenCalled()
  })

  it('条件で絞っているか、名前を言っていない質問では、探さない', async () => {
    expect(await elsewhereOf(TOWN, { districts: ['中浜'], maxTrips: 5 })).toBeNull()
    expect(await elsewhereOf(TOWN, {})).toBeNull()
    expect(queries.searchTowns).not.toHaveBeenCalled()
  })

  it('町や路線の名前の中の数字を、値と取り違えずに照らす', async () => {
    queries.searchTowns.mockResolvedValue([town('西8条')])
    const ask = {
      view: 'districts' as const,
      placeJa: null,
      year: null,
      query: { districts: ['西8条'] },
    }
    const { facts, sentencesJa } = await answerBus(ask, { openCode: '39209', onBusScreen: true })
    const kinds = (answer: string): readonly string[] =>
      checkAnswer({ answer, question: '西8条は？', facts, language: 'ja' }).map(({ kind }) => kind)
    expect(kinds(sentencesJa.join(''))).toEqual([])
    expect(kinds('西8条には、高知西南交通「205系統」と「足摺線」が来ます。')).toEqual([])
    expect(kinds('西8条では、歩いて行けるバスは 2 路線です。')).toEqual([])
    expect(kinds('西8条では、歩いて行けるバスは 9 路線です。')).toEqual(['number'])
  })

  it('その町に来る路線と、日曜に来るかも照らす', async () => {
    queries.searchTowns.mockResolvedValue([town('本通')])
    const lineOf = (sunday: number) => pointLine({ id: 'c', name: '北回り線', sunday })
    const kinds = async (sunday: number, answer: string): Promise<readonly string[]> => {
      const cell = { kind: 'one' as const, lines: 1, booked: false, inhabited: true }
      db.transitPoint.mockResolvedValue(pointRow({ cell, lines: [lineOf(sunday)] }))
      const ask = { view: 'districts' as const, placeJa: null, year: null }
      const { facts, sentencesJa } = await answerBus(
        { ...ask, query: { districts: ['本通'] } },
        { openCode: '39209', onBusScreen: true },
      )
      const check = (text: string) =>
        checkAnswer({ answer: text, question: '本通は？', facts, language: 'ja' })
      expect(check(sentencesJa.join(''))).toEqual([])
      return check(answer).map(({ kind }) => kind)
    }
    expect(await kinds(0, '本通には、日曜にバスが来ません。')).toEqual([])
    expect(await kinds(0, '本通は、日曜も来ます。')).toEqual(['service'])
    expect(await kinds(4, '本通は、日曜も来ます。')).toEqual([])
    expect(await kinds(4, '本通に来るのは「足摺線」です。')).toEqual(['line'])
  })
})

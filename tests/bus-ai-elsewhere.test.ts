/**
 * 1 路線だけの地区の一覧に無い町を聞かれたとき、AI と照合に渡す値（`src/ai/bus/elsewhere.ts`・2027-01-02・PR-4）。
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
import { elsewhereOf } from '@/ai/bus/elsewhere'
import { townKey } from '@/domain/towns/key'
import { municipalityOf } from '@/domain/transit/municipality'
import { clearMunicipalityCache } from '@/domain/transit/search'
import { type DistrictQuery } from '@/shared/transit'
import { DISTRICT_NAMES_MAX } from '@/shared/transit-query'
import { pointLine, pointRow, townDistrict, townRow } from './fixtures/transit'

const TOWN = municipalityOf(townRow())
const town = (name: string, at: { readonly lon: number; readonly lat: number } = SEA) => ({
  ...{ code: '392090001001', prefName: '高知県', muniCode: '39209', muniName: '土佐清水市' },
  ...{ name, lon: at.lon, lat: at.lat },
})
/** 一覧のどの地区からも遠い所。 */
const SEA = { lon: 133.9, lat: 32.1 }
/** 一覧の地区のある所。 */
const at = (nameJa: string) => TOWN.districts.find((each) => each.nameJa === nameJa) ?? SEA
/** まちの中の町を、`search_towns` と同じく、鍵の始まりで返す。 */
const withTowns = (towns: readonly ReturnType<typeof town>[]): void => {
  queries.searchTowns.mockImplementation(async ({ key }: { readonly key: string }) =>
    towns.filter(({ name }) => townKey(name).startsWith(key)),
  )
}
const ASKER = { openCode: '39209', onBusScreen: true }
const askOf = (query: DistrictQuery) => ({
  ...{ view: 'districts' as const, placeJa: null, year: null },
  query,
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

  it('一覧にある名前でも、町のまん中のほうが便利なら、そのことも言う（はずれの 8 人を、足助の全部のように答えた）', async () => {
    withTowns([town('中浜')])
    const wider = await elsewhereOf(TOWN, { districts: ['中浜'] })
    expect(wider?.query).toEqual({ districts: ['中浜'] })
    expect(wider?.sentencesJa[0]).toMatch(
      /^中浜のまん中あたりでは、駅は遠く、歩いて行けるバスは 2 路線/,
    )
    expect(wider?.sentencesJa.join('')).not.toContain('一覧')
  })

  it('まん中が 1 路線だけ・人の住まない所・バス停の見つからない所なら、言わない（「八幡平」の 16 地区に、山の中の点の様子を足した）', async () => {
    withTowns([town('中浜')])
    const kinds = { kind: 'many' as const, lines: 2, booked: false, inhabited: true }
    for (const cell of [
      { ...kinds, kind: 'one' as const, lines: 1 },
      { ...kinds, kind: 'none' as const, lines: 0 },
      { ...kinds, kind: 'booked' as const, lines: 0, booked: true },
      { ...kinds, inhabited: false },
      null,
    ]) {
      db.transitPoint.mockResolvedValue(pointRow({ cell, lines: [pointLine()] }))
      expect(await elsewhereOf(TOWN, { districts: ['中浜'] })).toBeNull()
    }
    // 駅の近くなら、言う
    db.transitPoint.mockResolvedValue(pointRow({ cell: { ...kinds, kind: 'rail' }, lines: [] }))
    expect(await elsewhereOf(TOWN, { districts: ['中浜'] })).not.toBeNull()
  })

  it('いくつかの町のどれかが 1 路線だけなら言わず、4 つ以上の地区が一覧にあれば、見にもいかない', async () => {
    withTowns([town('中浜一丁目', { lon: 1, lat: 1 }), town('中浜二丁目', { lon: 2, lat: 2 })])
    const cell = { kind: 'one' as const, lines: 1, booked: false, inhabited: true }
    db.transitPoint.mockImplementation(async (lon: number) =>
      lon === 1 ? POINT : pointRow({ cell, lines: [pointLine()] }),
    )
    expect(await elsewhereOf(TOWN, { districts: ['中浜'] })).toBeNull()
    expect(db.transitPoint).toHaveBeenCalledTimes(2)
    db.transitPoint.mockClear()
    db.transitPoint.mockResolvedValue(POINT)
    const named = (count: number) => {
      const names = Array.from({ length: count }, (_, index) => `中浜字${index + 1}`)
      return municipalityOf(
        townRow({ districts: names.map((district) => townDistrict({ district })) }),
      )
    }
    expect(await elsewhereOf(named(4), { districts: ['中浜'] })).toBeNull()
    expect(db.transitPoint).not.toHaveBeenCalled()
    expect(await elsewhereOf(named(3), { districts: ['中浜'] })).not.toBeNull()
  })

  it('旧町村の名前で聞かれたら、住所の町の名前から、一覧の地区に当てる（「江刺」→「江刺田原」→「田原字大日」）', async () => {
    withTowns([
      town('足摺町中浜', at('中浜')),
      town('足摺町松尾', at('松尾')),
      town('足摺町山', at('中浜')),
    ])
    const found = await elsewhereOf(TOWN, { districts: ['足摺'] })
    expect(found?.query).toEqual({ districts: ['^中浜', '^松尾'] })
    expect(found?.sentencesJa).toEqual([
      '「足摺」の地区は、一覧では「中浜」か「松尾」で始まる名前です（「足摺」は付きません）。住所の町の名前から当てました。',
      expect.stringContaining('それぞれのまん中あたりで見ると'),
      expect.stringContaining('まん中あたりで見た答えなので'),
    ])
    expect(found?.notesJa).toEqual(found?.sentencesJa)
    // 一覧にある名前と一緒に聞かれたら、両方
    const both = await elsewhereOf(TOWN, { districts: ['グリーンハイツ', '足摺'] })
    expect(both?.query).toEqual({ districts: ['グリーンハイツ', '^中浜', '^松尾'] })
    const answer = await answerBus(askOf({ districts: ['足摺'] }), ASKER)
    expect(answer.sentencesJa[0]).toBe(
      '高知県土佐清水市で、名前が「中浜」か「松尾」で始まる、バスが 1 路線だけの地区は 2 か所あり、合わせて 600 人が住んでいます。',
    )
    expect(answer.effect.panel).toMatchObject({ type: 'busDistricts', total: 2 })
    const text = answer.sentencesJa.join('')
    expect(
      checkAnswer({ answer: text, question: '足摺は？', facts: answer.facts, language: 'ja' }),
    ).toEqual([])
  })

  it('旧町村の名前の付く地区と付かない地区があれば、両方を数える', async () => {
    const districts = ['足摺町松尾', '中浜'].map((district) => townDistrict({ district }))
    const mixed = municipalityOf(townRow({ districts }))
    withTowns([town('足摺町中浜', at('中浜')), town('足摺町松尾', at('中浜'))])
    const found = await elsewhereOf(mixed, { districts: ['足摺'] })
    expect(found?.query).toEqual({ districts: ['足摺', '^中浜'] })
    expect(found?.sentencesJa[0]).toBe(
      '「足摺」の地区には、一覧では「中浜」で始まる名前のもの（「足摺」は付きません）もあり、一緒に数えました。住所の町の名前から当てました。',
    )
    // 言い方を外して当たった名前（「足摺区」→「足摺」）も、条件に残す
    const spoken = await elsewhereOf(mixed, { districts: ['足摺区'] })
    expect(spoken?.query).toEqual({ districts: ['足摺', '^中浜'] })
  })

  it('1 路線だけの地区が無いまちなら、まちの文を先に言う', async () => {
    const none = municipalityOf(townRow({ districts: [], zero: 'served' }))
    withTowns([town('本通')])
    const found = await elsewhereOf(none, { districts: ['本通'] })
    expect(found?.sentencesJa[0]).toBe(none.summaryJa[0])
    expect(found?.sentencesJa.join('')).not.toContain('一覧にはありません')
    expect(found?.sentencesJa.join('')).toContain('本通のまん中あたりでは、')
  })

  it('一覧にある名前を、4 つ以上と一緒に聞かれても、その名前を落とさない。名前は、CSV のリンクに書ける数まで', async () => {
    withTowns([town('足摺町松尾', at('松尾'))])
    const names = ['グリーンハイツ', '中浜', 'グリーン', '松']
    const found = await elsewhereOf(TOWN, { districts: [...names, '足摺'] })
    expect(found?.query).toEqual({ districts: ['グリーンハイツ', '中浜', 'グリーン', '^松尾'] })
    const islands = Array.from({ length: 70 }, (_, index) =>
      townDistrict({ district: `松尾字第${index}` }),
    )
    const wide = municipalityOf(
      townRow({ districts: [...islands, townDistrict({ district: '松尾台', row: 1, col: 1 })] }),
    )
    withTowns([town('足摺町松尾', at('中浜'))])
    const many = await elsewhereOf(wide, { districts: ['足摺'] })
    expect(many?.query?.districts).toHaveLength(DISTRICT_NAMES_MAX)
  })

  it('条件をつけて聞かれても、旧町村の地区に当てる。町のまん中の様子は言わない', async () => {
    withTowns([town('足摺町中浜', at('中浜')), town('足摺町松尾', at('松尾'))])
    const found = await elsewhereOf(TOWN, { districts: ['足摺'], maxTrips: 5 })
    expect(found?.query).toEqual({ districts: ['^中浜', '^松尾'], maxTrips: 5 })
    expect(found?.sentencesJa).toHaveLength(1)
    expect(db.transitPoint).not.toHaveBeenCalled()
  })

  it('「足摺地区」「旧足摺町のほう」「足摺区」でも当てる。本当にある町なら、その名前のまま', async () => {
    withTowns([town('足摺町中浜', at('中浜')), town('大和町'), town('大和田')])
    for (const spoken of ['足摺地区', '旧足摺町のほう', '足摺区', '旧足摺市', '足摺半島']) {
      const found = await elsewhereOf(TOWN, { districts: [spoken] })
      expect(found?.query, spoken).toEqual({ districts: ['^中浜'] })
    }
    const real = await elsewhereOf(TOWN, { districts: ['大和町'] })
    expect(real?.sentencesJa.join('')).toContain('「大和町」は、バスが 1 路線だけの地区の一覧')
    expect(real?.names.districts.map(({ nameJa }) => nameJa)).toEqual(['大和町'])
  })

  it('まちの名前として聞かれても、開いているまちの中の町なら、そこのこととして答える', async () => {
    withTowns([town('足摺町中浜', at('中浜')), town('本通')])
    const placed = async (placeJa: string, openCode: string | null) => {
      const ask = { view: 'districts' as const, placeJa, year: null, query: {} }
      return (await answerBus(ask, { openCode, onBusScreen: true })).sentencesJa.join('')
    }
    expect(await placed('足摺', '39209')).toContain('「足摺」の地区は、一覧では「中浜」で始まる')
    expect(await placed('本通', '39209')).toContain('本通のまん中あたりでは、')
    expect(await placed('どこか', '39209')).toContain('「どこか」という市区町村は見つかりません')
    queries.searchTowns.mockClear()
    expect(await placed('足摺', null)).toContain('「足摺」という市区町村は見つかりません')
    expect(queries.searchTowns).not.toHaveBeenCalled()
    // 名前の似たまちがあっても、開いているまちの中の町が先。同じ名前のまちがいくつもあれば、聞き返す
    const listed = (code: string, prefecture: string, name: string) => ({
      ...{ code, name, label: `${prefecture}${name}`, prefecture, people: 10_000, one: 1_000 },
    })
    const near = [listed('39209', '高知県', '土佐清水市'), listed('39999', '高知県', '足摺岬町')]
    const same = [listed('13206', '東京都', '府中市'), listed('34208', '広島県', '府中市')]
    clearMunicipalityCache()
    db.transitMunicipalityList.mockResolvedValue([...near, ...same])
    expect(await placed('足摺', '39209')).toContain('「足摺」の地区は、一覧では「中浜」で始まる')
    withTowns([town('府中市場')])
    expect(await placed('府中市', '39209')).toContain('府中市があります')
  })

  it('町が多くて、はじめの 50 だけから探したら、そう断る', async () => {
    const many = Array.from({ length: 49 }, (_, index) => town(`足摺町山${index}`))
    withTowns([town('足摺町中浜', at('中浜')), ...many])
    const cut = await elsewhereOf(TOWN, { districts: ['足摺'] })
    expect(cut?.notesJa.join('')).toContain(
      '「足摺」で始まる町は 50 より多いので、はじめの 50 の町から探しました。ほかにも、当たる地区があるかもしれません。',
    )
    withTowns([town('足摺町中浜', at('中浜')), ...many.slice(1)])
    const whole = await elsewhereOf(TOWN, { districts: ['足摺'] })
    expect(whole?.notesJa.join('')).not.toContain('はじめの 50')
  })

  it('当たった名前と、どこにも無い名前を一緒に聞かれたら、無いことも言う。条件には、当たる名前だけを残す', async () => {
    withTowns([town('足摺町中浜', at('中浜'))])
    const found = await elsewhereOf(TOWN, { districts: ['足摺', 'どこか'] })
    expect(found?.query).toEqual({ districts: ['^中浜'] })
    expect(found?.sentencesJa.join('')).toContain(
      '高知県土佐清水市の「どこか」は、バスが 1 路線だけの地区の一覧にはありません。',
    )
  })

  it('町を探せなければ（DB に届かない）、無いものとして、いつもの答えにする', async () => {
    queries.searchTowns.mockRejectedValue(new Error('DB に届かない'))
    queries.searchStations.mockRejectedValue(new Error('DB に届かない'))
    expect(await elsewhereOf(TOWN, { districts: ['足摺'] })).toBeNull()
    expect(await elsewhereOf(TOWN, { districts: ['中浜'] })).toBeNull()
    // 町は探せたが、ほかの町とのまぎれを確かめられなければ、地区には当てない
    queries.searchTowns.mockImplementation(async ({ key }: { readonly key: string }) => {
      if (key !== '足摺') throw new Error('DB に届かない')
      return [town('足摺町中浜', at('中浜'))]
    })
    expect((await elsewhereOf(TOWN, { districts: ['足摺'] }))?.query).toBeNull()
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

  it('一覧にある名前を、条件をつけて聞かれたら、町のまん中は見ない。名前を言っていなければ、探しもしない', async () => {
    withTowns([town('中浜')])
    expect(await elsewhereOf(TOWN, { districts: ['中浜'], maxTrips: 5 })).toBeNull()
    expect(db.transitPoint).not.toHaveBeenCalled()
    queries.searchTowns.mockClear()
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

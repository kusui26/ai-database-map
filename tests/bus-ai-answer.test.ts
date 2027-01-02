/**
 * バスの質問 1 つに、サーバが作る答え（`src/ai/bus/{answer,line-answer,place-answer,presets,fallback,suggestions,english}.ts`・2027-01-01・
 * PR-4・`docs/transit_data.md` §12.3）。DB のラッパだけを差し替える。
 *
 * 見ること：まちの決め方（1 つ・合計・いくつも・見つからない・言われていない）／ビューごとの文・表・地図の操作／続けて聞ける候補／決まった
 * 質問（AI を使わない）／AI が止まっているとき。そして、**サーバの文は、どれも自分の照合を通る**——通らないと、AI がその文をそのまま書いた
 * だけで「誤り」になり、出せない。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  answerBus,
  type BusAnswer,
  type BusAsk,
  type BusAsker,
  isSettledBy,
  townFacts,
} from '@/ai/bus/answer'
import { districtsAskedOf } from '@/ai/bus/asked-place'
import { checkAnswer } from '@/ai/bus/check'
import { nationFacts, pointFacts } from '@/ai/bus/facts'
import { fallbackAnswer } from '@/ai/bus/fallback'
import { knowledgeFacts, METHOD_ANSWER_JA } from '@/ai/bus/knowledge'
import { answerBusLine } from '@/ai/bus/line-answer'
import { knownPresetOf, presetAnswer } from '@/ai/bus/presets'
import { isPresetQuestion } from '@/ai/bus/receive'
import { spokenQueryOf } from '@/ai/bus/spoken-query'
import { askOf } from '@/ai/bus/tools'
import { suggestionsFor } from '@/ai/assemble'
import { municipalityOf } from '@/domain/transit/municipality'
import { nationOf } from '@/domain/transit/nation'
import { pointOf } from '@/domain/transit/point'
import { BUS_PRESET_IDS, busQuestionJa } from '@/shared/bus-questions'
import { MAX_ANSWER_SUGGESTIONS } from '@/shared/suggestions'
import {
  KUBOTSU,
  lineRow,
  overviewRow,
  pointLine,
  pointRow,
  townDistrict,
  townLine,
  townRow,
  years,
} from './fixtures/transit'

const db = vi.hoisted(() => ({
  transitOverview: vi.fn(),
  transitMunicipalityList: vi.fn(),
  transitMunicipality: vi.fn(),
  transitLine: vi.fn(),
}))

vi.mock('@/db/transit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/db/transit')>()
  return { ...actual, ...db }
})

const { clearMunicipalityCache } = await import('@/domain/transit/search')

const listed = (
  code: string,
  prefecture: string,
  name: string,
  people: number = 10_000,
  one: number = 1_000,
) => ({ code, name, label: `${prefecture}${name}`, prefecture, people, one })

const LIST = [
  listed('13206', '東京都', '府中市', 260_000),
  listed('34208', '広島県', '府中市', 35_000),
  listed('22209', '静岡県', '島田市', 92_000),
  listed('22214', '静岡県', '藤枝市', 140_000),
  listed('43364', '熊本県', '玉東町', 5_000, 749),
  listed('11343', '埼玉県', '小川町', 27_000),
  ...['葵区', '駿河区', '清水区'].map((ward, index) =>
    listed(String(22_101 + index), '静岡県', `静岡市${ward}`, 200_000 - index, 100),
  ),
  listed('39201', '高知県', '高知市', 320_000, 27_003),
  listed('39209', '高知県', '土佐清水市', 10_962.4, 1_303.4),
  ...['鶴見区', '神奈川区', '西区', '中区', '南区', '港北区', '戸塚区'].map((ward, index) =>
    listed(String(14_101 + index), '神奈川県', `横浜市${ward}`, 200_000 + index, 100),
  ),
]

/** 静岡市の 2 つの区を通る路線（葵区には、この路線だけの所がある。駿河区には無い）。 */
const ABE = { id: 'abe0000000', operator: 'しずてつジャストライン', name: '安倍線' }
const wardRow = (code: string, ward: string, onePeople: number) =>
  townRow({
    ...{ code, name: `静岡市${ward}`, label: `静岡県静岡市${ward}` },
    lines: [townLine({ ...ABE, onePeople }), townLine({ id: `own${code}`, name: `${ward}循環` })],
    districts: [townDistrict({ lineId: onePeople > 0 ? ABE.id : `own${code}` })],
  })

/** 同じ番号の枝分かれのある路線（王40甲・王40丙）と、路線の無いまち。 */
const BRANCHES = ['王４０甲', '王４０丙'].map((name, index) =>
  townLine({ id: `ou40${index}`, operator: '都営バス', name, onePeople: 0 }),
)
const TOWNS = new Map([
  ['39209', townRow({ lines: [KUBOTSU, townLine(), ...BRANCHES] })],
  [
    '22209',
    townRow({
      ...{ code: '22209', name: '島田市', label: '静岡県島田市', fewStops: true },
      districts: ['東町', '小川町'].map((district) => townDistrict({ district, sunday: 0 })),
    }),
  ],
  ['22214', townRow({ code: '22214', name: '藤枝市', label: '静岡県藤枝市' })],
  ['43364', townRow({ code: '43364', name: '玉東町', label: '熊本県玉東町' })],
  ['11343', townRow({ code: '11343', name: '小川町', label: '埼玉県小川町' })],
  ['22101', wardRow('22101', '葵区', 14_904)],
  ['22102', wardRow('22102', '駿河区', 0)],
  ['22103', townRow({ code: '22103', name: '静岡市清水区', label: '静岡県静岡市清水区' })],
  [
    '39201',
    townRow({
      ...{ code: '39201', name: '高知市', label: '高知県高知市', zero: 'served' as const },
      districts: [],
      oneTimed: 0,
    }),
  ],
])

const OPEN: BusAsker = { openCode: '39209', onBusScreen: true }
const SHIMADA: BusAsker = { openCode: '22209', onBusScreen: true }
const NATION: BusAsker = { openCode: null, onBusScreen: true }
const USUAL: BusAsker = { openCode: null, onBusScreen: false }

function ask(over: Partial<BusAsk> = {}): BusAsk {
  return { view: 'districts', placeJa: null, year: null, query: {}, ...over }
}

const textOf = ({ sentencesJa }: BusAnswer): string => sentencesJa.join('')

beforeEach(() => {
  clearMunicipalityCache()
  for (const each of Object.values(db)) each.mockReset()
  db.transitOverview.mockResolvedValue(overviewRow())
  db.transitMunicipalityList.mockResolvedValue(LIST)
  db.transitMunicipality.mockImplementation(async (code: string) => TOWNS.get(code) ?? null)
  db.transitLine.mockResolvedValue(lineRow())
})

describe('どのまちのことか', () => {
  it('言われていなければ、開いているまち。開いてもいなければ、名前を聞く', async () => {
    const open = await answerBus(ask(), OPEN)
    expect(open.effect.code).toBe('39209')
    const nowhere = await answerBus(ask(), NATION)
    expect(textOf(nowhere)).toContain('どのまちのことですか？')
    expect(nowhere).toMatchObject({ final: 'alone', effect: { code: null, panel: null } })
    expect(nowhere.effect.suggestionsJa[0]).toBe('土佐清水市で、バスが 1 路線だけの地区は？')
  })

  it('同じ名前のまちがいくつもあれば、並べて聞く（1 路線だけの人の数の順にしない）', async () => {
    const answer = await answerBus(ask({ placeJa: '府中市', view: 'draft' }), NATION)
    expect(textOf(answer)).toBe(
      '「府中市」に当たるまちは、東京都府中市・広島県府中市があります。どちらのことですか？',
    )
    expect(answer.effect.suggestionsJa).toEqual([
      '国の調査の下調べ用に、東京都府中市の候補の一覧を作って',
      '国の調査の下調べ用に、広島県府中市の候補の一覧を作って',
    ])
    expect(answer.final).toBe('alone')
  })

  it('政令指定都市は合計と、区の候補（候補は上限まで）', async () => {
    const answer = await answerBus(ask({ placeJa: '横浜市' }), NATION)
    expect(textOf(answer)).toContain('横浜市の全体では')
    expect(textOf(answer)).toContain('700 人が住んでいます')
    expect(textOf(answer)).toContain('（7 の区）。どの区を見ますか？')
    expect(answer.effect.suggestionsJa).toHaveLength(MAX_ANSWER_SUGGESTIONS)
  })

  it('都道府県は、おおよその合計。順位は出していないと言う', async () => {
    const answer = await answerBus(ask({ placeJa: '高知県' }), NATION)
    expect(textOf(answer)).toContain('約 2.8 万人が住んでいます')
    expect(textOf(answer)).toContain('まちどうしの順位は')
  })

  it('市や県で、条件や並べ方をつけて聞かれたら、合計だけを答えない（絞る前の数だと言い、同じ質問で区を選ばせる）', async () => {
    const sunday = await presetAnswer(busQuestionJa('noSunday', '静岡市'), NATION)
    expect(sunday?.sentencesJa).toEqual([
      '条件（日曜に 1 本も来ない）に合う地区は、区ごとに見られます（3 の区）。どの区を見ますか？',
      '静岡市の全体では、駅まで 1km より遠く、歩いて行けるバスが 1 路線だけの場所に 300 人が住んでいます（人口の 1% 未満）。これは、条件で絞る前の数です。',
    ])
    expect(sunday?.effect.suggestionsJa[0]).toBe('静岡市葵区で、日曜に 1 本も来ない地区は？')
    const older = await presetAnswer(busQuestionJa('over75', '静岡市'), NATION)
    expect(older?.sentencesJa[0]).toContain('地区の一覧（75 歳以上の割合の高い順）は、区ごとに')
    expect(older && textOf(older)).not.toContain('絞る前の数')
    expect(older?.effect.suggestionsJa[0]).toBe(busQuestionJa('over75', '静岡市葵区'))
    // 何もつけずに聞かれたら、合計が先
    const plain = await presetAnswer(busQuestionJa('districts', '静岡市'), NATION)
    expect(plain?.sentencesJa[0]).toContain('静岡市の全体では、')
    const draft = await presetAnswer(busQuestionJa('draft', '静岡市'), NATION)
    expect(draft && textOf(draft)).toContain('候補の一覧は、区ごとに見られます')
  })

  it('政令指定都市のある都道府県では、「58 の市区町村」のように、区まで数えた数を市区町村の数と言わない', async () => {
    const shizuoka = textOf(await answerBus(ask({ placeJa: '静岡県' }), NATION))
    expect(shizuoka).toContain('（政令指定都市は区ごとで、5 に分けています）')
    const kochi = textOf(await answerBus(ask({ placeJa: '高知県' }), NATION))
    expect(kochi).toContain('（2 の市区町村）')
  })

  it('開いているまちの地区の名前なら、よその似た名前・同じ名前のまちへ行かない', async () => {
    for (const district of ['東町', '小川町']) {
      const answer = await answerBus(ask({ placeJa: district }), SHIMADA)
      expect(answer.effect, district).toMatchObject({ code: '22209', districtJa: district })
      expect(textOf(answer), district).toContain(`${district}では`)
    }
    expect((await answerBus(ask({ placeJa: '埼玉県小川町' }), SHIMADA)).effect.code).toBe('11343')
  })

  it('AI が、地区の名前に、まちの名前や「地区」「のほう」を付けて渡しても、その地区', async () => {
    const asked = [
      '土佐清水市中浜',
      '高知県土佐清水市の中浜',
      '中浜地区',
      '中浜のほう',
      '中浜あたり',
    ]
    for (const name of asked) {
      const answer = await answerBus(ask({ query: { districts: [name] } }), OPEN)
      expect(answer.effect.districtJa, name).toBe('中浜')
    }
    // 「浜のほう」の「浜」は、地区の名前ではない（中浜のことにしない）
    const shore = await answerBus(ask({ query: { districts: ['浜のほう'] } }), OPEN)
    expect(shore.effect.districtJa).toBeNull()
    expect(
      await presetAnswer('土佐清水市の浜のほうで、バスが 1 路線だけの地区は？', OPEN),
    ).toBeNull()
    const missing = await answerBus(ask({ query: { districts: ['大浜のほう'] } }), OPEN)
    expect(textOf(missing)).toContain('「大浜のほう」は、')
  })

  it('まちの名前で始まる地区の名前（小川町の「小川町南」）は、そのままで当てる（「南原」まで当てない）', async () => {
    TOWNS.set(
      '11343',
      townRow({
        ...{ code: '11343', name: '小川町', label: '埼玉県小川町' },
        districts: ['小川町南', '南原'].map((district) => townDistrict({ district })),
      }),
    )
    const open = { openCode: '11343', onBusScreen: true }
    const answer = await answerBus(ask({ query: { districts: ['小川町南'] } }), open)
    expect(answer.effect.districtJa).toBe('小川町南')
  })

  it('まちと同じ名前の地区があれば、地区の名前の所のその名前は、地区', async () => {
    TOWNS.set(
      '11343',
      townRow({
        ...{ code: '11343', name: '小川町', label: '埼玉県小川町' },
        districts: ['小川町', '南原'].map((district) => townDistrict({ district })),
      }),
    )
    const open = { openCode: '11343', onBusScreen: true }
    const answer = await answerBus(ask({ query: { districts: ['小川町'] } }), open)
    expect(answer.effect.districtJa).toBe('小川町')
  })

  it('AI が、地区の名前の所にまち自身の名前を入れたら、まちの全体', async () => {
    const answer = await answerBus(ask({ query: { districts: ['土佐清水市'] } }), OPEN)
    expect(textOf(answer)).toContain('バスが 1 路線だけの地区は 3 か所')
  })

  it('AI が、まちの名前の所に「全国」「日本」と入れたら、全国の答え', async () => {
    for (const placeJa of ['全国', '日本', '日本全体']) {
      const answer = await answerBus(ask({ placeJa }), OPEN)
      expect(textOf(answer), placeJa).toContain('約 1,100 万人')
      expect(answer.effect.code, placeJa).toBeNull()
    }
    const future = await answerBus(ask({ placeJa: '日本', view: 'outlook' }), OPEN)
    expect(textOf(future)).toContain('2050 年には約 850 万人になる推計です')
  })

  it('名前の一部だけが当たるまちは、そのまちの数を答えずに、聞き返す', async () => {
    const answer = await answerBus(ask({ placeJa: '東町', view: 'outlook' }), NATION)
    expect(textOf(answer)).toBe(
      '「東町」という市区町村は見つかりませんでした。名前の似たまちは、熊本県玉東町です。地区の名前なら、市区町村の名前も一緒に入れてください（例：土佐清水市の中浜）。',
    )
    expect(answer).toMatchObject({ final: 'alone', effect: { code: null, panel: null } })
    expect(answer.effect.suggestionsJa).toEqual(['熊本県玉東町は、2050 年にはどうなる？'])
  })

  it('見つからない名前', async () => {
    const answer = await answerBus(ask({ placeJa: 'ほげ市' }), OPEN)
    expect(textOf(answer)).toContain('「ほげ市」という市区町村は見つかりませんでした。')
    expect(answer.effect.code).toBeNull()
  })

  it('まちの名前に続く地区の名前（「土佐清水市中浜」）は、その地区のこと。地図もそこへ寄せる', async () => {
    const answer = await answerBus(ask({ placeJa: '土佐清水市中浜' }), NATION)
    expect(answer.effect).toMatchObject({ code: '39209', districtJa: '中浜' })
    expect(textOf(answer)).toContain('中浜では')
  })

  it('地区がいくつもあるとき・名前で聞かれていないときは、1 つの地区へ寄せない', async () => {
    const two = await answerBus(ask({ query: { districts: ['中浜', '松尾'] } }), OPEN)
    expect(two.effect.districtJa).toBeNull()
    const only = await answerBus(ask({ query: { maxTrips: 5 } }), OPEN)
    expect(only.effect.districtJa).toBeNull()
  })
})

describe('ビューごとの答え', () => {
  it('下書きは表つきで、サーバの文のまま出す', async () => {
    const answer = await answerBus(ask({ view: 'draft', query: { maxTrips: 5 } }), OPEN)
    expect(answer.final).toBe('always')
    expect(answer.effect.panel).toMatchObject({ type: 'busDistricts', draft: true, total: 1 })
  })

  it('先の年は図つき・まち全体と国への届けは文だけ', async () => {
    const outlook = await answerBus(ask({ view: 'outlook', year: 2040 }), OPEN)
    expect(outlook.effect.panel?.type).toBe('trendChart')
    expect(textOf(outlook)).toContain('2040 年には')
    expect((await answerBus(ask({ view: 'overview' }), OPEN)).effect.panel).toBeNull()
    const official = await answerBus(ask({ view: 'official' }), OPEN)
    expect(official.effect.panel).toBeNull()
    expect(textOf(official)).toContain('要モニタリング地区は 1 地区')
    // 地区で区切った文が、「。。」や、句点の無い文にならない
    expect(textOf(official)).not.toContain('。。')
    expect(textOf(official).endsWith('。')).toBe(true)
  })

  it('先の年を、地区や条件を絞って聞かれたら、まち全体ではなく、絞った地区の数で答える', async () => {
    const one = await answerBus(ask({ view: 'outlook', query: { districts: ['中浜'] } }), OPEN)
    expect(textOf(one)).toContain('高知県土佐清水市の中浜で、')
    expect(textOf(one)).toContain('2025 年の 369 人から、2050 年には 145 人になる推計です')
    expect(one.effect).toMatchObject({ districtJa: '中浜', panel: { type: 'busDistricts' } })
    const top = await answerBus(ask({ view: 'outlook', query: { limit: 2 } }), OPEN)
    expect(textOf(top)).toContain('人の多い順に 2 地区に住む人は')
    const narrowed = ask({ view: 'outlook', year: 2040, query: { maxTrips: 5 } })
    expect(textOf(await answerBus(narrowed, OPEN))).toContain(
      '地区ごとの推計があるのは 2050 年だけなので、2050 年の数です。',
    )
  })

  it('まち全体を聞く形でも、地区や条件を言われていれば、その地区で答える', async () => {
    const answer = await answerBus(ask({ view: 'overview', placeJa: '東町' }), SHIMADA)
    expect(textOf(answer)).toContain('東町では、')
    expect(answer.effect.panel).toMatchObject({ type: 'busDistricts', total: 1 })
  })

  it('条件に合う地区が無ければ、表を出さない', async () => {
    const answer = await answerBus(ask({ query: { minPeople: 5_000 } }), OPEN)
    expect(answer.effect.panel).toBeNull()
    expect(textOf(answer)).toContain('見つかりませんでした')
  })

  it('1 路線だけの場所が無いまちでは、本数が「分からない」とは渡さない（無い所の本数を、調べ切れなかったように言わせない）', async () => {
    const { facts } = await answerBus(ask({ view: 'overview', placeJa: '高知市' }), NATION)
    expect(facts.filter(({ textJa }) => textJa.includes('本数'))).toEqual([])
  })

  it('バス停のデータがほとんど無いまちは、数より先に、そのことを言う', async () => {
    const [first = ''] = (await answerBus(ask({ placeJa: '島田市' }), NATION)).sentencesJa
    expect(first).toContain('データ')
    expect(first).not.toContain('地区は')
  })
})

describe('続けて聞ける候補', () => {
  const chips = async (over: Partial<BusAsk>, asker: BusAsker = OPEN) =>
    (await answerBus(ask(over), asker)).effect.suggestionsJa

  it('いま答えたものは出さない。下書きのあとは、同じ地区の一覧も出さない', async () => {
    expect(await chips({})).toEqual(
      (['draft', 'fewTrips', 'noSunday', 'over75'] as const).map((id) => busQuestionJa(id)),
    )
    expect(await chips({ view: 'draft' })).toEqual(
      (['fewTrips', 'noSunday', 'over75', 'outlook'] as const).map((id) => busQuestionJa(id)),
    )
    expect(await chips({ query: { sunday: 'none' } })).not.toContain(busQuestionJa('noSunday'))
    expect(await chips({ query: { order: 'trips' } })).not.toContain(busQuestionJa('fewTrips'))
    expect(await chips({ view: 'outlook' })).not.toContain(busQuestionJa('outlook'))
  })

  it('バスの画面ではまちが開くので名前を入れず、ふだんの地図では入れる', async () => {
    expect((await chips({}))[0]).toBe('国の調査の下調べ用に、候補の一覧を作って')
    expect((await chips({ placeJa: '土佐清水市' }, USUAL))[0]).toBe(
      '国の調査の下調べ用に、土佐清水市の候補の一覧を作って',
    )
  })

  it('1 路線だけの場所が無いまち・時刻表の無いまちでは、答えの無い質問を勧めない', async () => {
    expect(await chips({ placeJa: '高知市' })).toEqual([
      busQuestionJa('method'),
      busQuestionJa('nation'),
    ])
    TOWNS.set('39210', townRow({ code: '39210', oneTimed: 0, oneWeekday: null }))
    const untimed = await chips({}, { openCode: '39210', onBusScreen: true })
    expect(untimed).not.toContain(busQuestionJa('fewTrips'))
    expect(untimed).not.toContain(busQuestionJa('noSunday'))
  })

  it('まちを 2 つ答えたときも、候補は上限まで', async () => {
    const answers = await Promise.all([
      answerBus(ask({ placeJa: '土佐清水市' }), USUAL),
      answerBus(ask({ placeJa: '島田市' }), USUAL),
    ])
    const all = suggestionsFor(answers.map(({ effect }) => effect))
    expect(all).toHaveLength(MAX_ANSWER_SUGGESTIONS)
  })
})

describe('AI の入力の読み方', () => {
  const queryOf = (over: Partial<Parameters<typeof askOf>[0]>) =>
    askOf({ show: 'districts', ...over }, '中浜と全州は？').ask.query

  it('名前ではない言葉（全部・バス・空）は、言われていないのと同じ', () => {
    expect(queryOf({ districts: ['全部'], line: 'バス' })).toMatchObject({
      districts: undefined,
      line: undefined,
    })
    expect(queryOf({ districts: ['', '中浜', 'すべて'], line: '１路線' })).toMatchObject({
      districts: ['中浜'],
      line: undefined,
    })
    expect(queryOf({ districts: ['全州'], line: '東急バス' })).toMatchObject({
      districts: ['全州'],
      line: '東急バス',
    })
  })

  it('75 歳以上の割合を 0.5 と入れられたら、50% のこと', () => {
    expect(queryOf({ minOver75: 0.5 }).minOver75).toBe(50)
    expect(queryOf({ minOver75: 30 }).minOver75).toBe(30)
    expect(queryOf({ minOver75: 1 }).minOver75).toBe(1)
    expect(queryOf({ minOver75: 0 }).minOver75).toBe(0)
  })
})

describe('聞かれた地区の名前を、一覧の名前に合わせる', () => {
  const asked = (name: string, districts: readonly string[]): readonly string[] => {
    const row = townRow({ districts: districts.map((district) => townDistrict({ district })) })
    return districtsAskedOf([name], { row, municipality: municipalityOf(row) })
  }

  it('地形の言葉と、「の」のあとを外して当てる。1 字になるなら、外さない（「山の手」を、山のことにしない）', () => {
    expect(asked('蒜山高原', ['蒜山中福田原'])).toEqual(['蒜山'])
    expect(asked('祖谷のかずら橋', ['西祖谷山村善徳'])).toEqual(['祖谷'])
    expect(asked('山の手', ['山', '中浜'])).toEqual(['山の手'])
    expect(asked('島海岸', ['島', '中浜'])).toEqual(['島海岸'])
    // 当たらなければ、聞かれたまま
    expect(asked('足摺半島', ['中浜'])).toEqual(['足摺半島'])
  })
})

describe('予約制の乗り場や港が無いまち', () => {
  it('「0 人」と言わせず、見つかっていないと言う（公開データに無いだけかもしれない）', () => {
    const textsOf = (booked: number): string => {
      const byClass = { ...townRow().byClass, booked }
      return townFacts(municipalityOf(townRow({ byClass })))
        .map(({ textJa }) => textJa)
        .join('\n')
    }
    expect(textsOf(0)).toContain('予約制の交通の乗り場や船の港は、このまちでは見つかっていません')
    expect(textsOf(0)).not.toContain('定期船のある場所に住む人は 0 人')
    expect(textsOf(3_724)).toContain('予約制の乗り物か定期船のある場所に住む人は 3,724 人')
  })
})

describe('サーバの文で終わりにするか', () => {
  const answer = (final: BusAnswer['final']): BusAnswer => ({
    ...{ sentencesJa: [], notesJa: [], guideJa: null, english: '', facts: [], final },
    effect: { kind: 'bus', code: null, districtJa: null, panel: null, suggestionsJa: [] },
  })

  it('下書き・まちの聞き返しは終わり。ふつうの一覧は、AI が書く', () => {
    expect(isSettledBy([answer('always')], 1)).toBe(true)
    expect(isSettledBy([answer('alone')], 0)).toBe(true)
    expect(isSettledBy([answer('never')], 1)).toBe(false)
    expect(isSettledBy([], 0)).toBe(false)
  })

  it('まちを 2 つ聞かれたら、2 つとも調べるまで終わらない（浜松市だけで止まり、豊橋市が抜けた）', () => {
    expect(isSettledBy([answer('alone')], 2)).toBe(false)
    expect(isSettledBy([answer('always')], 2)).toBe(false)
    expect(isSettledBy([answer('always'), answer('always')], 2)).toBe(true)
    // 合計を 2 つ並べるのは、AI がまとめる
    expect(isSettledBy([answer('alone'), answer('alone')], 2)).toBe(false)
  })
})

describe('路線を聞かれたとき', () => {
  const line = (lineJa: string, placeJa: string | null = null, asker: BusAsker = OPEN) =>
    answerBusLine({ lineJa, placeJa }, asker)

  it('1 つに決まれば、沿線の人・この路線だけの所の人・本数と時間帯', async () => {
    const answer = await line('足摺線')
    expect(answer.sentencesJa).toEqual([
      '高知西南交通の「足摺線」の停留所から歩ける範囲に、10,044 人が住んでいます。',
      'そのうち 1,950 人の所は、駅が遠く、来るバスがこの路線だけです（19%）。',
      '平日は片道 9 本・土曜は 9 本・日曜は 8 本です。',
      '走っている時間帯は 6:15〜20:54 です。',
    ])
    expect(answer.effect.suggestionsJa[0]).toBe(busQuestionJa('districts'))
  })

  it('この路線だけの所が無ければ、0 人だと言う', async () => {
    const zero = lineRow({
      onlyByYear: [2025, 2050].map((year) => ({ year, people: 0, people75: 0 })),
    })
    db.transitLine.mockResolvedValue(zero)
    expect((await line('足摺線')).sentencesJa[1]).toContain('住む人は 0 人です')
  })

  it('番号の枝分かれのように、いくつも当たれば、並べて、どれか 1 つだけの所の人を言う', async () => {
    const answer = await line('王40')
    expect(textOf(answer)).toContain('「王40」に当たるのは 2 路線あります')
    expect(textOf(answer)).toContain(
      '高知県土佐清水市の中には、そのどれか 1 つだけが来る場所は見つかりません',
    )
    expect(answer.final).toBe('never')
  })

  it('当たる路線が少なければ、平日の本数も言う（時刻表の無い路線は、分からないと言う）', async () => {
    const timeless = { weekday: null, saturday: null, sunday: null, days: null }
    const lines = [
      townLine({ id: 'k1', name: '12循環' }),
      townLine({ id: 'k2', name: '12山手', ...timeless, source: 'national' as const }),
    ]
    const districts = [townDistrict({ lineId: 'k1' })]
    TOWNS.set('39999', townRow({ code: '39999', label: '高知県試験市', lines, districts }))
    const said = textOf(await line('12番', null, { openCode: '39999', onBusScreen: true }))
    expect(said).toContain(
      '「12番」に当たるのは 2 路線あります：高知西南交通「12循環」（平日は片道 9 本）・高知西南交通「12山手」（本数は分からない）。',
    )
  })

  it('番号で聞かれても探せる。番号がぴったりのものがあれば、聞き返さない', async () => {
    await line('王40甲系統')
    expect(db.transitLine).toHaveBeenLastCalledWith('ou400')
    expect(textOf(await line('40番'))).toContain('「40番」に当たるのは 2 路線あります')
    // 無い番号で、別の番号の路線を答えない
    expect(textOf(await line('4系統'))).toContain('「4系統」という名前の路線は見つかりません。')
  })

  it('見つからなければ、来る路線を並べる', async () => {
    const answer = await line('ない線')
    expect(textOf(answer)).toContain('「ない線」という名前の路線は見つかりません。')
    expect(textOf(answer)).toContain('「窪津線」')
  })

  it('政令指定都市の名前なら、全部の区から探す。この路線だけの所の人が多い区を開く', async () => {
    const answer = await line('安倍線', '静岡市', NATION)
    expect(db.transitLine).toHaveBeenCalledWith(ABE.id)
    expect(answer.final).toBe('never')
    expect(answer.effect.code).toBe('22101')
    // 区ごとの路線の名前がいくつも当たれば、並べる。無ければ、市の中に無いと言う
    expect(textOf(await line('循環', '静岡市', NATION))).toContain(
      '静岡市で「循環」に当たるのは 2 路線あります',
    )
    expect(textOf(await line('ない線', '静岡市', NATION))).toContain(
      '静岡市に来るバスの中に、「ない線」という名前の路線は見つかりません。',
    )
  })

  it('いくつかの区を通る路線の、この路線だけの所の人は、四捨五入する前の数を足す', async () => {
    TOWNS.set('22101', wardRow('22101', '葵区', 100.3)).set(
      '22102',
      wardRow('22102', '駿河区', 50.1),
    )
    // 「線」に当たるのは、2 つの区を通る安倍線（100.3 ＋ 50.1 人）と、清水区の 2 路線（703.039 ＋ 600.4 人）。
    // 路線ごとに丸めてから足すと、1,453 になる
    expect(textOf(await line('線', '静岡市', NATION))).toContain('合わせて 1,454 人です。')
    TOWNS.set('22101', wardRow('22101', '葵区', 14_904)).set('22102', wardRow('22102', '駿河区', 0))
  })

  it('都道府県の名前だけなら、市区町村を聞く（「見つかりませんでした」と言わない）', async () => {
    const answer = await line('安倍線', '静岡県', NATION)
    expect(textOf(answer)).toContain('路線は、市区町村の名前と一緒に聞いてください')
    expect(db.transitLine).not.toHaveBeenCalled()
  })

  it('開いているまちの地区の名前と一緒に聞かれたら、そのまちの路線', async () => {
    const answer = await line('足摺線', '中浜')
    expect(answer.effect.code).toBe('39209')
  })

  it('まちが分からなければ、路線を全国から探さずに、まちを聞く', async () => {
    expect(textOf(await line('1 番', null, NATION))).toContain('どのまちのことですか？')
    expect(textOf(await line('1 番', '府中市', NATION))).toContain('どちらのことですか？')
    expect(textOf(await line('1 番', 'ほげ市', NATION))).toContain('見つかりませんでした')
    expect(db.transitLine).not.toHaveBeenCalled()
  })
})

describe('決まった質問（AI を使わない）', () => {
  it('どのボタンにも、まちを開いていても全国でも、答えがある', async () => {
    for (const id of BUS_PRESET_IDS) {
      for (const asker of [OPEN, NATION]) {
        const answer = await presetAnswer(busQuestionJa(id), asker)
        expect(answer?.sentencesJa.length ?? 0, `${id} ${asker.openCode}`).toBeGreaterThan(0)
      }
    }
  })

  it('「2050 年にはどうなる？」は、まちを開いていなければ全国のこと', async () => {
    const nation = await presetAnswer(busQuestionJa('outlook'), NATION)
    expect(nation?.sentencesJa[0]).toContain('全国で')
    const town = await presetAnswer(busQuestionJa('outlook'), OPEN)
    expect(town?.sentencesJa[0]).toContain('高知県土佐清水市の')
    const named = await presetAnswer(busQuestionJa('outlook', '島田市'), NATION)
    expect(named?.effect.code).toBe('22209')
  })

  it('並べ方・日曜の質問は、その条件の一覧', async () => {
    const orderOf = async (id: 'fewTrips' | 'over75' | 'noSunday') => {
      const panel = (await presetAnswer(busQuestionJa(id), OPEN))?.effect.panel
      return panel?.type === 'busDistricts' ? panel.orderJa : null
    }
    expect(await orderOf('fewTrips')).toBe('平日の本数の少ない順')
    expect(await orderOf('over75')).toBe('75 歳以上の割合の高い順')
    // 見本のまちには、日曜に来ない地区が無い
    expect(await orderOf('noSunday')).toBeNull()
  })

  it('まちの名前の所に、まちと地区の名前のほかの言葉があれば、決まった質問にしない（AI が読む）', async () => {
    const others = [
      '日本は、2050 年にはどうなる？',
      '島田市と藤枝市で、日曜に 1 本も来ない地区は？',
      '国の調査の下調べ用に、島田市の平日 5 本以下の地区の候補の一覧を作って',
      '島田市の人口は、2050 年にはどうなる？',
      '島田市のほかの地区は、2050 年にはどうなる？',
      // 一覧に無い地区（駅の近くなど）かもしれないが、地区の名前とは言い切れない
      '島田市ほげ町で、バスが 1 路線だけの地区は？',
    ]
    for (const text of others) expect(await presetAnswer(text, OPEN), text).toBeNull()
  })

  it('AI が、並べたまちを 1 つの名前として渡しても、2 つ目を地区の名前にしない', async () => {
    const answer = await answerBus(ask({ placeJa: '島田市と藤枝市' }), NATION)
    expect(textOf(answer)).toBe(
      'まちごとに、1 つずつ見られます（静岡県島田市・静岡県藤枝市）。どのまちから見ますか？',
    )
    expect(answer.effect.suggestionsJa).toHaveLength(2)
  })

  it('「島田市内」・「このまち」・地区の名前は、決まった質問のまま答える', async () => {
    const inside = await presetAnswer('島田市内で、日曜に 1 本も来ない地区は？', NATION)
    expect(inside?.effect.code).toBe('22209')
    expect(inside && textOf(inside)).toContain('条件（日曜に 1 本も来ない）に合う地区は 2 か所')
    const here = await presetAnswer('このまちは、2050 年にはどうなる？', OPEN)
    expect(here?.sentencesJa[0]).toContain('高知県土佐清水市の、')
    expect(await presetAnswer('このまちは、2050 年にはどうなる？', NATION)).toBeNull()
    const district = await presetAnswer('東町は、2050 年にはどうなる？', SHIMADA)
    expect(district?.effect).toMatchObject({ code: '22209', districtJa: '東町' })
    expect(district && textOf(district)).toContain('静岡県島田市の東町で、')
    const draft = await presetAnswer(busQuestionJa('draft', '東町'), SHIMADA)
    expect(draft?.sentencesJa.join('')).toContain('条件（地区の名前が「東町」）に合うのは、1 地区')
  })

  it('開いていないときの「東町は、…」は、似た名前のまち（玉東町）の答えにしない', async () => {
    expect(await presetAnswer('東町は、2050 年にはどうなる？', NATION)).toBeNull()
  })

  it('同じ名前のまちがいくつもあるときと、政令指定都市は、AI を使わずに、聞き返すか合計を言う', async () => {
    const which = await presetAnswer(busQuestionJa('outlook', '府中市'), NATION)
    expect(which && textOf(which)).toContain('どちらのことですか？')
    const city = await presetAnswer(busQuestionJa('districts', '横浜市'), NATION)
    expect(city && textOf(city)).toContain('横浜市の全体では')
  })

  it('まちの一覧を読めなければ、決まった質問とは数えない（AI の回数の上限で守る）', async () => {
    const counted = (text: string) => isPresetQuestion(text, {})
    expect(await counted(busQuestionJa('outlook', '島田市'))).toBe(true)
    clearMunicipalityCache()
    db.transitMunicipalityList.mockRejectedValue(new Error('読めない'))
    expect(await counted(busQuestionJa('outlook', '島田市'))).toBe(false)
    expect(await counted(busQuestionJa('outlook'))).toBe(true)
  })

  it('開いているまちの地区の質問も、AI の回数に数えない。駅を選んでいるあいだは、まだ決められないので数える', async () => {
    const question = '東町は、2050 年にはどうなる？'
    const bus = { municipality: '22209' }
    expect(await isPresetQuestion(question, { bus })).toBe(true)
    expect(await isPresetQuestion(question, {})).toBe(false)
    expect(await isPresetQuestion(question, { bus, selectedGrp: '島田#0' })).toBe(false)
  })

  it('決まった質問と数えたもの（AI の回数に数えない）には、いつも AI なしで答えられる', async () => {
    const texts = ['東町', '小川町', '島田市', '島田市東町', '府中市', '静岡市', 'このまち', 'ほげ']
    const situations = [
      { given: { bus: { municipality: '22209' } }, asker: SHIMADA },
      // 駅を選んでいれば、「このまち」は駅のあるまち（数えるときは、まだ分からない）
      { given: { bus: { municipality: '22209' }, selectedGrp: '藤枝#0' }, asker: OPEN },
      { given: {}, asker: NATION },
    ]
    for (const { given, asker } of situations) {
      for (const text of texts.map((name) => busQuestionJa('over75', name))) {
        if (!(await isPresetQuestion(text, given))) continue
        expect(await presetAnswer(text, asker), `${text} ${asker.openCode}`).not.toBeNull()
      }
    }
  })

  it('数え方と全国の答えのあとの候補は、まちを開いていれば、そのまちのこと', async () => {
    const open = await presetAnswer(busQuestionJa('method'), OPEN)
    expect(open?.effect.suggestionsJa).toEqual(
      (['districts', 'draft', 'fewTrips', 'noSunday'] as const).map((id) => busQuestionJa(id)),
    )
    const nation = await presetAnswer(busQuestionJa('method'), NATION)
    expect(nation?.effect.suggestionsJa).toContain(busQuestionJa('nation'))
    expect(nation?.effect.suggestionsJa).not.toContain(busQuestionJa('method'))
  })
})

describe('AI が止まっているとき', () => {
  it('質問の言葉から、まちと聞いていそうなことを読んで、データの答えを出す', async () => {
    const draft = await fallbackAnswer('島田市の候補を 5 つに絞ってリストにして', NATION, true)
    expect(draft.effect).toMatchObject({ code: '22209', panel: { draft: true } })
    expect(draft.sentencesJa[0]).toContain('いま、AI が答えられません')
    const future = await fallbackAnswer('この先どうなっていくの？', OPEN, true)
    expect(future.effect.panel?.type).toBe('trendChart')
    const plain = await fallbackAnswer('どこがいちばん大変？', OPEN, true)
    expect(plain.effect.panel).toMatchObject({ type: 'busDistricts', draft: false })
  })

  it('まちが分からなければ、AI を使わずに答えられる質問を勧める', async () => {
    const answer = await fallbackAnswer('担当の人はだれ？', NATION, true)
    expect(textOf(answer)).toContain('AI を使わずにすぐ出せます')
    for (const chip of answer.effect.suggestionsJa) {
      expect(await knownPresetOf(chip, null), chip).not.toBeNull()
    }
  })

  it.each([
    'どうやって数えたの？駅から何キロまで？',
    '駅から何ｍまでが「近い」なの？',
    '「遠い」の基準は？',
    '島田市では、どのように計算していますか',
  ])('数え方を聞かれたら、まちの数ではなく、数え方を答える：%s', async (question) => {
    for (const busy of [true, false]) {
      const answer = await fallbackAnswer(question, OPEN, busy)
      expect(answer.sentencesJa[0]).toContain('代わりに、分かることをお答えします。')
      expect(answer.sentencesJa.slice(1)).toEqual(METHOD_ANSWER_JA)
      expect(answer.effect).toMatchObject({ code: null, panel: null })
    }
  })

  it('数え方の言葉に似ていても、まちのことを聞かれたら、まちの答え', async () => {
    for (const question of ['何名くらい住んでる？', 'どうやって国に届けるの？', '何もない所は？']) {
      const answer = await fallbackAnswer(question, OPEN, false)
      expect(textOf(answer), question).not.toContain('分かることをお答えします')
    }
  })

  it('選んでいる場所に来るバスを聞かれたら、まち全体ではなく、その場所のことを答える', async () => {
    const lines = Array.from({ length: 8 }, (_, index) =>
      pointLine({ id: `h${index}`, name: `${index}線` }),
    )
    const cell = { kind: 'rail' as const, lines: 8, booked: false, inhabited: true }
    const facts = pointFacts(pointOf(138.17, 34.83, pointRow({ cell, lines })))
    const here = [{ nameJa: '島田駅（静岡県島田市）', facts }]
    for (const question of ['ここに来るバスは？', 'この駅は何路線？', '平日は何本来る？']) {
      const answer = await fallbackAnswer(question, NATION, true, here)
      expect(answer.sentencesJa.slice(1), question).toEqual([
        '島田駅（静岡県島田市）：駅の近くです。歩いて行けるバス停には、平日に 8 路線が来ます。',
        '来るのは、高知西南交通「0線」・高知西南交通「1線」・高知西南交通「2線」・高知西南交通「3線」・高知西南交通「4線」・高知西南交通「5線」などです。',
      ])
    }
    // まちの地区や、よく聞かれることの話なら、場所の答えにしない
    const town = await fallbackAnswer('島田市の候補の一覧を作って', NATION, true, here)
    expect(town.effect.panel).toMatchObject({ type: 'busDistricts', draft: true })
    const future = await fallbackAnswer('2050 年、この駅のまちはどうなる？', SHIMADA, true, here)
    expect(future.effect.panel?.type).toBe('trendChart')
    const plan = await fallbackAnswer('このバスは廃止されるの？', NATION, true, here)
    expect(textOf(plan)).toContain('廃止や減便の予定は、このデータでは分かりません。')
  })

  it('画面の例のような、決まった言い方の条件は読んで絞る', async () => {
    const few = await fallbackAnswer('平日 5 本以下の地区だけで、候補の一覧を作って', OPEN, true)
    expect(textOf(few)).toContain('代わりに、データから作った答えをお見せします。')
    expect(textOf(few)).toContain('条件（平日の本数が片道 5 本以下）に合うのは、1 地区')
    expect(few.effect.panel).toMatchObject({
      draft: true,
      conditionsJa: '平日の本数が片道 5 本以下',
    })
    const top = await fallbackAnswer('人の多い順に 2 地区だけで、候補の一覧を作って', OPEN, true)
    expect(top.effect.panel).toMatchObject({ total: 3, listed: 2 })
  })

  it.each([
    ['75 歳以上が半分以上の地区だけで、候補の一覧を作って', { minOver75: 50 }],
    ['75 歳以上が 3 割以上の地区を教えて', { minOver75: 30 }],
    ['75 歳以上の割合が 40% 以上の地区は？', { minOver75: 40 }],
    ['1,000 人以上が住む地区は？', { minPeople: 1_000 }],
    ['50 人以下の地区は？', { maxPeople: 50 }],
    ['100 人未満の地区だけ見せて', { maxPeople: 99 }],
    ['平日 10 本以上の地区は？', { minTrips: 10 }],
    ['日曜に来ない地区は？', { sunday: 'none' }],
    ['日曜も来る地区は？', { sunday: 'some' }],
    ['平日 3 本以下で、100 人以上の地区の一覧', { maxTrips: 3, minPeople: 100 }],
    ['上位 3 つの地区', { limit: 3 }],
    ['候補の一覧を作って', {}],
    // 読めない言葉が 1 つでも残れば、何も読まない
    ['平日 5 本以下で、坂の多い地区は？', null],
    ['平日 5 本より少ない地区は？', null],
  ])('決まりで読める言い方：%s', (question, query) => {
    expect(spokenQueryOf(question, [])).toEqual(query)
  })

  it('条件を読み切れなければ、絞っていないと言う（聞かれた条件で絞ったように見せない）', async () => {
    const unread = '条件では絞らずに、まち全体のことをお見せします。'
    for (const text of ['平日 5 本以下で、病院に近い地区だけの候補', 'どこがいちばん大変？']) {
      const answer = await fallbackAnswer(text, OPEN, true)
      expect(textOf(answer), text).toContain(unread)
      expect(answer.effect.panel, text).toMatchObject({ conditionsJa: null })
    }
    expect(textOf(await fallbackAnswer('候補の一覧を作って', OPEN, true))).not.toContain(unread)
  })

  it('開いているまちの地区の名前が出てくれば、その地区のことを答える', async () => {
    const answer = await fallbackAnswer('東町のバスは、なんで 1 日 9 本なの？', SHIMADA, true)
    expect(textOf(answer)).toContain('代わりに、「東町」について、データから答えます。')
    expect(textOf(answer)).toContain('東町では、')
    expect(answer.effect).toMatchObject({ code: '22209', districtJa: '東町' })
    // よその同じ名前のまち（埼玉県小川町）へ行かない。まち全体のこととも言わない
    const ogawa = await fallbackAnswer('小川町のバスは少ない？', SHIMADA, true)
    expect(ogawa.effect).toMatchObject({ code: '22209', districtJa: '小川町' })
    expect(textOf(ogawa)).toContain('代わりに、「小川町」について、データから答えます。')
  })

  it('市や県のときも、条件を黙って落とさない', async () => {
    const sunday = await fallbackAnswer('静岡市で、日曜に来ない地区は？', NATION, true)
    expect(textOf(sunday)).toContain('条件（日曜に 1 本も来ない）に合う地区は、区ごとに')
    expect(sunday.effect.suggestionsJa[0]).toBe(busQuestionJa('noSunday', '静岡市葵区'))
    const steep = await fallbackAnswer('静岡市で、坂の多い地区は？', NATION, true)
    expect(textOf(steep)).toContain('質問の条件では絞らずに、全体のことをお見せします。')
    const plain = await fallbackAnswer('静岡市の地区の一覧を見せて', NATION, true)
    expect(textOf(plain)).not.toContain('絞らずに')
  })

  it('まちを 2 つ聞かれたら、1 つだけを黙って答えず、1 つずつ聞いてもらう', async () => {
    const answer = await fallbackAnswer('島田市と藤枝市の候補をくらべて', NATION, true)
    expect(textOf(answer)).toContain('まちを 1 つずつなら')
    expect(answer.effect.suggestionsJa).toEqual(
      ['島田市', '藤枝市'].map((name) => busQuestionJa('draft', name)),
    )
  })

  it('AI の文を出せなかったときは、AI が止まっているとは言わない', async () => {
    const answer = await fallbackAnswer('75 歳以上は？', OPEN, false)
    expect(answer.sentencesJa[0]).toContain('うまく答えられませんでした')
    expect(textOf(answer)).not.toContain('いま、AI が答えられません')
  })
})

describe('AI に渡す値', () => {
  it('絞った地区の中での「いちばん」も渡す（AI がそう言っても、誤りにしない）', async () => {
    const { facts } = await answerBus(ask({ query: { districts: ['中浜', '松尾'] } }), OPEN)
    const said = (answer: string) =>
      checkAnswer({ answer, question: '', facts, language: 'ja' }).map(({ kind }) => kind)
    expect(said('この中でいちばん多い地区は、中浜の 369 人です。')).toEqual([])
    expect(said('この中でいちばん多い地区は、松尾の 232 人です。')).toEqual(['leader'])
  })
})

describe('条件に合う地区が無いときの、名前で聞かれた地区と路線', () => {
  it('その地区と路線の値も渡す（サーバの文が言う「日曜は来ない」を、値に無いことにしない）', async () => {
    const lines = [townLine({ saturday: 9, sunday: 0 })]
    TOWNS.set('39213', townRow({ code: '39213', lines, districts: [townDistrict({ sunday: 0 })] }))
    const open = { openCode: '39213', onBusScreen: true }
    for (const query of [
      { line: '足摺線', maxTrips: 1 },
      { districts: ['中浜'], maxTrips: 1 },
    ]) {
      const answer = await answerBus(ask({ query }), open)
      expect(textOf(answer)).toContain('日曜は来ない')
      const said = { question: '', facts: answer.facts, language: 'ja' as const }
      expect(checkAnswer({ ...said, answer: textOf(answer) })).toEqual([])
      expect(
        checkAnswer({ ...said, answer: '足摺線は、日曜も来ます。' }).map(({ kind }) => kind),
      ).toEqual(['service'])
    }
  })
})

describe('地区の一部の人だけを数えた地区', () => {
  const mixed = { code: '39212', name: '大月町', label: '高知県大月町' }
  const open = { openCode: '39212', onBusScreen: true }

  beforeEach(() => {
    TOWNS.set(
      '39212',
      townRow({
        ...mixed,
        districts: [
          townDistrict({ district: '中津川', lineId: KUBOTSU.id, people: 448, sunday: 0 }),
          townDistrict({ district: '中津川', people: 5_114 }),
          townDistrict({ district: '中浜', lineId: KUBOTSU.id, people: 100, sunday: 0 }),
        ],
      }),
    )
  })

  it('AI には、一部の人の数と、地区の全部の両方を渡す', async () => {
    const { facts } = await answerBus(ask({ query: { sunday: 'none' } }), open)
    const rows = facts.filter(({ subjectJa }) => subjectJa === '中津川')
    expect(rows.map(({ textJa }) => textJa.split('（')[0])).toEqual([
      '条件に合う路線の来る所の人は、5,562 人のうち 448 人',
      '住んでいる人 5,562 人',
    ])
    // 一部の人の行に書いてある、地区の全部の人の数は、そのまま言ってよい
    const only = rows.slice(0, 1)
    const answer = '中津川の、1 路線だけの場所に住む人は 5,562 人です。'
    const said = { answer, question: 'バスが 1 路線だけの地区は？', language: 'ja' as const }
    expect(
      checkAnswer({ ...said, facts: only }).filter(({ detail }) => detail.includes('5,562')),
    ).toEqual([])
  })

  it('一部の人の数を、地区の全部の人のように言えば止める', async () => {
    const question = '日曜に 1 本も来ない地区は？'
    const { facts } = await answerBus(ask({ query: { sunday: 'none' } }), open)
    const said = (answer: string) =>
      checkAnswer({ answer, question, facts, language: 'ja' }).map(({ kind }) => kind)
    expect(said('中津川に住んでいる人は 448 人です。')).toEqual(['set'])
    expect(said('中津川には、日曜にバスが来ません。')).toEqual(['service'])
    expect(said('中津川に来るのは、窪津線だけです。')).toEqual(['line'])
    expect(said('中津川では、5,562 人のうち 448 人の所に、日曜のバスが来ません。')).toEqual([])
    expect(said('中津川に住んでいる人は 5,562 人です。')).toEqual([])
    // 一部の所の 75 歳以上（168 人）も、地区の全部（337 人）のようには言えない
    expect(said('中津川の 75 歳以上は 168 人です。')).toEqual(['set'])
    expect(said('中津川の 75 歳以上は 337 人です。')).toEqual([])
    expect(said('中浜に住んでいる人は 100 人です。')).toEqual([])
  })
})

describe('サーバの英語の文', () => {
  it('割合の「1% 未満」も、英語で言う', async () => {
    TOWNS.set('39211', townRow({ code: '39211', oneByYear: years(30, 10) }))
    const { english } = await answerBus(ask(), { openCode: '39211', onBusScreen: true })
    expect(english).toContain('less than 1% of the population')
    expect(english).not.toMatch(/未満|以上/)
  })
})

describe('サーバの文は、自分の照合を通る', () => {
  const nation = nationOf(overviewRow())
  const always = [...knowledgeFacts(nation), ...nationFacts(nation)]
  /** AI がサーバの文をそのまま書いたときに、合わないと言われるもの。 */
  const rejected = (answer: BusAnswer, question = '') => [
    ...checkAnswer({
      ...{ answer: textOf(answer), question, language: 'ja' as const },
      facts: [...always, ...answer.facts],
    }),
    ...checkAnswer({
      ...{ answer: answer.english, question, language: 'en' as const },
      facts: [...always, ...answer.facts],
    }),
  ]

  it('どのビュー・条件・並べ方でも', async () => {
    const asks: Partial<BusAsk>[] = [
      {},
      { view: 'draft' },
      { view: 'draft', query: { maxTrips: 5, limit: 1 } },
      { view: 'outlook' },
      { view: 'outlook', year: 2043 },
      { view: 'overview' },
      { view: 'official' },
      { query: { order: 'over75' } },
      { query: { order: 'trips' } },
      { query: { order: 'mostTrips' } },
      { query: { order: 'future' } },
      { query: { order: 'flood' } },
      { query: { districts: ['中浜'] } },
      { query: { districts: ['中浜', '松尾'] } },
      { query: { line: '足摺線' } },
      { query: { minPeople: 300, limit: 1 } },
      { query: { minPeople: 9_999 } },
      { placeJa: '高知市' },
      { placeJa: '島田市' },
      { placeJa: '横浜市' },
      { placeJa: '高知県' },
    ]
    for (const over of asks) {
      expect(rejected(await answerBus(ask(over), OPEN)), JSON.stringify(over)).toEqual([])
    }
  })

  it('数え方の知識も（AI は、この文を写して答える）', () => {
    for (const { textJa } of always) {
      const found = checkAnswer({ answer: textJa, question: '', facts: always, language: 'ja' })
      expect(found, textJa).toEqual([])
    }
  })

  it('路線や地区の名前に、使わない言葉・書き損じに見える字・数字が入っていても', async () => {
    const lines = ['廃止代替路線', 'しののめ号', '利用者連絡バス', '王４０甲'].map((name, index) =>
      townLine({ id: `odd${index}`, operator: '大台町', name }),
    )
    const names = ['高城町四家みのの', '台高町', '南', '落合']
    const odd = townRow({
      ...{ code: '24443', name: '大台町', label: '三重県大台町', lines },
      districts: names.map((district, index) =>
        townDistrict({ district, lineId: `odd${index}`, people: 300 - index * 50 }),
      ),
    })
    TOWNS.set('24443', odd)
    const asker = { openCode: '24443', onBusScreen: true }
    for (const query of [{}, { order: 'over75' as const }, { districts: [...names] }]) {
      for (const view of ['districts', 'draft'] as const) {
        expect(rejected(await answerBus(ask({ view, query }), asker)), view).toEqual([])
      }
    }
    for (const district of names) {
      const one = await answerBus(ask({ query: { districts: [district] } }), asker)
      expect(rejected(one), district).toEqual([])
    }
  })

  it('決まった質問・路線の答えでも', async () => {
    for (const id of BUS_PRESET_IDS) {
      for (const asker of [OPEN, NATION]) {
        const question = busQuestionJa(id)
        const answer = await presetAnswer(question, asker)
        if (answer === null) throw new Error(`答えが無い: ${id}`)
        expect(rejected(answer, question), `${id} ${asker.openCode}`).toEqual([])
      }
    }
    for (const lineJa of ['足摺線', '王40', 'ない線']) {
      const answer = await answerBusLine({ lineJa, placeJa: null }, OPEN)
      expect(rejected(answer, `${lineJa}は？`), lineJa).toEqual([])
    }
  })

  it('路線を並べて聞き返すときは、6 つまで（照合が許す、並べてよい数と同じ）', async () => {
    const wards = ['星丘', '平針', '金山', '徳重', '八事', '原', '鳴子', '植田']
    const lines = wards.map((ward, index) => townLine({ id: `n${index}`, name: `${ward}１２` }))
    const districts = [townDistrict({ lineId: 'n0' })]
    TOWNS.set(
      '23116',
      townRow({ code: '23116', name: '天白区', label: '愛知県天白区', lines, districts }),
    )
    const asker = { openCode: '23116', onBusScreen: true }
    for (const lineJa of ['12番', 'ない線']) {
      const answer = await answerBusLine({ lineJa, placeJa: null }, asker)
      const [, listed = ''] = /(「星丘１２」.*?)ほか/.exec(textOf(answer)) ?? []
      expect(listed.match(/「/g), lineJa).toHaveLength(6)
      expect(rejected(answer, `${lineJa}は？`), lineJa).toEqual([])
    }
  })
})

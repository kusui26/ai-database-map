/**
 * バスの質問 1 つに、サーバが作る答え（`src/ai/bus/{answer,line-answer,place-answer,presets,fallback,suggestions,english}.ts`・2027-01-01・
 * PR-4・`docs/transit_data.md` §12.3）。DB のラッパだけを差し替える。
 *
 * 見ること：まちの決め方（1 つ・合計・いくつも・見つからない・言われていない）／ビューごとの文・表・地図の操作／続けて聞ける候補／決まった
 * 質問（AI を使わない）／AI が止まっているとき。そして、**サーバの文は、どれも自分の照合を通る**——通らないと、AI がその文をそのまま書いた
 * だけで「誤り」になり、出せない。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { answerBus, type BusAnswer, type BusAsk, type BusAsker, isSettledBy } from '@/ai/bus/answer'
import { checkAnswer } from '@/ai/bus/check'
import { nationFacts } from '@/ai/bus/facts'
import { fallbackAnswer } from '@/ai/bus/fallback'
import { knowledgeFacts } from '@/ai/bus/knowledge'
import { answerBusLine } from '@/ai/bus/line-answer'
import { knownPresetOf, presetAnswer } from '@/ai/bus/presets'
import { isPresetQuestion } from '@/ai/bus/receive'
import { suggestionsFor } from '@/ai/assemble'
import { nationOf } from '@/domain/transit/nation'
import { BUS_PRESET_IDS, busQuestionJa } from '@/shared/bus-questions'
import { MAX_ANSWER_SUGGESTIONS } from '@/shared/suggestions'
import {
  KUBOTSU,
  lineRow,
  overviewRow,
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
  listed('39201', '高知県', '高知市', 320_000, 27_003),
  listed('39209', '高知県', '土佐清水市', 10_962.4, 1_303.4),
  ...['鶴見区', '神奈川区', '西区', '中区', '南区', '港北区', '戸塚区'].map((ward, index) =>
    listed(String(14_101 + index), '神奈川県', `横浜市${ward}`, 200_000 + index, 100),
  ),
]

/** 同じ番号の枝分かれのある路線（王40甲・王40丙）と、路線の無いまち。 */
const BRANCHES = ['王４０甲', '王４０丙'].map((name, index) =>
  townLine({ id: `ou40${index}`, operator: '都営バス', name, onePeople: 0 }),
)
const TOWNS = new Map([
  ['39209', townRow({ lines: [KUBOTSU, townLine(), ...BRANCHES] })],
  ['22209', townRow({ code: '22209', name: '島田市', label: '静岡県島田市', fewStops: true })],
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

  it('条件に合う地区が無ければ、表を出さない', async () => {
    const answer = await answerBus(ask({ query: { minPeople: 5_000 } }), OPEN)
    expect(answer.effect.panel).toBeNull()
    expect(textOf(answer)).toContain('見つかりませんでした')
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

describe('サーバの文で終わりにするか', () => {
  const answer = (final: BusAnswer['final']): BusAnswer => ({
    ...{ sentencesJa: [], english: '', facts: [], final },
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
    expect(textOf(answer)).toContain('住んでいる人は 0 人です（沿線のどの場所にも')
    expect(answer.final).toBe('never')
  })

  it('見つからなければ、来る路線を並べる', async () => {
    const answer = await line('ない線')
    expect(textOf(answer)).toContain('「ない線」という名前の路線は見つかりません。')
    expect(textOf(answer)).toContain('「窪津線」')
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

  it('まちの名前の所が、知っているまちでなければ、決まった質問にしない（AI が読む）', async () => {
    for (const text of ['このまちは、2050 年にはどうなる？', '日本は、2050 年にはどうなる？']) {
      expect(await knownPresetOf(text), text).toBeNull()
      expect(await presetAnswer(text, OPEN), text).toBeNull()
    }
    expect(await knownPresetOf(busQuestionJa('outlook', '府中市'))).toEqual({
      id: 'outlook',
      placeJa: '府中市',
    })
  })

  it('まちの一覧を読めなければ、決まった質問とは数えない（AI の回数の上限で守る）', async () => {
    expect(await isPresetQuestion(busQuestionJa('outlook', '島田市'))).toBe(true)
    clearMunicipalityCache()
    db.transitMunicipalityList.mockRejectedValue(new Error('読めない'))
    expect(await isPresetQuestion(busQuestionJa('outlook', '島田市'))).toBe(false)
    expect(await isPresetQuestion(busQuestionJa('outlook'))).toBe(true)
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
    const answer = await fallbackAnswer('どのくらい不便なの？', NATION, true)
    expect(textOf(answer)).toContain('AI を使わずにすぐ出せます')
    for (const chip of answer.effect.suggestionsJa) {
      expect(await knownPresetOf(chip), chip).not.toBeNull()
    }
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
})

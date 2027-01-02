/**
 * バスの答えの照合のうち、曜日（`src/ai/bus/check-numbers.ts`）と、数でない主張（`src/ai/bus/check-claims.ts`）（2027-01-01・PR-4・
 * `docs/transit_data.md` §12.4）。
 *
 * どれも、**数字はすべて渡した値にあるのに、言っていることが誤り**の文：平日の本数を日曜の本数と言う・減るのに「増える」と言う・その地区に
 * 来ない路線を言う・日曜に来るのに「来ません」と言う。はっきり逆だと言えない文は止めない（止めると、正しい答えまで出せなくなる）。
 */

import { describe, expect, it } from 'vitest'
import { checkAnswer } from '@/ai/bus/check'
import {
  districtFacts,
  type FactLine,
  generalFacts,
  leaderFacts,
  lineFacts,
  namesOfTown,
  nationFacts,
  ofTown,
  overviewFacts,
  withNames,
  yearFacts,
} from '@/ai/bus/facts'
import { type CheckInput } from '@/ai/bus/violation'
import { lineOf } from '@/domain/transit/line'
import { municipalityOf } from '@/domain/transit/municipality'
import { nationOf } from '@/domain/transit/nation'
import { KUBOTSU, lineRow, overviewRow, townDistrict, townLine, townRow } from './fixtures/transit'

/** 平日しか走らない路線・時刻表の無い路線。 */
const WEEKDAYS = townLine({ id: 'weekdays', name: '山手循環', saturday: 0, sunday: 0 })
const UNTIMED = townLine({
  ...{ id: 'untimed', name: '西回り', source: 'national' },
  ...{ weekday: null, saturday: null, sunday: null, days: null },
})

/** 75 歳以上の少ない地区（松尾が、いちばん割合の高い地区のまま）。 */
const few = (over: Parameters<typeof townDistrict>[0]) => townDistrict({ people75: 9, ...over })

const base = townRow()
const TOWN = municipalityOf(
  townRow({
    lines: [...base.lines, WEEKDAYS, UNTIMED],
    districts: [
      ...base.districts,
      few({ district: '山手', lineId: 'weekdays', people: 90, saturday: 0, sunday: 0 }),
      few({
        ...{ district: '西町', lineId: 'untimed', people: 80 },
        ...{ weekday: null, saturday: null, sunday: null },
      }),
      // 場所によって、日曜も来る足摺線か、来ない山手循環
      few({ district: '足摺岬', people: 60 }),
      few({ district: '足摺岬', lineId: 'weekdays', people: 50, saturday: 0, sunday: 0 }),
    ],
  }),
)

/** AI に渡す値（`answer.ts` と同じ組み立て）。 */
const FACTS: readonly FactLine[] = ofTown(
  TOWN.nameJa,
  withNames(namesOfTown(TOWN), [
    ...generalFacts(TOWN.summaryJa),
    ...overviewFacts(TOWN),
    ...leaderFacts(TOWN.districts),
    ...yearFacts(TOWN.oneLine.byYear),
    ...districtFacts(TOWN.districts),
  ]),
)

const kinds = (answer: string, over: Partial<CheckInput> = {}): string[] =>
  checkAnswer({ answer, question: '', facts: FACTS, language: 'ja', ...over }).map(
    ({ kind }) => kind,
  )

describe('曜日と本数', () => {
  it('言った曜日の本数なら通し、別の曜日の本数なら止める', () => {
    expect(kinds('中浜の足摺線は、平日は片道 9 本、日曜は 8 本です。')).toEqual([])
    expect(kinds('中浜の足摺線は、日曜は片道 9 本です。')).toEqual(['day'])
    expect(kinds('中浜の足摺線は、平日は片道 8 本です。')).toEqual(['day'])
    // 曜日を言わなければ、見ない
    expect(kinds('中浜の足摺線は、片道 9 本です。')).toEqual([])
  })

  it('曜日を 2 つ言ったら、どちらの値でもなければならない', () => {
    expect(kinds('中浜は、平日も土曜も片道 9 本です。')).toEqual([])
    expect(kinds('中浜は、平日も日曜も片道 9 本です。')).toEqual(['day'])
    // 窪津線は、平日も土日も 5 本
    expect(kinds('グリーンハイツは、平日も土日も片道 5 本です。')).toEqual([])
  })

  it('数のうしろで曜日を言う形（かっこ・英語）', () => {
    expect(kinds('中浜は、片道 9 本（平日）・8 本（日曜）です。')).toEqual([])
    expect(kinds('中浜は、片道 8 本（平日）・9 本（日曜）です。')).toEqual(['day', 'day'])
    const english = { language: 'en' as const }
    expect(kinds('中浜 has 9 trips on weekdays and 8 trips on Sundays.', english)).toEqual([])
    expect(kinds('On Sundays, 中浜 has 8 trips.', english)).toEqual([])
    expect(kinds('中浜 has 9 trips on Sundays.', english)).toEqual(['day'])
  })

  it('人の数は、「日曜に来ない所に住む人」と言ったときだけ', () => {
    expect(kinds('日曜も来る中浜には、369 人が住んでいます。')).toEqual([])
    expect(kinds('日曜に 1 本も来ない所に住む人は、1,303 人です。')).toEqual(['day'])
  })

  it('値の行の曜日は、すぐ前に無ければ、その文のはじめから読む（日曜に来ない地区の、合計の人数）', () => {
    const facts = generalFacts([
      '島田市で、条件（日曜に 1 本も来ない）に合う地区は 7 か所あり、合わせて 5,022 人が住んでいます。',
    ])
    expect(kinds('日曜に 1 本も来ない地区に住む人は、合わせて 5,022 人です。', { facts })).toEqual(
      [],
    )
  })

  it('前の数に付いたかっこの曜日を、次の数の曜日にしない', () => {
    expect(kinds('中浜は、片道 9 本（平日）で、お年寄りの割合は 46% です。')).toEqual([])
  })

  it('割合も、曜日の話かを見る（「1 本も」の 1 は、値ではないので、曜日との間に入ってもよい）', () => {
    const facts = nationFacts(nationOf(overviewRow()))
    expect(
      kinds('日曜に 1 本も来ない所に住む人は、2010 年の 21% から 32% に増えました。', { facts }),
    ).toEqual([])
    expect(kinds('日曜に 1 本も来ない所に住む人は、51% です。', { facts })).toEqual(['day'])
  })
})

describe('条件をつけた数', () => {
  const NARROWED: readonly FactLine[] = [
    ...FACTS,
    ...ofTown(
      TOWN.nameJa,
      withNames(
        namesOfTown(TOWN),
        generalFacts([
          '高知県土佐清水市で、条件（平日の本数が片道 5 本以下）に合う地区は 1 か所あり、合わせて 703 人が住んでいます（バスが 1 路線だけの場所に住む人の 54%）。',
        ]),
      ),
    ),
  ]

  it('その条件で数えた数なら通す', () => {
    const answer =
      '平日の本数が片道 5 本以下の地区は 1 か所あり、合わせて 703 人（54%）が住んでいます。'
    expect(kinds(answer, { facts: NARROWED })).toEqual([])
    // 条件の前に言った数は、条件なしの数
    expect(
      kinds('1 路線だけの地区は 6 地区あり、そのうち平日 5 本以下は 1 地区です。', {
        facts: NARROWED,
      }),
    ).toEqual([])
  })

  it('条件に合う人の割合だけを言うなら、何に占める割合かも言う（まち全体の割合に読める）', () => {
    const said = (answer: string): readonly string[] => kinds(answer, { facts: NARROWED })
    expect(said('平日 5 本以下の地区に住む人は 54% です。')).toEqual(['set'])
    expect(said('平日 5 本以下の地区に住む人は、1 路線だけの場所に住む人の 54% です。')).toEqual([])
  })

  it('条件なしの数を、条件に合う数のように言えば止める（調べていないときも）', () => {
    for (const facts of [FACTS, NARROWED]) {
      expect(kinds('平日 5 本以下の地区は 6 か所です。', { facts })).toEqual(['condition'])
      expect(kinds('平日 5 本以下の地区に住む人は、1,303 人です。', { facts })).toEqual([
        'condition',
      ])
    }
    expect(kinds('日曜に 1 本も来ない地区は 6 か所です。')).toEqual(['day'])
  })

  it('地区を名指しした数は、その地区の値なので、条件を見ない', () => {
    const answer = '平日 5 本以下の地区で人がいちばん多いのは、グリーンハイツの 703 人です。'
    expect(kinds(answer)).toEqual([])
    const question = '平日 10 本以下の地区は？'
    expect(kinds('平日 10 本以下の地区には、中浜の 369 人もいます。', { question })).toEqual([])
  })

  it('「75 歳以上」「2 路線以上」は、条件ではなく、区分の名前', () => {
    const facts = generalFacts(['そこに住む人は 1,303 人です。', 'うち 75 歳以上は 400 人です。'])
    expect(kinds('75 歳以上は 400 人で、全部では 1,303 人です。', { facts })).toEqual([])
  })

  it('「1% 未満」は、条件ではなく、割合の書き方（そのあとの数に、条件を付けない）', () => {
    const facts = generalFacts([
      'そこに住む人は 30 人です（人口の 1% 未満）。',
      'うち 75 歳以上は 12 人です。',
    ])
    const english =
      '30 people (less than 1% of the population) live there. 12 people are 75 or older.'
    expect(kinds(english, { facts, language: 'en' })).toEqual([])
    const japanese = 'そこに住む人は 30 人（人口の 1% 未満）で、75 歳以上は 12 人です。'
    expect(kinds(japanese, { facts })).toEqual([])
  })
})

describe('だれの・何の数か（数は合っていても、言っていることが誤り）', () => {
  it.each([
    ['1 路線だけの場所の人を、まちの人口に', '土佐清水市の人口は 1,303 人です。', 'measure'],
    ['75 歳以上の人を、全部の人に', '1 路線だけの場所に 400 人が住んでいます。', 'measure'],
    ['地区 1 つの人を、まちの人に', '1 路線だけの場所に 703 人が住んでいます。', 'subject'],
    ['75 歳以上の割合を、人口の割合に', '土佐清水市の人口の 31% は 75 歳以上です。', 'measure'],
    ['75 歳以上を、まち全体の数に', '土佐清水市の 75 歳以上は 400 人です。', 'set'],
    ['1 路線だけの場所の人を、まちの人に', '土佐清水市には 1,303 人が住んでいます。', 'set'],
    [
      '1 路線だけの場所の 2050 年を、まちの 2050 年に',
      '土佐清水市は、2050 年には 652 人です。',
      'set',
    ],
    ['まちの合計を、渡していない地区の数に', '山手には 1,303 人が住んでいます。', 'subject'],
    [
      'バス停の見つからない場所の人を、1 路線だけの場所の人に',
      '1 路線だけの場所に 2,046 人が住んでいます。',
      'group',
    ],
    ['会社 1 つの人を、まちの人に', '1 路線だけの場所に 1,052 人が住んでいます。', 'number'],
  ])('%s', (_name, answer, kind) => {
    expect(kinds(answer)).toEqual([kind])
  })

  it.each([
    'まちの人口は 10,962 人です。',
    '土佐清水市の人口は 10,962 人で、そのうち 1,303 人（12%）が 1 路線だけの場所に住んでいます。',
    '土佐清水市の人口の 12% が、バスが 1 路線だけの場所に住んでいます。',
    '1 路線だけの場所に住む人のうち、75 歳以上は 400 人（31%）です。',
    '土佐清水市の、1 路線だけの場所に住む 75 歳以上は 400 人です。',
    '土佐清水市では、1,303 人が、1 路線だけの場所に住んでいます。',
    'グリーンハイツには 703 人が住んでいます。',
    '75 歳以上は 400 人です。',
    '1 路線だけの場所の人口は 1,303 人です。',
  ])('正しく言えば通す：%s', (answer) => {
    expect(kinds(answer)).toEqual([])
  })

  it('質問で言っていれば、答えでは省いてよい。ただし、まち全体の話にすり替えてはいけない', () => {
    const people = { question: '1 路線だけの場所に住む人は何人？' }
    expect(kinds('土佐清水市には 1,303 人が住んでいます。', people)).toEqual([])
    // 質問で言っていても、「◯◯市の 75 歳以上は」と言い切れば、まち全体の数に読める
    const older = { question: '1 路線だけの場所に住む 75 歳以上は何人？' }
    expect(kinds('75 歳以上は 400 人です。', older)).toEqual([])
    expect(kinds('土佐清水市の 75 歳以上は 400 人です。', older)).toEqual(['set'])
    const green = { question: 'グリーンハイツは何人？' }
    expect(kinds('703 人が住んでいます。', green)).toEqual([])
    expect(kinds('土佐清水市の 1 路線だけの場所に、703 人が住んでいます。', green)).toEqual([
      'subject',
    ])
  })

  it('まちの名前の中の「所」「遠」を、場所の話と読まない（所沢市・遠賀町）', () => {
    for (const name of ['所沢市', '遠賀町']) {
      const town = municipalityOf(townRow({ name, label: `埼玉県${name}` }))
      const facts = ofTown(
        name,
        withNames(namesOfTown(town), [
          ...generalFacts(town.summaryJa),
          ...overviewFacts(town),
          ...yearFacts(town.oneLine.byYear),
        ]),
      )
      expect(kinds(`${name}の 75 歳以上は 400 人です。`, { facts }), name).toEqual(['set'])
      expect(kinds(`${name}には 1,303 人が住んでいます。`, { facts }), name).toEqual(['set'])
      expect(kinds(`${name}の人口は 1,303 人です。`, { facts }), name).toEqual(['measure'])
      expect(kinds(`${name}の人口は 10,962 人です。`, { facts }), name).toEqual([])
    }
  })

  it('数の中の 75（「975 人」）を、75 歳以上の話と読まない', () => {
    const facts = generalFacts(['うち 75 歳以上は 975 人（20%）です。'])
    expect(kinds('そこに住む人は 975 人です。', { facts })).toEqual(['measure'])
    expect(kinds('75 歳以上は 975 人です。', { facts })).toEqual([])
    expect(kinds('975 people are 75 or older.', { facts, language: 'en' })).toEqual([])
  })

  it('1 字の地区の名前（「上」「椿」）は、名前として書かれているときだけ（「75 歳以上は」の「上」は違う）', () => {
    const town = municipalityOf(
      townRow({
        districts: [
          townDistrict({ district: '椿', people: 1_560 }),
          townDistrict({ district: '上', people: 79 }),
        ],
      }),
    )
    const facts = ofTown(
      town.nameJa,
      withNames(namesOfTown(town), [
        ...generalFacts(town.summaryJa),
        ...overviewFacts(town),
        ...districtFacts(town.districts),
      ]),
    )
    expect(kinds('土佐清水市の 75 歳以上は 400 人です。', { facts })).toEqual(['set'])
    expect(kinds('1 路線だけの場所に 1,560 人が住んでいます。', { facts })).toEqual(['subject'])
    expect(kinds('いちばん多い地区は、椿の 1,560 人です。', { facts })).toEqual([])
    expect(kinds('上には 79 人が住んでいます。', { facts })).toEqual([])
    expect(kinds('上には 1,560 人が住んでいます。', { facts })).toEqual(['subject'])
  })

  it('まちの名前が入った地区の名前（神恵内村の「大字神恵内村」）は、地区の名前', () => {
    const district = '大字神恵内村'
    const town = municipalityOf(
      townRow({ name: '神恵内村', districts: [townDistrict({ district, people: 485 })] }),
    )
    const facts = ofTown(
      town.nameJa,
      withNames(namesOfTown(town), [
        ...generalFacts(town.summaryJa),
        ...districtFacts(town.districts),
      ]),
    )
    expect(kinds(`${district}には 485 人が住んでいます。`, { facts })).toEqual([])
    expect(kinds('この場所に 485 人が住んでいます。', { facts })).toEqual(['subject'])
  })

  it('会社の名前がまちの名前でも（コミュニティバス）、会社の数を、まちの数と取り違えない', () => {
    const names = { districts: [], lines: [], operators: ['矢巾町', '岩手県交通'] }
    const facts = ofTown(
      '矢巾町',
      withNames(names, generalFacts(['会社で分けると、矢巾町 775 人・岩手県交通 37 人'])),
    )
    expect(kinds('この場所に 775 人が住んでいます。', { facts })).toEqual(['subject'])
  })

  it('値の行の、境の数・幅のはじめの数・1 人ずつの 1 を、ふつうの数と読まない', () => {
    const facts = generalFacts([
      '10 人以上が住む地区の中で、割合がいちばん高い地区です。',
      '色は、割合（30〜60%）です。',
      '1 人ずつの情報は入っていません。',
      '定時のバスは 1 路線か 0 です。',
    ])
    for (const people of [10, 30, 1, 0]) {
      expect(kinds(`そこに住む人は ${people} 人です。`, { facts }), String(people)).toEqual([
        'number',
      ])
    }
    expect(kinds('10 人以上が住む地区です。', { facts })).toEqual([])
    expect(kinds('割合は 30〜60% です。', { facts })).toEqual([])
    expect(kinds('1 人ずつの情報は入っていません。', { facts })).toEqual([])
  })

  it('1 つの文に地区が 2 つあっても、どちらの数かを見る', () => {
    const names = { districts: ['中浜', '松尾'], lines: [], operators: [] }
    const facts = ofTown(
      '土佐清水市',
      withNames(names, generalFacts(['多いのは中浜の 369 人で、次が松尾の 232 人です。'])),
    )
    expect(kinds('松尾には 232 人が住んでいます。', { facts })).toEqual([])
    expect(kinds('松尾には 369 人が住んでいます。', { facts })).toEqual(['subject'])
  })

  it('別の分け方の人を言う文の数を、1 路線だけの場所の人にしない', () => {
    const facts = generalFacts([
      '歩いて行けるバス停が見つからない場所に、2,046 人が住んでいます（人口の 19%）。',
    ])
    expect(kinds('そこに住む人は 2,046 人です。', { facts })).toEqual(['group'])
    expect(kinds('バス停が見つからない場所に 2,046 人が住んでいます。', { facts })).toEqual([])
  })

  it('路線の名前の中の地区の名前（「気比三原線」の三原）を、数の持ち主にしない', () => {
    const lines = ['気比三原線', '八代線'].map((name) =>
      townLine({ id: name, operator: '豊岡市', name }),
    )
    const [kehi, yashiro] = lines
    if (kehi === undefined || yashiro === undefined) throw new Error('見本に路線が無い')
    const town = municipalityOf(
      townRow({
        ...{ name: '豊岡市', label: '兵庫県豊岡市', lines },
        districts: [
          townDistrict({ district: '気比', lineId: kehi.id, people: 674, weekday: 5 }),
          townDistrict({ district: '三原', lineId: yashiro.id, people: 120, weekday: 3 }),
        ],
      }),
    )
    const facts = ofTown(town.nameJa, withNames(namesOfTown(town), districtFacts(town.districts)))
    const said = (trips: number) =>
      `気比には 674 人が住んでいて、来るのは豊岡市「気比三原線」だけで、平日は片道 ${trips} 本です。`
    expect(kinds(said(5), { facts })).toEqual([])
    expect(kinds(said(3), { facts })).toEqual(['subject'])
    // 値の行の側でも（まちの文の「気比（…「気比三原線」だけ・平日は片道 5 本）」の 5 本は、気比の数）
    const only = ofTown(
      town.nameJa,
      withNames(
        namesOfTown(town),
        generalFacts(['その地区は、気比（豊岡市「気比三原線」だけ・平日は片道 5 本）です。']),
      ),
    )
    expect(kinds('気比では、平日は片道 5 本です。', { facts: only })).toEqual([])
  })

  it('条件を言った文でも、名前のある地区の数は、その地区の値', () => {
    const names = { districts: ['中浜'], lines: [], operators: [] }
    const facts = ofTown(
      '土佐清水市',
      withNames(names, generalFacts(['いちばん多い地区は、中浜の 369 人です。'])),
    )
    const answer = '平日 5 本以下の地区は、369 人が住む中浜です。'
    expect(kinds(answer, { facts, question: '平日 5 本以下の地区は？' })).toEqual([])
  })

  it('日曜に来ない所の割合は、何に占める割合かと一緒に言う（時刻表のある所の中の割合を、まちの割合にしない）', () => {
    const facts = ofTown(
      '島田市',
      generalFacts(['日曜に 1 本も来ない所に住む人が 34%（時刻表のある所）。']),
    )
    const said = (text: string) => kinds(text, { facts })
    expect(said('島田市では、日曜に 1 本も来ない所に住む人が 34% います。')).toEqual(['set'])
    expect(said('時刻表のある所では、日曜に 1 本も来ない所に住む人が 34% です。')).toEqual([])
    // 1 路線だけの場所の全部の割合でもない
    expect(
      said('1 路線だけの場所に住む人のうち、日曜に 1 本も来ない所に住む人が 34% です。'),
    ).toEqual(expect.arrayContaining(['set']))
    const timed = generalFacts(['1 路線だけの場所のうち、日曜に 1 本も来ない所に住む人が 20%。'])
    expect(
      kinds('1 路線だけの場所では、日曜に 1 本も来ない所に住む人が 20% です。', { facts: timed }),
    ).toEqual([])
  })

  it('会社ごとに分けた人の数は、その会社の名前と一緒に言う', () => {
    const facts = ofTown(
      TOWN.nameJa,
      withNames({ districts: [], lines: [], operators: ['高知西南交通', '清水市民バス'] }, [
        ...generalFacts(['会社で分けると、高知西南交通 1,200 人・清水市民バス 103 人']),
      ]),
    )
    expect(kinds('清水市民バスだけの場所に住む人は 103 人です。', { facts })).toEqual([])
    expect(kinds('この場所に 103 人が住んでいます。', { facts })).toEqual(['subject'])
  })
})

describe('会社と同じ名前の地区（日南市の「日南市」）', () => {
  it('路線の数を、その地区の数と取り違えない', () => {
    const own = { operator: '日南市', name: '細田・隈谷線' }
    const town = municipalityOf(
      townRow({
        ...{ name: '日南市', label: '宮崎県日南市', lines: [townLine(own)] },
        districts: [townDistrict({ district: '日南市', people: 2 })],
      }),
    )
    const facts = withNames(namesOfTown(town), lineFacts(lineOf(lineRow(own))))
    const said = '停留所から歩ける範囲に、10,044 人が住んでいます。'
    expect(kinds(`この路線の${said}`, { facts })).toEqual([])
    expect(kinds(`日南市の「細田・隈谷線」の${said}`, { facts })).toEqual([])
    expect(kinds('この路線の停留所から歩ける範囲に、10,045 人が住んでいます。', { facts })).toEqual(
      ['number'],
    )
  })
})

describe('増える・減るの向き', () => {
  it('数と逆の向きを止める', () => {
    const change = (words: string) =>
      `2025 年の 1,303 人から、2050 年には 652 人に${words}推計です。`
    expect(kinds(change('減る'))).toEqual([])
    expect(kinds(change('増える'))).toEqual(['trend'])
    expect(kinds(change('なる'))).toEqual([])
  })

  it('先の数 1 つだけで言った向きも、いまの数と比べる', () => {
    expect(kinds('2050 年には 652 人に減る見込みです。')).toEqual([])
    expect(kinds('2050 年には 652 人に増える見込みです。')).toEqual(['trend'])
    // 75 歳以上は 75 歳以上どうし、地区は地区の数と比べる
    expect(kinds('75 歳以上は、2050 年には 300 人に増える推計です。')).toEqual(['trend'])
    expect(kinds('グリーンハイツは、2050 年には 415 人に増えます。')).toEqual(['trend'])
    expect(kinds('グリーンハイツは、2050 年には 415 人に減ります。')).toEqual([])
    // いまの数や、別の年の数を、その年の数として言うのは、向きではなく、年の誤り
    expect(kinds('2050 年には 1,303 人に増える推計です。')).toEqual(['year'])
    expect(kinds('2040 年には 652 人に増える推計です。')).toEqual(['year'])
    // 同じ行の割合（40%）を、人の数（40 人）と取り違えない
    const small = generalFacts([
      '2025 年：87 人（うち 75 歳以上 28 人・32%）',
      '2050 年：40 人（うち 75 歳以上 16 人・40%）',
    ])
    expect(kinds('そこに住む人は、2050 年には 40 人に増えます。', { facts: small })).toEqual([
      'trend',
    ])
    // 別のもの（割合）の向きは、その数の向きではない
    expect(kinds('2050 年には 652 人になり、75 歳以上の割合は増えます。')).toEqual([])
    const english = (words: string) => `By 2050, the number will ${words} to 652 people.`
    expect(kinds(english('fall'), { language: 'en' })).toEqual([])
    expect(kinds(english('rise'), { language: 'en' })).toEqual(['trend'])
  })

  it('割合でも・英語でも', () => {
    const facts = nationFacts(nationOf(overviewRow()))
    const sunday = (words: string) =>
      `日曜に来ない所に住む人の割合は、2010 年の 21% から 32% に${words}。`
    expect(kinds(sunday('増えました'), { facts })).toEqual([])
    expect(kinds(sunday('減りました'), { facts })).toEqual(['trend'])
    const english = (words: string) =>
      `The number will ${words} from 1,303 people in 2025 to 652 people in 2050.`
    expect(kinds(english('decrease'), { language: 'en' })).toEqual([])
    expect(kinds(english('increase'), { language: 'en' })).toEqual(['trend'])
  })

  it('「A から B」でない数・両方の向きを言う文は、決めつけない', () => {
    expect(kinds('中浜は 369 人、グリーンハイツは 703 人で、どちらも減る見込みです。')).toEqual([])
    expect(
      kinds('1,303 人から 652 人に減りますが、75 歳以上の割合は増える見込みです。', {
        question: '2050 年は？',
      }),
    ).toEqual([])
  })
})

describe('地区と、来る路線', () => {
  it('その地区に来ない路線を言えば止める（地区が先でも、路線が先でも）', () => {
    expect(kinds('中浜に来るのは、足摺線だけです。')).toEqual([])
    expect(kinds('中浜に来るのは、窪津線だけです。')).toEqual(['line'])
    expect(kinds('足摺線だけが来るのは、中浜と松尾です。')).toEqual([])
    expect(kinds('窪津線だけが来るのは、中浜と松尾です。')).toEqual(['line', 'line'])
  })

  it('地区をいくつか並べたら、それぞれの路線を見る', () => {
    expect(kinds('中浜は足摺線、グリーンハイツは窪津線だけです。')).toEqual([])
    expect(kinds('中浜は窪津線、グリーンハイツは足摺線だけです。')).toEqual(['line', 'line'])
    expect(kinds('足摺岬には、場所によって足摺線か山手循環だけが来ます。')).toEqual([])
  })

  it('1 字の地区の名前（「南」）は、ふつうの言葉と見分けられないので、地区とみない', () => {
    const south = districtFacts(
      TOWN.districts.slice(1, 2).map((each) => ({ ...each, nameJa: '南' })),
    )
    const names = namesOfTown({ districts: [{ nameJa: '南' }], lines: TOWN.lines })
    const facts = withNames(names, south)
    expect(kinds('窪津線は、南の海沿いを通ります。', { facts })).toEqual([])
  })

  it('まちの名前の中の地区の名前（枝幸町の「幸町」）を、地区とみない', () => {
    const sakae = districtFacts(
      TOWN.districts.slice(1, 2).map((each) => ({ ...each, nameJa: '幸町' })),
    )
    const names = namesOfTown({ districts: [{ nameJa: '幸町' }], lines: TOWN.lines })
    const facts = ofTown('枝幸町', withNames(names, sakae))
    expect(kinds('枝幸町には、窪津線も来ます。', { facts })).toEqual([])
    expect(kinds('幸町には、窪津線も来ます。', { facts })).toEqual(['line'])
  })

  it('会社の名前の中の地区の名前（加古川市の「加古」）・会社と同じ名前の路線を、取り違えない', () => {
    const kako = districtFacts(
      TOWN.districts.slice(1, 2).map((each) => ({ ...each, nameJa: '加古' })),
    )
    const names = namesOfTown({
      districts: [{ nameJa: '加古' }, { nameJa: '中浜' }],
      lines: [
        ...TOWN.lines,
        { operatorJa: '加古川市', nameJa: 'かこバス' },
        { operatorJa: '巡回バス', nameJa: '巡回バス' },
      ],
    })
    const facts = withNames(names, kako)
    expect(kinds('来るのは、加古川市の「かこバス」だけです。', { facts })).toEqual([])
    expect(kinds('加古に来るのは、巡回バスの「足摺線」だけです。', { facts })).toEqual([])
    expect(kinds('加古に来るのは、「かこバス」だけです。', { facts })).toEqual(['line'])
  })

  it('打ち消した路線・どちらの名前か分からないもの・渡していない地区は、止めない', () => {
    expect(kinds('中浜に窪津線は来ません。')).toEqual([])
    expect(kinds('中浜は足摺線だけで、窪津線は通りません。')).toEqual([])
    // 「足摺岬」という路線もあるまち：地区のことか、路線のことか分からない
    const same = withNames(
      namesOfTown({
        districts: TOWN.districts,
        lines: [...TOWN.lines, { operatorJa: '高知西南交通', nameJa: '足摺岬' }],
      }),
      FACTS,
    )
    expect(kinds('窪津線は、足摺岬のほうへは行きません。', { facts: same })).toEqual([])
  })
})

describe('いちばんの地区', () => {
  it('渡した値が「いちばん」と言っている地区だけ（人・75 歳以上・本数のどれか）', () => {
    expect(kinds('いちばん多い地区は、グリーンハイツの 703 人です。')).toEqual([])
    expect(kinds('グリーンハイツがいちばん多く、703 人です。')).toEqual([])
    expect(kinds('いちばん多い地区は、中浜の 369 人です。')).toEqual(['leader'])
    expect(kinds('中浜が最も多く、369 人です。')).toEqual(['leader'])
    // 松尾は、75 歳以上の割合ではいちばん高いが、人の数ではいちばん多くない
    expect(kinds('75 歳以上の割合がいちばん高い地区は、松尾の 49% です。')).toEqual([])
    expect(kinds('いちばん多い地区は、松尾の 232 人です。')).toEqual(['leader'])
  })

  it('75 歳以上の人・洪水・2050 年のいちばん多い地区を、人のいちばん多い地区と取り違えない', () => {
    const facts = withNames(
      namesOfTown({
        districts: [{ nameJa: 'グリーンハイツ' }, { nameJa: '中浜' }, { nameJa: '松尾' }],
        lines: [],
      }),
      generalFacts([
        'いちばん多い地区は、グリーンハイツの 703 人です。',
        '75 歳以上の人がいちばん多い地区は、中浜の 168 人（46%・住んでいる人は 369 人）です。',
        '洪水の浸水想定区域に住む人がいちばん多い地区は、松尾の 20 人（住んでいる人は 232 人）です。',
      ]),
    )
    const of = (answer: string): readonly string[] => kinds(answer, { facts })
    expect(of('75 歳以上の人がいちばん多い地区は、中浜の 168 人です。')).toEqual([])
    expect(of('洪水の浸水想定区域に住む人がいちばん多いのは、松尾の 20 人です。')).toEqual([])
    expect(of('人がいちばん多い地区は、グリーンハイツの 703 人です。')).toEqual([])
    expect(of('人がいちばん多い地区は、中浜の 369 人です。')).toEqual(['leader'])
    expect(of('人がいちばん多い地区は、松尾の 232 人です。')).toEqual(['leader'])
    expect(of('75 歳以上の人がいちばん多い地区は、グリーンハイツです。')).toEqual(['leader'])
    // 何のいちばんかを言っていなければ、どれかに合えばよい（並べて見せた表のこと）
    expect(of('75 歳以上の人を見ると、いちばん多い地区は中浜です。')).toEqual([])
  })

  it('本数のいちばん多い地区と、人のいちばん多い地区を、取り違えない', () => {
    expect(kinds('平日の本数がいちばん多い地区は、中浜（平日は片道 9 本）です。')).toEqual([])
    expect(kinds('平日の本数がいちばん多い地区は、グリーンハイツです。')).toEqual(['leader'])
    expect(kinds('中浜がいちばん多く、369 人です。')).toEqual(['leader'])
  })

  it('2 番めからの地区・地区の名前の無い文は、見ない', () => {
    expect(kinds('いちばん多い地区はグリーンハイツの 703 人で、次が中浜の 369 人です。')).toEqual(
      [],
    )
    expect(kinds('グリーンハイツが 703 人でいちばん多く、次いで中浜が 369 人です。')).toEqual([])
    expect(kinds('中浜は 369 人で、いちばん多いのはグリーンハイツの 703 人です。')).toEqual([])
    expect(kinds('いちばん厳しい地区は、見方で変わります。')).toEqual([])
  })
})

describe('国の「交通空白」', () => {
  it('ある地区が入っていると言い切れば止め、分からないと言えば通す（一覧表に、地区の名前は無い）', () => {
    expect(kinds('中浜は、国の「交通空白」に入っています。')).toEqual(['word'])
    expect(kinds('この地区は交通空白地です。')).toEqual(['word'])
    expect(kinds('中浜が「交通空白」に入っているかどうかは、このデータでは分かりません。')).toEqual(
      [],
    )
  })
})

describe('日曜に来るか', () => {
  it('値と逆なら止める', () => {
    expect(kinds('中浜には、日曜にバスが来ません。')).toEqual(['service'])
    expect(kinds('中浜には、日曜も来ます。')).toEqual([])
    expect(kinds('山手には、日曜も来ます。')).toEqual(['service'])
    expect(kinds('山手には、日曜に 1 本も来ません。')).toEqual([])
    expect(kinds('山手には、毎日 9 本来ます。')).toEqual(['service'])
    expect(kinds('山手には、平日に 9 本来ます。')).toEqual([])
    // 地区の名前と、日曜の話が、読点で分かれていても
    expect(kinds('中浜は、平日には来ますが、日曜には来ません。')).toEqual(['service'])
  })

  it('まち全体のこととして言い切ったら、まちの値と照らす（所によって違うまちでは、どちらも言い切れない）', () => {
    const factsOf = (oneNoSunday: number): readonly FactLine[] => {
      const town = municipalityOf(townRow({ oneNoSunday }))
      return ofTown(town.nameJa, withNames(namesOfTown(town), overviewFacts(town)))
    }
    const [everywhere, partly, nowhere] = [0, 400, 1_303.439].map(factsOf)
    const [comes, none] = ['日曜も来ます。', '日曜は 1 本も来ません。']
    expect(kinds(comes, { facts: everywhere })).toEqual([])
    expect(kinds(none, { facts: everywhere })).toEqual(['service'])
    expect(kinds(comes, { facts: nowhere })).toEqual(['service'])
    expect(kinds(none, { facts: nowhere })).toEqual([])
    expect(kinds(comes, { facts: partly })).toEqual(['service'])
    expect(kinds(none, { facts: partly })).toEqual(['service'])
    expect(kinds('日曜も来ますが、来ない所もあります。', { facts: partly })).toEqual([])
    expect(kinds('場所によっては、日曜に来ません。', { facts: partly })).toEqual([])
    // まちが 2 つの話では、どちらのまちのことか決められないので見ない
    const two = [...factsOf(0), ...ofTown('島田市', factsOf(1_303.439))]
    expect(kinds('島田市は、日曜は 1 本も来ません。', { facts: two })).toEqual([])
  })

  it('場所によって日曜の来方が違う地区では、どちらも言い切れない', () => {
    expect(kinds('足摺岬には、日曜にバスが来ません。')).toEqual(['service'])
    expect(kinds('足摺岬は、日曜も来ます。')).toEqual(['service'])
  })

  it('路線を主語にした文も見る（土日は来ない路線を「日曜も来ます」と言わない）', () => {
    expect(kinds('山手循環は、日曜も来ます。')).toEqual(['service'])
    expect(kinds('山手循環は、日曜には来ません。')).toEqual([])
    expect(kinds('足摺線は、日曜に来ません。')).toEqual(['service'])
    expect(kinds('足摺線は、日曜も来ます。')).toEqual([])
  })

  it('時刻表の無い地区・路線と、値を渡していない地区は、どちらとも言えない', () => {
    expect(kinds('西回りは、日曜も来ます。')).toEqual(['service'])
    expect(kinds('西町は、日曜には来ません。')).toEqual(['service'])
    expect(kinds('西回りが日曜に来るかどうかは、分かりません。')).toEqual([])
    // 条件の言葉は、主張ではない
    expect(kinds('中浜は、条件（日曜に 1 本も来ない）には合いません。')).toEqual([])
    // はじめの 2 地区の値だけを渡したとき（名前は、まちの全部を知っている）
    const some = ofTown(
      TOWN.nameJa,
      withNames(namesOfTown(TOWN), districtFacts(TOWN.districts.slice(0, 2))),
    )
    expect(kinds('松尾は、日曜も来ます。', { facts: some })).toEqual(['service'])
  })

  it('場所によって違う路線が来る地区を、1 つの路線だけが来ると言わない', () => {
    expect(kinds('足摺岬に来るのは、足摺線だけです。')).toEqual(['line'])
    expect(kinds('足摺岬に来るのは、場所によって、足摺線か山手循環だけです。')).toEqual([])
    expect(kinds('足摺岬に来るのは、足摺線と山手循環だけです。')).toEqual([])
    expect(kinds('中浜に来るのは、足摺線だけです。')).toEqual([])
    // 「だけ」と言わない・一部の所のことだと言っている文は、止めない
    expect(kinds('足摺岬には、足摺線が来ます。')).toEqual([])
    expect(kinds('足摺岬には、足摺線だけが来る所もあります。')).toEqual([])
  })

  it('路線が日曜に来る所と来ない所があれば、「来る」は言える', () => {
    const town = municipalityOf(
      townRow({
        districts: [
          townDistrict({ district: '松尾', people: 200, sunday: 0 }),
          townDistrict({ district: '中浜', people: 100, sunday: 8 }),
        ],
      }),
    )
    const facts = withNames(namesOfTown(town), districtFacts(town.districts))
    expect(kinds('足摺線は、日曜も来ます。', { facts })).toEqual([])
    expect(kinds('足摺線は、日曜には来ません。', { facts })).toEqual(['service'])
  })

  it('路線を聞かれた答えの地区の行（日曜に来るかは分からない）と、地区の一覧の行が、どちらもあれば合わせる', () => {
    const line = lineOf(lineRow())
    const names = { districts: ['中浜', '山路'], lines: ['足摺線', '窪津線'], operators: [] }
    const ofLine = withNames(names, lineFacts(line))
    // 路線の全体の本数では、地区のことは言えない
    expect(kinds('中浜は、日曜も来ます。', { facts: ofLine })).toEqual(['service'])
    const mixed = municipalityOf(
      townRow({
        districts: [
          townDistrict({ people: 300 }),
          townDistrict({ lineId: KUBOTSU.id, people: 100, sunday: 5 }),
        ],
      }),
    )
    const both = [...ofLine, ...withNames(names, districtFacts(mixed.districts))]
    expect(kinds('中浜は、日曜も来ます。', { facts: both })).toEqual([])
    expect(kinds('中浜には、窪津線が来ます。', { facts: both })).toEqual([])
  })

  it('場所によって違う地区・時刻表の無い地区・一部の所の話は、止めない', () => {
    for (const answer of [
      '足摺岬では、日曜に来ない所があります。',
      '足摺岬では、場所によって、日曜も来ます。',
      '西町に、日曜に来ないかどうかは分かりません。',
      '日曜に来ない所があります。',
      '中浜は日曜も来ますが、山手は日曜には来ません。',
    ]) {
      expect(kinds(answer), answer).toEqual([])
    }
  })
})

/**
 * バスの答えを出す前の照合（`src/ai/bus/{text-numbers,words,check}.ts`・2027-01-01・PR-4）。
 *
 * 見ること：
 * - 数字の読み方：単位・全角・「3 万 4 千」・割と分数・時刻・「約」・境の数
 * - 正しい答え（サーバの文そのもの・言い換え・丸めた数・英語）は通す
 * - 誤った答え（無い数・単位違い・別の地区の値・別の年の値・全部の人を 75 歳以上と言う）は止める
 * - 使わない言葉は止め、打ち消しと断りの文は通す・国の届けの片方だけ・渡していない路線の名前・答えの言語
 */

import { describe, expect, it } from 'vitest'
import { checkAnswer } from '@/ai/bus/check'
import {
  districtFacts,
  type FactLine,
  generalFacts,
  namesOfTown,
  nationFacts,
  officialFacts,
  ofTown,
  overviewFacts,
  townLineFacts,
  withNames,
  yearFacts,
} from '@/ai/bus/facts'
import { numbersIn, plainText } from '@/ai/bus/text-numbers'
import { type CheckInput } from '@/ai/bus/violation'
import { bannedWordsIn } from '@/ai/bus/words'
import { districtListOf } from '@/domain/transit/district-list'
import { municipalityOf } from '@/domain/transit/municipality'
import { nationOf } from '@/domain/transit/nation'
import { outlookSentences } from '@/domain/transit/outlook'
import { overviewRow, townDistrict, townLine, townRow, years } from './fixtures/transit'

const read = (text: string) =>
  numbersIn(plainText(text)).map(({ value, unit }) => [Number(value.toFixed(3)), unit])

describe('文の中の数字', () => {
  it('値と単位を読む', () => {
    expect(read('25 地区に 3,073 人（人口の 28%）。平日は片道 9 本、面積 0.81 km²')).toEqual([
      [25, 'areas'],
      [3073, 'people'],
      [28, 'percent'],
      [9, 'trips'],
      [0.81, 'km2'],
    ])
  })

  it('全角の数字と記号、強調の印の付いた数字も同じ', () => {
    expect(read('**３，０７３ 人**（２８％）')).toEqual([
      [3073, 'people'],
      [28, 'percent'],
    ])
  })

  it('億・万・千のまじった数', () => {
    expect(read('1 億 2,000 万人・約 1,100 万人・3 万 4 千人・約 4 千人・2万5,213人')).toEqual([
      [120_000_000, 'people'],
      [11_000_000, 'people'],
      [34_000, 'people'],
      [4_000, 'people'],
      [25_213, 'people'],
    ])
  })

  it('割・分数・半分は割合として読み、「1 人」「3 人」を人の数にしない', () => {
    expect(read('3 割・3 人に 1 人・4 分の 1・半分')).toEqual([
      [0.3, 'share'],
      [0.333, 'share'],
      [0.25, 'share'],
      [0.5, 'share'],
    ])
  })

  it('時刻は、0 時からの分', () => {
    expect(read('6:15〜20:54 に走る。6 時 15 分')).toEqual([
      [375, 'clock'],
      [1254, 'clock'],
      [375, 'clock'],
    ])
  })

  it('英語の単位と、「年」の付かない西暦', () => {
    expect(read('In 2050, 1,416 people (46%) in 25 districts; 9 buses a day, 500 m')).toEqual([
      [2050, 'year'],
      [1416, 'people'],
      [46, 'percent'],
      [25, 'areas'],
      [9, 'trips'],
      [500, 'm'],
    ])
  })

  it('幅のはじめの数には、終わりの数の単位を付ける', () => {
    expect(read('平日は片道 3〜6 本・10~30%')).toEqual([
      [3, 'trips'],
      [6, 'trips'],
      [10, 'percent'],
      [30, 'percent'],
    ])
  })

  it('「約」と、境の数（以上・以下）を見分ける', () => {
    const [less] = numbersIn('less than 1% of the population')
    expect(less).toMatchObject({ value: 1, bound: true })
    const [about, bound, plain] = numbersIn('約 3,000 人・5 本以下・9 本')
    expect(about).toMatchObject({ about: true, bound: false })
    expect(bound).toMatchObject({ about: false, bound: true })
    expect(plain).toMatchObject({ about: false, bound: false })
  })

  it('「km」を「m」と読まない・「1km」と「250m」', () => {
    expect(read('1km・500m・250 m・2 キロ')).toEqual([
      [1, 'km'],
      [500, 'm'],
      [250, 'm'],
      [2, 'km'],
    ])
  })
})

/** 土佐清水市（見本）の、AI に渡す値の全部。 */
const ROW = townRow()
const TOWN = municipalityOf(ROW)
const FACTS: readonly FactLine[] = [
  ...generalFacts(TOWN.summaryJa),
  ...generalFacts(districtListOf(ROW).summaryJa),
  ...overviewFacts(TOWN),
  ...generalFacts(outlookSentences(TOWN)),
  ...yearFacts(TOWN.oneLine.byYear),
  ...officialFacts(TOWN),
  ...districtFacts(TOWN.districts),
]

const violations = (answer: string, over: Partial<CheckInput> = {}) =>
  checkAnswer({ answer, question: '', facts: FACTS, language: 'ja', ...over })
const kinds = (answer: string, over: Partial<CheckInput> = {}) =>
  violations(answer, over).map(({ kind }) => kind)

describe('正しい答えは通す', () => {
  it.each([
    ['サーバの文（まちの要点）', TOWN.summaryJa.join('')],
    ['サーバの文（地区の一覧）', districtListOf(ROW).summaryJa.join('')],
    ['サーバの文（下書き）', districtListOf(ROW).draftJa.join('')],
    ['サーバの文（2050 年）', outlookSentences(TOWN).join('')],
    ['言い換え', 'この場所には 1,303 人が住んでいて、人口の 12% にあたります。'],
    ['地区を並べる', '多いのは、グリーンハイツ（703 人）、中浜（369 人）、松尾（232 人）です。'],
    ['地区の 1 つを、文を分けて', '中浜に来るのは足摺線だけです。住んでいる人は 369 人です。'],
    ['地区の本数', '中浜では、平日は片道 9 本、日曜は 8 本のバスが来ます。'],
    ['まち全体と地区', 'グリーンハイツなど 3 地区に、合わせて 1,303 人が住んでいます。'],
    ['年を先に言う', '2050 年には 652 人になる推計です。'],
    [
      'まちの人口と並べる',
      '土佐清水市に住む 10,962 人のうち、1,303 人が、バスが 1 路線だけの場所に住んでいます。',
    ],
    ['ほかの年', '2040 年の推計は 912 人です。'],
    ['75 歳以上', '75 歳以上は 400 人（31%）です。'],
    ['丸めた数（約）', '約 1,300 人が住んでいます。'],
    ['割で言う', '1 路線だけの場所に住む人の、およそ 3 割が 75 歳以上です。'],
    ['距離の決まり', '駅まで 1km より遠く、歩いて行けるバスが 1 路線だけの場所です。'],
    ['2 つの地区', '中浜は 369 人、松尾は 232 人です。'],
    [
      '1 本も・1 日に・25 年で',
      '1 日に 9 本来るのは中浜です。25 年で半分になる推計です（2050 年）。',
    ],
  ])('%s', (_name, answer) => {
    expect(violations(answer)).toEqual([])
  })

  it('質問の条件の数は、境の数として言うときだけ', () => {
    const question = '平日 6 本以下で、200 人以上の地区は？'
    expect(
      violations('平日 6 本以下で 200 人以上の地区は、グリーンハイツです。', { question }),
    ).toEqual([])
    // 「200 人いるんでしょ？」に、「200 人です」と合わせてはいけない
    expect(kinds('住んでいる人は 200 人です。', { question })).toEqual(['number'])
  })

  it('質問の年は、推計の無い年でも言ってよい', () => {
    const question = '2060 年はどうなる？'
    expect(violations('2060 年の推計はありません。', { question })).toEqual([])
    expect(kinds('2070 年の推計はありません。', { question })).toEqual(['number'])
  })
})

describe('誤った答えは止める', () => {
  it.each([
    ['渡していない数', 'バスが 1 路線だけの場所に 1,400 人が住んでいます。', 'number'],
    ['1 人のずれ', '1,304 人が住んでいます。', 'number'],
    ['単位の取り違え', '人口の 703% です。', 'number'],
    ['割合を人の数に', '12 人が住んでいます。', 'number'],
    ['丸めずに「約」なしで言う', '1,300 人が住んでいます。', 'number'],
    ['丸め方の誤り', '約 1,400 人が住んでいます。', 'number'],
    [
      '合わない割（2050 年の割合を、いまの割合に）',
      '1 路線だけの場所に住む人の 5 割が 75 歳以上です。',
      'year',
    ],
    ['合わない「3 人に 1 人」', '5 人に 1 人が 75 歳以上です。', 'measure'],
    ['先の年の値を、年を言わずに', '1 路線だけの場所に 652 人が住んでいます。', 'year'],
    ['倍', '2050 年には 2 倍になります。', 'number'],
    ['別の地区の値', '中浜には 703 人が住んでいます。', 'subject'],
    ['別の地区の値（括弧）', '中浜（703 人）が多いです。', 'subject'],
    ['まちの値を地区の値に', '中浜には 1,303 人が住んでいます。', 'subject'],
    [
      '地区の値をまちの値に',
      '土佐清水市では、1 路線だけの場所に 369 人が住んでいます。',
      'subject',
    ],
    ['いまの値を 2050 年の値に', '2050 年には 1,303 人になる推計です。', 'year'],
    ['2050 年の値を 2040 年の値に', '2040 年の推計は 652 人です。', 'year'],
    ['全部の人を 75 歳以上に', '75 歳以上は 1,303 人です。', 'measure'],
    ['全部の人を洪水の区域の人に', '洪水の浸水想定区域に住む人は 1,303 人です。', 'measure'],
  ])('%s', (_name, answer, kind) => {
    expect(kinds(answer)).toEqual([kind])
  })

  it('空の答え', () => {
    expect(kinds('  ')).toEqual(['empty'])
  })

  it('国の届けは、「交通空白」と要モニタリング地区の両方を言う', () => {
    expect(kinds('国の一覧表では、要モニタリング地区は 1 地区・約 1 万 1 千人です。')).toEqual([
      'official',
    ])
    expect(kinds('国の一覧表では、「交通空白」は 0 地区です。')).toEqual(['official'])
    expect(violations(TOWN.official?.textJa ?? '')).toEqual([])
    // 言葉の説明（数の無い文）は、片方でもよい
    expect(violations('「交通空白」は、国が使っている言葉です。')).toEqual([])
  })

  it('渡していない路線の名前', () => {
    expect(kinds('中浜に来るのは「宿毛線」だけです。')).toEqual(['name'])
    expect(violations('中浜に来るのは「足摺線」だけです。')).toEqual([])
    expect(violations('「宿毛線」は見つかりません。', { question: '宿毛線は？' })).toEqual([])
  })

  it('英語の質問に日本語で答えない・日本語の質問に英語で答えない', () => {
    const english =
      'In Tosashimizu City (土佐清水市), 1,303 people live in places with only one bus route.'
    expect(violations(english, { language: 'en' })).toEqual([])
    expect(kinds(english)).toEqual(['language'])
    expect(kinds('1,303 人が住んでいます。', { language: 'en' })).toEqual(['language'])
  })
})

describe('どの分け方の・どこの数か', () => {
  // 全国：駅の近く 6,313 万人・2 路線以上 3,960 万人・予約制か定期船 45 万人・見つからない 894 万人
  const nation = nationFacts(nationOf(overviewRow()))
  const facts = [...nation, ...ofTown('土佐清水市', FACTS)]

  it('駅の近くの人の数を、駅から遠い人の数と言えば止める（本物の AI が書いた誤り）', () => {
    const [rail, far] = ['rail', 'far'].map(
      (group) =>
        /約 [\d,]+ 万人/.exec(nation.find((each) => each.group === group)?.textJa ?? '')?.[0],
    )
    const said = (people: string | undefined) =>
      `駅まで 1km より遠い場所には、全国で${people ?? ''}が住んでいます。`
    expect(kinds(said(rail), { facts: nation })).toEqual(['group'])
    expect(violations(said(far), { facts: nation })).toEqual([])
    expect(
      violations(`駅の近くには、全国で${rail ?? ''}が住んでいます。`, { facts: nation }),
    ).toEqual([])
  })

  it('まちの話の中で、全国の数を「全国」と言わずに言えば止める', () => {
    const booked = nation.find((each) => each.group === 'booked')?.textJa ?? ''
    const people = /約 [\d,]+ 万人/.exec(booked)?.[0] ?? ''
    const answer = `予約制の乗り物か定期船がある場所には、${people}が住んでいます。`
    expect(people).not.toBe('')
    expect(kinds(answer, { facts })).toEqual(['nationwide'])
    expect(violations(`全国では、${answer}`, { facts })).toEqual([])
    // 全国の画面（まちの値を渡していない）では、言わなくても分かる
    expect(violations(answer, { facts: nation })).toEqual([])
  })

  it('まちの分け方の数も、分け方の名前と一緒に言う', () => {
    const many = '2 路線以上のバスまで歩ける場所には、3,888 人が住んでいます。'
    expect(violations(many)).toEqual([])
    expect(kinds('歩いて行けるバス停が見つからない場所に、3,888 人が住んでいます。')).toEqual([
      'group',
    ])
  })
})

describe('書き方', () => {
  it('地区を並べすぎない（全部は、表とコピーと CSV にある）', () => {
    const districts = Array.from({ length: 8 }, (_, index) =>
      townDistrict({ district: `東${index + 1}番町`, people: 100 + index }),
    )
    const list = districtListOf(townRow({ districts }))
    const listed = [...generalFacts(list.summaryJa), ...districtFacts(list.districts)]
    const facts = withNames(namesOfTown({ districts: list.districts, lines: [] }), listed)
    const names = list.districts.map(({ nameJa, people }) => `${nameJa} ${people} 人`)
    expect(kinds(`${names.join('、')}です。`, { facts })).toEqual(['long'])
    expect(violations(`${names.slice(0, 3).join('、')}です。`, { facts })).toEqual([])
    // 数を渡していない地区の名前だけを並べても、並べすぎ
    const only = withNames(
      namesOfTown({ districts: list.districts, lines: [] }),
      generalFacts(['']),
    )
    const bare = list.districts.map(({ nameJa }) => `「${nameJa}」`)
    expect(kinds(`${bare.join('、')}が入っています。`, { facts: only })).toEqual(['long'])
  })

  it('路線の名前の中の地名は、地区を並べたとみない', () => {
    const places = ['吉野', '愛牛', '豊北', '養老', '朝日', '静内', '十勝太']
    const line = { operatorJa: '浦幌町', nameJa: `うらバス郊外部（${places.join('・')}）` }
    const names = namesOfTown({ districts: places.map((nameJa) => ({ nameJa })), lines: [line] })
    const facts = withNames(names, generalFacts(['']))
    expect(kinds(`来るのは、浦幌町「${line.nameJa}」だけです。`, { facts })).toEqual([])
  })

  it.each([
    ['人数は、国勢調査をのもとに計算した推計です。', true],
    ['割合の高い順に並べたときにがいちばん高いためです。', true],
    ['住んでいる人を 5 つに分かりました。', true],
    ['住んでいる人を 5 つに分けています。', false],
    ['国勢調査をもとに計算した推計です。', false],
    ['坂のある町の、駅が遠い所です。', false],
    ['この数だけでは、何が足りないかは決められません。', false],
    ['平日の本数がちばん多いのは、中浜です。', true],
    ['バスが 1 路線だけの場所に ◯ 人が住んでいます。', true],
    ['（聞かれたこと）は、このデータでは分かりません。', true],
    ['バスが 1 路線だけの場所に 1,303 人が住んでいます（人口の 12%）です。', true],
  ])('助詞の書き損じ：%s', (answer, broken) => {
    expect(kinds(answer)).toEqual(broken ? ['glitch'] : [])
  })
})

describe('出していない表・長い列挙', () => {
  it('表も図も出していないのに、「下の表」と言えば止める', () => {
    const said = '地区ごとの数は、下の表をご覧ください。'
    expect(kinds(said, { hasPanel: false })).toEqual(['panel'])
    expect(kinds('一覧は、画面の下の表に載っています。', { hasPanel: false })).toEqual(['panel'])
    expect(kinds(said, { hasPanel: true })).toEqual([])
    expect(kinds(said)).toEqual([])
    expect(kinds('時刻表のある所では、平日に来ます。', { hasPanel: false })).toEqual([])
  })

  it('「・」で 8 つ以上つないだ列挙は止める（会社や分け方の 6 つまでは通す）', () => {
    const items = ['運賃', '遅れ', '混み具合', '行き方', '時刻', '停留所', '予約', '費用']
    expect(kinds(`${items.join('・')}は、このデータに入っていません。`)).toEqual(['long'])
    expect(kinds(`${items.slice(0, 6).join('・')}は、このデータに入っていません。`)).toEqual([])
    // 名前の中の「・」は数えない：いくつもの市町村の共同の会社・番号を並べた路線の名前
    const operators = [
      '宮若市',
      'JR九州バス',
      '宮若市・宗像市',
      '宮若市・飯塚市共同運行バス',
      '鞍手町・直方市バス',
    ]
    const lines = operators.map((operatorJa) => ({
      operatorJa,
      nameJa: '千21・千22・千23・千24・八28・八29・八30',
    }))
    const facts = withNames(namesOfTown({ districts: [], lines }), generalFacts(['要点']))
    expect(
      kinds(`宮若市のバスを走らせているのは、${operators.join('・')}です。`, { facts }),
    ).toEqual([])
    expect(
      kinds('来るのは「千21・千22・千23・千24・八28・八29・八30」だけです。', { facts }),
    ).toEqual([])
  })
})

describe('「分かりません」だけの答え', () => {
  it.each([
    'このデータでは分かりません。',
    '分かりません。',
    '申し訳ありませんが、このデータでは分かりません。',
    'それについては、このデータには入っていません。',
  ])('「%s」は書き直させる（聞いた人に、何も渡さない）', (answer) =>
    expect(kinds(answer)).toEqual(['bare']),
  )

  it('何が分からないのかを言うか、分かることも言っていれば通す', () => {
    expect(kinds('運賃は、このデータには入っていません。')).toEqual([])
    expect(
      kinds('このデータでは分かりません。バスが 1 路線だけの場所に 1,303 人が住んでいます。'),
    ).toEqual([])
    const en = { language: 'en' as const, question: 'Is it cheap?' }
    expect(kinds('This is not available in the data.', en)).toEqual(['bare'])
    expect(kinds('Fares are not available in the data.', en)).toEqual([])
  })
})

describe('まちどうしを比べる答え', () => {
  const other = municipalityOf(
    townRow({
      code: '39210',
      name: '四万十市',
      label: '高知県四万十市',
      byClass: { rail: 9_000, many: 9_000, booked: 0, one: 5_600, none: 9_400 },
      people: 33_000,
      oneByYear: years(5_600, 2_100),
      districts: [townDistrict({ district: '山路', people: 260.2 })],
    }),
  )
  const facts = [
    ...ofTown('土佐清水市', generalFacts(TOWN.summaryJa)),
    ...ofTown('四万十市', [...generalFacts(other.summaryJa), ...districtFacts(other.districts)]),
  ]

  it('それぞれのまちの値を言えば通す', () => {
    const answer = '土佐清水市は 1,303 人（人口の 12%）、四万十市は 5,600 人（人口の 17%）です。'
    expect(violations(`1 路線だけの場所に住む人は、${answer}`, { facts })).toEqual([])
    expect(violations(answer, { facts, question: '1 路線だけの場所に住む人を比べて' })).toEqual([])
    // どこに住む人の数かを言わないと、まちの人口に読める
    expect(kinds(answer, { facts })).toEqual(['set', 'set'])
  })

  it('値が入れ替わっていれば止める', () => {
    const answer = '土佐清水市は 5,600 人、四万十市は 1,303 人です。'
    expect(kinds(answer, { facts })).toEqual(['subject', 'subject'])
  })

  it('条件をつけた数は、まちの名前と一緒に言っても、その条件で数えた数か', () => {
    const both = [
      ...ofTown('土佐清水市', overviewFacts(TOWN)),
      ...ofTown('四万十市', overviewFacts(other)),
    ]
    const said = (where: string) => `${where}、土佐清水市では 3 地区、四万十市では 1 地区です。`
    expect(violations(said('バスが 1 路線だけの地区は'), { facts: both })).toEqual([])
    expect(kinds(said('平日 5 本以下の地区は'), { facts: both })).toEqual([
      'condition',
      'condition',
    ])
  })

  it('まちの名前を書いていない値の行（「まちの人口は…」）も、どのまちの値かを見る', () => {
    const both = [
      ...ofTown('土佐清水市', overviewFacts(TOWN)),
      ...ofTown('四万十市', overviewFacts(other)),
    ]
    expect(violations('土佐清水市の人口は 10,962 人です。', { facts: both })).toEqual([])
    expect(kinds('四万十市の人口は 10,962 人です。', { facts: both })).toEqual(['subject'])
  })
})

describe('使わない言葉', () => {
  it.each([
    'このバスの利用者は 369 人です。',
    'この路線だけを頼りにしている人が多くいます。',
    '足摺線が廃止されると困る人は 1,052 人です。',
    'この地区には足がない人がいます。',
    '足がない人の数は分かりません。',
    '歩いて行けるバス停はありません。',
    '見島にはバスの路線はなく、定期船があります。',
    '日曜にはバス路線もありません。',
    '交通弱者が多い地区です。',
    'この路線は廃止される可能性があります。',
    '廃止すべき路線です。',
    '安心です。',
    'AI が分析しました。',
    '全国でいちばん多いまちです。',
    'People here rely on a single bus route.',
    // 「ありません」は断りではない：データに無いことを、言い切っている
    '六合南線が廃止される予定はありません。',
    '東町のバスがなくなることはありません。',
    '減便の予定は、いまのところありません。',
    'このデータでは分かりませんが、廃止の予定はありません。',
    '利用者は減っていません。',
    '島田市には、予約制の交通はありません。',
    '洪水の危険はありません。',
    '洪水のリスクは低い地区です。',
    'この路線なら大丈夫です。',
    '東町は、国の「交通空白」には入っていません。',
    'この地区は「交通空白」ではありません。',
    '静岡県でいちばん多いのは、浜松市です。',
    '県内で 3 番目に多いまちです。',
    'いちばん多いまちは、浜松市です。',
    'There are no plans to discontinue this route.',
    'The riders are not decreasing.',
  ])('止める：%s', (sentence) => {
    expect(bannedWordsIn(sentence)).not.toEqual([])
  })

  it.each([
    'バスに乗っている人の数ではありません。',
    '廃止の予定は、このデータからは分かりません。',
    '廃止の予定という意味ではありません。',
    '乗っている人の数のデータは入っていません。',
    '「困る人」の数は分かりません。',
    '歩いて行けるバス停が見つからない場所です。',
    '日曜は 1 本も来ません。',
    '残すかどうかを決めるのは、市区町村と会社です。',
    'This is not the number of riders.',
    'The data does not include plans to discontinue routes.',
    '廃止や減便の予定は、データにありません。',
    '廃止の予定があるかどうかは分かりません。',
    '利用者の数は、このデータに入っていません。',
    '予約制の交通は、データに入っていないことがあります。',
    '予約制の乗り物も見つからない場所です。',
    '洪水の危険があるかどうかは、この数だけでは決められません。',
    '大丈夫かどうかは、この数だけでは言えません。',
    '中浜が国の「交通空白」に入っているかどうかは、分かりません。',
    '国の「交通空白」に入っているとは限りません。',
    '県内の順位は出していません。',
    'いちばん多いまちは、順位を出していないので分かりません。',
    '高知県土佐清水市でいちばん多い地区は、グリーンハイツです。',
    'These are the people who live there, not bus passengers.',
    'It is not known whether the route will be discontinued.',
    'Routes are counted differently depending on the company.',
  ])('通す：%s', (sentence) => {
    expect(bannedWordsIn(sentence)).toEqual([])
  })

  it('「無くなったら？」と聞かれたら、「無くなった場合」と答えてよい。予定のように言えば止める', () => {
    const question = '足摺線が無くなったら何人？'
    for (const answer of [
      '足摺線が無くなった場合、1,052 人が住む場所に、歩いて行けるバスが来なくなります。',
      '足摺線が無くなると、歩いて行けるバスが来なくなる場所です。',
      '足摺線が廃止になった場合の数です。',
    ]) {
      expect(bannedWordsIn(answer, question), answer).toEqual([])
      // 聞かれていないのに、廃止の話を始めない
      expect(bannedWordsIn(answer), answer).not.toEqual([])
    }
    // 照合の入口からも、質問が渡る
    const said = '足摺線が無くなった場合、歩いて行けるバスが来なくなる場所です。'
    expect(kinds(said, { question })).toEqual([])
    expect(kinds(said)).toEqual(['word'])
    expect(bannedWordsIn('足摺線は無くなります。', question)).toEqual(['無くな'])
    expect(bannedWordsIn('足摺線が無くなる予定はありません。', question)).not.toEqual([])
  })

  it('断りは、同じ文の中だけに効く', () => {
    expect(bannedWordsIn('予定は分かりません。でも、この路線は廃止されます。')).toEqual(['廃止'])
  })
})

describe('名前の中の言葉と、名前に似た言葉', () => {
  const sakae: readonly FactLine[] = ofTown('枝幸町', [
    ...generalFacts([
      '枝幸町では、1 路線だけの場所に 2,165 人が住んでいます。うち 75 歳以上は 439 人です。',
    ]),
    ...districtFacts(TOWN.districts.slice(0, 1).map((each) => ({ ...each, nameJa: '幸町' }))),
  ])

  it('渡した路線や地区の名前にふくまれる言葉は、使わない言葉にも、書き損じにもしない', () => {
    const named = (operatorJa: string, nameJa: string): readonly FactLine[] =>
      withNames(
        namesOfTown({ districts: [], lines: [{ operatorJa, nameJa }] }),
        generalFacts([`来るのは、${operatorJa}「${nameJa}」だけです。`]),
      )
    for (const [operatorJa, nameJa] of [
      ['秋北バス', 'しののめ号'],
      ['大台町', '廃止代替路線'],
      ['花巻市コミュニティバス', '岩手医科大学附属病院利用者連絡バス'],
    ] as const) {
      const facts = named(operatorJa, nameJa)
      expect(violations(`来るのは「${nameJa}」だけです。`, { facts }), nameJa).toEqual([])
    }
    // 同じ言葉でも、名前の外なら止める
    const facts = named('大台町', '廃止代替路線')
    expect(kinds('「廃止代替路線」は、来年に廃止されます。', { facts })).toEqual(['word'])
    expect(
      kinds('来るのは「しののめ号」のの 1 つです。', { facts: named('秋北バス', 'しののめ号') }),
    ).toEqual(['glitch'])
  })

  it('名前の中の数字は、値ではない（「43」の路線があっても、「43 人」「43 本」は無い数）', () => {
    const named = ['43', '王４０甲', '5本松線'].map((name, index) =>
      townLine({ id: `n${index}`, name }),
    )
    const town = municipalityOf(townRow({ lines: named, districts: [] }))
    const facts = withNames(namesOfTown(town), townLineFacts(town.lines))
    expect(violations('来るのは「43」か「王40甲」だけです。', { facts })).toEqual([])
    expect(violations('「43」は、平日に片道 9 本来ます。', { facts })).toEqual([])
    for (const wrong of [
      '沿線には 43 人が住んでいます。',
      '「43」は、平日に片道 43 本来ます。',
      '「王40甲」は、平日に片道 40 本来ます。',
      '「5本松線」は、平日に片道 5 本来ます。',
    ]) {
      expect(kinds(wrong, { facts }), wrong).toEqual(['number'])
    }
  })

  it('まちの名前の一部が地区の名前と同じでも（枝幸町と幸町）、まちの数を地区の数と取り違えない', () => {
    const facts = sakae
    expect(
      violations('In 北海道枝幸町, 2,165 people live there; 439 of them are 75 or older.', {
        facts,
        language: 'en',
      }),
    ).toEqual([])
    expect(kinds('In 幸町, 2,165 people live there.', { facts, language: 'en' })).toEqual([
      'subject',
    ])
  })
})

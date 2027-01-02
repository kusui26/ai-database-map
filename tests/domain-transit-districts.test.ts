/**
 * バスが 1 路線だけの地区の一覧（`src/domain/transit/{district-conditions,district-list,district-sentences,district-panel,outlook}.ts`・
 * 2027-01-01・PR-4・`docs/transit_data.md` §12.3）。
 *
 * AI は聞かれたことを条件に直すだけで、絞り込み・合計・文・表はここが作る。だから、ここが正しければ、答えの数は正しい。
 */

import { describe, expect, it } from 'vitest'
import { type TransitMunicipalityRow } from '@/db/transit'
import { districtListOf } from '@/domain/transit/district-list'
import { districtsPanel, PANEL_ROWS_MAX } from '@/domain/transit/district-panel'
import { CHOICE_JA } from '@/domain/transit/district-sentences'
import { municipalityOf } from '@/domain/transit/municipality'
import { nearestYear, outlookPanel, outlookSentences } from '@/domain/transit/outlook'
import { panelSchema } from '@/shared/protocol'
import { type DistrictQuery } from '@/shared/transit'
import { districtQueryOf, districtQueryString } from '@/shared/transit-query'
import { KUBOTSU, townDistrict, townLine, townRow } from './fixtures/transit'

type DistrictRow = TransitMunicipalityRow['districts'][number]

const ASHIZURI = townLine()
/** 平日だけ走る路線・週に 2 日だけ走る路線・時刻表の無い路線。 */
const WEEKDAYS_ONLY = townLine({ id: 'weekdays', name: '山手循環', saturday: 0, sunday: 0 })
const TWO_DAYS = townLine({ id: 'twodays', name: '奥山線', weekday: 3.2, days: 2, sunday: 0 })
const UNTIMED = townLine({
  id: 'untimed',
  operator: '清水市民バス',
  name: '西回り',
  source: 'national',
  ...{ weekday: null, saturday: null, sunday: null, days: null },
})

/** 地区 × 路線の行（人・75 歳以上・本数）。 */
function district(name: string, line: typeof ASHIZURI, over: Partial<DistrictRow>): DistrictRow {
  const { weekday, saturday, sunday } = line
  return townDistrict({ district: name, lineId: line.id, weekday, saturday, sunday, ...over })
}

const DISTRICTS: readonly DistrictRow[] = [
  district('グリーンハイツ', KUBOTSU, { people: 703.039, people75: 156.482, people2050: 415.264 }),
  district('中浜', ASHIZURI, { people: 368.723, people75: 168.395, flood: 100.6 }),
  // 場所によって違う路線が来る地区（窪津線 60.3 人・足摺線 60.4 人 → 合わせて 121 人）
  district('足摺岬', ASHIZURI, { people: 60.4, people75: 25, people2050: 23 }),
  district('足摺岬', KUBOTSU, { people: 60.3, people75: 25, people2050: 24 }),
  // 75 歳以上が 49.6%（表では 50%）
  district('川根町上', WEEKDAYS_ONLY, { people: 100, people75: 49.6, people2050: 50.4 }),
  district('川根町下', TWO_DAYS, { people: 99.4, people75: 40, people2050: 51 }),
  district('西町', UNTIMED, { people: 40, people75: 10, people2050: 9 }),
]
const ONE = DISTRICTS.reduce((sum, { people }) => sum + people, 0)

function rowOf(over: Partial<TransitMunicipalityRow> = {}): TransitMunicipalityRow {
  const base = townRow()
  return {
    ...base,
    byClass: { ...base.byClass, one: ONE },
    lines: [KUBOTSU, ASHIZURI, WEEKDAYS_ONLY, TWO_DAYS, UNTIMED],
    districts: [...DISTRICTS],
    ...over,
  }
}

const ROW = rowOf()
const listOf = (query: DistrictQuery) => districtListOf(ROW, query)
const names = (query: DistrictQuery): string[] =>
  listOf(query).districts.map(({ nameJa }) => nameJa)

describe('絞る', () => {
  it('条件が無ければ全部（人の多い順）', () => {
    const list = listOf({})
    expect(list.total).toBe(6)
    expect(list.conditionsJa).toBeNull()
    expect(list.districts.map(({ nameJa, people }) => [nameJa, people])).toEqual([
      ['グリーンハイツ', 703],
      ['中浜', 369],
      ['足摺岬', 121],
      ['川根町上', 100],
      ['川根町下', 99],
      ['西町', 40],
    ])
  })

  it('合計は、四捨五入する前の数を足して 1 回だけ丸める（表の行の和とは違うことがある）', () => {
    const { matched, districts } = listOf({})
    expect(matched.people).toBe(Math.round(ONE))
    expect(districts.reduce((sum, { people }) => sum + people, 0)).toBe(1_432)
    expect(matched.peopleJa).toBe('1,432 人')
    expect(matched.shareJa).toBe('100%')
  })

  it('平日の本数：境の数をふくむ。場所によって違う路線の来る地区は、合う路線の所に住む人だけを数える', () => {
    const list = listOf({ maxTrips: 5 })
    expect(list.districts.map(({ nameJa, people }) => [nameJa, people])).toEqual([
      ['グリーンハイツ', 703],
      ['川根町下', 99],
      ['足摺岬', 60],
    ])
    expect(names({ maxTrips: 4 })).toEqual(['川根町下'])
    // 時刻表の無い路線は、比べられないので外し、その数を言う
    expect(list.unknownTrips).toBe(1)
    expect(list.summaryJa.join('')).toContain('本数の分からない地区が 1 か所あり')
  })

  it('本数の下限（◯ 本以上）と、人の数の上限（◯ 人以下）も、境の数をふくむ', () => {
    expect(names({ minTrips: 9 })).toEqual(['中浜', '川根町上', '足摺岬'])
    expect(names({ minTrips: 10 })).toEqual([])
    // 週に何日かの路線は、1 日の平均で比べる。時刻表の無い地区は外して、その数を言う
    expect(names({ minTrips: 4, maxTrips: 5 })).toEqual(['グリーンハイツ', '足摺岬'])
    expect(listOf({ minTrips: 9 }).unknownTrips).toBe(1)
    expect(names({ maxPeople: 99 })).toEqual(['川根町下', '西町'])
    expect(names({ maxPeople: 98 })).toEqual(['西町'])
    expect(names({ minPeople: 50, maxPeople: 100 })).toEqual(['川根町上', '川根町下'])
    expect(listOf({ minTrips: 9, maxPeople: 200 }).conditionsJa).toBe(
      '200 人以下が住む・平日の本数が片道 9 本以上',
    )
  })

  it('本数の分からない地区は、ほかの条件にも合うものだけを数える', () => {
    expect(listOf({ maxTrips: 5, minPeople: 100 }).unknownTrips).toBe(0)
    expect(listOf({ sunday: 'none', districts: ['西町'] }).unknownTrips).toBe(1)
    // 本数を見ない条件では、時刻表が無くても外さない
    expect(listOf({ minPeople: 1 })).toMatchObject({ total: 6, unknownTrips: 0 })
  })

  it('日曜に来ない・来る（0 本と「分からない」を混ぜない）', () => {
    expect(names({ sunday: 'none' })).toEqual(['川根町上', '川根町下'])
    expect(names({ sunday: 'some' })).toEqual(['グリーンハイツ', '中浜', '足摺岬'])
  })

  it('路線か会社の名前（全角・一部でもよい）', () => {
    expect(listOf({ line: '窪津線' }).districts.map(({ people }) => people)).toEqual([703, 60])
    expect(names({ line: '高知西南交通 足摺' })).toEqual(['中浜', '足摺岬'])
    expect(names({ line: '清水市民バス' })).toEqual(['西町'])
    expect(names({ line: 'ない線' })).toEqual([])
  })

  it('地区の名前（一部でもよい・いくつでも）', () => {
    expect(names({ districts: ['川根'] })).toEqual(['川根町上', '川根町下'])
    expect(names({ districts: ['中浜', '西町'] })).toEqual(['中浜', '西町'])
    expect(names({ districts: ['東町'] })).toEqual([])
    // 1 字の言葉は、その名前の地区だけ（「浜のほう」を、中浜のことにしない）
    expect(names({ districts: ['浜'] })).toEqual([])
  })

  it('地区の名前は、丁目の数字の書き方・「大字」の有る無しの違いを見ない', () => {
    const written = ['豊島五丁目', '豊島十五丁目', '大字金谷', '中浜', '南', '南原']
    const town = rowOf({ districts: written.map((name) => district(name, KUBOTSU, {})) })
    const found = (asked: string) =>
      districtListOf(town, { districts: [asked] }).districts.map(({ nameJa }) => nameJa)
    expect(found('豊島５丁目')).toEqual(['豊島五丁目'])
    expect(found('豊島15丁目')).toEqual(['豊島十五丁目'])
    expect(found('金谷')).toEqual(['大字金谷'])
    expect(found('大字中浜')).toEqual(['中浜'])
    expect(found('　')).toEqual([])
    // 1 字の言葉は、その名前の地区だけ
    expect(found('南')).toEqual(['南'])
  })

  it('人の数・75 歳以上・2050 年は、表に出る数で比べる', () => {
    // 川根町下は 99.4 人（表では 99 人）
    expect(names({ minPeople: 99 })).toContain('川根町下')
    expect(names({ minPeople: 100 })).not.toContain('川根町下')
    // 川根町上は 49.6%（表では 50%）
    expect(names({ minOver75: 50 })).toEqual(['川根町上'])
    expect(names({ minOver75: 51 })).toEqual([])
    // 川根町上は 50.4 人（表では 50 人）
    expect(names({ maxFuture: 50 })).toEqual(['足摺岬', '川根町上', '西町'])
  })

  it('洪水の浸水想定区域に住む人のいる地区だけ', () => {
    const list = listOf({ flood: true })
    expect(list.districts.map(({ nameJa }) => nameJa)).toEqual(['中浜'])
    expect(list.summaryJa).toContain('そのうち、洪水の浸水想定区域の中に住む人は 101 人です。')
    expect(list.summaryJa.at(-1)).toContain('安全という意味ではありません')
  })

  it('絞っていなければ、合計はまちの札の数（行を足し直した数は、四捨五入の境で 1 人ずれることがある）', () => {
    const { byClass } = ROW
    const town = rowOf({
      byClass: { ...byClass, one: 200.49 },
      districts: ['東町', '西町'].map((name) => district(name, KUBOTSU, { people: 100.26 })),
    })
    expect(districtListOf(town).matched.people).toBe(200)
    expect(municipalityOf(town).oneLine.people).toBe(
      Math.round(town.oneByYear.find(({ year }) => year === 2025)?.people ?? 0),
    )
  })

  it('条件をいくつも重ねる・その言い方', () => {
    const list = listOf({ minPeople: 100, sunday: 'none', minOver75: 40 })
    expect(list.districts.map(({ nameJa }) => nameJa)).toEqual(['川根町上'])
    expect(list.conditionsJa).toBe('100 人以上が住む・75 歳以上が 40% 以上・日曜に 1 本も来ない')
  })

  it('数を決めて頼まれたら、そこまでと、そこに住む人の合計（全体の数は変えない）', () => {
    const list = listOf({ order: 'over75', limit: 2 })
    expect(list.districts.map(({ nameJa }) => nameJa)).toEqual(['川根町上', '中浜'])
    expect(list.total).toBe(6)
    expect(list.shown?.people).toBe(469)
    expect(list.summaryJa).toContain(
      '75 歳以上の割合の高い順の上から 2 地区に住む人は、合わせて 469 人です（1 路線だけの場所に住む人の 33%）。',
    )
    // 全部より多く頼まれたら、数を決めていないのと同じ
    expect(listOf({ limit: 99 }).shown).toBeNull()
  })
})

describe('一覧の文', () => {
  it('いくつあるか → いちばんの地区。まちの名前には都道府県を付ける', () => {
    expect(listOf({}).summaryJa).toEqual([
      '高知県土佐清水市では、バスが 1 路線だけの地区は 6 か所あり、合わせて 1,432 人が住んでいます（人口の 13%）。',
      'いちばん多い地区は、グリーンハイツの 703 人（高知西南交通「窪津線」だけ）です。',
    ])
  })

  it('並べ方ごとの、いちばんの地区', () => {
    const leader = (order: DistrictQuery['order']) => listOf({ order }).summaryJa[1]
    expect(leader('over75')).toBe(
      '75 歳以上の割合がいちばん高い地区は、川根町上の 50%（住んでいる人は 100 人）です。',
    )
    expect(leader('over75People')).toBe(
      '75 歳以上の人がいちばん多い地区は、中浜の 168 人（46%・住んでいる人は 369 人）です。',
    )
    expect(leader('trips')).toBe(
      '本数の分かる 5 地区の中で、平日の本数がいちばん少ないのは、川根町下（平日は週 2 日・8 本・高知西南交通「奥山線」だけ）です。',
    )
    expect(leader('mostTrips')).toBe(
      '本数の分かる 5 地区の中で、平日の本数がいちばん多いのは、中浜など 2 地区（平日は片道 9 本）です。',
    )
    expect(leader('future')).toBe(
      '2050 年の推計がいちばん多い地区は、グリーンハイツの 415 人（2025 年は 703 人）です。',
    )
    expect(leader('fewPeople')).toBe('人がいちばん少ない地区は、西町の 40 人です。')
    expect(leader('decline')).toBe(
      '2050 年までに減る人がいちばん多い地区は、グリーンハイツ（2025 年の 703 人から、2050 年には 415 人）です。',
    )
    expect(listOf({ order: 'flood' }).summaryJa).toContain(
      '洪水の浸水想定区域に住む人がいちばん多い地区は、中浜の 101 人（住んでいる人は 369 人）です。',
    )
  })

  it('どの地区も減らない推計なら、「減る人がいちばん多い地区」を言わない', () => {
    const growing = [
      district('中浜', ASHIZURI, { people: 100, people2050: 130 }),
      district('松尾', ASHIZURI, { people: 90, people2050: 90 }),
    ]
    const list = districtListOf(rowOf({ districts: growing }), { order: 'decline' })
    expect(list.districts.map(({ nameJa }) => nameJa)).toEqual(['松尾', '中浜'])
    expect(list.summaryJa[1]).toBe('2050 年までに人が減る推計の地区は、見つかりません。')
  })

  it('人のごく少ない地区を、75 歳以上の割合の「いちばん」にしない。表に 0% と出る地区は、先頭に来ない', () => {
    const tiny = [
      // 表では 1 人・0%（四捨五入する前の数では 94%）
      district('多田', KUBOTSU, { people: 0.52, people75: 0.49 }),
      district('一軒', KUBOTSU, { people: 1.2, people75: 1.1 }),
      district('西田井', KUBOTSU, { people: 201, people75: 84.4 }),
    ]
    const list = districtListOf(rowOf({ districts: tiny }), { order: 'over75' })
    expect(list.districts.map(({ nameJa, over75 }) => [nameJa, over75.shareJa])).toEqual([
      ['一軒', '100%'],
      ['西田井', '42%'],
      ['多田', '0%'],
    ])
    expect(list.summaryJa[1]).toBe(
      '10 人以上が住む地区の中で、75 歳以上の割合がいちばん高い地区は、西田井の 42%（住んでいる人は 201 人）です。',
    )
    // 絞る条件も、表に出る割合で比べる
    const old = districtListOf(rowOf({ districts: tiny }), { minOver75: 30 })
    expect(old.districts.map(({ nameJa }) => nameJa)).toEqual(['西田井', '一軒'])
    // どの地区も人が少なければ、外さずに言う
    const few = districtListOf(rowOf({ districts: tiny.slice(0, 2) }), { order: 'over75' })
    expect(few.summaryJa[1]).toBe(
      '75 歳以上の割合がいちばん高い地区は、一軒の 100%（住んでいる人は 1 人）です。',
    )
  })

  it('どの地区の本数も分かれば、「分かる ◯ 地区の中で」と言わない', () => {
    expect(districtListOf(townRow(), { order: 'trips' }).summaryJa[1]).toBe(
      '平日の本数がいちばん少ないのは、グリーンハイツ（平日は片道 5 本・高知西南交通「窪津線」だけ）です。',
    )
  })

  it('条件に合うのが 1 地区だけなら、「いちばん」と言わずに、その地区を言う', () => {
    expect(listOf({ minPeople: 500 }).summaryJa).toEqual([
      '高知県土佐清水市で、条件（500 人以上が住む）に合う地区は 1 か所あり、合わせて 703 人が住んでいます（バスが 1 路線だけの場所に住む人の 49%）。',
      'その地区は、グリーンハイツ（703 人・高知西南交通「窪津線」だけ・平日は片道 5 本）です。',
    ])
  })

  it('どの地区の本数も分からなければ、本数の順と言わず、人の多い順に並べたと断る', () => {
    const only = rowOf({
      districts: [
        district('西町', UNTIMED, { people: 50 }),
        district('東町', UNTIMED, { people: 90 }),
      ],
    })
    for (const order of ['trips', 'mostTrips'] as const) {
      const list = districtListOf(only, { order, limit: 1 })
      expect(list).toMatchObject({ order: 'people', orderJa: '人の多い順' })
      expect(list.districts.map(({ nameJa }) => nameJa)).toEqual(['東町'])
      const text = list.summaryJa.join('')
      expect(text).toContain('人の多い順の上から 1 地区に住む人は')
      expect(text).not.toMatch(/本数の(?:少な|多)い順/)
      expect(list.caveatsJa).toEqual([
        '平日の本数は、どの地区も分からないので、人の多い順に並べました（時刻表のオープンデータが見つからないため）。',
      ])
    }
  })

  it('「本数の少ない順に 3 つ」に、本数の分からない地区を数えない（最後に並ぶだけで、少ないわけではない）', () => {
    const some = rowOf({
      districts: [
        district('西町', UNTIMED, { people: 900 }),
        district('中浜', ASHIZURI, { people: 90 }),
        district('松尾', ASHIZURI, { people: 80 }),
      ],
    })
    const list = districtListOf(some, { order: 'trips', limit: 3 })
    expect(list.districts.map(({ nameJa }) => nameJa)).toEqual(['中浜', '松尾'])
    expect(list.summaryJa.join('')).toContain('平日の本数の少ない順の上から 2 地区に住む人は')
    expect(list.total).toBe(3)
    // 数を言われていなければ、分からない地区も、最後に並べる
    expect(districtListOf(some, { order: 'trips' }).districts).toHaveLength(3)
  })

  it('洪水の区域に住む人がどの地区にもいなければ、「0 人の地区がいちばん多い」と言わない', () => {
    const dry = rowOf({ districts: DISTRICTS.map((each) => ({ ...each, flood: 0 })) })
    expect(districtListOf(dry, { order: 'flood' }).summaryJa.join('')).toContain(
      '洪水の浸水想定区域に住む人は、どの地区にも見つかりません。',
    )
  })

  it('名前で聞かれた 1 つの地区は、人・路線・本数・2050 年', () => {
    expect(listOf({ districts: ['中浜'] }).summaryJa).toEqual([
      '中浜では、駅まで 1km より遠く、歩いて行けるバスが 1 路線だけの場所に 369 人が住んでいます（75 歳以上は 46%）。',
      '来るのは、高知西南交通「足摺線」だけです（平日は片道 9 本・土曜は 9 本・日曜は 8 本）。',
      '2050 年の推計は 145 人です。',
    ])
  })

  it('名前で聞かれた、いくつかの地区は、来る路線と本数の幅。毎日来ない路線・分からない路線は、幅に混ぜない', () => {
    const sentences = (districts: string[]) => listOf({ districts }).summaryJa
    expect(sentences(['中浜', '足摺岬'])).toEqual([
      '高知県土佐清水市で、名前に「中浜」か「足摺岬」の付く、バスが 1 路線だけの地区は 2 か所あり、合わせて 489 人が住んでいます。',
      '来るのは、場所によって、高知西南交通「足摺線」か高知西南交通「窪津線」だけです（平日は片道 5〜9 本）。',
      '2050 年の推計は、合わせて 192 人です。',
    ])
    expect(sentences(['川根'])[1]).toBe(
      '来るのは、場所によって、高知西南交通「山手循環」か高知西南交通「奥山線」だけです（平日は片道 9 本・毎日は来ない路線もある）。',
    )
    expect(sentences(['中浜', '西町'])[1]).toContain('（平日は片道 9 本・分からない路線もある）')
    expect(sentences(['川根町下', '西町'])[1]).toContain('（平日は週 2 日・8 本／分からない）')
  })

  it('名前に条件が重なれば、条件の言い方に戻る（名前だけのときの言い方では、条件を言い落とす）', () => {
    const list = listOf({ districts: ['川根'], sunday: 'none' })
    expect(list.summaryJa[0]).toContain(
      '条件（地区の名前が「川根」・日曜に 1 本も来ない）に合う地区は 2 か所あり',
    )
  })

  it('地区の一部だけが条件に合うときは、地区の全部の人のうち何人かを言う（まちの札の「121 人」と食い違って見えないように）', () => {
    const list = listOf({ maxTrips: 5 })
    const whole = new Map(list.districts.map((each) => [each.nameJa, each.wholePeople]))
    expect(Object.fromEntries(whole)).toEqual({ グリーンハイツ: null, 川根町下: null, 足摺岬: 121 })
    expect(list.summaryJa).toContain(
      'このうち 1 地区は、場所によって来る路線が違うので、条件に合う路線の来る所の人だけを数えました。',
    )
    expect(list.districts.at(-1)?.reasonJa).toBe(
      'バスは「窪津線」だけ・平日は片道 5 本・75 歳以上 41%・地区の 121 人のうち、条件に合う路線の来る所の人だけ',
    )
    // 路線で絞ったときも同じ。1 地区だけなら、その地区の文で言う
    expect(listOf({ line: '窪津線', districts: ['足摺岬'] }).summaryJa.slice(1)).toEqual([
      'その地区は、足摺岬（121 人のうち 60 人・高知西南交通「窪津線」だけ・平日は片道 5 本）です。',
      'この地区は、場所によって来る路線が違うので、条件に合う路線の来る所の人だけを数えました。',
    ])
    // 外した所に人がほとんどいなくて、表に出る数が同じなら、断らない
    const almost = rowOf({
      districts: [
        district('中浜', KUBOTSU, { people: 368.7 }),
        district('中浜', ASHIZURI, { people: 0.1 }),
      ],
    })
    expect(districtListOf(almost, { maxTrips: 5 }).districts[0]?.wholePeople).toBeNull()
    // 絞っていない・地区の全部が合うなら、断らない
    for (const query of [{}, { sunday: 'some' as const }, { minPeople: 100 }]) {
      const { districts, summaryJa } = listOf(query)
      expect(districts.every(({ wholePeople }) => wholePeople === null)).toBe(true)
      expect(summaryJa.join('')).not.toContain('所の人だけを数えました')
    }
  })

  it('いちばんの地区が、一部だけを数えた地区なら、その言い方で', () => {
    const top = listOf({ line: '窪津線', districts: ['足摺岬', '西町'] })
    expect(top.total).toBe(1)
    const two = rowOf({
      districts: [
        district('足摺岬', KUBOTSU, { people: 900, people75: 90 }),
        district('足摺岬', ASHIZURI, { people: 50, people75: 5 }),
        district('中浜', KUBOTSU, { people: 100, people75: 20 }),
      ],
    })
    const leader = (order: DistrictQuery['order']) =>
      districtListOf(two, { line: '窪津線', order }).summaryJa[1]
    expect(leader('people')).toBe(
      'いちばん多い地区は、足摺岬の 950 人のうち 900 人（高知西南交通「窪津線」だけ）です。',
    )
    expect(leader('future')).toContain('（2025 年は 950 人のうち 900 人）')
  })

  it('一覧に出た地区は、「本数が分からず、入っていない地区」に数えない', () => {
    const mixed = rowOf({
      districts: [
        district('船木', KUBOTSU, { people: 42 }),
        district('船木', UNTIMED, { people: 654 }),
        district('西町', UNTIMED, { people: 40 }),
      ],
    })
    const list = districtListOf(mixed, { maxTrips: 7 })
    expect(list.districts.map(({ nameJa, wholePeople }) => [nameJa, wholePeople])).toEqual([
      ['船木', 696],
    ])
    expect(list.unknownTrips).toBe(1)
  })

  it('名前で聞かれた地区が条件に合わないだけなら、「見つからない」と言わず、その地区の本当の数を言う', () => {
    expect(listOf({ districts: ['中浜'], sunday: 'none' }).summaryJa).toEqual([
      '「中浜」は、条件（日曜に 1 本も来ない）には合いません。',
      ...listOf({ districts: ['中浜'] }).summaryJa,
    ])
    expect(listOf({ districts: ['中浜'], line: '窪津線' }).summaryJa[0]).toBe(
      '「中浜」は、条件（「窪津線」が来る）には合いません。',
    )
    expect(listOf({ districts: ['中浜', '足摺岬'], maxTrips: 1 }).summaryJa[0]).toBe(
      '「中浜」か「足摺岬」は、条件（平日の本数が片道 1 本以下）には合いません。',
    )
    // 下書きでも同じ（照合を通らない、サーバの文）
    expect(listOf({ districts: ['中浜'], sunday: 'none' }).draftJa[0]).toContain('には合いません。')
  })

  it('本数の分からない地区は、条件に合わないとも言わない', () => {
    expect(listOf({ districts: ['西町'], sunday: 'none' }).summaryJa[0]).toBe(
      '「西町」に来るバスの本数は分からないので、条件（日曜に 1 本も来ない）に合うかどうかも分かりません。',
    )
    expect(listOf({ districts: ['西町', '中浜'], maxTrips: 1 }).summaryJa[0]).toBe(
      '「西町」か「中浜」に、条件（平日の本数が片道 1 本以下）に合う地区は見つかりませんでした（1 地区には、本数が分からず、比べられない所があります）。',
    )
  })

  it('本数の分かる路線と分からない路線の来る地区は、分けて言う（分かるほうまで「分からない」と言わない）', () => {
    const mixed = rowOf({
      districts: [
        district('船木', KUBOTSU, { people: 42 }),
        district('船木', UNTIMED, { people: 654 }),
      ],
    })
    const [first] = districtListOf(mixed, { districts: ['船木'], maxTrips: 3 }).summaryJa
    expect(first).toBe(
      '「船木」の、「窪津線」が来る所は、条件（平日の本数が片道 3 本以下）には合いません。「西回り」が来る所は、本数が分からないので比べられません。',
    )
  })

  it('「5 本以下」に「週 2 日・8 本」の路線が入るときは、平均で比べたと言う', () => {
    const average = '週に何日かだけ来る路線は、平日 1 日の平均の本数で比べました。'
    expect(listOf({ maxTrips: 5 }).summaryJa).toContain(average)
    expect(listOf({ maxTrips: 5, districts: ['グリーン'] }).summaryJa).not.toContain(average)
    expect(listOf({ sunday: 'none' }).summaryJa).not.toContain(average)
  })

  it('その路線だけが来る地区はあるが、条件に合わないとき：数と、路線の本数を言う', () => {
    expect(listOf({ line: '足摺線', maxTrips: 3 }).summaryJa).toEqual([
      '高知県土佐清水市で、「足摺線」だけが来る地区は 2 か所（429 人）ありますが、条件（平日の本数が片道 3 本以下）に合う地区は見つかりませんでした。',
      '高知西南交通「足摺線」：平日は片道 9 本・土曜は 9 本・日曜は 8 本。',
    ])
    // 名前に当たる路線がいくつもあれば、どれの本数か決められない
    expect(listOf({ line: '高知西南交通', minPeople: 5_000 }).summaryJa).toHaveLength(1)
  })

  it('名前と、数（「多い順に 1 つ」）を言われたら、そこまでの地区の人も言う', () => {
    expect(listOf({ districts: ['川根'], limit: 1 }).summaryJa).toContain(
      '人の多い順の上から 1 地区に住む人は、合わせて 100 人です（1 路線だけの場所に住む人の 7%）。',
    )
  })

  it('見つからないとき：地区の名前・路線の名前（来ない／来るが 1 路線だけの所が無い）・条件', () => {
    expect(listOf({ districts: ['東町'] }).summaryJa[0]).toBe(
      '「東町」は、高知県土佐清水市の、バスが 1 路線だけの地区の一覧に見つかりません。',
    )
    expect(listOf({ line: 'ない線' }).summaryJa).toEqual([
      '高知県土佐清水市に来るバスの中に、「ない線」という路線は見つかりません。',
    ])
    const beside = rowOf({ lines: [...ROW.lines, townLine({ id: 'beside', name: '市街線' })] })
    // 言えるのは、このまちの中のことだけ（となりのまちには、その路線だけの所があるかもしれない）
    expect(districtListOf(beside, { line: '市街線' }).summaryJa).toEqual([
      '高知県土佐清水市に「市街線」は来ますが、このまちの中に、この路線だけが来る場所は見つかりませんでした。',
      'このまちの沿線には、どこにも、歩いて行ける駅か、ほかのバスか、予約制の交通があります。',
    ])
    expect(districtListOf(beside, { line: '市街線', maxTrips: 3 }).summaryJa[0]).toContain(
      '来ますが',
    )
    expect(listOf({ minPeople: 5_000 }).summaryJa[0]).toBe(
      '高知県土佐清水市では、条件（5,000 人以上が住む）に合う地区は見つかりませんでした。',
    )
  })

  it('1 路線だけの場所が無いまちは、どんな条件でも、まちの要点を言う', () => {
    const base = rowOf().byClass
    const zero = rowOf({ zero: 'served', districts: [], byClass: { ...base, one: 0 } })
    const { summaryJa, draftJa, total } = districtListOf(zero, { maxTrips: 5 })
    expect(total).toBe(0)
    expect(summaryJa[0]).toBe(
      '高知県土佐清水市では、バスが 1 路線だけの場所は見つかりませんでした。',
    )
    expect(draftJa).toEqual(summaryJa)
  })
})

describe('下書き', () => {
  it('数と、国の一覧表だけ（いちばんの地区は、表の 1 行目）', () => {
    expect(listOf({}).draftJa).toEqual([
      '高知県土佐清水市の候補を下書きしました（6 地区・合わせて 1,432 人）。',
      '国の一覧表（2026 年 5 月集計）では、「交通空白」は 0 地区、要モニタリング地区は 1 地区・約 1 万 1 千人です。',
    ])
  })

  it('条件・数を言われたとき', () => {
    expect(listOf({ maxTrips: 5 }).draftJa[0]).toBe(
      '高知県土佐清水市の候補を下書きしました。条件（平日の本数が片道 5 本以下）に合うのは、3 地区・合わせて 863 人です。',
    )
    expect(listOf({ limit: 2 }).draftJa[0]).toBe(
      '高知県土佐清水市の候補を下書きしました（人の多い順に 2 地区・合わせて 1,072 人。全部では 6 地区・合わせて 1,432 人）。',
    )
    expect(listOf({ limit: 1, maxTrips: 5 }).draftJa[0]).toContain(
      '条件（平日の本数が片道 5 本以下）に合うのは 3 地区・合わせて 863 人）。',
    )
  })

  it('届けの無いまち・どちらも 0 と届けたまちでは、国の一覧表を言わない（届けの漏れのように見せない）', () => {
    const { official } = ROW
    if (official === null) throw new Error('見本に届けが無い')
    const none = { ...official, watchAreas: 0, watchPeopleThousand: 0 }
    expect(districtListOf(rowOf({ official: null }), {}).draftJa).toHaveLength(1)
    expect(districtListOf(rowOf({ official: none }), {}).draftJa).toHaveLength(1)
  })

  it('「わけ」：路線・平日の本数・75 歳以上', () => {
    const reasons = new Map(listOf({}).districts.map((each) => [each.nameJa, each.reasonJa]))
    expect(reasons.get('グリーンハイツ')).toBe(
      'バスは「窪津線」だけ・平日は片道 5 本・75 歳以上 22%',
    )
    expect(reasons.get('足摺岬')).toBe(
      '場所によって違う 2 路線の 1 つだけ・平日は片道 9 本／5 本・75 歳以上 41%',
    )
    expect(reasons.get('川根町下')).toContain('平日は週 2 日・8 本')
    expect(reasons.get('西町')).toContain('平日は分からない')
  })

  it('入っていない所：バス停の見つからない所と、予約制の所。どちらも 0 人なら言わない', () => {
    expect(listOf({}).notListedJa).toBe(
      'このほかに、歩いて行けるバス停が見つからない場所に 2,046 人、予約制の乗り物か定期船がある場所に 3,724 人が住んでいます。',
    )
    const { byClass } = ROW
    const zero = rowOf({ byClass: { ...byClass, none: 0.4, booked: 0 } })
    expect(districtListOf(zero).notListedJa).toBeNull()
  })
})

describe('会話の中の表', () => {
  it('下書きには、選ぶのは市区町村だという断りを付ける。行には、わけと場所', () => {
    const query = { maxTrips: 5 }
    const panel = districtsPanel(listOf(query), query, true)
    expect(panel).toMatchObject({
      title: '土佐清水市：候補の一覧（下書き）',
      conditionsJa: '平日の本数が片道 5 本以下',
      ...{ total: 3, listed: 3, countJa: '3 地区・863 人（人の多い順）' },
      queryString: '?maxTrips=5',
    })
    expect(panel.notesJa.at(-1)).toBe(CHOICE_JA)
    expect(panel.rows[0]).toMatchObject({ nameJa: 'グリーンハイツ', people: 703, areaKm2: 0.81 })
    // 地区の一部の人だけを数えた行には、断りを付ける
    expect(panel.rows.map(({ nameJa, partlyJa }) => [nameJa, partlyJa])).toEqual([
      ['グリーンハイツ', null],
      ['川根町下', null],
      ['足摺岬', '地区の 121 人のうち、条件に合う路線の来る所の人だけ'],
    ])
    expect(panel.rows.map(({ wholePeople }) => wholePeople)).toEqual([null, null, 121])
  })

  it('下書きの表の下には、数えた範囲の断り（本数の分からない地区）も書く。文は短いままなので', () => {
    const caveat = /^本数の分からない地区が 1 か所あり、この中には入っていません/
    const draftOf = (query: DistrictQuery): readonly string[] =>
      districtsPanel(listOf(query), query, true).notesJa
    expect(draftOf({ maxTrips: 5 })).toContainEqual(expect.stringMatching(caveat))
    expect(draftOf({}).some((each) => caveat.test(each))).toBe(false)
    // ふつうの一覧では、答えの文が言う
    const query = { maxTrips: 5 }
    expect(
      districtsPanel(listOf(query), query, false).notesJa.some((each) => caveat.test(each)),
    ).toBe(false)
    expect(listOf(query).caveatsJa).toContainEqual(expect.stringMatching(caveat))
  })

  it('断りは、答えの文に入っているものだけ（名前で聞かれて条件に合わないとき・1 路線だけの地区が無いとき）', () => {
    const unmatched = listOf({ sunday: 'none', districts: ['西町'] })
    expect(unmatched.unknownTrips).toBe(1)
    expect(unmatched.caveatsJa).toEqual([])
    const none = districtListOf(rowOf({ districts: [], zero: 'served' }), { flood: true })
    expect(none.caveatsJa).toEqual([])
    const flood = listOf({ order: 'flood' })
    expect(flood.caveatsJa).toEqual([
      '数えたのは洪水だけです。津波・高潮・土砂災害はふくまず、安全という意味ではありません。',
    ])
  })

  it('洪水で絞った一覧は、区域の中の人の多い順（地区の全部の人の数を、区域の中の数のように言った）', () => {
    const river = rowOf({
      districts: [
        district('東町', ASHIZURI, { people: 900, flood: 20 }),
        district('西町', ASHIZURI, { people: 300, flood: 200 }),
      ],
    })
    const list = districtListOf(river, { flood: true })
    expect(list.districts.map(({ nameJa }) => nameJa)).toEqual(['西町', '東町'])
    expect(list.summaryJa.join('')).toContain(
      '洪水の浸水想定区域に住む人がいちばん多い地区は、西町の 200 人（住んでいる人は 300 人）です。',
    )
    expect(districtListOf(river, { flood: true, order: 'people' }).order).toBe('people')
    // 並べ方を言われていないので、「本数が分からないので」とは断らない
    expect(list.caveatsJa.join('')).not.toContain('人の多い順に並べました')
  })

  it('75 歳以上の人の多い順で頼まれたら、表には人数を出す（ほかの順では、割合）', () => {
    const over75 = (query: DistrictQuery): readonly string[] =>
      districtsPanel(listOf(query), query, false).rows.map((each) => each.over75Ja)
    expect(over75({ order: 'over75People' })[0]).toBe('168 人')
    expect(over75({ order: 'over75' })[0]).toBe('50%')
  })

  it('名前をたくさん挙げられた一覧は、条件も文も、6 つまで並べて数を言う', () => {
    const names = Array.from({ length: 39 }, (_, index) => `中浜${index}`)
    const query = { districts: [...names.slice(1), '中浜'] }
    const panel = districtsPanel(listOf(query), query, false)
    expect(panel.conditionsJa).toBe(
      '地区の名前が「中浜1」「中浜2」「中浜3」「中浜4」「中浜5」「中浜6」など 39 のどれか',
    )
    const two = listOf({ districts: [...names.slice(1), '中浜', '川根'] })
    expect(two.summaryJa[0]).toContain('「中浜5」か「中浜6」など 40 のどれかの付く、')
    // 6 つまでなら、全部
    expect(listOf({ districts: ['中浜', '川根'] }).summaryJa[0]).toContain(
      '「中浜」か「川根」の付く、',
    )
  })

  it('「2 地区だけ」と頼まれた一覧は、全部の数と、そこまでの数を言う', () => {
    const query = { limit: 2 }
    expect(districtsPanel(listOf(query), query, true)).toMatchObject({
      ...{ total: 6, listed: 2, countJa: '6 地区のうち、人の多い順に 2 地区・1,072 人' },
      queryString: '?limit=2',
    })
  })

  it('ふつうの一覧には、その断りを付けない', () => {
    const panel = districtsPanel(listOf({}), {}, false)
    expect(panel.title).toBe('土佐清水市：バスが 1 路線だけの地区')
    expect(panel.notesJa).toHaveLength(1)
    expect(panel.queryString).toBe('')
  })

  it('行は途中まで。地区の数と合計は、全部のもの', () => {
    const many = Array.from({ length: PANEL_ROWS_MAX + 5 }, (_, index) =>
      district(`地区${index}`, KUBOTSU, { people: 10 }),
    )
    const byClass = { ...ROW.byClass, one: 10 * many.length }
    const panel = districtsPanel(districtListOf(rowOf({ districts: many, byClass })), {}, false)
    expect(panel.rows).toHaveLength(PANEL_ROWS_MAX)
    expect([panel.total, panel.listed]).toEqual([PANEL_ROWS_MAX + 5, PANEL_ROWS_MAX + 5])
    expect(panel.countJa).toBe('65 地区・650 人（人の多い順）')
  })
})

describe('URL での条件の書き方', () => {
  it('書いて読むと、もとの条件に戻る', () => {
    const queries: DistrictQuery[] = [
      {},
      { maxTrips: 0 },
      { districts: ['大浜', '中浜'], line: '高知西南交通 足摺線', order: 'mostTrips', limit: 3 },
      { minPeople: 100, minOver75: 50, maxFuture: 50, sunday: 'some', flood: true },
    ]
    for (const query of queries) {
      expect(districtQueryOf(new URLSearchParams(districtQueryString(query)))).toEqual(query)
    }
  })

  it('決まっていない値・範囲の外は断る。知らない名前は読まない', () => {
    const read = (text: string) => districtQueryOf(new URLSearchParams(text))
    for (const text of [
      'maxTrips=-1',
      'maxTrips=x',
      'sunday=0',
      'order=best',
      'limit=0',
      'flood=0',
    ]) {
      expect(() => read(text), text).toThrow()
    }
    expect(() => read('minOver75=101')).toThrow()
    expect(() => read('limit=1.5')).toThrow()
    expect(() => read('district=')).toThrow()
    expect(read('utm_source=x&maxTrips=5')).toEqual({ maxTrips: 5 })
  })
})

describe('これから（2050 年）', () => {
  const TOWN = municipalityOf(ROW)

  it('2025 年と比べ、いまの路線のままの数だと言う', () => {
    expect(outlookSentences(TOWN)).toEqual([
      '高知県土佐清水市の、バスが 1 路線だけの場所に住む人は、2025 年の 1,303 人から、2050 年には 652 人になる推計です（50% 減る見込み）。',
      'うち 75 歳以上は、2025 年の 400 人（31%）から、2050 年には 300 人（46%）になります。',
      '国の将来推計人口で、いまの路線が 1 本も変わらなかったときの数です（路線の先の予定は分かりません）。',
    ])
  })

  it('聞かれた年に近い推計の年を使い、違うときは断る', () => {
    expect(outlookSentences(TOWN, 2040).join('')).toContain('2040 年には')
    expect(outlookSentences(TOWN, 2040).join('')).not.toContain('5 年ごと')
    expect(outlookSentences(TOWN, 2043).join('')).toContain('2043 年に近い 2045 年の数です。')
    expect(outlookSentences(TOWN, 2100).join('')).toContain('2100 年に近い 2050 年の数です。')
    expect(nearestYear(TOWN.oneLine.byYear, 1_990).year).toBe(2025)
  })

  it('いまの年を聞かれたら、比べない', () => {
    expect(outlookSentences(TOWN, 2026)[0]).toBe(
      '高知県土佐清水市の、バスが 1 路線だけの場所に住む人は、2025 年の推計で 1,303 人（うち 75 歳以上は 400 人）です。',
    )
  })

  it('地区を絞って聞かれたら、絞った地区の数で答える（四捨五入する前の数を足す）', () => {
    const future = (query: DistrictQuery) => listOf(query).futureJa
    expect(future({ districts: ['中浜'] })).toEqual([
      '高知県土佐清水市の中浜で、バスが 1 路線だけの場所に住む人は、2025 年の 369 人から、2050 年には 145 人になる推計です（61% 減る見込み）。',
      '国の将来推計人口で、いまの路線が 1 本も変わらなかったときの数です（路線の先の予定は分かりません）。',
    ])
    expect(future({ districts: ['川根'] })[0]).toBe(
      '高知県土佐清水市で、名前に「川根」の付く 2 地区の、バスが 1 路線だけの場所に住む人は、2025 年の 199 人から、2050 年には 101 人になる推計です（49% 減る見込み）。',
    )
    expect(future({ sunday: 'none' })[0]).toContain(
      '条件（日曜に 1 本も来ない）に合う 2 地区に住む人は、2025 年の 199 人から',
    )
    expect(future({ limit: 2 })[0]).toBe(
      '高知県土佐清水市で、人の多い順に 2 地区に住む人は、2025 年の 1,072 人から、2050 年には 560 人になる推計です（48% 減る見込み）。',
    )
    expect(future({ limit: 1, maxTrips: 5 })[0]).toContain(
      '条件（平日の本数が片道 5 本以下）に合う所のうち、人の多い順に 1 地区に住む人は、2025 年の 703 人から',
    )
  })

  it('絞っていなければ、まちの札と同じ数。数えた範囲の断りも付ける。見つからなければ、そのわけ', () => {
    expect(listOf({}).futureJa[0]).toContain('2050 年には 652 人になる推計です')
    expect(listOf({ maxTrips: 5 }).futureJa.join('')).toContain('所の人だけを数えました')
    expect(listOf({ maxTrips: 5 }).futureJa.join('')).toContain('本数の分からない地区が 1 か所')
    expect(listOf({ districts: ['東町'] }).futureJa).toEqual(
      listOf({ districts: ['東町'] }).summaryJa,
    )
  })

  it('増えるまち・ほとんど変わらないまち', () => {
    const grown = rowOf({
      oneByYear: [2025, 2050].map((year) => ({
        year,
        people: year === 2025 ? 100 : 130,
        people75: 9,
      })),
    })
    expect(outlookSentences(municipalityOf(grown))[0]).toContain('（30% 増える見込み）')
    const same = rowOf({
      oneByYear: [2025, 2050].map((year) => ({ year, people: 100, people75: 9 })),
    })
    expect(outlookSentences(municipalityOf(same))[0]).toContain('（ほとんど変わらない見込み）')
  })

  it('図は、75 歳以上とそれより若い人の積み上げ。足すと合計になる', () => {
    const panel = outlookPanel(TOWN)
    if (panel === null) throw new Error('図が無い')
    expect(panelSchema.parse(panel)).toEqual(panel)
    const [older, younger] = panel.series
    expect(panel.stacked).toBe(true)
    for (const [index, total] of (panel.totals ?? []).entries()) {
      expect((older?.points[index]?.y ?? 0) + (younger?.points[index]?.y ?? 0)).toBe(total.y)
    }
  })

  it('1 路線だけの場所が無いまちは、図を作らず、まちの要点を言う', () => {
    const zero = municipalityOf(rowOf({ zero: 'served', districts: [] }))
    expect(outlookPanel(zero)).toBeNull()
    expect(outlookSentences(zero)).toEqual(zero.summaryJa)
  })
})

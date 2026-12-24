/**
 * 割り振って作った 2025 年の人口を、AI がどう答えに添えるか（2026-12-24・`docs/261222_PLAN_population_2025_update.md` §8・PR-3）。
 *
 * 作り方の文を返り値に入れるだけでは、答えに一度も使われなかった。添える文字そのもの・その数・置き場所を渡す。見ること：
 * - 文は画面の値の下の 1 行のまま（括弧に入れるため、文末の「です。」だけ除く。参考値の駅は「参考値」まで）
 * - 駅の詳細：出した半径の 2025 年の数で。人口のタブだけ（乗降・地価などの返却は前と同じ）
 * - 駅周辺のプロフィール：人口の行の注記に続ける（`tests/ai-station-profile.test.ts`）。答え方（answerGuide）は変えない
 * - エリア：沿線・駅から N m・地点だけ。公表値の市区町村には無い。**作り方の違うエリアと並べるときは、どこの値かを括弧の中でも言う**
 *   （言わないと、同じ文にある公表値まで「割り振った値」と読める）。参考値の駅も、どの駅かを言う（「この駅の周りは」だけでは分からない）
 * - 条件は「その数か、2025年までの増減率」（「+1.3% 増えた」とだけ答える回にも要る）。どれも独立した点検で見つけた
 * - **これからの人口だけを聞く回（`futureOnly`）には、添え方を渡さない**：渡すと、2025 年の数を言わない将来の答えにも断りだけが付いた
 *   （判定は `tests/future-question.test.ts`・配線は `tests/api-chat-point.test.ts`）
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AREA_SUMMARY_ANSWER_GUIDE_JA,
  areaSummaryForLlm,
  pointAnswerLeadJa,
  pointMethodJa,
} from '@/ai/area-summary/for-llm'
import {
  provisionalCaveatJa,
  provisionalFigureReadingJa,
  provisionalOfKey,
  provisionalValueGuideJa,
  type ProvisionalValue,
} from '@/ai/provisional-guide'
import { buildAreaSummaryResponse, type AreaSummaryParts } from '@/domain/area-summary/build'
import { pointCircleOf } from '@/domain/area-summary/point-values'
import { isAboutOneStation } from '@/domain/metrics/provisional'
import { AGE_STRUCTURE_READING_JA } from '@/domain/stations/age-structure'
import { type AreaRow } from '@/db/queries'
import { requireEntry } from '@/shared/catalog'
import { ageRowsOf, KOSUGI_1KM, KOSUGI_STATION, KOSUGI_VALUES_1KM } from './fixtures/age-structure'
import { KAWASAKI_ROWS, TAKEBASHI, TOYOKO_ROWS, YOKOHAMA_ROWS } from './fixtures/area-summary'
import { POINT_MESH_CASES } from './fixtures/point-mesh'

const db = vi.hoisted(() => ({
  stationByGrp: vi.fn(),
  stationBundle: vi.fn(),
  stationAgeProfile: vi.fn(),
}))

vi.mock('@/db/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/db/queries')>()
  return { ...actual, ...db }
})

const { TOOL_SPECS } = await import('@/ai/tool-specs')

const CTX = { origin: 'http://localhost:3000' }
const NOTE = '2025年は国勢調査の小地域の人口を当サイトで割り振った値です。'
const FLAG_NOTE = 'この駅の周りは町の番号や区切りが変わったため、参考値です。'
const CAVEAT = '（2025年は国勢調査の小地域の人口を当サイトで割り振った値）'
const MADE_2025 = { year: 2025, noteJa: NOTE }
const FLAGGED_2025 = { year: 2025, noteJa: `${NOTE}${FLAG_NOTE}` }

afterEach(() => {
  vi.clearAllMocks()
})

describe('添える文字（provisional-guide.ts）', () => {
  it('画面の文を、文末の「です。」だけ除いて括弧に入れる（参考値の駅は「参考値」まで）', () => {
    const { provisionalJa, provisionalFlagJa } = requireEntry('pop_2025_1km')
    expect([provisionalJa, provisionalFlagJa]).toEqual([NOTE, FLAG_NOTE])
    expect(provisionalCaveatJa(NOTE)).toBe(CAVEAT)
    expect(provisionalCaveatJa(`${NOTE}${FLAG_NOTE}`)).toBe(
      `（${NOTE}この駅の周りは町の番号や区切りが変わったため、参考値）`,
    )
    expect(provisionalCaveatJa('文末が違う文。')).toBe('（文末が違う文）')
  })

  it('対象は 2025 年の人口と増減率だけ（2020 年まで・推計・参考値の印・知らない key は null）', () => {
    for (const key of ['pop_2025_500m', 'pop_gr_2025_2020_1km', 'pop_gr_2025_1995_20km']) {
      expect(provisionalOfKey(key), key).toEqual(MADE_2025)
    }
    for (const key of [
      'pop_2020_1km',
      'pop_gr_2020_2015_1km',
      'pop_pred_2024_2025_1km',
      'pop_gr_pred_2024_2050_1km',
      'pop_pooled_2025_1km',
      'pax_2024',
      'nope',
    ]) {
      expect(provisionalOfKey(key), key).toBeNull()
    }
  })

  it('数を返す道具：条件（その数か、2025年までの増減率・概数でも）・置き場所・添える文字・1 度だけ・書かない答えには添えない', () => {
    expect(provisionalValueGuideJa(MADE_2025, { valueJa: '25,543 人' })).toBe(
      '2025年の人口（25,543 人）か、2025年までの増減率を答えに書いたら（概数でも）、' +
        `その文の「。」の前に「${CAVEAT}」と添える（同じ括弧は 1 度だけ）。どちらも書かない答えには添えない。`,
    )
  })

  it('どこの値かを、条件と括弧の中の両方で言う。沿線などは、駅ごとの値にも添えさせる', () => {
    const target = { valueJa: '770,020 人', ofJa: '東急東横線の沿線の', perStation: true }
    const guide = provisionalValueGuideJa(MADE_2025, target)
    expect(guide).toMatch(/^東急東横線の沿線の2025年の人口（770,020 人）か、/)
    expect(guide).toContain('（概数でも・駅ごとの値でも）')
    expect(guide).toContain(`「（東急東横線の沿線の${CAVEAT.slice(1)}」`)
  })

  it('参考値の駅の断りは、1 つの駅のこと（「この駅の周りは」）を言う——カタログの文が変われば、ここで落ちる', () => {
    expect(isAboutOneStation(FLAG_NOTE)).toBe(true)
    expect(isAboutOneStation(NOTE)).toBe(false)
  })

  it('順位と散布は、答えの終わりに入れる 1 文そのもの：どの指標が、いつの値か・作り方（手順で渡すと、手順を答えに写す）', () => {
    const change = { metricJa: '人口増減率', periodJa: '2020→2025年' }
    expect(provisionalFigureReadingJa(MADE_2025, change)).toBe(
      `答えの終わりに、次の 1 文をそのまま添える：「人口増減率は2020→2025年の値です${CAVEAT}。」`,
    )
    const people = { metricJa: '縦軸の人口', periodJa: '2025年' }
    expect(provisionalFigureReadingJa(MADE_2025, people)).toContain(
      `：「縦軸の人口は2025年の値です${CAVEAT}。」`,
    )
  })
})

describe('駅の詳細（getStationDetail の reading）', () => {
  const values2025 = {
    ...KOSUGI_VALUES_1KM,
    pop_2025_1km: 78961,
    pop_gr_2025_2020_1km: 4.7,
    pop_2020_500m: 24_000,
    pop_2025_500m: 25_111,
  }

  beforeEach(() => {
    db.stationByGrp.mockResolvedValue(KOSUGI_STATION)
    db.stationBundle.mockResolvedValue(new Map(Object.entries(values2025)))
    db.stationAgeProfile.mockResolvedValue(ageRowsOf(1000, KOSUGI_1KM))
  })

  async function readingOf(
    input: { category?: string; radiusM?: number },
    futureOnly?: boolean,
  ): Promise<unknown> {
    const spec = TOOL_SPECS.getStationDetail
    const parsed = spec.inputSchema.parse({ grp: '武蔵小杉#0', ...input })
    const { forLlm } = await spec.run(parsed, { ...CTX, futureOnly })
    return JSON.parse(JSON.stringify(forLlm)).reading
  }

  /** 将来の人口を聞かれたときの最初の 1 文（言い方は `tests/ai-station-future.test.ts`）。 */
  const FUTURE =
    '「将来の人口」を聞かれたら、答えの最初に次の 1 文を書く：' +
    '「武蔵小杉の周り（1km圏）の将来推計人口（R6推計）は、2050年に 81,565 人で、2020年の国勢調査の 75,418 人より増える見込みです。」'

  it('人口のタブは、出した半径の 2025 年の数で。年齢の図のある半径（見本は 1km だけ）では、年齢の読み方が続く。将来推計を頼んだ回は、将来の 1 文が先', async () => {
    const guide = provisionalValueGuideJa(MADE_2025, { valueJa: '78,961 人' })
    expect(await readingOf({ category: 'population' })).toBe(`${guide}${AGE_STRUCTURE_READING_JA}`)
    expect(await readingOf({ category: 'population_forecast' })).toBe(
      `${FUTURE}${guide}${AGE_STRUCTURE_READING_JA}`,
    )
    expect(await readingOf({ category: 'population', radiusM: 500 })).toBe(
      provisionalValueGuideJa(MADE_2025, { valueJa: '25,111 人' }),
    )
  })

  it('参考値の駅は、駅名と、参考値であることまで添えさせる（その半径の印だけ・2 駅を比べてもどの駅か分かる）', async () => {
    db.stationBundle.mockResolvedValue(
      new Map(Object.entries({ ...values2025, pop_pooled_2025_1km: 1 })),
    )
    expect(await readingOf({ category: 'population' })).toBe(
      `${provisionalValueGuideJa(FLAGGED_2025, { valueJa: '78,961 人', ofJa: '武蔵小杉の周りの' })}${AGE_STRUCTURE_READING_JA}`,
    )
    expect(await readingOf({ category: 'population', radiusM: 500 })).toBe(
      provisionalValueGuideJa(MADE_2025, { valueJa: '25,111 人' }),
    )
  })

  it('これからの人口だけを聞く回は、2025 年の添え方を渡さない（将来の 1 文と、年齢の読み方だけ）', async () => {
    for (const category of ['population', 'population_forecast']) {
      expect(await readingOf({ category }, true), category).toBe(
        `${FUTURE}${AGE_STRUCTURE_READING_JA}`,
      )
      // 文脈に無ければ渡す（MCP は質問を受け取らない）
      expect(await readingOf({ category }, false), category).toContain(CAVEAT)
      expect(await readingOf({ category }), category).toContain(CAVEAT)
    }
  })

  it('推計の無い駅（2020 年に人がいなかった）は、これからの人口だけを聞く回にも 2025 年の添え方を渡す（答えが実績になる）', async () => {
    const nobody = { ...values2025, pop_2020_1km: 0, pop_pred_2024_2020_1km: 0 }
    const gone = Object.fromEntries(
      Object.entries(nobody).map(([key, value]) => [
        key,
        key.startsWith('pop_pred_2024_') ? 0 : value,
      ]),
    )
    db.stationBundle.mockResolvedValue(new Map(Object.entries(gone)))
    db.stationAgeProfile.mockResolvedValue([])
    const none =
      '「将来の人口」を聞かれたら、答えの最初に次の 1 文を書く：' +
      '「武蔵小杉の周り（1km圏）の将来推計人口（R6推計）はありません（推計のもとになる2020年に、人が住んでいなかったため）。」'
    expect(await readingOf({ category: 'population_forecast' }, true)).toBe(
      `${none}${provisionalValueGuideJa(MADE_2025, { valueJa: '78,961 人' })}`,
    )
  })

  it('2025 年の値の無い半径は、年齢の読み方だけ（以前と同じ）', async () => {
    db.stationBundle.mockResolvedValue(new Map(Object.entries(KOSUGI_VALUES_1KM)))
    expect(await readingOf({ category: 'population' })).toBe(AGE_STRUCTURE_READING_JA)
  })

  it('ほかのタブの返却には、読み方を足さない', async () => {
    for (const category of [undefined, 'passenger', 'land_price', 'bus', 'establishment']) {
      expect(await readingOf(category === undefined ? {} : { category }), category).toBeUndefined()
    }
  })
})

describe('エリアの要約（getAreaSummary の answerGuide）', () => {
  const NONE = { stationCount: 1, statRows: [], line: null, circle: null, point: null } as const
  const lineOf = (row: AreaRow): AreaSummaryParts => ({
    ...NONE,
    area: { type: 'line', ref: row.key, row },
  })
  const cityOf = (row: AreaRow): AreaSummaryParts => ({
    ...NONE,
    area: { type: 'admin', ref: row.key, row, children: [] },
  })
  /** 駅から 1km（人口は 2020・2025 年と推計・`flagged` は参考値の印・`projected` が無ければ推計の無い円）。 */
  const nearOf = (
    label: string,
    pop2025: number,
    flagged: boolean,
    projected = true,
  ): AreaSummaryParts => ({
    ...NONE,
    area: {
      type: 'near',
      ref: `near:${label}#0@1000`,
      origin: { ...TAKEBASHI, grp: `${label}#0`, stationName: label, label },
      withinM: 1000,
    },
    circle: new Map([
      ['pop_2020', projected ? 40_000 : 0],
      ['pop_2025', pop2025],
      ['pop_pred_2024_2020', projected ? 40_000 : 0],
      ['pop_pred_2024_2050', projected ? 30_000 : 0],
    ]),
    circleNotices: new Set(flagged ? ['pop_2025'] : []),
  })
  /** 固定データの地点の円（経度と半径で選ぶ）。 */
  const pointOf = (lon: number, withinM: number): AreaSummaryParts => {
    const found = POINT_MESH_CASES.find((each) => each.lon === lon && each.radiusM === withinM)
    if (found === undefined) throw new Error(`地点の固定データが無い: ${lon} ${withinM}m`)
    const { cells250, cells500, lat } = found
    const values = new Map(Object.entries(found.values))
    const circle = pointCircleOf({ cells250, cells500, values })
    if (!circle.ok) throw new Error('地点の円を作れない')
    return {
      ...NONE,
      area: {
        type: 'point',
        ref: `point:${lon},${lat}@${withinM}`,
        point: { lon, lat },
        withinM,
        town: null,
      },
      point: circle.circle,
    }
  }
  const guideOf = (...parts: readonly AreaSummaryParts[]): string =>
    areaSummaryForLlm(buildAreaSummaryResponse(parts, [], 1000, null), []).answerGuide

  const [toyoko] = TOYOKO_ROWS
  const [yokohama] = YOKOHAMA_ROWS
  const [kawasaki] = KAWASAKI_ROWS
  if (toyoko === undefined || yokohama === undefined || kawasaki === undefined) {
    throw new Error('固定データが空')
  }
  const POINT_1KM = '選んだ地点から 1km'
  /** 日吉の地点（53,560 人）と、晴海（2020 年より後に人が住んだ所・500m と 700m）。 */
  const HIYOSHI = 139.642
  const HARUMI = 139.77656

  /** エリアの添え方（駅ごとの値も同じ作り方）。 */
  const areaGuide = (made: ProvisionalValue, valueJa: string, ofJa = ''): string =>
    provisionalValueGuideJa(made, { valueJa, ofJa, perStation: true })
  const second = (values: AreaRow['values']): AreaRow => ({
    ...toyoko,
    key: 'line:26003@1000',
    labelJa: '東急田園都市線の沿線（駅から 1km）',
    values,
  })

  it('沿線は、その数の添え方を先頭に置く（駅ごとの内訳の値にも添えさせる）', () => {
    expect(guideOf(lineOf(toyoko))).toBe(
      `${areaGuide(MADE_2025, '770,020 人')}${AREA_SUMMARY_ANSWER_GUIDE_JA}`,
    )
  })

  it('市区町村（公表値）だけなら、いくつ並べても前と同じ答え方', () => {
    expect(guideOf(cityOf(yokohama))).toBe(AREA_SUMMARY_ANSWER_GUIDE_JA)
    expect(guideOf(cityOf(yokohama), cityOf(kawasaki))).toBe(AREA_SUMMARY_ANSWER_GUIDE_JA)
  })

  it('市と沿線を比べるときは、沿線の値だと言う（市の公表値に付けさせない・幅の括弧は外す）', () => {
    const guide = guideOf(cityOf(yokohama), lineOf(toyoko))
    expect(guide).toBe(
      `${areaGuide(MADE_2025, '770,020 人', '東急東横線の沿線の')}${AREA_SUMMARY_ANSWER_GUIDE_JA}`,
    )
    expect(guide).not.toContain('3,750,952')
  })

  it('沿線 2 本はどちらも同じ作り方：2 つの数を並べ、名前は付けない', () => {
    const values = new Map([...toyoko.values, ['pop_2025', 832_809.6]] as const)
    expect(guideOf(lineOf(toyoko), lineOf(second(values)))).toBe(
      `${areaGuide(MADE_2025, '770,020 人・832,810 人')}${AREA_SUMMARY_ANSWER_GUIDE_JA}`,
    )
  })

  it('市と沿線 2 本：沿線 2 本の名前と数を、どちらも言う', () => {
    expect(guideOf(cityOf(yokohama), lineOf(toyoko), lineOf(second(toyoko.values)))).toContain(
      '東急東横線の沿線・東急田園都市線の沿線の2025年の人口（770,020 人・770,020 人）',
    )
  })

  it('参考値の駅とそうでない駅の円は、断りを分ける（参考値でない駅まで参考値と言わせない・並びに依らない）', () => {
    const soka = nearOf('草加', 42_849, true)
    const senju = nearOf('北千住', 51_000, false)
    const flagged = areaGuide(FLAGGED_2025, '42,849 人', '草加から 1kmの')
    const plain = areaGuide(MADE_2025, '51,000 人', '北千住から 1kmの')
    expect(guideOf(soka, senju)).toBe(`${flagged}${plain}${AREA_SUMMARY_ANSWER_GUIDE_JA}`)
    expect(guideOf(senju, soka)).toBe(`${plain}${flagged}${AREA_SUMMARY_ANSWER_GUIDE_JA}`)
  })

  it('参考値の駅は、1 つだけでも 2 つ並べても、駅名を付けて 1 つずつ言う（「この駅の周りは」がどの駅か分かる）', () => {
    const soka = nearOf('草加', 42_849, true)
    const yatsuka = nearOf('谷塚', 38_695, true)
    const sokaGuide = areaGuide(FLAGGED_2025, '42,849 人', '草加から 1kmの')
    const yatsukaGuide = areaGuide(FLAGGED_2025, '38,695 人', '谷塚から 1kmの')
    expect(guideOf(soka)).toBe(`${sokaGuide}${AREA_SUMMARY_ANSWER_GUIDE_JA}`)
    expect(guideOf(soka, yatsuka)).toBe(
      `${sokaGuide}${yatsukaGuide}${AREA_SUMMARY_ANSWER_GUIDE_JA}`,
    )
  })

  it('同じ名前の駅の見分け（会社の名前）は、断りの中でも残す（参考値の泉とそうでない泉）', () => {
    const jr = nearOf('泉（東日本旅客鉄道）', 10_769, true)
    const fukushima = nearOf('泉（福島交通）', 15_359, false)
    expect(guideOf(jr, fukushima)).toBe(
      [
        areaGuide(FLAGGED_2025, '10,769 人', '泉（東日本旅客鉄道）から 1kmの'),
        areaGuide(MADE_2025, '15,359 人', '泉（福島交通）から 1kmの'),
        AREA_SUMMARY_ANSWER_GUIDE_JA,
      ].join(''),
    )
  })

  it('地点の円：名前の言い方 → 2025 年の人口の断り → 2025 年の人口も増減率も書かない答えの作り方', () => {
    expect(guideOf(pointOf(HIYOSHI, 1000))).toBe(
      [
        pointAnswerLeadJa([POINT_1KM]),
        areaGuide(MADE_2025, '53,560 人'),
        pointMethodJa([POINT_1KM], { mixed: false, besideMade: true }),
        AREA_SUMMARY_ANSWER_GUIDE_JA,
      ].join(''),
    )
    expect(pointAnswerLeadJa([POINT_1KM])).toContain('「選んだ地点から 1km」')
    expect(pointMethodJa([POINT_1KM], { mixed: false, besideMade: true })).toBe(
      '2025年の人口も増減率も書かない答えでは、円の値を言う最初の文の「。」の前に「（250m の区画で按分）」と添える' +
        '（事業所・従業者は 500m の区画）。',
    )
  })

  describe('これからの人口だけを聞く回（futureOnly）', () => {
    const futureGuideOf = (...parts: readonly AreaSummaryParts[]): string => {
      const response = buildAreaSummaryResponse(parts, [], 1000, null)
      return areaSummaryForLlm(response, [], { futureOnly: true }).answerGuide
    }

    it('沿線・参考値の駅の円に、2025 年の添え方を渡さない（答え方は市区町村と同じ）', () => {
      expect(futureGuideOf(lineOf(toyoko))).toBe(AREA_SUMMARY_ANSWER_GUIDE_JA)
      expect(futureGuideOf(nearOf('草加', 42_849, true))).toBe(AREA_SUMMARY_ANSWER_GUIDE_JA)
      expect(futureGuideOf(cityOf(yokohama), lineOf(toyoko))).toBe(AREA_SUMMARY_ANSWER_GUIDE_JA)
    })

    it('推計の無い円（2020 年に人がいなかった双葉など）が 1 つでもあれば、添え方を渡す（答えが実績になる）', () => {
      const futaba = nearOf('双葉', 194, true, false)
      const guide = areaGuide(FLAGGED_2025, '194 人', '双葉から 1kmの')
      expect(futureGuideOf(futaba)).toBe(`${guide}${AREA_SUMMARY_ANSWER_GUIDE_JA}`)
      expect(futureGuideOf(lineOf(toyoko), futaba)).toContain(guide)
    })

    it('地点の円は、名前の言い方と作り方だけ：作り方に「2025年の人口も増減率も書かない答えでは」の条件を付けない', () => {
      const guide = futureGuideOf(pointOf(HIYOSHI, 1000))
      expect(guide).toBe(
        [
          pointAnswerLeadJa([POINT_1KM]),
          '円の値を言う最初の文の「。」の前に「（250m の区画で按分）」と添える（事業所・従業者は 500m の区画）。',
          AREA_SUMMARY_ANSWER_GUIDE_JA,
        ].join(''),
      )
      expect(futureGuideOf(pointOf(HIYOSHI, 1000), cityOf(yokohama))).toContain(
        '。円の値を言う最初の文の「。」の前に「（選んだ地点から 1kmは 250m の区画で按分）」と添える',
      )
    })
  })

  it('地点と区を比べるときは、断りも按分も、地点の値だと括弧の中で言う（区は公表値）', () => {
    const guide = guideOf(pointOf(HIYOSHI, 1000), cityOf(yokohama))
    expect(guide).toContain(areaGuide(MADE_2025, '53,560 人', `${POINT_1KM}の`))
    expect(guide).toContain('「（選んだ地点から 1kmは 250m の区画で按分）」')
    expect(guide).not.toContain('「（250m の区画で按分）」')
  })

  it('同じ地点の 500m と 700m：どちらの数も、同じ断り（2 つ目を「按分」扱いにしない）', () => {
    const guide = guideOf(pointOf(HARUMI, 500), pointOf(HARUMI, 700))
    expect(guide).toContain(areaGuide(MADE_2025, '6,279 人・9,093 人'))
    expect(guide).toContain('「選んだ地点から 500m」・「選んだ地点から 700m」のように')
  })

  it('同じ半径の 2 つの地点と区：題の緯度・経度は括弧の中に入れず、名前は 1 つにまとめる', () => {
    const guide = guideOf(pointOf(HIYOSHI, 1000), pointOf(139.6375, 1000), cityOf(yokohama))
    expect(guide).toContain(areaGuide(MADE_2025, '53,560 人・53,927 人', `${POINT_1KM}の`))
    expect(guide).toContain('「（選んだ地点から 1kmは 250m の区画で按分）」')
  })

  it('人の住んでいない地点（羽田空港）には、2025 年の断りが無い（作り方の言い方にも、断りとの使い分けの条件を付けない）', () => {
    const guide = guideOf(pointOf(139.7811, 300))
    expect(guide).not.toContain('割り振った値')
    expect(guide).toBe(
      [
        pointAnswerLeadJa(['選んだ地点から 300m']),
        pointMethodJa(['選んだ地点から 300m'], { mixed: false, besideMade: false }),
        AREA_SUMMARY_ANSWER_GUIDE_JA,
      ].join(''),
    )
  })
})

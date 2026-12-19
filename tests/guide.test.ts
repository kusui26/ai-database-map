/**
 * 使い方ガイド（`src/shared/guide.ts`・`docs/261128_fix_PLAN_app_description.md` §4・§5）の約束を固定する。
 *
 * 見ること：
 * - **決めた言葉**：ひとこと（D-1）とできること 4 つ（D-2）は利用者が 2026-12-06 に決めた。変えるときはここも直す
 * - **言葉の決まり**（計画 §4.0）：データに無いもの（物件・家賃・お店・住みやすさ）を思わせる言葉を使わない。
 *   「物件」「家賃」「治安」「学校」は入っていないもの（`limits`）の行にだけ出る
 * - **分かることはデータにあるものだけ**（計画 §5.1）：書いた言葉の元が、カタログ・災害の図・エリアの要約に実在する
 * - 例の質問と `?try`：ガイドにある id だけを受ける（空・大文字・前後の空白・`__proto__` などは受けない）
 * - **例の質問は評価の問に入っている**（計画 §5.2）：最初の画面のボタンと「試す」が送る問の答えを、評価で見続ける
 * - **選んでいるときの質問**（2026-12-19・`docs/261219_user_feedback_chat_station_bug.md` §4.1）：駅・地点を選んでいれば、ボタンは
 *   「この駅…」「この場所…」を聞く（駅名を入れない）。その問も、駅・地点を選んだ文脈で評価にある
 * - **最初の画面の言葉は前より増やさない**：ひとこと＋できることの名前は、前の 1 文と例のチップ 4 つを超えない
 * - **1 つの源**：ひとことと できることの名前は `guide.ts` にしか書かれていない（画面・メタ情報はガイドから読む）
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  appGuide,
  appGuideSchema,
  exampleForTry,
  guideExamples,
  guideJobIdSchema,
  jobQuestionJa,
  jobQuestionsJa,
  primaryExample,
  SELECTED_POINT_JA,
  SELECTED_STATION_JA,
  TRY_PARAM,
  tryHref,
  type AppGuide,
  type GuideJob,
  type GuideJobId,
} from '@/shared/guide'
import { EVAL_CASES } from '@/ai/eval/cases'
import { catalog } from '@/shared/catalog'
import { hazardCatalog } from '@/shared/hazard'
import { areaCatalog } from '@/shared/area-catalog'
import {
  CATEGORIES,
  CATEGORY_LABELS_JA,
  RADIUS_LABELS,
  type Category,
  type HazardGroup,
} from '@/shared/constants'
import { MAX_INPUT_CHARS } from '@/ai/client'
import { FUTURE_LEAD_YEAR } from '@/domain/area-summary/totals'
import { type SelectionSubject } from '@/shared/selection-subject'
import { BANNED_WORDS, ONLY_IN_LIMITS_WORDS } from './fixtures/wording'

/** ガイドの中の文をすべて（場所つきで）。 */
function textsOf(value: unknown, path: string): readonly { path: string; text: string }[] {
  if (typeof value === 'string') return [{ path, text: value }]
  if (Array.isArray(value))
    return value.flatMap((item, index) => textsOf(item, `${path}[${index}]`))
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).flatMap(([key, item]) => textsOf(item, `${path}.${key}`))
  }
  return []
}

const ALL_TEXTS = textsOf(appGuide, 'guide')
const OUTSIDE_LIMITS = ALL_TEXTS.filter((entry) => !entry.path.startsWith('guide.limits'))

/** 深く写す（形の検査で 1 か所だけ壊すため）。 */
function cloneGuide(): AppGuide {
  return structuredClone(appGuide)
}

describe('決めた言葉（D-1・D-2・2026-12-06）', () => {
  it('ひとこと：使い道 → 何のデータを・どうできるか、と短い形', () => {
    expect(appGuide.tagline.useJa).toBe('住む街の下調べや、出店の検討に。')
    expect(appGuide.tagline.whatJa).toBe(
      '全国の駅のまわりの人口・地価・災害リスクなどを、公的なデータで調べて比べられます。',
    )
    expect(appGuide.tagline.longJa).toBe(`${appGuide.tagline.useJa}${appGuide.tagline.whatJa}`)
    expect(appGuide.tagline.shortJa).toBe('駅のまわりを、公的なデータで調べて比べる')
  })

  it('できること 4 つ：アプリでできることで分け、この順に並ぶ', () => {
    expect(appGuide.jobs.map((job) => job.nameJa)).toEqual([
      '駅のまわりを数字で知る',
      '条件に合う駅を探す',
      '災害リスクを確かめる',
      '将来の人口を見る',
    ])
    expect(appGuide.jobs.map((job) => job.id)).toEqual(guideJobIdSchema.options)
  })

  it('題と説明文（検索・SNS）は、ひとことと できることから作る', () => {
    expect(appGuide.titleJa).toBe(`AI Database Map — ${appGuide.tagline.shortJa}`)
    const names = appGuide.jobs.map((job) => job.nameJa).join('・')
    expect(appGuide.descriptionJa).toBe(`${appGuide.tagline.longJa}できること：${names}。`)
  })
})

describe('言葉の決まり：データに無いものを思わせない（計画 §4.0）', () => {
  it.each(BANNED_WORDS)('「%s」はガイドのどこにも無い', (word) => {
    expect(ALL_TEXTS.filter((entry) => entry.text.includes(word))).toEqual([])
  })

  it.each(ONLY_IN_LIMITS_WORDS)('「%s」は入っていないものの行の外に無い', (word) => {
    expect(OUTSIDE_LIMITS.filter((entry) => entry.text.includes(word))).toEqual([])
  })

  it('入っていないものの 1 行目が、物件・家賃・お店が無いことを言う（誤解の起きやすい所で 1 行）', () => {
    const first = appGuide.limits[0]
    expect(first?.titleJa).toContain('物件')
    expect(first?.titleJa).toContain('家賃')
    expect(first?.titleJa).toContain('お店')
    expect(first?.detailJa).toContain('入っていません')
  })

  it('使い道は「下調べ」「検討」として言う（アプリが答えを出すと読ませない）', () => {
    expect(appGuide.tagline.useJa).toContain('下調べ')
    expect(appGuide.tagline.useJa).toContain('検討')
  })

  it('住所は町丁目まで（番地・建物の位置は無い）と言い、地図で選んだ地点の周りも見られると言う（2026-12-09・261208 §9・PR-5）', () => {
    const address = appGuide.limits.find((limit) => limit.detailJa.includes('住所'))
    expect(address?.titleJa).toBe('番地・建物の位置')
    expect(address?.detailJa).toContain('住所は町丁目まで')
    expect(address?.detailJa).toContain('検索欄で探した町丁目の代表点')
    expect(address?.detailJa).toContain('長押し・右クリックした地点の周りが見られます')
    // 地点で数えるのはメッシュの値だけ。地価・バス停は駅のまわりの値（地点では PR-6）——地点の値と思わせない
    expect(address?.detailJa).toContain('地価・バス停は駅のまわりの値')
    // 検索欄の住所は外に出さない（計画 §9.3：説明用ページに書く）
    expect(address?.detailJa).toContain('検索欄の住所は外に送りません')
    // 「まだできません」は、町丁目まで探せるようになって正しくない
    expect(address?.detailJa).not.toContain('まだできません')
  })

  it('限界の題は、住所を引けない MCP にも本当のこと（「住所から探すこと」を「できる」と読める題にしない・2026-12-09）', () => {
    const titles = appGuide.limits.map((limit) => limit.titleJa)
    expect(titles).not.toContain('住所から探すこと')
    expect(titles.filter((title) => title.includes('町丁目'))).toEqual([])
  })

  it('地点のまわりの人口を「出せない」とは、もう言わない（2026-12-09・地点のまわりを数える PR-4）', () => {
    const texts = ALL_TEXTS.map((entry) => entry.text)
    expect(texts.filter((text) => text.includes('まだ出せません'))).toEqual([])
    expect(texts.filter((text) => text.includes('地点の「周りの人口」'))).toEqual([])
  })
})

describe('分かることは、データにあるものだけ（計画 §5.1）', () => {
  /** できることごとに、書いた言葉と、その元（カタログのカテゴリ・災害のグループ・エリアの要約）。 */
  const CLAIMS: Readonly<
    Record<
      GuideJobId,
      {
        words: readonly string[]
        categories: readonly Category[]
        hazardGroups: readonly HazardGroup[]
        area: boolean
      }
    >
  > = {
    know: {
      words: [
        '人口',
        '年齢',
        '所得',
        '地価',
        '働く人',
        '売上',
        '乗降客数',
        'バス停',
        '県内での位置',
      ],
      categories: ['population', 'income', 'land_price', 'employee', 'sales', 'passenger', 'bus'],
      hazardGroups: [],
      area: false,
    },
    find: {
      words: ['並べ', '市区町村', '路線', '駅からの距離'],
      categories: CATEGORIES,
      hazardGroups: [],
      area: false,
    },
    hazard: {
      words: ['浸水', '土砂災害', '津波', '高潮', '想定区域', '警報', '避難場所'],
      categories: [],
      hazardGroups: ['flood', 'inland_flood', 'landslide', 'tsunami', 'storm_surge'],
      area: false,
    },
    future: {
      words: [`${FUTURE_LEAD_YEAR} 年`, '人口と年齢', '推計', '市区町村', '沿線'],
      categories: ['population_forecast'],
      hazardGroups: [],
      area: true,
    },
  }

  it.each(appGuide.jobs.map((job) => [job.id, job] as const))(
    '%s：書いた言葉が分かることに入っていて、その元が実在する',
    (id, job) => {
      const claim = CLAIMS[id]
      claim.words.forEach((word) => expect(job.learnsJa).toContain(word))
      claim.categories.forEach((category) => expect(catalog.categories).toContain(category))
      claim.hazardGroups.forEach((group) => expect(hazardCatalog.groups).toContain(group))
      if (claim.area) expect(areaCatalog.metrics.length).toBeGreaterThan(0)
    },
  )

  it('「年齢」の元：駅のまわりの年齢の指標がカタログにある', () => {
    expect(catalog.entries.some((entry) => entry.baseMetric === 'pop65_share')).toBe(true)
  })

  it('「並べる」の元：順位にできる指標がカタログにある', () => {
    expect(catalog.entries.some((entry) => entry.rankable)).toBe(true)
  })

  it(`将来の年（${FUTURE_LEAD_YEAR} 年）は、アプリの将来推計の既定の年と同じで、その年の推計がカタログにある`, () => {
    expect(
      catalog.entries.some(
        (entry) => entry.category === 'population_forecast' && entry.year === FUTURE_LEAD_YEAR,
      ),
    ).toBe(true)
  })
})

describe('データの行（説明用ページ）', () => {
  it('集計の半径の幅は、半径の 6 段の端から作る（500m〜20km）', () => {
    expect(appGuide.data.leadJa).toContain(
      `半径 ${RADIUS_LABELS[500]}〜${RADIUS_LABELS[20000]} の範囲`,
    )
    expect(appGuide.data.leadJa).toContain('国や自治体が公開しているデータ')
    expect(appGuide.data.leadJa).toContain('推計')
  })

  it('駅のまわりの指標の名前は、カテゴリの名前そのもので、カタログのカテゴリを全部含む', () => {
    expect(appGuide.data.topicsJa).toEqual(
      CATEGORIES.map((category) => CATEGORY_LABELS_JA[category]),
    )
    catalog.categories.forEach((category) =>
      expect(appGuide.data.topicsJa).toContain(CATEGORY_LABELS_JA[category]),
    )
  })
})

describe('例の質問と ?try（計画 §6.1）', () => {
  it('できることの 1 つ目の例の id は、できることの id と同じ（/?try=know がそのできることを聞く）', () => {
    appGuide.jobs.forEach((job) => expect(job.examples[0]?.id).toBe(job.id))
  })

  it('例の id は重ならず、URL にそのまま載る形', () => {
    const ids = guideExamples.map((example) => example.id)
    expect(new Set(ids).size).toBe(ids.length)
    ids.forEach((id) => expect(encodeURIComponent(id)).toBe(id))
  })

  it('例の質問は空でなく、チャットに送れる長さ（サーバの上限以下）', () => {
    guideExamples.forEach((example) => {
      expect(example.questionJa.trim().length).toBeGreaterThan(0)
      expect(example.questionJa.length).toBeLessThanOrEqual(MAX_INPUT_CHARS)
    })
  })

  it('ガイドにある id は、その例を返す（説明用ページだけの 2 つ目の例も）', () => {
    guideExamples.forEach((example) => expect(exampleForTry(example.id)).toBe(example))
    expect(exampleForTry('future-compare')?.questionJa).toBe('横浜市と川崎市の将来の人口を比べて')
  })

  it.each([
    ['無い', null],
    ['空', ''],
    ['空白だけ', ' '],
    ['大文字', 'KNOW'],
    ['前に空白', ' know'],
    ['後ろに空白', 'know '],
    ['改行つき', 'know\n'],
    ['1 文字足りない', 'kno'],
    ['1 文字多い', 'knows'],
    ['途中まで', 'future-'],
    ['続きがある', 'future-compare-x'],
    ['__proto__', '__proto__'],
    ['constructor', 'constructor'],
    ['toString', 'toString'],
    ['hasOwnProperty', 'hasOwnProperty'],
    ['別の値をつないだ', 'know&try=find'],
    ['任意の文', '横浜市でおすすめの駅は？'],
  ])('%s は受けない（null）', (_label, id) => {
    expect(exampleForTry(id)).toBeNull()
  })

  it('「試す」のリンクは /?try=<id> で、URL から読むと同じ id に戻る', () => {
    expect(TRY_PARAM).toBe('try')
    expect(tryHref('find')).toBe('/?try=find')
    guideExamples.forEach((example) => {
      const url = new URL(tryHref(example.id), 'https://example.test')
      expect(url.pathname).toBe('/')
      expect(url.searchParams.get(TRY_PARAM)).toBe(example.id)
    })
  })
})

describe('例の質問は評価の問に入っている（計画 §5.2）', () => {
  // 最初の画面のボタンと「試す」は、押した人が答えを選べない。だから答えが 1 回で図まで出ることを評価で見続ける。
  it.each(guideExamples.map((example) => [example.id, example.questionJa] as const))(
    '%s（「%s」）の問が評価にあり、図を求めている',
    (_id, question) => {
      const evalCase = EVAL_CASES.find((testCase) => testCase.query === question)
      expect(evalCase, question).toBeDefined()
      expect(evalCase?.expect.panels?.length ?? 0, question).toBeGreaterThan(0)
    },
  )
})

describe('代表の例の質問（最初の画面のボタン・携帯の案内が聞く）', () => {
  it('できることごとに 1 つ目の例を返す', () => {
    appGuide.jobs.forEach((job) => expect(primaryExample(job)).toBe(job.examples[0]))
    expect(appGuide.jobs.map((job) => primaryExample(job).id)).toEqual(guideJobIdSchema.options)
  })

  it('例の質問が無いできることは、壊れたガイドとして投げる（黙って空のボタンを出さない）', () => {
    const broken: GuideJob = {
      id: 'know',
      nameJa: '名前',
      learnsJa: '分かること',
      icon: 'bars',
      examples: [],
      selectedQuestionsJa: { station: 'この駅の質問', point: 'この場所の質問' },
    }
    expect(() => primaryExample(broken)).toThrow('know')
    expect(() => jobQuestionJa(broken, 'none')).toThrow('know')
  })
})

describe('選んでいるときの質問（最初の画面のボタン・答えのあとの候補・2026-12-19・261219 §4.1）', () => {
  const SUBJECTS: readonly SelectionSubject[] = ['none', 'station', 'point']
  // 何も選んでいないときの例の場所。選んでいるときの質問に持ち込むと、選んでいない場所について聞く（261219 §3.1 の取り違え）。
  const EXAMPLE_PLACES = ['武蔵小杉', '横浜', '亀有', '東急東横線']

  it('できることごとに、選んでいない（代表の例）・駅・地点の質問を返す', () => {
    appGuide.jobs.forEach((job) => {
      expect(jobQuestionJa(job, 'none'), job.id).toBe(primaryExample(job).questionJa)
      expect(jobQuestionJa(job, 'station'), job.id).toBe(job.selectedQuestionsJa.station)
      expect(jobQuestionJa(job, 'point'), job.id).toBe(job.selectedQuestionsJa.point)
    })
  })

  it(`駅は「${SELECTED_STATION_JA}」、地点は「${SELECTED_POINT_JA}」で始まり、例の場所を入れない`, () => {
    appGuide.jobs.forEach((job) => {
      expect(job.selectedQuestionsJa.station.startsWith(SELECTED_STATION_JA), job.id).toBe(true)
      expect(job.selectedQuestionsJa.point.startsWith(SELECTED_POINT_JA), job.id).toBe(true)
    })
    const selected = SUBJECTS.filter((subject) => subject !== 'none').flatMap(jobQuestionsJa)
    expect(
      selected.filter((question) => EXAMPLE_PLACES.some((place) => question.includes(place))),
    ).toEqual([])
  })

  it('できること 4 つの質問を、できることの順に返す（ボタンと答えのあとの候補が同じ並び）', () => {
    SUBJECTS.forEach((subject) => {
      expect(jobQuestionsJa(subject), subject).toEqual(
        appGuide.jobs.map((job) => jobQuestionJa(job, subject)),
      )
    })
    expect(jobQuestionsJa('none')).toEqual(
      appGuide.jobs.map((job) => primaryExample(job).questionJa),
    )
  })

  it('同じ組の中で、2 つのできることに同じ質問を使わない', () => {
    SUBJECTS.forEach((subject) => {
      const questions = jobQuestionsJa(subject)
      expect(new Set(questions).size, subject).toBe(questions.length)
    })
  })

  it('チャットに送れる長さ（サーバの上限以下）', () => {
    SUBJECTS.flatMap(jobQuestionsJa).forEach((question) => {
      expect(question.length, question).toBeGreaterThan(0)
      expect(question.length, question).toBeLessThanOrEqual(MAX_INPUT_CHARS)
    })
  })
})

describe('選んでいるときの質問は、選んだ文脈で評価の問に入っている（261219 §12.1）', () => {
  // 押した人は答えを選べない（例の質問と同じ）。駅は selectedGrp、地点は selectedPoint を同送した問で、答えを評価で見続ける。
  it.each(appGuide.jobs.map((job) => [job.id, job.selectedQuestionsJa.station] as const))(
    '駅：%s（「%s」）の問が、駅を選んだ文脈で評価にある',
    (_id, question) => {
      const evalCase = EVAL_CASES.find(
        (testCase) => testCase.query === question && testCase.selectedGrp !== undefined,
      )
      expect(evalCase, question).toBeDefined()
    },
  )

  it.each(appGuide.jobs.map((job) => [job.id, job.selectedQuestionsJa.point] as const))(
    '地点：%s（「%s」）の問が、地点を選んだ文脈で評価にある',
    (_id, question) => {
      const evalCase = EVAL_CASES.find(
        (testCase) => testCase.query === question && testCase.selectedPoint !== undefined,
      )
      expect(evalCase, question).toBeDefined()
    },
  )
})

describe('最初の画面の言葉は前より増やさない（計画 §6.3・2026-12 の PR-2）', () => {
  // 前の最初の画面：「駅周辺のデータ（乗降客数、人口、地価、バス停数、事業所数、従業者数）について質問してください。」（47 字）と、
  // 例のチップ 4 つ（東京駅の人口推移を見せて・亀有駅は浸水しますか？・神奈川県の乗降客の増加が大きい駅は？・品川駅について教えて＝51 字）。
  const BEFORE_CHARS = 47 + 51

  it(`ひとこと＋できること 4 つの名前は ${BEFORE_CHARS} 字以内`, () => {
    const names = appGuide.jobs.map((job) => job.nameJa).join('')
    expect(appGuide.tagline.longJa.length + names.length).toBeLessThanOrEqual(BEFORE_CHARS)
  })
})

describe('形（Zod）', () => {
  it('ガイドは自分の形を通り、JSON にしても変わらない（共通 API がそのまま返す）', () => {
    expect(appGuideSchema.parse(appGuide)).toEqual(appGuide)
    expect(JSON.parse(JSON.stringify(appGuide))).toEqual(appGuide)
  })

  it('例の id が重なると落ちる', () => {
    const guide = cloneGuide()
    guide.jobs[3]?.examples.push({ id: 'know', questionJa: '重なり' })
    const result = appGuideSchema.safeParse(guide)
    expect(result.success).toBe(false)
    expect(result.error?.issues.map((issue) => issue.message).join()).toContain('重なっている')
  })

  it('1 つ目の例の id が、できることの id と違うと落ちる', () => {
    const guide = cloneGuide()
    const job = guide.jobs[1]
    if (job === undefined) throw new Error('できることが足りない')
    job.examples = [{ id: 'find-other', questionJa: '別の id' }]
    const result = appGuideSchema.safeParse(guide)
    expect(result.success).toBe(false)
    expect(result.error?.issues.map((issue) => issue.message).join()).toContain('find')
  })

  it.each(['Know', 'know_1', 'know-', '-know', 'know--x', 'がいど', ''])(
    '例の id の形が違うと落ちる（%s）',
    (id) => {
      const guide = cloneGuide()
      guide.jobs[3]?.examples.push({ id, questionJa: '形の違う id' })
      expect(appGuideSchema.safeParse(guide).success).toBe(false)
    },
  )

  it.each([
    ['station', '青山一丁目駅の水害リスクは？', SELECTED_STATION_JA],
    ['station', '亀有駅は浸水しますか？', SELECTED_STATION_JA],
    ['point', '選んだ地点の水害リスクは？', SELECTED_POINT_JA],
  ] as const)(
    '選んでいるときの質問（%s）が「この駅」「この場所」で始まらないと落ちる（「%s」）',
    (subject, question, lead) => {
      const guide = cloneGuide()
      const job = guide.jobs[2]
      if (job === undefined) throw new Error('できることが足りない')
      job.selectedQuestionsJa[subject] = question
      const result = appGuideSchema.safeParse(guide)
      expect(result.success).toBe(false)
      expect(result.error?.issues.map((issue) => issue.message).join()).toContain(lead)
    },
  )

  it('選んでいるときの質問が無いできることは落ちる', () => {
    const guide = cloneGuide()
    const [first, ...rest] = guide.jobs
    if (first === undefined) throw new Error('できることが足りない')
    const withoutSelected = Object.fromEntries(
      Object.entries(first).filter(([key]) => key !== 'selectedQuestionsJa'),
    )
    expect(appGuideSchema.safeParse({ ...guide, jobs: [withoutSelected, ...rest] }).success).toBe(
      false,
    )
  })

  it('できることは 4 つちょうど・入っていないものは 3 つまで・手順は 3 つ', () => {
    const fewer = cloneGuide()
    fewer.jobs.pop()
    expect(appGuideSchema.safeParse(fewer).success).toBe(false)

    const moreLimits = cloneGuide()
    moreLimits.limits.push({ titleJa: '4 つ目', detailJa: '多すぎる' })
    expect(appGuideSchema.safeParse(moreLimits).success).toBe(false)

    const steps = cloneGuide()
    steps.howToStart.stepsJa.push('4 つ目')
    expect(appGuideSchema.safeParse(steps).success).toBe(false)
  })
})

describe('1 つの源（説明の文を画面に直書きしない・計画 §5.1）', () => {
  const SRC = join(process.cwd(), 'src')
  const GUIDE_FILE = 'src/shared/guide.ts'

  function sourceFiles(dir: string): readonly string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) return sourceFiles(path)
      return /\.tsx?$/.test(name) ? [path] : []
    })
  }

  const FILES = sourceFiles(SRC).map((path) => ({
    path: relative(process.cwd(), path),
    text: readFileSync(path, 'utf-8'),
  }))

  // 説明の文。**例の質問は入れない**——例の質問は評価の問（`src/ai/eval/cases.ts`）にも入れて答えを見続けるもの
  // （計画 §5.2・下の「例の質問は評価の問に入っている」）。
  const COPY = [
    appGuide.tagline.useJa,
    appGuide.tagline.whatJa,
    appGuide.tagline.shortJa,
    ...appGuide.jobs.flatMap((job) => [job.nameJa, job.learnsJa]),
    ...appGuide.scenes.map((scene) => scene.detailJa),
    ...appGuide.limits.flatMap((limit) => [limit.titleJa, limit.detailJa]),
    appGuide.howToStart.lineJa,
  ]

  it.each(COPY)('「%s」は guide.ts にしか書かれていない', (copy) => {
    const holders = FILES.filter((file) => file.text.includes(copy)).map((file) => file.path)
    expect(holders).toEqual([GUIDE_FILE])
  })

  it('メタ情報・About・説明用ページはガイドを読む', () => {
    const read = (path: string): string => readFileSync(join(process.cwd(), path), 'utf-8')
    ;['src/app/layout.tsx', 'src/components/AboutDialog.tsx', 'src/app/about/page.tsx'].forEach(
      (path) => expect(read(path)).toContain("from '@/shared/guide'"),
    )
  })

  it('前の説明の文（データの名前が主語）が残っていない', () => {
    const read = (path: string): string => readFileSync(join(process.cwd(), path), 'utf-8')
    expect(read('src/app/layout.tsx')).not.toContain('駅×半径のオープンデータ地図')
    expect(read('src/app/layout.tsx')).not.toContain('オープンデータ（乗降客数')
    expect(read('src/components/AboutDialog.tsx')).not.toContain('実験的な Web アプリ')
  })
})

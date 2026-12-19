/**
 * 使い方ガイド——「このアプリで何ができるか」の**単一の真実**（`docs/261128_fix_PLAN_app_description.md` §4・§5）。
 *
 * 説明用ページ（`/about`）・About（ⓘ）・検索や SNS の説明文（`layout.tsx`）が、ここを読む。今後は最初の画面と
 * AI の「何ができる？」と MCP の `instructions` も読む（計画の PR-2・PR-3）。同じ文を場所ごとに書くと、データを足すたびに
 * 説明がずれる（2026-11-28 に確かめたとき、挙げるデータが場所ごとに違っていた・計画 §2.1）。共通 API は `GET /api/guide`。
 *
 * ## 言葉の決まり（計画 §4.0・2026-12-06 の指摘）
 *
 * このアプリが持っているのは**駅のまわりの公的なデータ**（統計・地価公示・災害の想定区域）で、物件・家賃・個々のお店の
 * 情報ではない。だから：調べる対象はいつも「駅のまわり」。動詞はデータでできることだけ（知る・比べる・探す・確かめる・見る。
 * 「選ぶ」「備える」は使わない）。使い道は「下調べ」「検討」として言う。入っていないもの（`limits`）は説明用ページ・
 * AI の答え・MCP にだけ書く。外した言葉が戻らないことは `tests/guide.test.ts` が見ている。
 *
 * ひとこと（D-1）とできること 4 つ（D-2）は、利用者が 2026-12-06 に決めた言葉。
 */

import { z } from 'zod'
import { CATEGORIES, CATEGORY_LABELS_JA, RADII_M, radiusLabel } from './constants'
import { type SelectionSubject } from './selection-subject'

// --- 形 -------------------------------------------------------------------------------

/** できること 4 つの id。最初の例の質問の id と同じ（`/?try=know` が、そのできることの例を聞く）。 */
export const guideJobIdSchema = z.enum(['know', 'find', 'hazard', 'future'])
export type GuideJobId = z.infer<typeof guideJobIdSchema>

/** できることの絵（形の名前）。絵そのものは描く側が持つ。 */
export const guideIconSchema = z.enum(['bars', 'filter', 'waves', 'trend'])
export type GuideIcon = z.infer<typeof guideIconSchema>

/** 例の質問の id の形：小文字の英語を `-` でつないだもの（URL にそのまま載る・`/?try=future-compare`）。 */
const EXAMPLE_ID_PATTERN = /^[a-z]+(?:-[a-z]+)*$/

/** 例の質問。押すと（`/?try=<id>` から開くと）そのまま AI に聞く。 */
export const guideExampleSchema = z.object({
  id: z.string().regex(EXAMPLE_ID_PATTERN),
  questionJa: z.string().min(1),
})
export type GuideExample = z.infer<typeof guideExampleSchema>

/** 選んでいる駅を指す言い方（サーバの地図文脈が、選んでいる駅に決める・`ai/system-prompt.ts` の `mapContextPrompt`）。 */
export const SELECTED_STATION_JA = 'この駅'
/** 選んでいる地点を指す言い方（サーバの地図文脈が、地図で選んだ地点に決める・`pointContextPrompt`）。 */
export const SELECTED_POINT_JA = 'この場所'

/**
 * 駅・地点を選んでいるときに聞く質問（最初の画面のボタン・アプリの案内の答えのあとの候補・2026-12-19・
 * `docs/261219_user_feedback_chat_station_bug.md` §4.1）。**駅名を入れない**——「この駅」「この場所」で始め、サーバが選んでいる駅・
 * 地点に決める。駅名を書くと、質問に書いた駅が選んでいる駅より優先され（青山一丁目を選んだまま「亀有駅は…」を送った・
 * 261219 §3）、同じ名前の駅（日吉は神奈川県と京都府）では聞き返しうる。
 */
export const guideSelectedQuestionsSchema = z.object({
  station: z.string().startsWith(SELECTED_STATION_JA, {
    error: `駅を選んでいるときの質問は「${SELECTED_STATION_JA}」で始める（駅名を入れない）`,
  }),
  point: z.string().startsWith(SELECTED_POINT_JA, {
    error: `地点を選んでいるときの質問は「${SELECTED_POINT_JA}」で始める`,
  }),
})
export type GuideSelectedQuestions = z.infer<typeof guideSelectedQuestionsSchema>

/** できること 1 つ。主語は利用者、データの名前は「分かること」（`learnsJa`）の中に入れる。 */
export const guideJobSchema = z.object({
  id: guideJobIdSchema,
  nameJa: z.string().min(1),
  /** 分かること（1 行）。カタログ・災害の図・エリアの要約にあるものだけを書く。 */
  learnsJa: z.string().min(1),
  icon: guideIconSchema,
  /** 1 つ目が代表（何も選んでいないときに最初の画面のボタンが聞く）。2 つ目からは説明用ページにだけ出す。 */
  examples: z.array(guideExampleSchema).min(1),
  /** 駅・地点を選んでいるときに、最初の画面のボタンが聞く質問（例の代わり）。 */
  selectedQuestionsJa: guideSelectedQuestionsSchema,
})
export type GuideJob = z.infer<typeof guideJobSchema>

/** ひとこと。2 行で見せる所は使い道（`useJa`）と中身（`whatJa`）を分けて、1 行の所は `longJa`。 */
export const guideTaglineSchema = z.object({
  /** 使い道：「住む街の下調べや、出店の検討に。」 */
  useJa: z.string().min(1),
  /** 何のデータを・どうできるか。 */
  whatJa: z.string().min(1),
  /** `useJa` ＋ `whatJa`。 */
  longJa: z.string().min(1),
  /** 狭い所（ブラウザの題・携帯の初回の案内）。 */
  shortJa: z.string().min(1),
})
export type GuideTagline = z.infer<typeof guideTaglineSchema>

/** こんな検討の材料に（使われ方）。説明用ページだけに出す。 */
export const guideSceneSchema = z.object({ nameJa: z.string().min(1), detailJa: z.string().min(1) })
export type GuideScene = z.infer<typeof guideSceneSchema>

/** 入っていないもの・できないこと。説明用ページ・AI の答え・MCP にだけ出す（最初の画面には置かない）。 */
export const guideLimitSchema = z.object({
  titleJa: z.string().min(1),
  detailJa: z.string().min(1),
})
export type GuideLimit = z.infer<typeof guideLimitSchema>

export const guideHowToStartSchema = z.object({
  /** 1 行（最初の画面・AI の答え）。 */
  lineJa: z.string().min(1),
  /** 3 つの手順（説明用ページ）。 */
  stepsJa: z.array(z.string().min(1)).length(3),
})

/** 説明用ページの「データ」：何のデータを、どの範囲で集計しているか。 */
export const guideDataSchema = z.object({
  leadJa: z.string().min(1),
  /** 駅のまわりで集計している指標の大分類（カタログのカテゴリの名前）。 */
  topicsJa: z.array(z.string().min(1)).min(1),
})

export const appGuideSchema = z
  .object({
    appName: z.string().min(1),
    /** ブラウザの題・SNS の題。 */
    titleJa: z.string().min(1),
    /** 検索・SNS の説明文。 */
    descriptionJa: z.string().min(1),
    tagline: guideTaglineSchema,
    jobs: z.array(guideJobSchema).length(guideJobIdSchema.options.length),
    scenes: z.array(guideSceneSchema).min(1),
    limits: z.array(guideLimitSchema).min(1).max(3),
    howToStart: guideHowToStartSchema,
    data: guideDataSchema,
  })
  .superRefine((guide, ctx) => {
    const exampleIds = guide.jobs.flatMap((job) => job.examples.map((example) => example.id))
    if (new Set(exampleIds).size !== exampleIds.length) {
      ctx.addIssue({
        code: 'custom',
        message: `例の質問の id が重なっている：${exampleIds.join(', ')}`,
      })
    }
    guide.jobs
      .filter((job) => job.examples[0]?.id !== job.id)
      .forEach((job) => {
        ctx.addIssue({
          code: 'custom',
          message: `${job.id} の 1 つ目の例の id が、できることの id と違う`,
        })
      })
  })
export type AppGuide = z.infer<typeof appGuideSchema>

// --- 中身 -----------------------------------------------------------------------------

const APP_NAME = 'AI Database Map'

const TAGLINE = {
  useJa: '住む街の下調べや、出店の検討に。',
  whatJa: '全国の駅のまわりの人口・地価・災害リスクなどを、公的なデータで調べて比べられます。',
  shortJa: '駅のまわりを、公的なデータで調べて比べる',
} as const

// 選んでいるときの質問（`selectedQuestionsJa`）は、どれも評価の問で答えを確かめた言い方（`src/ai/eval/cases.ts`・
// `tests/guide.test.ts`）。駅の「探す」は選んだ駅を起点に 5km（道具の説明の例「竹橋から 5km 範囲で」と同じ・郊外でも数駅は入る）、
// 地点の「探す」は近い駅（地点を起点に絞る順位表は無い・`near` の起点は駅だけ）。
const JOBS: readonly GuideJob[] = [
  {
    id: 'know',
    nameJa: '駅のまわりを数字で知る',
    learnsJa: '人口と年齢・所得・地価・働く人・売上（推計）・乗降客数・バス停と、県内での位置',
    icon: 'bars',
    examples: [{ id: 'know', questionJa: '武蔵小杉駅の周辺はどんなエリア？' }],
    selectedQuestionsJa: {
      station: 'この駅の周辺はどんなエリア？',
      point: 'この場所の周りの人口は？',
    },
  },
  {
    id: 'find',
    nameJa: '条件に合う駅を探す',
    learnsJa: '指標で駅を並べて、市区町村・路線・駅からの距離で絞る',
    icon: 'filter',
    examples: [{ id: 'find', questionJa: '横浜市で人口が増えている駅は？' }],
    selectedQuestionsJa: {
      station: 'この駅から 5km 以内で、人口が増えている駅は？',
      point: 'この場所に近い駅は？',
    },
  },
  {
    id: 'hazard',
    nameJa: '災害リスクを確かめる',
    learnsJa: '浸水・土砂災害・津波・高潮の想定区域、いまの警報、近くの避難場所',
    icon: 'waves',
    examples: [{ id: 'hazard', questionJa: '亀有駅は浸水しますか？' }],
    selectedQuestionsJa: {
      station: 'この駅の水害リスクは？',
      point: 'この場所の水害リスクは？',
    },
  },
  {
    id: 'future',
    nameJa: '将来の人口を見る',
    learnsJa: '2050 年までの人口と年齢（推計）、市区町村や沿線の全体',
    icon: 'trend',
    examples: [
      { id: 'future', questionJa: '東急東横線の沿線の人口は、2050年までにどうなる？' },
      { id: 'future-compare', questionJa: '横浜市と川崎市の将来の人口を比べて' },
    ],
    selectedQuestionsJa: {
      station: 'この駅のまわりの人口は、2050年までにどうなる？',
      point: 'この場所の周りの人口は2050年にどうなる？',
    },
  },
]

/** CLAUDE.md の想定（個人の住宅購入検討・店舗出店の商圏分析・鉄道会社の輸送計画）を、利用者の言葉にしたもの。 */
const SCENES: readonly GuideScene[] = [
  {
    nameJa: '住む街の下調べ',
    detailJa: '候補の駅を、人口の増減・年齢・地価・災害リスク・将来の人口で比べる',
  },
  {
    nameJa: '出店の検討',
    detailJa: '候補の駅のまわりの人口・働く人・売上（推計）・乗降客数を比べる',
  },
  { nameJa: '沿線の需要の見通し', detailJa: '駅の乗降客数の推移と、沿線の将来の人口を見る' },
]

const LIMITS: readonly GuideLimit[] = [
  {
    // 2026-12-10：中古マンションの取引価格（駅ごとの平均）を足した（`docs/261210_user_feedback_real_estate.md` §8.1）。
    // 「個々の」が物件・売り出し価格・家賃・お店のすべてに掛かる。MCP の instructions の先頭（512 字）に題が入るので短く書く。
    titleJa: '個々の物件・売り出し価格・家賃・お店、治安・学校など',
    detailJa: '入っていません。地価は地価公示、マンションは駅ごとの取引価格の平均です。',
  },
  {
    titleJa: '番地・建物の位置',
    // 住所は町丁目まで（2026-12-09・`docs/261208_PLAN_point_area.md` §9・PR-5）。検索欄で選んだ町丁目は、その代表点を地点にする
    // （地点のカード・地点の円）。地図で選んだ地点の周り（人口・年齢・将来の人口と、災害リスク・近くの駅）は PR-4 から。地価・
    // バス停は駅のまわりの値だけ（地点では PR-6）。検索欄の住所は自前の DB だけで引き、外の地図サービスにも AI にも送らない
    // （§9.3。チャットに書いた文は AI に渡る）。説明用ページは携帯で 2 画面以内（`ui.about-page.smoke.py`）——地点で見られる値の
    // 並びは地点のカードが言うので、ここでは「周りが見られます」までにした（1,712px → 1,672px・2026-12-09）。MCP の instructions は題だけを並べる——MCP は住所を
    // 引けないので、題は「住所から探すこと」の言い換えにせず、アプリにも MCP にも本当のこと（番地・建物の位置は無い）にする。
    detailJa:
      '住所は町丁目まで。検索欄で探した町丁目の代表点か、地図を長押し・右クリックした地点の周りが見られます（地価・バス停は駅のまわりの値）。検索欄の住所は外に送りません。',
  },
  {
    titleJa: '将来の断定',
    detailJa: '将来の人口は推計です（国の推計を、駅のまわりに割り振ったもの）。',
  },
]

const HOW_TO_START = {
  lineJa: '駅名を入れるか、下の例を押すだけ。AI が地図と図で答えます。',
  stepsJa: [
    '駅名を入れるか、地図の駅を押す',
    'AI に聞く（例を押すだけでもよい）',
    '図と地図で確かめる',
  ],
}

/** 集計の半径の幅（「500m〜20km」）。半径の 6 段から作る（段を変えたら説明も変わる）。 */
function radiusRangeJa(): string {
  const smallest = Math.min(...RADII_M)
  const largest = Math.max(...RADII_M)
  return `${radiusLabel(smallest)}〜${radiusLabel(largest)}`
}

// 災害（想定区域・警報・避難場所）は半径で集計しないので、ここでは言わない（できることの「災害リスクを確かめる」が言う）。
const DATA = {
  leadJa: `国や自治体が公開しているデータを、全国の駅から半径 ${radiusRangeJa()} の範囲ごとに集計しています（売上と将来の人口は推計）。`,
  topicsJa: CATEGORIES.map((category) => CATEGORY_LABELS_JA[category]),
}

const LONG_TAGLINE_JA = `${TAGLINE.useJa}${TAGLINE.whatJa}`
const JOB_NAMES_JA = JOBS.map((job) => job.nameJa).join('・')

/** ガイド（モジュールを読んだ時に形を確かめる。壊れていたら起動で落ちる＝カタログと同じ流儀）。 */
export const appGuide: AppGuide = appGuideSchema.parse({
  appName: APP_NAME,
  titleJa: `${APP_NAME} — ${TAGLINE.shortJa}`,
  descriptionJa: `${LONG_TAGLINE_JA}できること：${JOB_NAMES_JA}。`,
  tagline: { ...TAGLINE, longJa: LONG_TAGLINE_JA },
  jobs: JOBS,
  scenes: SCENES,
  limits: LIMITS,
  howToStart: HOW_TO_START,
  data: DATA,
})

// --- 引く -----------------------------------------------------------------------------

/** 説明用ページの「試す」が使う URL の鍵（`/?try=<例の id>`）。 */
export const TRY_PARAM = 'try'

/** 例の質問すべて（できることの順・その中の順）。 */
export const guideExamples: readonly GuideExample[] = appGuide.jobs.flatMap((job) => job.examples)

/**
 * できることの代表の例の質問（1 つ目）。何も選んでいないときに、最初の画面のボタンと携帯の初回の案内が聞く。
 * 形の検査（1 つ目の例の id ＝ できることの id）を通っているので必ずある。無ければガイドが壊れている。
 */
export function primaryExample(job: GuideJob): GuideExample {
  const example = job.examples[0]
  if (example === undefined)
    throw new Error(`できること ${job.id} に例の質問が無い（src/shared/guide.ts）`)
  return example
}

/**
 * できることの、いま聞く質問（最初の画面のボタン・アプリの案内の答えのあとの候補・2026-12-19・261219 §5）。
 * 駅・地点を選んでいれば、それについて聞く（「この駅…」「この場所…」）。選んでいなければ代表の例。
 */
export function jobQuestionJa(job: GuideJob, subject: SelectionSubject): string {
  if (subject === 'station') return job.selectedQuestionsJa.station
  if (subject === 'point') return job.selectedQuestionsJa.point
  return primaryExample(job).questionJa
}

/** できること 4 つの、いま聞く質問（できることの順）。 */
export function jobQuestionsJa(subject: SelectionSubject): readonly string[] {
  return appGuide.jobs.map((job) => jobQuestionJa(job, subject))
}

/**
 * `?try=` の値 → 例の質問。**ガイドにある id だけ**を受け、それ以外（空・大文字・前後の空白・`__proto__` など）は null。
 * 任意の文を URL から送らせない——リンクを踏ませて勝手に質問させないため（計画 §6.1）。
 */
export function exampleForTry(id: string | null): GuideExample | null {
  if (id === null) return null
  return guideExamples.find((example) => example.id === id) ?? null
}

/** 例の質問を地図アプリで聞くリンク（説明用ページの「試す」）。 */
export function tryHref(exampleId: string): string {
  return `/?${TRY_PARAM}=${encodeURIComponent(exampleId)}`
}

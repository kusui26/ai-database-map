/**
 * AI の道具 `getAppGuide`（アプリのチャットだけ・2026-12・`docs/261128_fix_PLAN_app_description.md` §6.4・PR-3・D-4）。
 *
 * 「このアプリで何ができますか？」「はじめてです」「何を聞けばいい？」に、使い方ガイド（`src/shared/guide.ts`）から答える。
 * 以前は道具を呼ばず、システムプロンプトの役割の 1 文（データの名前の列挙）から「乗降客数・人口・所得…を確認・比較できます。
 * どのようなデータをご覧になりますか？」と、データの名前を並べて聞き返していた（計画 §2.2）。
 *
 * - **聞かれたときだけ読む**（システムプロンプトに段落を足さない）。答え方は返却の `answerGuide` で縛る（B4・B5 で効いた形）
 * - 答えのあとの候補（チップ）は、できること 4 つの質問。画面が推し量らないよう、副産物（`guide`）でサーバが決める
 *   （`assemble.ts` の `suggestionsFor` → `/api/chat` の `data-suggestions`）。**選んでいる駅・地点があれば、それについて聞く**
 *   （2026-12-19・`docs/261219_user_feedback_chat_station_bug.md` §7・最初の画面のボタンと同じ `jobQuestionsJa`）。
 *   変わるのは候補だけで、モデルに返すもの（`appGuideForLlm`）は選択に依らず同じ——今の答え方を変えない
 * - **MCP には出さない**——外の AI には同じ中身を MCP の `instructions` で渡す（`ai/mcp-instructions.ts`）。だから
 *   `TOOL_SPECS`（Gemini と MCP の共通の名簿）には入れず、チャットの道具（`tools.ts`）にだけ登録する
 *
 * ⚠ 道具の説明は、見せた回の**全部の問いに効く**（B5d：説明の 1 語で関係の無い問が崩れた）。だからモデルに見せるのは、
 * アプリそのものについての問いの回だけ（`app-question.ts`・`tools.ts` の `activeToolNames`）——毎回見せていたときは、
 * 見せるだけで「東京駅と新宿駅の人口を比べて」が駅の詳細を使わなくなった（全問の A/B・2026-12-06）。見せる回のためにも、
 * 説明にはほかの道具の名前・データの名前・地図の言葉を書かない。足すより外すほうが安全（`area-summary/tool.ts` の注）。
 */

import { z } from 'zod'
import { appGuide, jobQuestionsJa, primaryExample } from '@/shared/guide'
import { type SelectionSubject } from '@/shared/selection-subject'
// 型だけ（`tool-specs.ts` の型を借りる。実行時の依存は作らない）。
import type { ToolRunResult } from '@/ai/tool-specs'

export const APP_GUIDE_DESCRIPTION_JA =
  'このアプリそのものの案内（できること 4 つと例の質問・使い方・入っていないもの）を返す。' +
  '「このアプリで何ができる？」「何に使える？」「はじめてです」「何を聞けばいい？」「使い方は？」のように、アプリについて聞かれたときだけ呼ぶ。' +
  '答え方は返却の answerGuide に従う。'

/** 答えの 3 文目（チャットでは、例の質問が答えの下に候補として出る）。 */
const NEXT_STEP_JA = '気になる駅名を入れるか、下の例から選んでください。'

/**
 * 答え方（計画 §6.4）。答えは**サーバが文案ごと渡す**（`answerJa`）。以前は「①ひとこと ②できること 4 つ ③どう始めるか」の
 * 組み立てを言葉で渡し、本物の Gemini が 1 文目だけで答えを終える回があった（2026-12-06）——文の型を渡すと、型を写して
 * 終える（住所の断りでも同じ・`address-question.ts`）。質問に合わせて替えるのは 2 文目だけ。
 * 文案だけを渡すと、1 文目の括弧（入っていないもの）を 5 回中 3 回落とした——括弧を言うことは別に言う。
 */
export const APP_GUIDE_ANSWER_GUIDE_JA =
  '答え方：answerJa をそのまま答える（3 文・箇条書きにしない）。' +
  '1 文目の括弧（入っていないもの）も必ず言う（データに無いものを期待させないため）。' +
  '「どんなデータが見られる？」のようにデータの種類を聞かれたら、2 文目を dataTopicsJa の名前を並べた 1 文にし、' +
  'dataLeadJa のとおり駅から半径の範囲ごとの値だと添える。' +
  '住む街・出店・沿線の需要に使えるかを聞かれたら、2 文目を scenesJa の該当する行にし、物件やお店そのものの情報は無いと添える。' +
  '住所からは探せない（地図を長押し・右クリックした地点なら、周りの人口・年齢・将来の人口が見られる・limitsJa）。'

/** LLM に返す形（ガイドの言葉のまま・作文させない）。 */
export type AppGuideForLlm = {
  readonly answerJa: string
  readonly jobs: readonly { nameJa: string; learnsJa: string; exampleJa: string }[]
  readonly dataTopicsJa: readonly string[]
  readonly dataLeadJa: string
  readonly scenesJa: readonly string[]
  readonly limitsJa: readonly string[]
  readonly answerGuide: string
}

/**
 * 答えのあとの候補（できること 4 つの質問・できることの順）。選んでいる駅・地点があれば、それについて聞く
 * （「この駅…」「この場所…」）。選んでいなければ代表の例。
 */
export function guideSuggestionsJa(subject: SelectionSubject = 'none'): readonly string[] {
  return jobQuestionsJa(subject)
}

/**
 * 答えの文案（計画 §6.4）：ひとこと（入っていないものを括弧で一言）→ できること 4 つ → どう始めるか。
 * ガイドの言葉から作る（ひとことの「何をどうできるか」・入っていないものの 1 行目・できることの名前）。
 */
export function guideAnswerJa(): string {
  const { tagline, limits, jobs } = appGuide
  const [notIncluded] = limits
  const caveat = notIncluded === undefined ? '' : `（${notIncluded.titleJa}は入っていません）`
  const what = `${tagline.whatJa.replace(/。$/, '')}${caveat}。`
  const can = `${jobs.map((job) => job.nameJa).join('、')}、ができます。`
  return [what, can, NEXT_STEP_JA].join('')
}

/** ガイド → LLM に返す形。 */
export function appGuideForLlm(): AppGuideForLlm {
  return {
    answerJa: guideAnswerJa(),
    jobs: appGuide.jobs.map((job) => ({
      nameJa: job.nameJa,
      learnsJa: job.learnsJa,
      exampleJa: primaryExample(job).questionJa,
    })),
    dataTopicsJa: appGuide.data.topicsJa,
    dataLeadJa: appGuide.data.leadJa,
    scenesJa: appGuide.scenes.map((scene) => `${scene.nameJa}：${scene.detailJa}`),
    limitsJa: appGuide.limits.map((limit) => `${limit.titleJa}：${limit.detailJa}`),
    answerGuide: APP_GUIDE_ANSWER_GUIDE_JA,
  }
}

/** 道具の実行（入力は無い）。候補だけが選んでいるもので変わり、モデルに返すものは同じ。 */
function runGuide(subject: SelectionSubject): () => Promise<ToolRunResult<AppGuideForLlm>> {
  return async () => ({
    effects: [{ kind: 'guide', suggestionsJa: guideSuggestionsJa(subject) }],
    forLlm: appGuideForLlm(),
  })
}

/** 道具の定義（`tools.ts` が AI SDK の `tool()` に包む。ToolSpec と同じ形）。入力は無い。何も選んでいない回の形。 */
export const APP_GUIDE_TOOL = {
  name: 'getAppGuide',
  description: APP_GUIDE_DESCRIPTION_JA,
  inputSchema: z.object({}),
  // 純粋な照会（ガイドはビルド時に確定）。捕捉せず、投げたらそのまま上へ。
  errorFallbackJa: null,
  run: runGuide('none'),
} as const

/**
 * その回の道具（チャットが回ごとに作る・`tools.ts`）。名前・説明・入力の型は同じで、答えのあとの候補だけが、
 * 選んでいるもの（`/api/chat` が地図の選択から決める）について聞く。
 */
export function appGuideToolFor(subject: SelectionSubject): typeof APP_GUIDE_TOOL {
  return { ...APP_GUIDE_TOOL, run: runGuide(subject) }
}

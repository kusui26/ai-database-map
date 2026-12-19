/**
 * AI の道具 `getAppGuide`（`src/ai/guide/tool.ts`・`docs/261128_fix_PLAN_app_description.md` §6.4・PR-3）。
 *
 * 見ること：
 * - **道具の説明は短く、ほかの全部の問いに効く言葉を書かない**（B5d：説明の 1 語で関係の無い問が崩れた）——ほかの道具の名前・
 *   データの名前・地図の言葉
 * - **返り値はガイドの言葉のまま**（作文させない・画面と同じ源）。答えはサーバが文案ごと渡す（ひとこと＋入っていないもの →
 *   できること 4 つ → どう始めるか）。質問に合わせて替えるのは 2 文目だけ（データの種類・使われ方）
 * - **答えのあとの候補**：できること 4 つの代表の質問を、できることの順に副産物で運ぶ（画面のチップ・data-suggestions の形）。
 *   駅・地点を選んでいる回は、それについて聞く質問（2026-12-19・`docs/261219_user_feedback_chat_station_bug.md` §7）。
 *   **変わるのは候補だけ**で、モデルに返すもの（名前・説明・型・結果）は選択に依らず同じ（今の答え方を変えない）
 */

import { describe, expect, it } from 'vitest'
import {
  APP_GUIDE_ANSWER_GUIDE_JA,
  APP_GUIDE_DESCRIPTION_JA,
  APP_GUIDE_TOOL,
  appGuideForLlm,
  appGuideToolFor,
  guideAnswerJa,
  guideSuggestionsJa,
} from '@/ai/guide/tool'
import { executeFromSpec } from '@/ai/tools'
import { MCP_TOOL_CONFIGS } from '@/ai/mcp-tools'
import { TOOL_SPEC_NAMES } from '@/ai/tool-specs'
import { createCollector } from '@/ai/types'
import { CATEGORY_LABELS_JA } from '@/shared/constants'
import { appGuide, jobQuestionsJa, primaryExample } from '@/shared/guide'
import { type SelectionSubject } from '@/shared/selection-subject'
import { answerSuggestionsSchema, MAX_ANSWER_SUGGESTIONS } from '@/shared/suggestions'
import { BANNED_WORDS } from './fixtures/wording'

/** 説明の長さの上限（字）。ほかの道具より短く保つ（全部の問いに見える）。 */
const DESCRIPTION_MAX_CHARS = 160

const charsOf = (text: string): number => [...text].length

describe('道具の説明（ほかの全部の問いに見える・B5d）', () => {
  it('ほかの道具の名前（チャットの名前・MCP の名前）を書かない', () => {
    const names = [
      ...TOOL_SPEC_NAMES,
      ...Object.values(MCP_TOOL_CONFIGS).map((config) => config.mcpName),
    ]
    expect(names.filter((name) => APP_GUIDE_DESCRIPTION_JA.includes(name))).toEqual([])
  })

  it('データの名前（カタログのカテゴリ）と、地図・推移の言葉を書かない（B5d で問を崩した言葉）', () => {
    const words = [...Object.values(CATEGORY_LABELS_JA), '地図', '表示範囲', '推移', '駅から']
    expect(words.filter((word) => APP_GUIDE_DESCRIPTION_JA.includes(word))).toEqual([])
  })

  it(`短い（${DESCRIPTION_MAX_CHARS} 字以内）`, () => {
    expect(charsOf(APP_GUIDE_DESCRIPTION_JA)).toBeLessThanOrEqual(DESCRIPTION_MAX_CHARS)
  })

  it('アプリについて聞かれたときだけ呼ぶ、と言い、答え方は返り値に従わせる', () => {
    expect(APP_GUIDE_DESCRIPTION_JA).toContain('このアプリで何ができる？')
    expect(APP_GUIDE_DESCRIPTION_JA).toContain('何に使える？')
    expect(APP_GUIDE_DESCRIPTION_JA).toContain('はじめて')
    expect(APP_GUIDE_DESCRIPTION_JA).toContain('ときだけ呼ぶ')
    expect(APP_GUIDE_DESCRIPTION_JA).toContain('answerGuide')
  })

  it('入力は無い（空のオブジェクトだけを受ける）', () => {
    expect(APP_GUIDE_TOOL.inputSchema.safeParse({}).success).toBe(true)
    expect(Object.keys(APP_GUIDE_TOOL.inputSchema.shape)).toEqual([])
  })
})

describe('返り値（ガイドの言葉のまま・作文させない）', () => {
  const forLlm = appGuideForLlm()

  it('答えの文案を渡す', () => {
    expect(forLlm.answerJa).toBe(guideAnswerJa())
  })

  it('できること 4 つ：名前・分かること・代表の例の質問を、ガイドの順に', () => {
    expect(forLlm.jobs).toEqual(
      appGuide.jobs.map((job) => ({
        nameJa: job.nameJa,
        learnsJa: job.learnsJa,
        exampleJa: primaryExample(job).questionJa,
      })),
    )
  })

  it('データの名前と集計の行（データの種類を聞かれたとき）', () => {
    expect(forLlm.dataTopicsJa).toEqual(appGuide.data.topicsJa)
    expect(forLlm.dataLeadJa).toBe(appGuide.data.leadJa)
  })

  it('使われ方と、入っていないもの・できないことの全部の行もガイドのまま', () => {
    expect(forLlm.scenesJa).toEqual(
      appGuide.scenes.map((scene) => `${scene.nameJa}：${scene.detailJa}`),
    )
    expect(forLlm.limitsJa).toEqual(
      appGuide.limits.map((limit) => `${limit.titleJa}：${limit.detailJa}`),
    )
  })

  it('JSON にしても変わらない（ツールの結果としてそのまま送れる）', () => {
    expect(JSON.parse(JSON.stringify(forLlm))).toEqual(forLlm)
  })
})

describe('答えの文案（answerJa・計画 §6.4）', () => {
  const answer = guideAnswerJa()
  const sentences = answer.split('。').filter((sentence) => sentence.length > 0)

  it('3 文：ひとこと（入っていないものを括弧で一言）→ できること 4 つ → どう始めるか', () => {
    expect(sentences).toHaveLength(3)
    const [what, can, next] = sentences
    expect(what).toBe(
      `${appGuide.tagline.whatJa.replace(/。$/, '')}（${appGuide.limits[0]?.titleJa}は入っていません）`,
    )
    expect(can).toBe(`${appGuide.jobs.map((job) => job.nameJa).join('、')}、ができます`)
    expect(next).toBe('気になる駅名を入れるか、下の例から選んでください')
  })

  it('データの名前を並べ立てず、聞き返して終わらない（以前の答えの形・計画 §2.2）', () => {
    expect(answer).not.toContain('乗降客数')
    expect(answer).not.toContain('？')
  })

  it.each(BANNED_WORDS)('データに無いものを思わせる言葉「%s」を使わない', (word) => {
    expect(answer).not.toContain(word)
  })
})

describe('答え方（answerGuide・計画 §6.4）', () => {
  it('文案をそのまま答える（箇条書きにしない）——組み立てを言葉で渡さない（1 文目だけで終えた回があった）', () => {
    expect(APP_GUIDE_ANSWER_GUIDE_JA).toContain('answerJa をそのまま答える')
    expect(APP_GUIDE_ANSWER_GUIDE_JA).toContain('箇条書きにしない')
    expect(APP_GUIDE_ANSWER_GUIDE_JA).not.toContain('①')
  })

  it('1 文目の括弧（入っていないもの）を必ず言う（文案だけだと 5 回中 3 回落とした）', () => {
    expect(APP_GUIDE_ANSWER_GUIDE_JA).toContain('1 文目の括弧（入っていないもの）も必ず言う')
  })

  it('データの種類を聞かれたら、2 文目をデータの名前にし、駅から半径の範囲ごとの値だと添える', () => {
    expect(APP_GUIDE_ANSWER_GUIDE_JA).toContain('2 文目を dataTopicsJa の名前を並べた 1 文にし')
    expect(APP_GUIDE_ANSWER_GUIDE_JA).toContain('dataLeadJa')
  })

  it('住む街・出店に使えるかは、2 文目を使われ方の行にし、物件やお店そのものの情報は無いと添える', () => {
    expect(APP_GUIDE_ANSWER_GUIDE_JA).toContain('2 文目を scenesJa の該当する行にし')
    expect(APP_GUIDE_ANSWER_GUIDE_JA).toContain('物件やお店そのものの情報は無い')
  })

  it.each(BANNED_WORDS)('データに無いものを思わせる言葉「%s」を使わない', (word) => {
    expect(APP_GUIDE_ANSWER_GUIDE_JA).not.toContain(word)
    expect(APP_GUIDE_DESCRIPTION_JA).not.toContain(word)
  })
})

describe('副産物（答えのあとの候補・data-suggestions）', () => {
  const SUBJECTS: readonly SelectionSubject[] = ['none', 'station', 'point']

  it('できること 4 つの代表の質問を、できることの順に返す（何も選んでいない回・既定）', () => {
    expect(guideSuggestionsJa()).toEqual(appGuide.jobs.map((job) => primaryExample(job).questionJa))
    expect(guideSuggestionsJa('none')).toEqual(guideSuggestionsJa())
  })

  it('駅・地点を選んでいる回は、最初の画面のボタンと同じ「この駅…」「この場所…」（261219 §7）', () => {
    expect(guideSuggestionsJa('station')).toEqual(jobQuestionsJa('station'))
    expect(guideSuggestionsJa('point')).toEqual(jobQuestionsJa('point'))
    expect(guideSuggestionsJa('station').every((question) => question.startsWith('この駅'))).toBe(
      true,
    )
    expect(guideSuggestionsJa('point').every((question) => question.startsWith('この場所'))).toBe(
      true,
    )
  })

  it.each(SUBJECTS)(
    `候補は data-suggestions の形を通る（${MAX_ANSWER_SUGGESTIONS} つまで・空の文字列なし・%s）`,
    (subject) => {
      expect(answerSuggestionsSchema.parse(guideSuggestionsJa(subject))).toEqual(
        guideSuggestionsJa(subject),
      )
    },
  )

  it('実行すると、案内の副産物を 1 つだけ記録し、返り値はガイドの返り値', async () => {
    const collector = createCollector()
    const execute = executeFromSpec(APP_GUIDE_TOOL, collector, { origin: 'http://origin' })
    expect(await execute({})).toEqual(appGuideForLlm())
    expect(collector.drain()).toEqual([{ kind: 'guide', suggestionsJa: guideSuggestionsJa() }])
  })

  it.each(SUBJECTS)(
    '選んでいるもの（%s）の道具：候補はそれについて聞き、モデルに返すものは同じ',
    async (subject) => {
      const collector = createCollector()
      const spec = appGuideToolFor(subject)
      const execute = executeFromSpec(spec, collector, { origin: 'http://origin' })
      expect(await execute({})).toEqual(appGuideForLlm())
      expect(collector.drain()).toEqual([
        { kind: 'guide', suggestionsJa: guideSuggestionsJa(subject) },
      ])
      // 名前・説明・入力の型も同じ（モデルに見せる道具の形を、選択で変えない）
      expect(spec.name).toBe(APP_GUIDE_TOOL.name)
      expect(spec.description).toBe(APP_GUIDE_TOOL.description)
      expect(spec.inputSchema).toBe(APP_GUIDE_TOOL.inputSchema)
    },
  )

  it('モデルに返す例（exampleJa）は、選んでいるときも代表の例のまま（答え方を変えない）', () => {
    expect(appGuideForLlm().jobs.map((job) => job.exampleJa)).toEqual(jobQuestionsJa('none'))
  })
})

/**
 * バスの画面のチャットの、最初の画面（会話がまだ無いとき・2027-01-01・PR-4・`docs/transit_data.md` §12.5）。
 *
 * まちを開いていれば、そのまちについての 3 つの質問（地区・候補の下書き・2050 年）、全国なら、全国の 3 つの質問。1 路線だけの地区が無い
 * まちでは、下書きと 2050 年は聞いても何も無いので、数え方と全国のことにする。どれも決まった質問なので、押すと AI を使わずにすぐ答えが
 * 出る（`shared/bus-questions.ts`）。その下に、条件をつけた聞き方の例を 1 つ置く——AI に頼めることが伝わるように。「自分のまちで見る」は
 * 札の側にあるので、ここには出さない（両方にあると、うるさい）。
 */

import { PHRASE_WRAP_CLASS } from '@/components/panels/phraseWrap'
import { cn } from '@/lib/utils'
import { type BusPresetId, busQuestionJa } from '@/shared/bus-questions'
import { type TransitDistrict } from '@/shared/transit'
import { NATION_EXAMPLE_JA, townExampleJa } from './busExample'

const TOWN_QUESTIONS: readonly BusPresetId[] = ['districts', 'draft', 'outlook']
const ZERO_TOWN_QUESTIONS: readonly BusPresetId[] = ['districts', 'method', 'nation']
const NATION_QUESTIONS: readonly BusPresetId[] = ['nation', 'nationSunday', 'method']

/** 質問の送り先と、書かないでほしいこと（AI の無料枠では、送った文が提供元の改善に使われることがある）。 */
const PRIVACY_JA =
  '質問は、Google の AI（Gemini）に送られます。名前や住所などの個人の情報は書かないでください。'

/** 開いているまち（名前と、1 路線だけの地区）。 */
export type WelcomeTown = {
  readonly nameJa: string
  readonly districts: readonly TransitDistrict[]
}

/** 質問と例（まちの様子で替える）。 */
function askable(town: WelcomeTown | null): {
  readonly titleJa: string
  readonly questions: readonly BusPresetId[]
  readonly exampleJa: string
} {
  if (town === null) {
    return {
      titleJa: 'バスの路線のことを聞く',
      questions: NATION_QUESTIONS,
      exampleJa: NATION_EXAMPLE_JA,
    }
  }
  const titleJa = `${town.nameJa}のことを聞く`
  return town.districts.length === 0
    ? { titleJa, questions: ZERO_TOWN_QUESTIONS, exampleJa: NATION_EXAMPLE_JA }
    : { titleJa, questions: TOWN_QUESTIONS, exampleJa: townExampleJa(town.districts) }
}

type PickProps = { readonly onPick: (question: string) => void; readonly disabled: boolean }

function QuestionButton({ questionJa, onPick, disabled }: PickProps & { questionJa: string }) {
  return (
    <button
      type="button"
      onClick={() => onPick(questionJa)}
      disabled={disabled}
      className="w-full rounded-xl bg-white px-3 py-2.5 text-left text-[13px] leading-snug font-medium text-slate-800 ring-1 ring-slate-200 transition-colors enabled:hover:bg-indigo-50 enabled:hover:text-indigo-800 enabled:hover:ring-indigo-200 disabled:cursor-not-allowed disabled:opacity-50"
    >
      {questionJa}
    </button>
  )
}

/** 自分の言葉で聞くときの例（押すと、そのまま聞ける）。 */
function Example({ exampleJa, onPick, disabled }: PickProps & { exampleJa: string }) {
  return (
    <p className="text-xs leading-relaxed text-slate-600">
      自分の言葉でも聞けます（例：
      <button
        type="button"
        onClick={() => onPick(exampleJa)}
        disabled={disabled}
        className="text-left font-medium text-indigo-700 underline-offset-2 enabled:hover:underline disabled:opacity-50"
      >
        {exampleJa}
      </button>
      ）
    </p>
  )
}

export function BusWelcome({
  onPick,
  disabled,
  town,
}: PickProps & {
  /** 開いているまち（全国なら null）。 */
  town: WelcomeTown | null
}) {
  const { titleJa, questions, exampleJa } = askable(town)
  return (
    <section
      aria-label="バスについて聞けること"
      className={cn('space-y-3 px-1', PHRASE_WRAP_CLASS)}
    >
      <p className="text-[15px] font-semibold text-slate-900">{titleJa}</p>
      <ul className="space-y-2">
        {questions.map((id) => (
          <li key={id}>
            <QuestionButton questionJa={busQuestionJa(id)} onPick={onPick} disabled={disabled} />
          </li>
        ))}
      </ul>
      <Example exampleJa={exampleJa} onPick={onPick} disabled={disabled} />
      <p className="text-[11px] leading-relaxed text-slate-500">{PRIVACY_JA}</p>
    </section>
  )
}

/**
 * バスの質問の回にだけ、AI に見せる道具（2027-01-01・PR-4・`docs/transit_data.md` §12.3）。
 *
 * どちらも、聞かれたことを引数に直して渡すだけで、答えはサーバが作る（`answer.ts`・`line-answer.ts`）。返り値の `answerJa` はそのまま
 * 答えにでき、`factsJa` は、それで足りないときに使ってよい値。ほかの質問の回には見せない（見せるだけで、関係の無い答えが変わる）。
 */

import { tool } from 'ai'
import { z } from 'zod'
import { districtOrderSchema, type DistrictQuery } from '@/shared/transit'
import { DISTRICT_NAMES_MAX } from '@/shared/transit-query'
import { answerBus, BUS_VIEWS, type BusAnswer, type BusAsk, type BusAsker } from './answer'
import { usedNames } from './asked-names'
import { factTextJa } from './facts'
import { type AnswerLanguage } from './violation'
import { answerBusLine } from './line-answer'

const PLACE_DESCRIPTION =
  '市区町村の名前（「島田市」「横浜市港北区」「広島県府中市」。市や県の全体も「横浜市」「高知県」でよい）。質問に市区町村の名前が無ければ省く＝開いているまち。'
const SHOW_DESCRIPTION = [
  '何を答えるか。',
  'districts＝地区を聞かれたとき（どの地区・住宅地・集落・地区の名前・来る路線・本数・条件に合う地区）。',
  'draft＝国の調査に向けた候補の一覧・下書き・たたき台・リストを作ってと頼まれたとき。',
  'outlook＝先の年（2050 年など）・これからを聞かれたとき（「いちばん減る地区は？」は、districts で order に decline）。',
  'overview＝まち全体の数だけを聞かれたとき（何人・何 %・内訳・人口）と、まちどうしの比べ。',
  'official＝国に「交通空白」をどう届けているかを聞かれたとき。',
].join('')

/** 言われた条件だけを入れる（言われていない条件を足すと、聞かれていない一覧になる）。 */
const districtsInput = z.object({
  place: z.string().optional().describe(PLACE_DESCRIPTION),
  show: z.enum(BUS_VIEWS).describe(SHOW_DESCRIPTION),
  districts: z
    .array(z.string())
    .max(DISTRICT_NAMES_MAX)
    .optional()
    .describe(
      '地区の名前で聞かれたとき（「中浜」）。質問に出てきた言葉を、そのまま入れる（知っている町の名前に言い換えたり、足したりしない）。いくつでも',
    ),
  line: z
    .string()
    .optional()
    .describe(
      '路線か会社の名前（「足摺線」「東急バス」）。その路線だけが来る地区と、そこに住む人に絞る。地域の名前（「◯◯のほう」）は入れない',
    ),
  minPeople: z.number().optional().describe('「100 人以上」→ 100'),
  maxPeople: z.number().optional().describe('「100 人以下」→ 100・「100 人未満」→ 99'),
  maxTrips: z.number().optional().describe('平日の本数の上限。「5 本以下」→ 5'),
  minTrips: z
    .number()
    .optional()
    .describe('平日の本数の下限。「10 本以上」→ 10・「1 時間に 1 本くらい」→ 15'),
  minOver75: z.number().optional().describe('75 歳以上の割合の下限（%）。「半分以上」→ 50'),
  maxFuture: z.number().optional().describe('2050 年の推計の上限（人）。「50 人を切る」→ 50'),
  sunday: z
    .enum(['none', 'some'])
    .optional()
    .describe('none＝日曜に 1 本も来ない・some＝日曜も来る'),
  flood: z.boolean().optional().describe('洪水の浸水想定区域に住む人のいる地区だけ → true'),
  order: districtOrderSchema
    .optional()
    .describe(
      '並べ方：people 人の多い順（既定）・fewPeople 人の少ない順・over75 75 歳以上の割合の高い順・over75People 75 歳以上の人数の多い順・trips 本数の少ない順・mostTrips 本数の多い順・future 2050 年の多い順・decline 2050 年までに減る人の多い順・flood 洪水の区域の人の多い順',
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe(
      '「上位 3 つ」「5 つに絞って」「多い 3 地区を足すと」のように、数を言われたときだけ（そこに住む人の合計と割合も出る）',
    ),
  year: z.number().int().optional().describe('outlook で、聞かれた年（「2040 年」→ 2040）'),
})
type DistrictsInput = z.infer<typeof districtsInput>

const lineInput = z.object({
  line: z.string().describe('路線の名前か番号（「足摺線」「205系統」）'),
  place: z.string().optional().describe(PLACE_DESCRIPTION),
})

/** 道具の結果（モデルに返すもの）。 */
export type BusToolResult = {
  readonly answerJa: string
  readonly factsJa: readonly string[]
  readonly guideJa: string
}

/** 返り値の使い方。英語の質問では、英語で言う（日本語で「その文を使う」と言うと、日本語のまま答えた）。 */
const GUIDES: Readonly<Record<AnswerLanguage, string>> = {
  ja: '聞かれたことに answerJa で答えられるなら、その文を使う。足りないときだけ factsJa から足す。数字を計算しない・丸めない。地区ごとの数は表に出ているので、並べ立てない。',
  en: 'Answer in English: say what answerJa says, in English. Use factsJa only if that is not enough. Do not calculate or round numbers. Write district and bus line names in Japanese, exactly as given. The table already lists the districts, so name three at most.',
}

export function resultOf(
  { sentencesJa, facts, guideJa }: BusAnswer,
  language: AnswerLanguage,
): BusToolResult {
  return {
    answerJa: sentencesJa.join(''),
    factsJa: facts.map(factTextJa),
    guideJa: guideJa ?? GUIDES[language],
  }
}

/** 空の言葉（モデルが空文字を入れることがある）は、言われていないのと同じ。 */
function saidOrNull(text: string | undefined): string | null {
  const said = text?.trim() ?? ''
  return said === '' ? null : said
}

/** 名前ではない言葉（モデルが「全部」「バス」を、地区や路線の名前の所に入れることがある）。言われていないのと同じ。 */
const NOT_A_NAME =
  /^(?:全部|すべて|全て|全体|全地区|各地区|どの地区も?|地区|バス|路線|路線バス|1 ?路線(?:だけ)?|all)$/i

function nameOrNull(text: string | undefined): string | null {
  const said = saidOrNull(text)
  return said === null || NOT_A_NAME.test(said.normalize('NFKC')) ? null : said
}

const PERCENT = 100

/** 割合の下限（%）。0.5 と入れられたら 50% のこと（「0.5% 以上」を聞く人はいない）。 */
function percentOf(share: number | undefined): number | undefined {
  return share !== undefined && share > 0 && share < 1 ? share * PERCENT : share
}

function queryOf(input: DistrictsInput, names: readonly string[]): DistrictQuery {
  const { line, minPeople, maxPeople, maxTrips, minTrips, minOver75, maxFuture } = input
  return {
    districts: names.length === 0 ? undefined : [...names],
    line: nameOrNull(line) ?? undefined,
    ...{ minPeople, maxPeople, maxTrips, minTrips, minOver75: percentOf(minOver75), maxFuture },
    ...{ sunday: input.sunday, order: input.order, limit: input.limit },
    // 「洪水の区域に住む人のいない地区」は聞かれないので、false は言われていないのと同じ
    flood: input.flood === true ? true : undefined,
  }
}

/** 道具の入力 → 質問の中身と、答えに添える断り。`conversation` は、やりとりの全文（出てこない地区の名前を、黙って使わない）。 */
export function askOf(
  input: DistrictsInput,
  conversation: string,
): { readonly ask: BusAsk; readonly noteJa: string | null } {
  const given = (input.districts ?? []).flatMap((each) => nameOrNull(each) ?? [])
  const { names, noteJa } = usedNames(given, conversation)
  const ask: BusAsk = {
    view: input.show,
    placeJa: saidOrNull(input.place),
    year: input.year ?? null,
    query: queryOf(input, names),
  }
  return { ask, noteJa }
}

/** まちの道具の答え（質問の言葉とは違う名前で調べたら、その断りを添える）。 */
async function municipalityAnswer(
  input: DistrictsInput,
  { asker, conversation }: BusToolScene,
): Promise<BusAnswer> {
  const { ask, noteJa } = askOf(input, conversation)
  const answer = await answerBus(ask, asker)
  return noteJa === null ? answer : { ...answer, notesJa: [...answer.notesJa, noteJa] }
}

/** その回の道具を作るもと。 */
export type BusToolScene = {
  readonly asker: BusAsker
  readonly language: AnswerLanguage
  /** やりとりの全文。 */
  readonly conversation: string
}

/** その回の道具。答えは `record` に渡す（文・値・表を、`turn.ts` がまとめる）。 */
export function createBusTools(scene: BusToolScene, record: (answer: BusAnswer) => void) {
  const answered = (answer: BusAnswer): BusToolResult => {
    record(answer)
    return resultOf(answer, scene.language)
  }
  return {
    getBusMunicipality: tool({
      description:
        '市区町村の、バスが 1 路線だけの場所に住む人の数・地区の一覧・下書き・先の年の推計を調べる。表と図は画面に出る。',
      inputSchema: districtsInput,
      execute: async (input) => answered(await municipalityAnswer(input, scene)),
    }),
    getBusLine: tool({
      description:
        'バスの路線 1 つを調べる：沿線に住む人・この路線だけが来る場所に住む人・本数・始発と終発・通るまち。',
      inputSchema: lineInput,
      execute: async ({ line, place }) =>
        answered(await answerBusLine({ lineJa: line, placeJa: saidOrNull(place) }, scene.asker)),
    }),
  }
}

export type BusTools = ReturnType<typeof createBusTools>

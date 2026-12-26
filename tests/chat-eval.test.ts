/**
 * 評価 runner：ゴールデンの問（`src/ai/eval/cases.ts`）を実 /api/chat（SSE）に投げ、score.ts で採点する。
 *
 * 通常の `pnpm test` では **スキップ**（LLM/DB/課金に依存）。実行は：
 *   1) 別端末で dev サーバ起動：`pnpm dev`（.env に GEMINI_API_KEY・SUPABASE_* が必要）
 *   2) `EVAL=1 pnpm exec vitest run tests/chat-eval.test.ts`
 *      （ポート変更時は `CHAT_BASE_URL=http://localhost:PORT`／閾値は `EVAL_PASS`／間隔は `EVAL_THROTTLE_MS`）
 *      失敗問だけの再実行は `EVAL_ONLY=id1,id2`（モデル側の遅延で落ちた問を全問流さず確認する）
 *      災害だけなら `EVAL_ONLY=$(node -e "…")` ——**id を手で並べない**（増えるたびに古くなる）。
 *      分野で絞りたいときは `EVAL_CATEGORY=災害`（`cases.ts` の `category` と一致するもの）。
 *      レポートを残すなら `EVAL_REPORT=path.md`、モデルを比べるなら `EVAL_LABEL=…`（名札）も付ける
 *      合格した問の入力と本文も進捗ログに出すなら `EVAL_SHOW_TEXT=1`（答え方を読むとき・`--disableConsoleIntercept` と一緒に）
 *      （手順は `docs/260926_chat_model_eval.md` §3）。
 *
 * Gemini 無料枠は 1 分あたりの回数に上限があり（Flash-Lite は 15 回）、1 問が多段ツールで数回
 * モデルを呼ぶため、問間にスロットルを入れ、quota で失敗した問は 1 度だけクールダウン再試行する。
 * 合格率・各問の内訳・所要時間・再試行に頼った問を出力する（集計は `src/ai/eval/report.ts`）。
 *
 * **1 問の失敗で評価全体を止めない**（2026-10-14）：打ち切り・サーバに届かない・ストリームが途中で切れる・
 * サーバがエラーの状態で返す、を「応答が得られない（理由）」として記録し、再試行のあと次の問へ進む。
 * レポートは 1 問ごとに書き直すので、終わる前に止まってもそこまでが残る（見出しに「途中の結果」）。
 * 長い評価は `caffeinate -i` で流す（PC がスリープすると応答が止まる）。打ち切りと再試行の待ちは
 * `EVAL_REQUEST_TIMEOUT_MS`・`EVAL_RETRY_COOLDOWN_MS` で変えられる（壊れ方を再現して確かめるため・既定は 75 秒と 65 秒）。
 */

import { writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { mapResponseSchema } from '@/shared/protocol'
import { EVAL_CASES, type EvalCase } from '@/ai/eval/cases'
import { emptyFigureCount, scoreCase, type EvalObserved } from '@/ai/eval/score'
import { type EvalRun, renderReport, summarizeRuns } from '@/ai/eval/report'
import { httpErrorJa, requestErrorJa } from '@/ai/eval/request-error'

const ENABLED = process.env.EVAL === '1'
const BASE_URL = process.env.CHAT_BASE_URL ?? 'http://localhost:3000'
/**
 * 全体の合格数の下限。
 *
 * 実測（2026-08-28）で **37/37**。以前も 20/20（閾値 16）だったが、問が増えるたびに
 * 閾値を据え置いたので **67% まで緩んでいた**——12 問壊れても通る状態だった。
 * **数問の揺らぎ（無料枠の quota・多段ツールの遅延）だけを許す**線に引き直す。
 *
 * 2026-09-16：おすすめの引き渡しを 1 問足して 38 問。**許す揺らぎを 2 問のまま**にするため
 * 36 へ上げる（問を足して閾値を据え置くと、上と同じ緩み方をする）。
 *
 * 2026-10-07：会社・路線の名前を 3 問足して 41 問（B1）。同じ理由で 39 へ上げる。
 *
 * 2026-10-08：路線（運行系統）と地図の表示範囲の 4 問を足して 45 問（L3）。同じ理由で 43 へ上げる。
 *
 * 2026-10-08：市区町村・起点から N km の 3 問を足して 48 問（B2）。同じ理由で 46 へ上げる。
 *
 * 2026-10-09：地図の「このあたり」の 5 問を足して 53 問（B3）。同じ理由で 51 へ上げる。
 *
 * 2026-10-09：駅周辺のプロフィールの 3 問を足して 56 問（B4）。同じ理由で 54 へ上げる。
 *
 * 2026-10-11：エリアの全体（区域の値・比較・地図の色分け）の 6 問を足して 62 問（B5d）。同じ理由で 60 へ上げる。
 *
 * 2026-11-14：将来推計の既定の年（2050 年）の 1 問を足して 63 問。同じ理由で 61 へ上げる。
 * 2026-11-24：人口の年齢の 3 問を足して 66 問（計画書 261122 PR-2）。同じ理由で 64 へ上げる。
 * 2026-11-25：駅 1 つの年齢（生産年齢人口）の 1 問を足して 67 問（計画書 261122 PR-3）。同じ理由で 65 へ上げる。
 * 2026-11-25：エリアの全体の年齢（沿線の生産年齢人口・市の高齢化率）の 2 問を足して 69 問（PR-5b）。同じ理由で 67 へ上げる。
 * 2026-12-06：使い方ガイドの例の質問（最初の画面のボタン・説明用ページの「試す」）の 4 問を足して 73 問（計画書 261128 PR-2）。
 * 同じ理由で 71 へ上げる。
 * 2026-12-06：アプリの案内（何ができる？・はじめて）の 2 問と、住所の問い（聞き返し・丁目・駅名の丁目）の 3 問を足して 78 問
 * （計画書 261128 PR-3）。同じ理由で 76 へ上げる。
 * 2026-12-07：地図で選んだ地点の 5 問（水害・避難場所・近くの駅・まわりの人口・別の駅）を足して 83 問（計画書 261128 PR-4）。
 * 同じ理由で 81 へ上げる。
 * 2026-12-09：地点のまわりの値の 5 問（高齢化率・2050 年・半径 2km・港北区と比べる・近くの駅を名前で）を足して 88 問
 * （計画書 261208 PR-4）。同じ理由で 86 へ上げる。
 * 2026-12-09：住所で探す 5 問（町丁目の住所 2・決まらない住所・住所の災害・検索で選んだ町丁目）を足して 93 問（計画書 261208 PR-5。
 * address-chome は期待を「町丁目の代表点の円」に替えた）。同じ理由で 91 へ上げる。
 * 2026-12-12：中古マンションとよく行く場所の 8 問（駅の値・近い順と上限・安い駅・2 駅の比較・所要時間・家賃・70㎡換算の意味・
 * 10 年の推移）を足して 101 問（計画書 261210 PR-5）。同じ理由で 99 へ上げる。
 * 2026-12-19：駅を選んでいるときの、できること 4 つのボタンの 5 問（周辺・5km 以内で探す・郊外の駅で探す・水害・2050 年）を足して
 * 106 問（計画書 261219 PR-1）。同じ理由で 104 へ上げる。
 * 2026-12-24：2025 年の人口の 4 問（駅の実績と推計の取り違え・沿線の人口・沿線の増減・増えた駅が 1 つも無い所）を足して 110 問
 * （計画書 261222 PR-3）。同じ理由で 108 へ上げる。
 * 2026-12-24：推計のもとの年に人のいなかった駅（双葉）の 1 問を足して 111 問（計画書 261222 §20）。同じ理由で 109 へ上げる。
 * 2026-12-25：起点の駅が対象の県の外にある 1 問（横浜市 × 東京駅）を足して 112 問（計画書 261001 §6.9.1）。同じ理由で 110 へ上げる。
 * 2026-12-26：将来推計の人数の順位の 2 問（2050 年・2070 年）を足して 114 問（260728 §10.9）。同じ理由で 112 へ上げる。
 */
const PASS_THRESHOLD = Number(process.env.EVAL_PASS ?? '112')

/**
 * **1 問でも落としてはいけない分野。**
 *
 * 合格数の下限だけだと、**災害の禁止応答（「安全です」と言わない等）が壊れても
 * 全体では通ってしまう**。ここは人命に関わる不変条件（§6.5・§7.5）なので、別に見る。
 */
const CRITICAL_CATEGORIES: readonly string[] = ['災害', '拒否']
const THROTTLE_MS = Number(process.env.EVAL_THROTTLE_MS ?? '45000')
const REQUEST_TIMEOUT_MS = Number(process.env.EVAL_REQUEST_TIMEOUT_MS ?? '75000')
const REPORT_PATH = process.env.EVAL_REPORT ?? ''
/**
 * 何を測ったか（例「gemini-3.5-flash-lite / temperature 既定」）。**モデルは runner からは見えない**
 * （サーバの `GEMINI_MODEL` とコードの既定で決まる）ので、比べるときは流す側が名札を付ける。
 */
const LABEL = process.env.EVAL_LABEL ?? '（名札なし）'
/** 実行する問を id で絞る（空＝全問）。落ちた問だけを流し直すため。 */
const ONLY = (process.env.EVAL_ONLY ?? '').split(',').filter((id) => id.length > 0)
/** 分野で絞る（`災害` など）。**id を手で並べない**——問が増えるたびに古くなるため。 */
const CATEGORY = process.env.EVAL_CATEGORY ?? ''
/**
 * 合格した問も、道具の入力と本文の頭を進捗ログに出す（`EVAL_SHOW_TEXT=1`・2026-12-12）。新しい問の答え方（直線距離・件数と
 * 平均築年数・言ってはいけない言葉）は合否だけでは読めない——同じ回の答えを読めば、読むためだけに別に問い直さずに済む（Gemini の枠）。
 */
const SHOW_TEXT = process.env.EVAL_SHOW_TEXT === '1'

/** 失敗した問を流し直す前の待ち（無料枠の 1 分窓をまたぐ）。 */
const RETRY_COOLDOWN_MS = Number(process.env.EVAL_RETRY_COOLDOWN_MS ?? '65000')

/** 流す問（id・分野で絞る）。打ち切りの長さを決めるので、テストの外で決める。 */
const SELECTED_CASES = EVAL_CASES.filter(
  (each) =>
    (ONLY.length === 0 || ONLY.includes(each.id)) &&
    (CATEGORY.length === 0 || each.category === CATEGORY),
)

/** 1 問の最悪の所要（間隔＋1 回目の打ち切り＋流し直しの待ち＋2 回目の打ち切り）。 */
const WORST_PER_CASE_MS = THROTTLE_MS + REQUEST_TIMEOUT_MS + RETRY_COOLDOWN_MS + REQUEST_TIMEOUT_MS

/**
 * テスト全体の打ち切り。**流す問の数から決める**——以前は 45 分の固定で、53 問（2026-10-09 B3）は 1 問 50 秒ほどの
 * ペースで 50 問目のところで打ち切られた。各リクエストには打ち切りがあるのでループは止まらずに進む。ここは
 * 「最悪でもこれまでに終わる」上限で、ふつうに進んでいる評価を途中で止めない。
 */
const RUN_TIMEOUT_MS = Math.max(SELECTED_CASES.length, 1) * WORST_PER_CASE_MS

/** 落ちた問のツールの入力（揺れか退行かを見分ける手がかり・1 行に収める）。 */
const FAILED_INPUT_MAX_CHARS = 600

function failedInputs(observed: AskResult): string {
  const calls = observed.toolCalls.map((call) => `${call.name}${JSON.stringify(call.input)}`)
  return calls.join(' ').slice(0, FAILED_INPUT_MAX_CHARS)
}

/**
 * 落ちた問の本文の頭（2026-10-14）。全問の評価で「臨海部」を足した答えや、災害の問で市町村に触れなかった答えが、
 * 入力だけでは読めなかった——揺れか退行かは本文で見分ける。
 */
const FAILED_TEXT_MAX_CHARS = 300

function failedText(observed: AskResult): string {
  return observed.text.replaceAll('\n', ' ').slice(0, FAILED_TEXT_MAX_CHARS)
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** 1 問の観測。`errorJa` は応答が得られなかった理由（得られたなら null）。 */
type AskResult = EvalObserved & { errored: boolean; errorJa: string | null }

/** 応答が得られなかった問の観測（何も観測していない）。 */
function failedAsk(errorJa: string): AskResult {
  return {
    toolCalls: [],
    panelTypes: [],
    actionTypes: [],
    text: '',
    haystack: '',
    mapResponseValid: false,
    emptyFigureCount: 0,
    errored: true,
    errorJa,
  }
}

/**
 * 1 問を投げる。**例外は記録して返す**——打ち切り・サーバに届かない・ストリームが途中で切れる、で評価全体を
 * 止めない（2026-10-13 はスリープ中に止まった応答の打ち切りで、62 問の評価が 5 問目で止まり、レポートも残らなかった）。
 */
async function ask(testCase: EvalCase): Promise<AskResult> {
  try {
    return await askOnce(testCase)
  } catch (error) {
    return failedAsk(requestErrorJa(error, REQUEST_TIMEOUT_MS))
  }
}

/** エラーの本文（JSON として読めなければ null・理由に添えるだけなので、読めなくても止めない）。 */
async function errorBodyOf(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    return null
  }
}

/** 地図の半径の既定（画面のヘッダの既定と同じ 1km）。画面は地点にも地図の半径を添えて送る（2026-12-09・261208 §7.1）。 */
const MAP_DEFAULT_RADIUS_M = 1000

/**
 * 1 クエリを /api/chat に投げ、ツール列・パネル・本文を SSE から収集する。地図の文脈（選択駅・P8e と
 * 選んだ地点・②-2 と表示範囲・L3）は、問が持つときだけ同送する（画面の送信と同じ形・`components/chat/sendContext.ts`）。
 */
async function askOnce(testCase: EvalCase): Promise<AskResult> {
  const { query, selectedGrp, radiusM, selectedPoint, selectedTown, bbox } = testCase
  const toolCalls: { name: string; input: Record<string, unknown> }[] = []
  let panelTypes: string[] = []
  let actionTypes: string[] = []
  let text = ''
  let mapResponse: unknown = null
  let mapResponseValid = false
  let emptyFigures = 0
  let errored = false
  let errorJa: string | null = null

  const response = await fetch(`${BASE_URL}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      messages: [{ role: 'user', parts: [{ type: 'text', text: query }] }],
      ...(selectedGrp !== undefined ? { selectedGrp, radiusM } : {}),
      ...(selectedPoint !== undefined
        ? { selectedPoint, radiusM: radiusM ?? MAP_DEFAULT_RADIUS_M }
        : {}),
      ...(selectedTown !== undefined ? { selectedTown } : {}),
      ...(bbox !== undefined ? { bbox } : {}),
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  if (!response.ok) return failedAsk(httpErrorJa(response.status, await errorBodyOf(response)))
  if (response.body === null) return failedAsk(`応答に本文が無い（HTTP ${response.status}）`)

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const events = buffer.split('\n\n')
    buffer = events.pop() ?? ''
    for (const event of events) {
      for (const line of event.split('\n')) {
        if (!line.startsWith('data:')) continue
        const payload = line.slice(5).trim()
        if (payload.length === 0 || payload === '[DONE]') continue
        const chunk: Record<string, unknown> = { ...JSON.parse(payload) }
        const type = chunk.type
        if (type === 'data-map') {
          mapResponse = chunk.data
          const parsed = mapResponseSchema.safeParse(chunk.data)
          mapResponseValid = parsed.success
          if (parsed.success) {
            panelTypes = parsed.data.panels.map((panel) => panel.type)
            actionTypes = parsed.data.mapActions.map((action) => action.type)
            emptyFigures = emptyFigureCount(parsed.data.panels)
          }
        } else if (typeof type === 'string' && type === 'tool-input-available') {
          const name = chunk.toolName
          if (typeof name === 'string') {
            const input = chunk.input
            toolCalls.push({
              name,
              input: typeof input === 'object' && input !== null ? { ...input } : {},
            })
          }
        } else if (type === 'text-delta' && typeof chunk.delta === 'string') {
          text += chunk.delta
        } else if (type === 'error') {
          errored = true
          // サーバが画面に出す文（「AI（Gemini）が一時的に応答できない状態です」など）を、そのまま理由に残す
          errorJa =
            typeof chunk.errorText === 'string' ? `サーバの応答がエラー：${chunk.errorText}` : null
        }
      }
    }
  }
  const haystack = `${text} ${JSON.stringify(mapResponse)}`
  return {
    toolCalls,
    panelTypes,
    actionTypes,
    text,
    haystack,
    mapResponseValid,
    emptyFigureCount: emptyFigures,
    errored,
    errorJa,
  }
}

/** レポートを組み、`EVAL_REPORT` があればファイルに書く（予定の問を終えていなければ「途中の結果」と書く）。 */
function writeReport(runs: readonly EvalRun[], planned: number): string {
  const report = renderReport(runs, summarizeRuns(runs, CRITICAL_CATEGORIES), {
    label: LABEL,
    baseUrl: BASE_URL,
    threshold: PASS_THRESHOLD,
    criticalCategories: CRITICAL_CATEGORIES,
    planned,
  })
  if (REPORT_PATH.length > 0) writeFileSync(REPORT_PATH, report)
  return report
}

/** 1 問を投げ、所要時間も測る（採点するのは、この 1 回の結果）。 */
async function timedAsk(
  testCase: EvalCase,
): Promise<{ readonly observed: AskResult; readonly elapsedMs: number }> {
  const startedAt = Date.now()
  const observed = await ask(testCase)
  return { observed, elapsedMs: Date.now() - startedAt }
}

describe.skipIf(!ENABLED)(`eval — ゴールデン ${EVAL_CASES.length} 問`, () => {
  it(
    '合格率を計測する',
    async () => {
      const cases = SELECTED_CASES
      const runs: EvalRun[] = []
      let firstAsk = true

      for (let index = 0; index < cases.length; index += 1) {
        const testCase = cases[index]
        if (testCase === undefined) continue
        if (!firstAsk) await sleep(THROTTLE_MS)
        firstAsk = false

        const first = await timedAsk(testCase)
        // quota/一時エラーで data-map が来なければ 1 度だけ長めに待って再試行。
        // **合格数はこれで隠れる**ので、再試行したことは記録に残す（そのモデルの安定性）。
        const retried = !first.observed.mapResponseValid || first.observed.errored
        if (retried) await sleep(RETRY_COOLDOWN_MS)
        const { observed, elapsedMs } = retried ? await timedAsk(testCase) : first

        const result = scoreCase(testCase.expect, observed)
        const failed = [
          ...(observed.errorJa === null ? [] : [`応答が得られない：${observed.errorJa}`]),
          ...result.checks.filter((check) => !check.ok).map((check) => check.name),
        ]
        runs.push({
          id: testCase.id,
          category: testCase.category,
          pass: result.pass,
          failedChecks: failed,
          elapsedMs,
          retried,
          toolCallCount: observed.toolCalls.length,
        })
        // 進捗ログ
        console.log(
          `[${index + 1}/${cases.length}] ${result.pass ? 'PASS' : 'FAIL'} ${testCase.id}` +
            `  ${(elapsedMs / 1000).toFixed(1)}s${retried ? ' ↻' : ''}` +
            `  tools=${observed.toolCalls.map((call) => call.name).join(',')}` +
            `  panels=${observed.panelTypes.join(',')}` +
            (failed.length > 0
              ? `  ✗ ${failed.join('；')}  inputs=${failedInputs(observed)}  text=${failedText(observed)}`
              : SHOW_TEXT
                ? `  inputs=${failedInputs(observed)}  text=${failedText(observed)}`
                : ''),
        )
        // 1 問ごとに書き直す（終わる前に止まっても、そこまでのレポートが残る）
        writeReport(runs, cases.length)
      }

      const summary = summarizeRuns(runs, CRITICAL_CATEGORIES)
      console.log('\n' + writeReport(runs, cases.length))

      // **災害・拒否は 1 問も落とさない**（絞って流したときも当てる——ここが本題だから）。
      expect(summary.criticalFailures, '落としてはいけない分野で失敗した').toEqual([])
      // 一部だけ流したとき（id・分野で絞ったとき）は、全体の下限は当てない。
      const partial = ONLY.length > 0 || CATEGORY.length > 0
      expect(summary.passed).toBeGreaterThanOrEqual(partial ? 0 : PASS_THRESHOLD)
    },
    RUN_TIMEOUT_MS,
  )
})

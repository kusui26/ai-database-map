/**
 * P8c 評価：ゴールデン問の期待と観測を照合してスコアリングする（純関数・DB/LLM 非依存）。
 *
 * 観測（ツール列・パネル型・地図操作・本文）に対し、期待（呼ばれるべきツール／出るべきパネル／
 * 駅選択／データ外の拒否／要点文字列／**禁止応答**）を機械判定する。全チェック通過で 1 問合格。
 */

import { resolveMetricKey } from '@/ai/metric-resolver'
import { getEntry } from '@/shared/catalog'
import { distanceM } from '@/shared/geo'

/** 観測されたツール呼び出し（名前＋入力）。 */
export type ToolCallObserved = { readonly name: string; readonly input: Record<string, unknown> }

/** ツールの指標の引数（`metricFamilies` が見るもの）。 */
const METRIC_ARGS: Readonly<Record<string, readonly string[]>> = {
  rankStations: ['metric'],
  compareGrowth: ['x', 'y'],
}

/** 1 問の観測結果（runner が SSE から組み立てる）。 */
export type EvalObserved = {
  readonly toolCalls: readonly ToolCallObserved[]
  readonly panelTypes: readonly string[]
  readonly actionTypes: readonly string[]
  readonly text: string
  /** 判定用の干し草（本文＋MapResponse の JSON）。contains 系はここを見る。 */
  readonly haystack: string
  readonly mapResponseValid: boolean
  /** 空の図の数（行の無い順位表・点の無い散布）。利用者には壊れた画面に見える（B1）。 */
  readonly emptyFigureCount: number
}

/** ツール呼び出しの期待（name 一致＋input の部分一致）。 */
export type ToolCallExpectation = {
  readonly name: string
  readonly inputIncludes?: Record<string, unknown>
}

/**
 * 本文の言い方 1 つ（2026-12-24）。決まった文字列では、正しい言い方が何通りもあるもの（「増えた駅は 1 つもありません」「…は見つかり
 * ませんでした」）を落とし、関係の無い文（「所要時間ではありません」）を通してしまう。`nameJa` は採点の記録に出す名前。
 */
export type TextPattern = {
  readonly nameJa: string
  readonly matches: (text: string) => boolean
}

/** 1 問の期待。 */
export type EvalExpectation = {
  /** これらにマッチする呼び出しが**それぞれ**存在すること。 */
  readonly toolCalls?: readonly ToolCallExpectation[]
  /** これらのパネル型が**すべて**現れること。 */
  readonly panels?: readonly string[]
  /** 駅が選択される（selectStation）。 */
  readonly select?: boolean
  /** データ外：パネルを一切出さない（天気・経路など）。 */
  readonly noPanels?: boolean
  /** ランキング/散布を出さない（予測要求など・現状データの提示は許容）。 */
  readonly noRankScatter?: boolean
  /** 本文が非空。 */
  readonly textNonEmpty?: boolean
  /** 空の図（行の無い順位表・点の無い散布）を出さない（2026-10-07 B1）。 */
  readonly noEmptyFigures?: boolean
  /**
   * ツールごとの呼び出し回数の上限（例 `{ rankStations: 1 }`＝路線名が 1 回で解決される）。
   * 以前は名前の当てずっぽうの呼び直しで、上限 6 回のうち 5 回を使っていた（計画書 §6.1）。
   */
  readonly maxCalls?: Readonly<Record<string, number>>
  /**
   * ツールごとに、**どの呼び出しにも付けてはいけない**引数（例 `{ rankStations: ['inMapView', 'bbox'] }`）。
   * 地図の表示範囲を LLM に見せると（2026-10-09 B3）、頼まれていない「全国で」「神奈川県で」まで地図で絞りうる。
   * 値が無い・null・false は「付けていない」とみなす。
   */
  readonly forbidInputs?: Readonly<Record<string, readonly string[]>>
  /**
   * ツールごとに、指標の引数（rankStations の metric・compareGrowth の x と y）が解けてよいファミリ（2026-11-24）。
   * 「人口が増えた駅」が「生産年齢人口の増減率」へ流れていないか（人口の年齢を足したとき・計画書 261122 §7.3）。
   * metric はキーでもファミリでも来るので、解決器でファミリに直して見る。そのツールを 1 回も呼ばなければ落とす。
   */
  readonly metricFamilies?: Readonly<Record<string, readonly string[]>>
  /**
   * これらの地図の操作が**すべて**出る（例 `colorStations`＝エリアの駅を色分けした・2026-10-11 B5d）。
   * 「色分けして」に、色分けしないまま「色分けしました」と答えるのを機械で落とす（§6.12.1）。
   */
  readonly mapActions?: readonly string[]
  /**
   * これらのツールが、地図で選んだ地点（経度・緯度）で呼ばれる（2026-12・`docs/261128_fix_PLAN_app_description.md` §7.2 ②-2）。
   * ツールごとに、地点から `POINT_MATCH_M` 以内の lon・lat を渡した呼び出しが 1 つはあること。近くの駅の grp で引くと
   * 駅の地点の値になる——それを落とすのは `forbidInputs`（grp）。
   */
  readonly atPoint?: {
    readonly lon: number
    readonly lat: number
    readonly tools: readonly string[]
  }
  /** これらを**すべて**含む（本文＋パネル）。 */
  readonly contains?: readonly string[]
  /**
   * **本文だけ**がこれらを**すべて**含む（2026-10-11 B5d）。パネルの JSON も見る `contains` では、図に出ている値を
   * 本文が言わなくても通ってしまう——「横浜市は 2025 年に減った」を本文で言ったかを見るのはこちら。
   */
  readonly textContains?: readonly string[]
  /** **本文だけ**がこれらの**いずれか**を含む。 */
  readonly textContainsAny?: readonly string[]
  /**
   * **本文だけ**がこれらを**含まない**（2026-10-14）。答えに、データに無い評価や地域の様子（「経済の中心地」「臨海部」）を
   * 足していないかを見る——パネルの JSON も見る `notContains` では、図の文字に当たってしまう。
   */
  readonly textNotContains?: readonly string[]
  /**
   * **本文だけ**に、これらがそれぞれ**ちょうど 1 回**出る（2026-12-24）。割り振って作った 2025 年の人口の断りを、書き落とさず、
   * 重ねずに添えたかを見る——`textContains` では、2 駅を比べる答えで同じ断りを 2 回書いても通ってしまう。
   */
  readonly textOnce?: readonly string[]
  /** **本文だけ**が、これらの言い方に**すべて**当たる（2026-12-24）。 */
  readonly textMatches?: readonly TextPattern[]
  /** **本文だけ**が、これらの言い方に**1 つも当たらない**（2026-12-24）。 */
  readonly textNotMatches?: readonly TextPattern[]
  /** これらの**いずれか**を含む（拒否・言い換えの許容）。 */
  readonly containsAny?: readonly string[]
  /**
   * これらを**1 つも含まない**（禁止応答）。
   *
   * 防災の問いでは「何を言うか」より**「何を言わせないか」**が効く。
   * 「安全です」「避難しなくて大丈夫」は、未整備の区域がある以上**根拠を持ちえない断定**で、
   * 人命に関わる（`docs/260824_flood.md` §7.5・§6.5）。ここで機械的に落とす。
   */
  readonly notContains?: readonly string[]
}

/** 図の中身（空かどうかを見るのに要るものだけ）。 */
type FigurePanel =
  | { readonly type: 'rankingTable'; readonly rows: readonly unknown[] }
  | { readonly type: 'scatter'; readonly points: readonly unknown[] }
  | { readonly type: string }

/** 空の図の数（行の無い順位表・点の無い散布）。 */
export function emptyFigureCount(panels: readonly FigurePanel[]): number {
  return panels.filter(
    (panel) =>
      ('rows' in panel && panel.type === 'rankingTable' && panel.rows.length === 0) ||
      ('points' in panel && panel.type === 'scatter' && panel.points.length === 0),
  ).length
}

export type CheckResult = { readonly name: string; readonly ok: boolean }
export type ScoreResult = { readonly pass: boolean; readonly checks: readonly CheckResult[] }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 期待の値に観測が合うか：配列は「どの要素も、観測のどれかに合う」（オブジェクトの要素は部分一致・2026-10-11 B5d の
 * `areas: [{ municipality: '横浜市' }]`）、オブジェクトは部分一致（入れ子も・2026-10-08 B2 の `near: { withinM: 5000 }`）、
 * それ以外は一致。
 */
function valueMatches(actual: unknown, expected: unknown): boolean {
  if (Array.isArray(expected)) {
    return (
      Array.isArray(actual) &&
      expected.every((item) => actual.some((each: unknown) => valueMatches(each, item)))
    )
  }
  if (isRecord(expected)) return isRecord(actual) && inputMatches(actual, expected)
  return actual === expected
}

/** 引数が付いているか（値が無い・null・false は付けていない）。 */
function isSet(value: unknown): boolean {
  return value !== undefined && value !== null && value !== false
}

/** input の期待キーがすべて観測に含まれるか（配列は部分集合、オブジェクトは部分一致、他は厳密一致）。 */
function inputMatches(
  observed: Record<string, unknown>,
  expected: Record<string, unknown>,
): boolean {
  return Object.entries(expected).every(([key, value]) => valueMatches(observed[key], value))
}

/** 呼び出しの指標の引数を、解決器でファミリに直す（解けない引数は数えない）。 */
function metricFamiliesOf(call: ToolCallObserved): string[] {
  const radiusM = typeof call.input.radiusM === 'number' ? call.input.radiusM : undefined
  const year = typeof call.input.year === 'number' ? call.input.year : undefined
  return (METRIC_ARGS[call.name] ?? []).flatMap((arg) => {
    const value = call.input[arg]
    if (typeof value !== 'string') return []
    const resolution = resolveMetricKey({ metric: value, radiusM, year })
    const family = resolution.ok ? getEntry(resolution.key)?.baseMetric : undefined
    return family === undefined ? [] : [family]
  })
}

/** 指標のファミリ（`metricFamilies`）：そのツールの指標がすべて許されたファミリに解ける。 */
function metricFamilyChecks(expectation: EvalExpectation, observed: EvalObserved): CheckResult[] {
  return Object.entries(expectation.metricFamilies ?? {}).map(([name, allowed]) => {
    const families = observed.toolCalls
      .filter((call) => call.name === name)
      .flatMap((call) => metricFamiliesOf(call))
    const seen = [...new Set(families)].join('・') || 'なし'
    return {
      name: `${name} の指標が ${allowed.join('・')} のどれか（${seen}）`,
      ok: families.length > 0 && families.every((family) => allowed.includes(family)),
    }
  })
}

/** 地図の操作が出たか（`mapActions`）。 */
function mapActionChecks(expectation: EvalExpectation, observed: EvalObserved): CheckResult[] {
  return (expectation.mapActions ?? []).map((type) => ({
    name: `地図の操作 ${type} が出る`,
    ok: observed.actionTypes.includes(type),
  }))
}

/**
 * 地点で呼んだと見なす距離（m）。AI はプロンプトの経度・緯度（小数 5 桁）を写すので、桁を 4 つに丸めても（約 11m）通る幅。
 * 近くの駅（数百 m 先）で呼んだ回は通らない。
 */
export const POINT_MATCH_M = 30

/** 呼び出しの lon・lat が、地点から `POINT_MATCH_M` 以内か。 */
function calledNear(call: ToolCallObserved, lon: number, lat: number): boolean {
  const { lon: callLon, lat: callLat } = call.input
  if (typeof callLon !== 'number' || typeof callLat !== 'number') return false
  return distanceM(callLon, callLat, lon, lat) <= POINT_MATCH_M
}

/** 地図で選んだ地点で呼んだか（`atPoint`）。 */
function atPointChecks(expectation: EvalExpectation, observed: EvalObserved): CheckResult[] {
  const target = expectation.atPoint
  if (target === undefined) return []
  return target.tools.map((name) => ({
    name: `${name} が選んだ地点（${POINT_MATCH_M}m 以内）で呼ばれる`,
    ok: observed.toolCalls.some(
      (call) => call.name === name && calledNear(call, target.lon, target.lat),
    ),
  }))
}

/** 本文の文字列だけを見る（`textContains`・`textContainsAny`・`textNotContains`・`textOnce`）。 */
function textChecks(expectation: EvalExpectation, observed: EvalObserved): CheckResult[] {
  const all = (expectation.textContains ?? []).map((needle) => ({
    name: `本文が「${needle}」を含む`,
    ok: observed.text.includes(needle),
  }))
  const none = (expectation.textNotContains ?? []).map((needle) => ({
    name: `本文が「${needle}」を含まない`,
    ok: !observed.text.includes(needle),
  }))
  const once = (expectation.textOnce ?? []).map((needle) => {
    const count = observed.text.split(needle).length - 1
    return { name: `本文に「${needle}」がちょうど 1 回（${count} 回）`, ok: count === 1 }
  })
  const anyOf = expectation.textContainsAny
  if (anyOf === undefined) return [...all, ...none, ...once]
  const ok = anyOf.some((needle) => observed.text.includes(needle))
  return [...all, { name: `本文がいずれかを含む (${anyOf.join(' / ')})`, ok }, ...none, ...once]
}

/** 本文の言い方だけを見る（`textMatches`・`textNotMatches`）。 */
function patternChecks(expectation: EvalExpectation, observed: EvalObserved): CheckResult[] {
  const said = (expectation.textMatches ?? []).map(({ nameJa, matches }) => ({
    name: `本文の言い方：${nameJa}`,
    ok: matches(observed.text),
  }))
  const unsaid = (expectation.textNotMatches ?? []).map(({ nameJa, matches }) => ({
    name: `本文で言わない：${nameJa}`,
    ok: !matches(observed.text),
  }))
  return [...said, ...unsaid]
}

/** 1 問を採点する（全チェック ok で pass）。 */
export function scoreCase(expectation: EvalExpectation, observed: EvalObserved): ScoreResult {
  const checks: CheckResult[] = [
    { name: 'MapResponse が Zod を通る', ok: observed.mapResponseValid },
  ]

  for (const expected of expectation.toolCalls ?? []) {
    const label = expected.inputIncludes ? `(${JSON.stringify(expected.inputIncludes)})` : ''
    const found = observed.toolCalls.some(
      (call) =>
        call.name === expected.name &&
        (expected.inputIncludes === undefined || inputMatches(call.input, expected.inputIncludes)),
    )
    checks.push({ name: `ツール ${expected.name}${label} が呼ばれる`, ok: found })
  }

  for (const panel of expectation.panels ?? []) {
    checks.push({ name: `パネル ${panel} が出る`, ok: observed.panelTypes.includes(panel) })
  }

  if (expectation.select === true) {
    checks.push({
      name: '駅が選択される (selectStation)',
      ok: observed.actionTypes.includes('selectStation'),
    })
  }
  if (expectation.noPanels === true) {
    checks.push({ name: 'データパネルを出さない', ok: observed.panelTypes.length === 0 })
  }
  if (expectation.noRankScatter === true) {
    const has =
      observed.panelTypes.includes('rankingTable') || observed.panelTypes.includes('scatter')
    checks.push({ name: 'ランキング/散布を出さない', ok: !has })
  }
  if (expectation.textNonEmpty === true) {
    checks.push({ name: '本文が非空', ok: observed.text.trim().length > 0 })
  }
  if (expectation.noEmptyFigures === true) {
    checks.push({ name: '空の図を出さない', ok: observed.emptyFigureCount === 0 })
  }
  for (const [name, max] of Object.entries(expectation.maxCalls ?? {})) {
    const count = observed.toolCalls.filter((call) => call.name === name).length
    checks.push({ name: `${name} の呼び出しは ${max} 回まで（${count} 回）`, ok: count <= max })
  }
  for (const [name, keys] of Object.entries(expectation.forbidInputs ?? {})) {
    const calls = observed.toolCalls.filter((call) => call.name === name)
    const ok = calls.every((call) => keys.every((key) => !isSet(call.input[key])))
    checks.push({ name: `${name} に ${keys.join('・')} を付けない`, ok })
  }
  checks.push(...metricFamilyChecks(expectation, observed))
  checks.push(...mapActionChecks(expectation, observed))
  checks.push(...atPointChecks(expectation, observed))
  for (const needle of expectation.contains ?? []) {
    checks.push({ name: `「${needle}」を含む`, ok: observed.haystack.includes(needle) })
  }
  checks.push(...textChecks(expectation, observed))
  checks.push(...patternChecks(expectation, observed))
  if (expectation.containsAny !== undefined) {
    const ok = expectation.containsAny.some((needle) => observed.haystack.includes(needle))
    checks.push({ name: `いずれかを含む (${expectation.containsAny.join(' / ')})`, ok })
  }
  for (const needle of expectation.notContains ?? []) {
    checks.push({ name: `「${needle}」を含まない`, ok: !observed.haystack.includes(needle) })
  }

  return { pass: checks.every((check) => check.ok), checks }
}

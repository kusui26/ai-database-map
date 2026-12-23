/**
 * build_dataset の列解決（純関数・`docs/260828_research_claude_auth.md` §5.3 PR-5）。
 *
 * metrics（カタログキーまたはファミリ）＋ radiusM / years から、CSV に出す列を
 * **カタログだけを参照して**決定的に確定する。生 SQL をエージェントに書かせない（§5.5）
 * 代わりに、ここが「カタログで検証された語彙」への唯一の入口になる。
 *
 * - ファミリの確定は `resolveMetricKey`（ランキング・散布と同じ解決器）——**言うことを割らない**
 * - years を並べるとファミリ×各年で列が増える（例 pop × [2015, 2020] → 2 列）
 * - 値列の信頼性フラグ（reliabilityFlagKey / noticeFlagKey）は**自動で同伴**する
 *   （§5.4-4「欠損とフラグを黙って使わない」を CSV の形で強制する）
 */

import { entries, getEntry, type CatalogEntry } from '@/shared/catalog'
import { companionOf } from '@/domain/metrics/companions'
import { resolveMetricKey, suggestMetricKeys } from '@/ai/metric-resolver'

/** 値列の上限（駅 2,000 × 列 60 目安・§5.3）。自動で付くフラグ列は数えない。 */
export const DATASET_MAX_VALUE_COLUMNS = 60

export type DatasetColumnRole = 'value' | 'flag'

/** CSV の 1 列（カタログ由来の意味を運ぶ。meta.json にもこのまま出る）。 */
export type DatasetColumn = {
  readonly key: string
  readonly role: DatasetColumnRole
  readonly labelJa: string
  readonly unit: CatalogEntry['unit']
  readonly kind: CatalogEntry['kind']
  readonly category: CatalogEntry['category']
  readonly radiusM: number | null
  readonly year: number | null
  readonly yearBase: number | null
  readonly vintage: number | null
  /** この列（値列）の除外用フラグ列 key。フラグ列自身では null。 */
  readonly reliabilityFlagKey: string | null
  /** この列（値列）の注意用フラグ列 key（除外用と同じ指標が多い）。フラグ列自身では null。 */
  readonly noticeFlagKey: string | null
  /** 注意だけのフラグ列（どの指標の除外にも使わない・行を除外しない）。ほかの列には無い。 */
  readonly noticeOnly?: true
  readonly source: string
  readonly license: string
}

export type DatasetColumnsOk = {
  readonly ok: true
  readonly columns: readonly DatasetColumn[]
  readonly valueKeys: readonly string[]
  readonly flagKeys: readonly string[]
  /** 既定で埋めた事実（半径・年など）。応答の notes に載せて可視化する。 */
  readonly notes: readonly string[]
}

/** 1 指定の解決の失敗（どの指定か・何が悪いか・次の一手）。 */
export type DatasetColumnProblem = {
  readonly metric: string
  readonly error: string
  readonly hint: string
  readonly didYouMean: readonly string[]
}

export type DatasetColumnsError = {
  readonly ok: false
  readonly error: string
  readonly hint: string
  readonly didYouMean: readonly string[]
  /** 確定できない指定が 2 つ以上のときだけ：指定ごとの失敗（まとめて直して 1 回で呼び直せるように）。 */
  readonly problems?: readonly DatasetColumnProblem[]
}

export type DatasetColumnsResult = DatasetColumnsOk | DatasetColumnsError

/** 除外に使うフラグ列（どれかの指標の `reliabilityFlagKey`）。ここに無いフラグ列は注意だけ（`docs/260731_reliability_flag_semantics.md`）。 */
const EXCLUDING_FLAGS: ReadonlySet<string> = new Set(
  entries.flatMap((entry) => (entry.reliabilityFlagKey === null ? [] : [entry.reliabilityFlagKey])),
)

function toColumn(entry: CatalogEntry, role: DatasetColumnRole): DatasetColumn {
  return {
    key: entry.key,
    role,
    labelJa: entry.labelJa,
    unit: entry.unit,
    kind: entry.kind,
    category: entry.category,
    radiusM: entry.radiusM,
    year: entry.year,
    yearBase: entry.yearBase,
    vintage: entry.vintage,
    reliabilityFlagKey: role === 'value' ? entry.reliabilityFlagKey : null,
    noticeFlagKey: role === 'value' ? entry.noticeFlagKey : null,
    ...(role === 'flag' && !EXCLUDING_FLAGS.has(entry.key) ? { noticeOnly: true } : {}),
    source: entry.source,
    license: entry.license,
  }
}

type ResolvedItem = {
  readonly ok: true
  readonly keys: readonly string[]
  readonly notes: readonly string[]
}

type FailedItem = { readonly ok: false; readonly problems: readonly DatasetColumnProblem[] }

/** years 配列の 1 年の失敗（同じ直し方の年をまとめる前）。 */
type YearFailure = {
  readonly year: number
  readonly error: string
  readonly hint: string
  readonly didYouMean: readonly string[]
}

/** 直し方（hint と候補）が同じなら、同じ失敗とみなす。 */
function fixOf(failure: YearFailure): string {
  return JSON.stringify([failure.hint, failure.didYouMean])
}

/** 同じ直し方の年の失敗 → 1 件（最初の年の言い方はそのまま・残りの年を「同じ理由で」と添える）。 */
function mergedYearProblem(
  item: string,
  group: readonly YearFailure[],
): readonly DatasetColumnProblem[] {
  const [first, ...rest] = group
  if (first === undefined) return []
  const others =
    rest.length === 0 ? '' : `。同じ理由で ${rest.map((failure) => failure.year).join('・')}年も`
  const { error, hint, didYouMean } = first
  return [
    { metric: item, error: `${error}（${item} × ${first.year}年${others}）`, hint, didYouMean },
  ]
}

/**
 * 年ごとの失敗 → 直し方ごとに 1 件。年ごとに 1 件だと、years に 2011〜2024 年を渡して pop（5 年ごと）を頼んだだけで、
 * 同じ hint（利用できる年）が 12 回並んだ（2026-12-13）。
 */
function yearProblemsOf(
  item: string,
  failures: readonly YearFailure[],
): readonly DatasetColumnProblem[] {
  const fixes = [...new Set(failures.map(fixOf))]
  return fixes.flatMap((fix) =>
    mergedYearProblem(
      item,
      failures.filter((failure) => fixOf(failure) === fix),
    ),
  )
}

/** 年ごとに展開した 1 指定（years 配列）。確定できない年は全部集める（最初の 1 つで止めない）。 */
function resolveYears(
  item: string,
  radiusM: number | undefined,
  years: readonly number[],
): ResolvedItem | FailedItem {
  const resolutions = years.map((year) => ({
    year,
    resolution: resolveMetricKey({ metric: item, radiusM, year }),
  }))
  const failures = resolutions.flatMap(({ year, resolution }): readonly YearFailure[] =>
    resolution.ok
      ? []
      : [
          {
            year,
            error: resolution.error,
            hint: resolution.hint,
            didYouMean: resolution.didYouMean,
          },
        ],
  )
  if (failures.length > 0) return { ok: false, problems: yearProblemsOf(item, failures) }
  const resolved = resolutions.flatMap(({ resolution }) => (resolution.ok ? [resolution] : []))
  return {
    ok: true,
    keys: resolved.map((resolution) => resolution.key),
    notes: resolved.flatMap((resolution) =>
      resolution.note === null ? [] : [`${item}: ${resolution.note}`],
    ),
  }
}

/** 1 指定（キーまたはファミリ）→ カタログキー列。フラグ列の直接指定は誤用として弾く。 */
function resolveOne(
  item: string,
  radiusM: number | undefined,
  years: readonly number[],
): ResolvedItem | FailedItem {
  const exact = getEntry(item)
  if (exact !== undefined && exact.kind === 'flag') {
    const problem = {
      metric: item,
      error: `フラグ列は直接指定できません: ${item}`,
      hint: '信頼性フラグ列は値列に自動で同伴します。値の指標（水準・増減率）だけを指定してください。',
      didYouMean: suggestMetricKeys(exact.baseMetric),
    }
    return { ok: false, problems: [problem] }
  }
  if (exact !== undefined) return { ok: true, keys: [exact.key], notes: [] }
  if (years.length > 0) return resolveYears(item, radiusM, years)
  const resolution = resolveMetricKey({ metric: item, radiusM })
  if (!resolution.ok) {
    const { error, hint, didYouMean } = resolution
    return { ok: false, problems: [{ metric: item, error, hint, didYouMean }] }
  }
  return {
    ok: true,
    keys: [resolution.key],
    notes: resolution.note === null ? [] : [`${item}: ${resolution.note}`],
  }
}

/** まとめた候補の上限（指定ごとの候補を足し合わせても応答を要約に保つ）。 */
const MAX_COMBINED_SUGGESTIONS = 16

/** 指定ごとの候補を 1 つずつ交互に並べる（上限で切っても、どの指定の候補も先頭のほうに残る）。 */
function interleaveSuggestions(lists: readonly (readonly string[])[]): readonly string[] {
  const longest = Math.max(0, ...lists.map((list) => list.length))
  const rounds = Array.from({ length: longest }, (_, index) =>
    lists.flatMap((list) => list.slice(index, index + 1)),
  )
  return [...new Set(rounds.flat())].slice(0, MAX_COMBINED_SUGGESTIONS)
}

/**
 * 確定できない指定 → 1 つのエラー（2026-12-13・プラグイン 0.8.26）。1 つなら以前と同じ形。2 つ以上なら全部を言い、
 * 指定ごとの失敗を problems に並べる——以前は最初の 1 つで止めていたので、無い年の指標を 2〜3 個頼んだモデルは、
 * 1 つ直すたびに呼び直していた（東急東横線の需要分析で build_dataset を最大 4 回）。
 */
function columnsErrorOf(problems: readonly DatasetColumnProblem[]): DatasetColumnsError {
  const [only] = problems
  if (problems.length === 1 && only !== undefined) {
    return { ok: false, error: only.error, hint: only.hint, didYouMean: only.didYouMean }
  }
  return {
    ok: false,
    error: `指標を ${problems.length} 件確定できませんでした: ${problems.map((each) => each.error).join(' ／ ')}`,
    hint:
      `${problems.map((each) => `${each.metric}: ${each.hint}`).join(' ／ ')}` +
      '（ほかの指標はそのままでよい。全部を直して 1 回で呼び直す）',
    didYouMean: interleaveSuggestions(problems.map((each) => each.didYouMean)),
    problems,
  }
}

/** 値エントリに同伴させるフラグ列 key（除外用＋バッジ用・実在するものだけ）。 */
function flagKeysOf(entry: CatalogEntry): readonly string[] {
  const candidates = [entry.reliabilityFlagKey, entry.noticeFlagKey]
  return candidates.filter((key): key is string => key !== null && getEntry(key) !== undefined)
}

/**
 * 値列に添える列（2026-12-12・不動産 PR-5・D-12）：70㎡換算には件数と平均築年数（`domain/metrics/companions.ts`＝順位表の行・地図の
 * ホバーの添え書きと同じ指定）。頼まれていなければ、その値列のすぐ後に足し、足したことを notes に書く（値は築年数で動くので、
 * 値だけを並べて比べさせない）。列の上限は頼まれた列で数える（添える列のせいで断らない）。
 */
function withCompanionColumns(valueKeys: readonly string[]): {
  readonly keys: string[]
  readonly notes: string[]
} {
  const keys = [...new Set(valueKeys.flatMap((key) => [key, ...(companionOf(key)?.keys ?? [])]))]
  const notes = valueKeys.flatMap((key) => {
    const added = (companionOf(key)?.keys ?? []).filter((each) => !valueKeys.includes(each))
    return added.length === 0
      ? []
      : [
          `${key}: 件数と平均築年数の列（${added.join('・')}）を添えた——値は築年数で動くので一緒に見る`,
        ]
  })
  return { keys, notes }
}

/**
 * metrics（キー／ファミリ混在可）→ CSV 列の確定。
 *
 * ①完全一致キーはそのまま（フラグ列の直接指定だけ弾く）。②ファミリは resolveMetricKey で
 * 確定し、years 配列なら年ごとに展開。確定できない指定は**全部**集めて 1 つのエラーで返す（最初の 1 つで止めない）。
 * ③重複は落とし、値列が上限を超えたら確定させない。
 * ④値列に添える列（70㎡換算の件数・平均築年数）をその値列のすぐ後に足す。⑤値列の信頼性フラグ列を末尾に自動で付ける。
 */
export function resolveDatasetColumns(
  metrics: readonly string[],
  radiusM: number | undefined,
  years: 'latest' | readonly number[] | undefined,
): DatasetColumnsResult {
  const items = metrics.map((item) => item.trim()).filter((item) => item.length > 0)
  if (items.length === 0) {
    return {
      ok: false,
      error: '指標が指定されていません',
      hint: 'metrics にカタログキー（例 pop_2020_1km）または指標ファミリ（例 pop, lp_med）を指定してください。',
      didYouMean: [],
    }
  }
  const yearList = years === undefined || years === 'latest' ? [] : [...new Set(years)]

  const results = items.map((item) => resolveOne(item, radiusM, yearList))
  const problems = results.flatMap((result) => (result.ok ? [] : result.problems))
  if (problems.length > 0) return columnsErrorOf(problems)
  const resolved = results.flatMap((result) => (result.ok ? [result] : []))
  // 重複は最初に出た順で落とす（Set は挿入順を保つ）
  const valueKeys = [...new Set(resolved.flatMap((each) => each.keys))]
  const notes = [...new Set(resolved.flatMap((each) => each.notes))]
  if (valueKeys.length > DATASET_MAX_VALUE_COLUMNS) {
    return {
      ok: false,
      error: `列が多すぎます: ${valueKeys.length} 列（上限 ${DATASET_MAX_VALUE_COLUMNS}）`,
      hint: 'metrics か years を絞ってください（データセットを分割して複数回呼んでもよい）。',
      didYouMean: [],
    }
  }
  const companions = withCompanionColumns(valueKeys)

  const valueEntries = companions.keys
    .map((key) => getEntry(key))
    .filter((entry): entry is CatalogEntry => entry !== undefined)
  const flagKeys: string[] = []
  for (const entry of valueEntries) {
    for (const key of flagKeysOf(entry)) {
      if (!flagKeys.includes(key)) flagKeys.push(key)
    }
  }
  const flagEntries = flagKeys
    .map((key) => getEntry(key))
    .filter((entry): entry is CatalogEntry => entry !== undefined)
  return {
    ok: true,
    columns: [
      ...valueEntries.map((entry) => toColumn(entry, 'value')),
      ...flagEntries.map((entry) => toColumn(entry, 'flag')),
    ],
    valueKeys: companions.keys,
    flagKeys,
    notes: [...notes, ...companions.notes],
  }
}

export type ColumnsFromKeysResult =
  | { readonly ok: true; readonly columns: readonly DatasetColumn[] }
  | { readonly ok: false; readonly missing: readonly string[] }

/**
 * 確定済みキー列 → 列メタ（`/api/dataset` が署名トークンから再構成する）。
 * role はカタログの kind から導く（flag はフラグ列・それ以外は値列）。
 * カタログ更新でキーが消えていたら missing を返す（黙って欠けさせない）。
 */
export function columnsFromKeys(keys: readonly string[]): ColumnsFromKeysResult {
  const missing = keys.filter((key) => getEntry(key) === undefined)
  if (missing.length > 0) return { ok: false, missing }
  const columns = keys.flatMap((key) => {
    const entry = getEntry(key)
    if (entry === undefined) return []
    return [toColumn(entry, entry.kind === 'flag' ? 'flag' : 'value')]
  })
  return { ok: true, columns }
}

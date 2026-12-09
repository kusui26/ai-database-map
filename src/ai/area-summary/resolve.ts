/**
 * `getAreaSummary` のエリアの言い方 → エリアの文字列（`muni:14100`・`line:26001@1000` など・2026-10-11 B5d・
 * `docs/261001_fix_user_feedback_ui.md` §6.12.9）。
 *
 * 1 つのエリアは、市区町村（municipality）・路線の沿線（line）・起点の駅から N m（near）・地図の範囲（inMapView）・
 * 地図で選んだ地点の周り（here・アプリのチャット）・地点から N m（point・MCP）の**どれか 1 つ**か、都道府県（prefecture）だけ。
 * prefecture を市区町村・路線・起点に添えると、同じ名前を絞る範囲になる。
 * 名前は B2（市区町村・起点の駅）・L3（路線）・B3（地図の範囲）と同じ決め方で決め、決まらなければ候補を返す
 * （推測で選ばない）。市区町村は**全区域の索引**で引く（駅の無い町村も・`admin-index.ts`）。
 *
 * 地点（2026-12-09・`docs/261208_PLAN_point_area.md` §7）：アプリのチャットの「選んだ地点」（here）は、モデルに座標を書かせず、
 * その回のチャットが同送した地点から円を描く（半径は言われなければ地図の半径）。MCP の呼び手は座標を持っているので、point に
 * 経度・緯度を渡す。どちらも共通 API と同じ `point:経度,緯度@m` にし、日本の範囲・半径の幅は共通 API の読み手で確かめる。
 */

import { resolveMunicipality } from '@/ai/area/municipality'
import { isTooWideForArea } from '@/domain/map/view-scale'
import { resolveOrigin } from '@/ai/area/origin'
import { prefectureNamed, placeKey } from '@/ai/area/keys'
import { type AreaIndex } from '@/ai/area/place-index'
import { type AreaProblem } from '@/ai/area/problems'
import { type NameProblem, type NameRequest, type NameResolution } from '@/ai/routes/resolve'
import { type SelectedPoint } from '@/ai/selected-point'
import { type LineRef } from '@/shared/api'
import {
  DEFAULT_LINE_WIDTH_M,
  formatAreaRef,
  LINE_WIDTHS_M,
  parseAreaRef,
  POINT_AREA_BOUNDS,
  type LineWidthM,
} from '@/shared/area-ref'
import {
  distanceLabel,
  NEAR_MAX_RADIUS_M,
  NEAR_MIN_RADIUS_M,
  POINT_MAX_RADIUS_M,
  POINT_MIN_RADIUS_M,
} from '@/shared/constants'
import { type MapPoint } from '@/shared/map-point'
import { type Viewport } from '@/shared/viewport'
import { COUNTRY_KEY, COUNTRY_NAMES, type AdminIndex } from './admin-index'

/** MCP の地点の円の既定の半径（アプリのヘッダの既定の半径と同じ 1km）。 */
export const DEFAULT_POINT_WITHIN_M = 1000

/** ツールのエリア 1 つ（言い方のまま）。 */
export type SummaryAreaInput = {
  readonly prefecture?: string
  readonly municipality?: string
  readonly line?: string
  readonly widthM?: number
  readonly near?: { readonly station: string; readonly withinM: number }
  readonly inMapView?: boolean
  /** 地図で選んだ地点の周り（アプリのチャットの、地点を選んでいる回だけ見せる）。 */
  readonly here?: boolean
  /** here の円の半径（m）。省略で地図の半径。 */
  readonly withinM?: number
  /** 地点（経度・緯度）から withinM m の円（MCP）。withinM の省略は 1km。 */
  readonly point?: { readonly lon: number; readonly lat: number; readonly withinM?: number }
}

/** エリアが指すもの（1 つのエリアに 1 つだけ）。 */
type Target = 'municipality' | 'line' | 'near' | 'inMapView' | 'here' | 'point'

export type SummaryAreasDeps = {
  /** 全区域の索引（市区町村・都道府県）。 */
  readonly adminIndex: () => Promise<AdminIndex>
  /** 駅の索引（起点の駅・B2）。 */
  readonly stationIndex: () => Promise<AreaIndex>
  /** 路線の名前の解決（L3 の `resolveNameFilters`・同じ名前の路線は都道府県 → 地図の範囲で決める）。 */
  readonly resolveLines: (request: NameRequest) => Promise<NameResolution>
}

export type SummaryAreaProblem = AreaProblem | NameProblem

export type SummaryAreasResolution =
  | { readonly ok: true; readonly areas: readonly string[]; readonly notes: readonly string[] }
  | {
      readonly ok: false
      readonly error: string
      readonly hint: string
      readonly problems: readonly SummaryAreaProblem[]
    }

type Failure = { readonly ok: false; readonly problems: readonly SummaryAreaProblem[] }
type Step = { readonly ok: true; readonly ref: string; readonly notes: readonly string[] } | Failure

type Context = {
  readonly label: string
  readonly scope: readonly string[]
  readonly viewport: Viewport | null
  /** その回のチャットが同送した地点と地図の半径（無い回・MCP は null）。 */
  readonly here: SelectedPoint | null
  readonly deps: SummaryAreasDeps
}

export const AREAS_HINT_JA =
  'problems の各項目を見てください。candidates は呼び直しにそのまま使える値です（市区町村は municipality と prefecture、起点の駅は near.station に grp、' +
  '路線は line に routes の名前）。会話から地域が分かるときだけ選び、分からなければどれかを利用者に聞いてください（推測で選ばない。' +
  '地図の表示範囲はもう使ってあり、それでも決まらなかった候補です）。'

function fail(input: string, problem: string): Failure {
  return { ok: false, problems: [{ input, problem }] }
}

/** 1 つのエリアが指すもの（どれも無ければ都道府県だけ・2 つ以上は誤り）。 */
function targetsOf(input: SummaryAreaInput): Target[] {
  const written: readonly (readonly [Target, boolean])[] = [
    ['municipality', Boolean(input.municipality?.trim())],
    ['line', Boolean(input.line?.trim())],
    ['near', input.near !== undefined],
    ['inMapView', input.inMapView === true],
    ['here', input.here === true],
    ['point', input.point !== undefined],
  ]
  return written.filter(([, isWritten]) => isWritten).map(([target]) => target)
}

function isCountry(text: string): boolean {
  return COUNTRY_NAMES.some((name) => placeKey(name) === placeKey(text))
}

/** 都道府県だけのエリア（全国も）。 */
async function prefectureStep(text: string, context: Context): Promise<Step> {
  if (isCountry(text)) return { ok: true, ref: COUNTRY_KEY, notes: [] }
  const name = prefectureNamed(text)
  const key = name === null ? undefined : (await context.deps.adminIndex()).prefectureKeys.get(name)
  if (key === undefined) {
    return fail(
      text,
      `都道府県「${text}」が分かりません（「神奈川県」「神奈川」のように・全国は「全国」）。`,
    )
  }
  return { ok: true, ref: key, notes: [] }
}

async function municipalityStep(name: string, context: Context): Promise<Step> {
  const index = await context.deps.adminIndex()
  const result = resolveMunicipality(name, context.scope, context.viewport, index)
  return result.ok
    ? { ok: true, ref: result.place.key, notes: result.notes }
    : { ok: false, problems: [result.problem] }
}

/** 沿線の幅（500m・1km・2km のいちばん近いもの。違えば説明に書く）。 */
function lineWidth(widthM: number | undefined): {
  readonly width: LineWidthM
  readonly notes: string[]
} {
  if (widthM === undefined) return { width: DEFAULT_LINE_WIDTH_M, notes: [] }
  const width = LINE_WIDTHS_M.reduce((best, each) =>
    Math.abs(each - widthM) < Math.abs(best - widthM) ? each : best,
  )
  const notes =
    width === widthM
      ? []
      : [
          `沿線の幅は ${LINE_WIDTHS_M.map(distanceLabel).join('・')} なので、駅から ${distanceLabel(width)} にしました。`,
        ]
  return { width, notes }
}

/** 名前が決めた路線が 1 本か（会社の名前・区間で分かれる路線は、理由と名前を返す）。 */
function singleLine(
  name: string,
  lines: readonly LineRef[],
): { readonly ok: true; readonly lineCd: number } | Failure {
  const first = lines[0]
  if (first === undefined) {
    return fail(
      name,
      `「${name}」は会社の名前です。line には路線の名前（「東急東横線」など）を渡してください。`,
    )
  }
  if (lines.length === 1) return { ok: true, lineCd: first.lineCd }
  const names = lines.map((line) => line.name)
  const problem = `「${name}」は ${lines.length} 本の路線に分かれます（${names.join('・')}）。1 本の名前を line に渡してください（比べるなら areas を分ける）。`
  return { ok: false, problems: [{ input: name, problem, didYouMean: names }] }
}

async function lineStep(name: string, input: SummaryAreaInput, context: Context): Promise<Step> {
  const resolution = await context.deps.resolveLines({
    routes: [name],
    prefectures: context.scope,
    viewport: context.viewport,
  })
  if (!resolution.ok) return { ok: false, problems: resolution.problems }
  const line = singleLine(name, resolution.filters.lines)
  if (!line.ok) return line
  const { width, notes } = lineWidth(input.widthM)
  const ref = formatAreaRef({ type: 'line', lineCd: line.lineCd, widthM: width })
  return { ok: true, ref, notes: [...resolution.notes, ...notes] }
}

/** 距離の幅（起点の駅から N m・地点から N m で違う）と、説明に書く起点の言い方。 */
type DistanceRange = { readonly min: number; readonly max: number; readonly fromJa: string }

const NEAR_RANGE: DistanceRange = { min: NEAR_MIN_RADIUS_M, max: NEAR_MAX_RADIUS_M, fromJa: '起点' }
const POINT_RANGE: DistanceRange = {
  min: POINT_MIN_RADIUS_M,
  max: POINT_MAX_RADIUS_M,
  fromJa: '地点',
}

/** 起点（地点）から何 m か（幅に収める・違えば説明に書く）。 */
function withinOf(
  withinM: number,
  range: DistanceRange,
): { readonly within: number; readonly notes: string[] } {
  const { min, max, fromJa } = range
  const within = Math.min(Math.max(Math.round(withinM), min), max)
  const notes =
    within === Math.round(withinM)
      ? []
      : [
          `${fromJa}からの距離は ${distanceLabel(min)}〜${distanceLabel(max)} なので、${distanceLabel(within)} にしました。`,
        ]
  return { within, notes }
}

async function nearStep(
  near: NonNullable<SummaryAreaInput['near']>,
  context: Context,
): Promise<Step> {
  const index = await context.deps.stationIndex()
  const origin = resolveOrigin(near.station, context.scope, context.viewport, index, 'prefecture')
  if (!origin.ok) return { ok: false, problems: [origin.problem] }
  const { within, notes } = withinOf(near.withinM, NEAR_RANGE)
  const ref = formatAreaRef({ type: 'near', grp: origin.station.grp, withinM: within })
  return { ok: true, ref, notes: [...origin.notes, ...notes] }
}

/** 日本の範囲の外の地点の理由（経度と緯度の取り違えにも気づけるよう、どちらが何かを書く）。 */
function pointOutsideJa(point: MapPoint): string {
  const { west, south, east, north } = POINT_AREA_BOUNDS
  return (
    `地点（lon ${point.lon}・lat ${point.lat}）は数えられる範囲の外です。lon は経度（日本は ${west}〜${east}）、` +
    `lat は緯度（${south}〜${north}）です。`
  )
}

/**
 * 地点から N m の円（here と point で同じ）。半径は幅に収め、地点の範囲は共通 API の読み手（`parseAreaRef`）で確かめる——
 * 小数 5 桁に丸めた地点で見るので、DB の関数に送る値と同じ決まりになる。
 */
function pointStep(point: MapPoint, withinM: number, label: string): Step {
  const { within, notes } = withinOf(withinM, POINT_RANGE)
  const ref = formatAreaRef({ type: 'point', point, withinM: within })
  return parseAreaRef(ref).ok ? { ok: true, ref, notes } : fail(label, pointOutsideJa(point))
}

/** 町丁目の代表点から N m の円（検索で選んだ町丁目・問いの住所の町丁目・2026-12-09・PR-5）。名前が「◯◯の代表点から」になる。 */
function townStep(code: string, withinM: number): Step {
  const { within, notes } = withinOf(withinM, POINT_RANGE)
  return { ok: true, ref: formatAreaRef({ type: 'town', code, withinM: within }), notes }
}

/**
 * 地図で選んだ地点の周り（アプリのチャットの、地点を選んでいる回だけ）。半径は言われなければ地図の半径。町丁目の代表点なら
 * 町丁目の円（値は地点の円と同じ・名前と出典だけ違う）。
 */
function hereStep(input: SummaryAreaInput, context: Context): Step {
  const { here } = context
  if (here === null) {
    return fail(
      `${context.label}.here`,
      '地図で選んだ地点が届いていません（地図で地点を選んでいる回のチャットだけで使えます）。市区町村・路線などでエリアを指定してください。',
    )
  }
  const withinM = input.withinM ?? here.radiusM
  const townCode = here.townCode ?? null
  return townCode === null
    ? pointStep(here.point, withinM, context.label)
    : townStep(townCode, withinM)
}

/** 地点（経度・緯度）から N m（MCP）。 */
function mcpPointStep(point: NonNullable<SummaryAreaInput['point']>, context: Context): Step {
  const { lon, lat, withinM } = point
  return pointStep({ lon, lat }, withinM ?? DEFAULT_POINT_WITHIN_M, context.label)
}

function mapViewStep(context: Context): Step {
  const { viewport } = context
  if (viewport === null) {
    return fail(
      'inMapView',
      '地図の表示範囲が届いていません（地図のある画面のチャットだけで使えます）。市区町村・路線・起点の駅でエリアを指定してください。',
    )
  }
  if (isTooWideForArea(viewport)) {
    return fail(
      'inMapView',
      '地図が日本全体に近い広さなので、「このあたり」がどこか決められません。どのあたりかを利用者に聞いてください（地名・駅名を聞くか、地図を拡大してもらう）。',
    )
  }
  return { ok: true, ref: formatAreaRef({ type: 'bbox', bbox: viewport }), notes: [] }
}

/** prefecture を、同じ名前を絞る範囲として読む（全国は絞らない）。 */
function scopeOf(prefecture: string | undefined): readonly string[] | null {
  const text = prefecture?.trim() ?? ''
  if (text === '' || isCountry(text)) return []
  const name = prefectureNamed(text)
  return name === null ? null : [name]
}

async function targetStep(
  target: Target,
  input: SummaryAreaInput,
  context: Context,
): Promise<Step> {
  switch (target) {
    case 'municipality':
      return municipalityStep(input.municipality?.trim() ?? '', context)
    case 'line':
      return lineStep(input.line?.trim() ?? '', input, context)
    case 'near':
      return input.near === undefined
        ? fail(context.label, 'near が空です。')
        : nearStep(input.near, context)
    case 'inMapView':
      return mapViewStep(context)
    case 'here':
      return hereStep(input, context)
    case 'point':
      return input.point === undefined
        ? fail(context.label, 'point が空です。')
        : mcpPointStep(input.point, context)
  }
}

/**
 * 指すものが無いエリア（都道府県だけ・全国も。それも無ければ空）。空のときの理由は書き方を名指ししない——呼び手ごとに使える書き方が違い
 * （アプリのチャットは地図の範囲、MCP は起点の駅から N m）、使えない書き方を勧めると同じ呼び直しを繰り返させる。
 * MCP の SDK は広告した入力の型で検めるので、MCP の `{ inMapView: true }` もここに来る。
 */
async function prefectureOnlyStep(prefecture: string, context: Context): Promise<Step> {
  if (prefecture !== '') return prefectureStep(prefecture, context)
  return fail(
    context.label,
    'エリアが空です。市区町村・都道府県・路線など、areas の説明にある書き方を 1 つ書いてください。',
  )
}

/** エリア 1 つの解決に使う、その回の地図（表示範囲・選んだ地点）と索引。 */
type AreaWorld = {
  readonly viewport: Viewport | null
  readonly here: SelectedPoint | null
  readonly deps: SummaryAreasDeps
}

/** エリア 1 つ → エリアの文字列。 */
async function areaStep(
  input: SummaryAreaInput,
  position: number,
  world: AreaWorld,
): Promise<Step> {
  const label = `areas[${position}]`
  const targets = targetsOf(input)
  const prefecture = input.prefecture?.trim() ?? ''
  const context: Context = { label, scope: [], ...world }
  if (targets.length > 1) {
    const listed = targets.join('・')
    return fail(
      label,
      `1 つのエリアに ${listed} があります。1 つのエリアには 1 つだけ（比べるなら areas を分ける）。`,
    )
  }
  const target = targets[0]
  if (target === undefined) return prefectureOnlyStep(prefecture, context)
  const scope = scopeOf(prefecture)
  if (scope === null) return fail(prefecture, `都道府県「${prefecture}」が分かりません。`)
  return targetStep(target, input, { ...context, scope })
}

/** 同じエリアを 2 度は書かない（1 つにして説明に書く）。 */
function unique(steps: readonly Extract<Step, { ok: true }>[]): {
  readonly areas: string[]
  readonly notes: string[]
} {
  const areas = [...new Set(steps.map((step) => step.ref))]
  const notes = steps.flatMap((step) => step.notes)
  const merged =
    steps.length === areas.length ? [] : ['同じエリアが重なっていたので、1 つにまとめました。']
  return { areas, notes: [...notes, ...merged] }
}

/**
 * エリアの言い方（1〜4）→ エリアの文字列（決まらなければ、すべての理由を候補つきで）。`here` は、その回のチャットが同送した
 * 地図で選んだ地点と地図の半径（「選んだ地点」の円の起点と既定の半径・無い回と MCP は null）。
 */
export async function resolveSummaryAreas(
  inputs: readonly SummaryAreaInput[],
  viewport: Viewport | null,
  deps: SummaryAreasDeps,
  here: SelectedPoint | null = null,
): Promise<SummaryAreasResolution> {
  const world: AreaWorld = { viewport, here, deps }
  const steps = await Promise.all(inputs.map((input, position) => areaStep(input, position, world)))
  const problems = steps.flatMap((step) => (step.ok ? [] : step.problems))
  if (problems.length > 0) {
    return {
      ok: false,
      error: 'エリア（市区町村・都道府県・路線・起点の駅・地図の範囲）を決められませんでした',
      hint: AREAS_HINT_JA,
      problems,
    }
  }
  const resolved = steps.flatMap((step) => (step.ok ? [step] : []))
  return { ok: true, ...unique(resolved) }
}

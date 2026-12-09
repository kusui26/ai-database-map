/**
 * エリアの文字列（共通 API・URL・⤢・地図の操作で同じ形・2026-10-10 B5b・`docs/261001_fix_user_feedback_ui.md` §6.12.3）。
 *
 * | 書き方 | 意味 |
 * |---|---|
 * | `jp` | 全国 |
 * | `pref:14` | 都道府県（JIS の 2 桁） |
 * | `muni:14100` | 市区町村・政令市の市全体・政令市の区・東京 23 区（`13100`）（JIS の 5 桁） |
 * | `line:26001@1000` | 沿線（路線コード＠駅からの幅 m：500・1000・2000） |
 * | `near:竹橋#0@5000` | 起点の駅（grp）から N m（100〜100,000） |
 * | `point:139.6375,35.54986@1000` | 地点（経度,緯度・日本の範囲）から N m（100〜20,000・2026-12-09・`docs/261208_PLAN_point_area.md` §5） |
 * | `town:141090030003@1000` | 町丁目（大字町丁目コード 12 桁）の代表点から N m（100〜20,000・2026-12-09・§9・PR-5）。数え方は地点と同じで、名前と出典だけが違う |
 * | `bbox:139.55,35.40,139.72,35.53` | 範囲（西,南,東,北） |
 *
 * 言い方（「横浜市」「東横線」「竹橋」）を決めるのは AI の入口・画面の選択肢で、ここは決まった値だけを読み書きする。
 * 初期バンドル（地図の URL）からも読むので zod は持ち込まない（範囲の検証は `viewport.ts`）。
 */

import {
  NEAR_MAX_RADIUS_M,
  NEAR_MIN_RADIUS_M,
  POINT_MAX_RADIUS_M,
  POINT_MIN_RADIUS_M,
} from './constants'
import { formatMapPoint, parseMapPoint, type MapPoint } from './map-point'
import { viewportFromTuple, viewportToTuple, type Viewport } from './viewport'

/** 沿線の幅（駅からの距離・m）。既定は 1km（§12-22）。 */
export const LINE_WIDTHS_M = [500, 1000, 2000] as const
export type LineWidthM = (typeof LINE_WIDTHS_M)[number]
export const DEFAULT_LINE_WIDTH_M: LineWidthM = 1000

/** 1 回の要約・色分けで指せるエリアの数（2 つ以上は比較）。 */
export const MAX_AREAS = 4

/**
 * 地点から N m を数えられる範囲（日本の範囲・経度緯度）。DB の関数 `point_mesh_values` の入力の確かめと同じ値で、外は
 * DB に送らずにここで断る（`tests/area-ref.test.ts` が migration の文字と照合する）。
 */
export const POINT_AREA_BOUNDS = { west: 122, south: 20, east: 154, north: 46 } as const

export type AreaRef =
  | { readonly type: 'country' }
  | { readonly type: 'prefecture'; readonly code: string }
  | { readonly type: 'municipality'; readonly code: string }
  | { readonly type: 'line'; readonly lineCd: number; readonly widthM: LineWidthM | null }
  | { readonly type: 'near'; readonly grp: string; readonly withinM: number }
  | { readonly type: 'point'; readonly point: MapPoint; readonly withinM: number }
  | { readonly type: 'town'; readonly code: string; readonly withinM: number }
  | { readonly type: 'bbox'; readonly bbox: Viewport }

export type AreaRefParse =
  { readonly ok: true; readonly ref: AreaRef } | { readonly ok: false; readonly messageJa: string }

/** 書き方の一覧（誤りの直し方と、自己記述のカタログに出す）。 */
export const AREA_REF_FORMATS_JA: readonly string[] = [
  'jp（全国）',
  'pref:14（都道府県・JIS の 2 桁）',
  'muni:14100（市区町村・政令市の市全体・区・東京 23 区は muni:13100・JIS の 5 桁）',
  'line:26001@1000（沿線・路線コード＠駅からの幅 500／1000／2000 m）',
  'near:竹橋#0@5000（起点の駅の grp＠m・100〜100,000）',
  `point:139.6375,35.54986@1000（地点の経度,緯度＠m・小数 5 桁に丸める・日本の範囲・${POINT_MIN_RADIUS_M}〜${POINT_MAX_RADIUS_M.toLocaleString('en-US')}）`,
  `town:141090030003@1000（町丁目の代表点から m・大字町丁目コード 12 桁・${POINT_MIN_RADIUS_M}〜${POINT_MAX_RADIUS_M.toLocaleString('en-US')}）`,
  'bbox:139.55,35.40,139.72,35.53（範囲・西,南,東,北）',
]

const PREF_CODE = /^(0[1-9]|[1-3]\d|4[0-7])$/
const MUNI_CODE = /^\d{5}$/
/** 大字町丁目コード（市区町村コード 5 桁＋7 桁・`shared/town.ts` の TOWN_CODE_PATTERN と同じ）。 */
const TOWN_CODE = /^\d{12}$/
const POSITIVE_INT = /^[1-9]\d*$/

function failure(text: string, why: string): AreaRefParse {
  return {
    ok: false,
    messageJa: `エリアの書き方が正しくない: ${text}（${why}）。書き方は ${AREA_REF_FORMATS_JA.join('／')}`,
  }
}

function isLineWidth(value: number): value is LineWidthM {
  return LINE_WIDTHS_M.some((width) => width === value)
}

function parseLine(text: string, body: string): AreaRefParse {
  const [code, width, extra] = body.split('@')
  if (code === undefined || !POSITIVE_INT.test(code) || extra !== undefined) {
    return failure(text, '路線コードは正の整数')
  }
  if (width === undefined)
    return { ok: true, ref: { type: 'line', lineCd: Number(code), widthM: null } }
  const widthM = Number(width)
  if (!isLineWidth(widthM))
    return failure(text, `沿線の幅は ${LINE_WIDTHS_M.join('・')} m のどれか`)
  return { ok: true, ref: { type: 'line', lineCd: Number(code), widthM } }
}

function parseNear(text: string, body: string): AreaRefParse {
  const at = body.lastIndexOf('@')
  const grp = at > 0 ? body.slice(0, at) : ''
  const within = at > 0 ? body.slice(at + 1) : ''
  if (grp === '' || !POSITIVE_INT.test(within)) return failure(text, '起点の駅の grp＠m')
  const withinM = Number(within)
  if (withinM < NEAR_MIN_RADIUS_M || withinM > NEAR_MAX_RADIUS_M) {
    return failure(text, `距離は ${NEAR_MIN_RADIUS_M}〜${NEAR_MAX_RADIUS_M} m`)
  }
  return { ok: true, ref: { type: 'near', grp, withinM } }
}

/** 地点が数えられる範囲（日本の範囲）か。丸めたあとの値で見る（DB に送るのは丸めた値）。 */
function withinPointBounds(point: MapPoint): boolean {
  const { west, south, east, north } = POINT_AREA_BOUNDS
  return point.lon >= west && point.lon <= east && point.lat >= south && point.lat <= north
}

/** `139.6375,35.54986@1000`。地点は地図の `?pt` と同じ読み方（小数 5 桁に丸める・指数や空白の書き方は受けない）。 */
function parsePoint(text: string, body: string): AreaRefParse {
  const at = body.lastIndexOf('@')
  const point = at > 0 ? parseMapPoint(body.slice(0, at)) : null
  const within = at > 0 ? body.slice(at + 1) : ''
  if (point === null || !POSITIVE_INT.test(within)) {
    return failure(text, '地点は「経度,緯度＠m」')
  }
  if (!withinPointBounds(point)) {
    const { west, south, east, north } = POINT_AREA_BOUNDS
    return failure(text, `地点は日本の範囲（経度 ${west}〜${east}・緯度 ${south}〜${north}）`)
  }
  const withinM = Number(within)
  if (withinM < POINT_MIN_RADIUS_M || withinM > POINT_MAX_RADIUS_M) {
    return failure(text, `距離は ${POINT_MIN_RADIUS_M}〜${POINT_MAX_RADIUS_M} m`)
  }
  return { ok: true, ref: { type: 'point', point, withinM } }
}

/** 半径（地点・町丁目の代表点から N m）。幅の外は理由。 */
function circleWithinOf(within: string): number | null {
  if (!POSITIVE_INT.test(within)) return null
  const withinM = Number(within)
  return withinM < POINT_MIN_RADIUS_M || withinM > POINT_MAX_RADIUS_M ? null : withinM
}

/** `141090030003@1000`（町丁目の代表点から N m）。コードがあるかは DB で確かめる（`domain/area-summary/resolve.ts`）。 */
function parseTown(text: string, body: string): AreaRefParse {
  const [code, within, extra] = body.split('@')
  if (code === undefined || !TOWN_CODE.test(code) || within === undefined || extra !== undefined) {
    return failure(text, '町丁目は「大字町丁目コード 12 桁＠m」')
  }
  const withinM = circleWithinOf(within)
  return withinM === null
    ? failure(text, `距離は ${POINT_MIN_RADIUS_M}〜${POINT_MAX_RADIUS_M} m`)
    : { ok: true, ref: { type: 'town', code, withinM } }
}

function parseBox(text: string, body: string): AreaRefParse {
  const parts = body.split(',').map((part) => part.trim())
  const numbers = parts.map(Number)
  const bbox = parts.some((part) => part === '') ? null : viewportFromTuple(numbers)
  return bbox === null
    ? failure(text, '範囲は「西,南,東,北」の 4 つの数（西＜東・南＜北）')
    : { ok: true, ref: { type: 'bbox', bbox } }
}

function parsePref(text: string, body: string): AreaRefParse {
  return PREF_CODE.test(body)
    ? { ok: true, ref: { type: 'prefecture', code: body } }
    : failure(text, '都道府県は 01〜47 の 2 桁')
}

function parseMuni(text: string, body: string): AreaRefParse {
  return MUNI_CODE.test(body)
    ? { ok: true, ref: { type: 'municipality', code: body } }
    : failure(text, '市区町村は JIS の 5 桁')
}

/** 頭（「pref」など）→ 読み方。Map で引く（オブジェクトだと「constructor:」のような頭が既定のプロパティに当たる）。 */
const PARSERS: ReadonlyMap<string, (text: string, body: string) => AreaRefParse> = new Map([
  ['pref', parsePref],
  ['muni', parseMuni],
  ['line', parseLine],
  ['near', parseNear],
  ['point', parsePoint],
  ['town', parseTown],
  ['bbox', parseBox],
])

/** エリアの文字列 → エリア（誤りは直し方つきの理由）。 */
export function parseAreaRef(raw: string): AreaRefParse {
  const text = raw.trim()
  if (text === 'jp') return { ok: true, ref: { type: 'country' } }
  const colon = text.indexOf(':')
  const parser = colon < 0 ? undefined : PARSERS.get(text.slice(0, colon))
  if (parser === undefined) {
    return failure(text, '頭は jp・pref・muni・line・near・point・town・bbox のどれか')
  }
  return parser(text, text.slice(colon + 1))
}

/**
 * 地点の円を数えるエリアの文字列か（地点・町丁目の代表点から N m。形が正しいものだけ）。共通 API の回数の上限を、問い合わせのたびに
 * DB で円を数える要約にだけ掛ける。
 */
export function isPointAreaRef(raw: string): boolean {
  const parsed = parseAreaRef(raw)
  return parsed.ok && (parsed.ref.type === 'point' || parsed.ref.type === 'town')
}

/** エリア → 文字列（`parseAreaRef` の逆）。 */
export function formatAreaRef(ref: AreaRef): string {
  switch (ref.type) {
    case 'country':
      return 'jp'
    case 'prefecture':
      return `pref:${ref.code}`
    case 'municipality':
      return `muni:${ref.code}`
    case 'line':
      return ref.widthM === null ? `line:${ref.lineCd}` : `line:${ref.lineCd}@${ref.widthM}`
    case 'near':
      return `near:${ref.grp}@${ref.withinM}`
    case 'point':
      return `point:${formatMapPoint(ref.point)}@${ref.withinM}`
    case 'town':
      return `town:${ref.code}@${ref.withinM}`
    case 'bbox':
      return `bbox:${viewportToTuple(ref.bbox).join(',')}`
  }
}

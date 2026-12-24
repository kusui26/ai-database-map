/**
 * エリアの言い方を決められなかったときに LLM へ返すもの（2026-10-08 B2）。路線の名前の `problems`
 * （`src/ai/routes/resolve.ts`）と同じ形で、`candidates` は呼び直しにそのまま使える値。
 */

/** 起点の駅の候補（`near.station` にそのまま渡せる grp）。 */
export type StationCandidate = {
  readonly station: string
  readonly name: string
  readonly prefecture: string
  readonly municipality: string | null
}

/**
 * 候補の駅の見せ方（「府中（東京都府中市）」）。名前に会社が入っていれば、同じ括弧に入れる（「尼崎（阪神電気鉄道・兵庫県尼崎市）」）。
 */
export function candidatePlace({ name, prefecture, municipality }: StationCandidate): string {
  const place = `${prefecture}${municipality ?? ''}`
  return name.endsWith('）') ? `${name.slice(0, -1)}・${place}）` : `${name}（${place}）`
}

/** 市区町村の候補（`municipality` と `prefectures` にそのまま渡せる値）。 */
export type MunicipalityCandidate = {
  readonly municipality: string
  readonly prefecture: string
  readonly stationCount: number
}

export type AreaProblem = {
  readonly input: string
  readonly problem: string
  readonly candidates?: readonly (StationCandidate | MunicipalityCandidate)[]
  readonly didYouMean?: readonly string[]
}

/**
 * 都道府県で絞る引数の名前（呼び直し方の言い方に使う）。ランキング・一覧・散布は `prefectures`（配列・道具の一番上）、
 * エリアの要約（`getAreaSummary`・2026-10-11 B5d）はエリアごとの `prefecture`（1 つ）。
 */
export type PrefectureField = 'prefectures' | 'prefecture'

/** 候補として挙げる数の上限。 */
export const MAX_AREA_CANDIDATES = 8
/** 説明に並べるほかの候補の数（多ければ「など」）。 */
export const MAX_LISTED = 3

/** 名前を「・」で並べる（多ければ先頭だけ並べて「など」）。 */
export function listNames(names: readonly string[]): string {
  const head = names.slice(0, MAX_LISTED).join('・')
  return names.length > MAX_LISTED ? `${head} など` : head
}

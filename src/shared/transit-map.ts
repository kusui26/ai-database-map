/**
 * バスが 1 路線だけの場所：全国の地図の四角（`public/transit/*.json`・`pipeline/transit_squares.py`）の形と、塗り分け
 * （2026-12-31・PR-3・`docs/transit_data.md` §11）。
 *
 * 全国を引いて見ると、250m のマスは細かすぎて消える。一辺 10km・5km・2.5km ほどの四角にまとめ、「住む人のうち、バスが 1 路線だけの
 * 場所に住む人」の割合で塗る。割合で塗るのは、1 人でもいれば塗ると、全国がほとんどオレンジに見えて大げさになるため。
 */

import { z } from 'zod'
import { MUNICIPALITY_CODE_PATTERN } from './transit-codes'

/** 塗り分けの 1 段（`minPercent` % 以上、次の段より小さい）。 */
export type ShareStep = {
  readonly minPercent: number
  readonly labelJa: string
  readonly color: string
}

/**
 * 塗り分け（割合の小さい順・凡例もこの並び）。同じ色相のまま、割合が大きいほど濃くする。いちばん下の段は「人は住んでいる」だけを言う灰色。
 * となりの段どうしの色の差は、ふつうの見え方で 14 以上、1 型・2 型の色覚でも 12 以上（OKLab・×100）。
 */
export const SHARE_STEPS: readonly [ShareStep, ...ShareStep[]] = [
  { minPercent: 0, labelJa: '10% 未満', color: '#d9dfe7' },
  { minPercent: 10, labelJa: '10〜30%', color: '#f9b083' },
  { minPercent: 30, labelJa: '30〜60%', color: '#f47230' },
  { minPercent: 60, labelJa: '60% 以上', color: '#b3400a' },
]

/** 割合（%）→ 塗り分けの段（いちばん下の段より小さい値は無い）。 */
export function shareStepOf(percent: number): ShareStep {
  return SHARE_STEPS.reduce((found, step) => (percent >= step.minPercent ? step : found))
}

/** 四角の細かさ 1 つ。`minZoom` から、次の細かさの `minZoom` まで描く。 */
export type SquareLevel = {
  readonly cellsPerSide: number
  readonly path: string
  readonly minZoom: number
}

/** 四角の細かさ（粗い順）。引くほど大きい四角にして、画面の上でいつも数 px 以上に見せる。 */
export const SQUARE_LEVELS: readonly SquareLevel[] = [
  { cellsPerSide: 40, path: '/transit/squares-10km.json', minZoom: 0 },
  { cellsPerSide: 20, path: '/transit/squares-5km.json', minZoom: 5 },
  { cellsPerSide: 10, path: '/transit/squares-2500m.json', minZoom: 6.5 },
]

export const TRANSIT_PLACES_PATH = '/transit/places.json'

const municipalityCodeSchema = z.string().regex(MUNICIPALITY_CODE_PATTERN)

/**
 * 四角のファイル。まちごとに、四角を [行, 列, 割合] の繰り返しで並べる（行と列は、250m のマスの番号 ÷ `cellsPerSide`）。割合は % の
 * 切り捨てで、0 より大きく 1 に届かないものだけ 0.5（いるのに「0%」と言わないため）。
 */
export const transitSquaresSchema = z.object({
  takenOn: z.iso.date(),
  cellsPerSide: z.number().int().positive(),
  municipalities: z.record(municipalityCodeSchema, z.array(z.number().min(0))),
})
export type TransitSquares = z.infer<typeof transitSquaresSchema>

/** まちの名前と置き場所：[都道府県, 名前, 経度, 緯度, 人口（千人）]。 */
const transitPlaceSchema = z.tuple([z.string(), z.string(), z.number(), z.number(), z.number()])

export const transitPlacesSchema = z.object({
  takenOn: z.iso.date(),
  municipalities: z.record(municipalityCodeSchema, transitPlaceSchema),
  /** 列車の来ない駅（廃止・長い運休）の番号。まちの地図に、いまの駅のように描かない。 */
  closedStations: z.array(z.string()),
})
export type TransitPlaces = z.infer<typeof transitPlacesSchema>

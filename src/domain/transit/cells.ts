/**
 * バスが 1 路線だけの場所：DB のセルの番号 → 標準地域メッシュのコード・範囲（純関数・2026-12-31）。
 *
 * DB は 250m のセルを「行 × 100000 ＋ 列」の整数 1 つで返す（行は緯度 0 度から 1 度に 480、列は経度 100 度から 1 度に 320）。
 * 外には、だれでも読める 10 桁のメッシュコード（5 次・250m）で出す。
 */

import { type TransitCellKeys } from '@/db/transit'
import {
  meshBoundsOfIndices,
  meshCenterOfIndices,
  meshCodeFromIndices,
  type LonLat,
  type MeshIndices,
} from '@/shared/mesh'
import { type TransitBounds, type TransitCells } from '@/shared/transit'

/** DB の番号の、行の掛け目（`transit_municipality` ほかの関数と同じ）。 */
const ROW_STRIDE = 100_000
/** 範囲の経度緯度の小数の桁（約 1m）。 */
const BOUNDS_DECIMALS = 5

function indicesOf(key: number): MeshIndices {
  return { latIndex: Math.floor(key / ROW_STRIDE), lonIndex: key % ROW_STRIDE }
}

export function meshCodesOf(keys: readonly number[]): string[] {
  return keys.map((key) => meshCodeFromIndices(indicesOf(key)))
}

export function cellsOf(keys: TransitCellKeys): TransitCells {
  return {
    rail: meshCodesOf(keys.rail),
    many: meshCodesOf(keys.many),
    booked: meshCodesOf(keys.booked),
    one: meshCodesOf(keys.one),
    none: meshCodesOf(keys.none),
  }
}

/** 行・列のセルのまん中。 */
export function centerOf(cell: { readonly row: number; readonly col: number }): LonLat {
  return meshCenterOfIndices({ latIndex: cell.row, lonIndex: cell.col })
}

/** 行・列のセルのメッシュコード。 */
export function meshOf(cell: { readonly row: number; readonly col: number }): string {
  return meshCodeFromIndices({ latIndex: cell.row, lonIndex: cell.col })
}

/** まん中のセルからこれより離れたセルは、範囲に入れない（約 100km・小笠原村の硫黄島と南鳥島だけが当たる。入れると、父島が見えない）。 */
const FAR_CELLS = 400

/** 並べたときのまん中の値。 */
function medianOf(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)] ?? 0
}

/** とても離れた島のセルを外す。 */
function mainCells(cells: readonly MeshIndices[]): MeshIndices[] {
  const middle = {
    lat: medianOf(cells.map((cell) => cell.latIndex)),
    lon: medianOf(cells.map((cell) => cell.lonIndex)),
  }
  return cells.filter(
    ({ latIndex, lonIndex }) =>
      Math.abs(latIndex - middle.lat) <= FAR_CELLS && Math.abs(lonIndex - middle.lon) <= FAR_CELLS,
  )
}

function rounded(value: number): number {
  return Number(value.toFixed(BOUNDS_DECIMALS))
}

/** セルが入る範囲（西・南・東・北・とても離れた島は除く）。1 つも無ければ null。 */
export function boundsOf(keys: readonly (readonly number[])[]): TransitBounds | null {
  const cells = mainCells(keys.flat().map(indicesOf))
  if (cells.length === 0) return null
  const rows = cells.map((cell) => cell.latIndex)
  const cols = cells.map((cell) => cell.lonIndex)
  const { west, south, east, north } = meshBoundsOfIndices(
    { latIndex: Math.min(...rows), lonIndex: Math.min(...cols) },
    { latIndex: Math.max(...rows), lonIndex: Math.max(...cols) },
  )
  return [rounded(west), rounded(south), rounded(east), rounded(north)]
}

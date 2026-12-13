/**
 * build_dataset の列の意味の注意（純関数・2026-12-13・プラグイン 0.8.26）。
 *
 * 乗降客数は駅にある全社・全路線の合計で、会社別・路線別の内訳は無い。それが応答のどこにも書かれていなかったので、
 * 沿線の需要を見るモデルは、乗換駅の値の大きさ（渋谷 約 290 万人/日）や年ごとの段差を確かめようと、駅ごとに
 * getStationDetail を引いていた（東急東横線の需要分析で 6 回中 5 回・1 回に 6〜9 駅）。返るのは CSV と同じ値と会社名だけ
 * なので、会社名を CSV の識別列 operators に載せ、意味をこの注意で先に言う。応答（notes）と meta.json の両方に出す。
 */

import { type DatasetColumn } from './columns'
import { type DatasetShape } from './csv'

/** 乗降客数の列を頼んだ回の注意（会社の列が CSV にあるのは wide だけ）。 */
const PASSENGER_TOTAL_JA =
  '乗降客数とその増減率（pax_*・rate_covid・rate_yoy）は駅にある全社・全路線の合計で、会社別・路線別の内訳は無い。'
const PASSENGER_OPERATORS_JA: Record<DatasetShape, string> = {
  wide:
    '乗り入れる会社は operators 列（乗降の多い順・「・」区切り）——2 社以上の駅は、その路線だけの需要として読まない' +
    '（getStationDetail で駅ごとに確かめても、同じ値と会社名しか返らない）。',
  long: '乗り入れる会社は shape: "wide" の operators 列にある。',
}

/** 乗降客数（カテゴリ passenger）の値列があるときだけ、合計であることと会社の列の場所を言う。 */
export function passengerColumnNotes(
  columns: readonly DatasetColumn[],
  shape: DatasetShape,
): readonly string[] {
  const hasPassenger = columns.some(
    (column) => column.role === 'value' && column.category === 'passenger',
  )
  return hasPassenger ? [`${PASSENGER_TOTAL_JA}${PASSENGER_OPERATORS_JA[shape]}`] : []
}

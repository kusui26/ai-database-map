/**
 * ドメイン：起点の駅からの**同心円**（純関数・2026-12-11・不動産 PR-3・`docs/261210_user_feedback_real_estate.md` §5.4・§6）。
 *
 * 色分けのエリアが「起点の駅から N m」（`near:`）のとき、共通 API（`/api/stations/classes`）が起点の座標と円の半径の列を返す
 * ——円の数と間隔を描く側（Web の地図・地図のレポート）に決めさせない。距離は直線距離（大円）。
 *
 * 円の間隔は、国の地価公示の資料（東京駅からの直線距離の同心円）と同じく 10km ごとを基本にする：
 * - 10km を超え 50km まで：10km ごと（30km なら 10・20・30km）
 * - 50km を超える：20km ごと（円が多すぎない・100km なら 20・40・60・80・100km）
 * - 5km を超え 10km まで：5km ごと（10km なら 5・10km）
 * - 1km を超え 5km まで：1km ごと
 * - 1km まで：外の円だけ
 * いちばん外の円はエリアの端（N m）。中の円は間隔の倍数で、端より内側のもの。端に近すぎる中の円（間隔の 1/4 より近い・
 * 21km の 20km）は描かない——2 本の円が重なって見え、どちらの距離か読めない。
 */

import { type StationRings } from '@/shared/area-summary'
import { distanceLabel } from '@/shared/constants'
import { type ResolvedArea } from '@/domain/area-summary/resolve'

const KM = 1000
/** 中の円とエリアの端の、最小の開き（間隔に対する割合）。 */
const MIN_GAP_TO_EDGE = 0.25

/** 半径の範囲ごとの円の間隔（m）。上から順に、半径がそれより大きければその間隔。 */
const RING_STEPS: readonly { readonly above: number; readonly step: number }[] = [
  { above: 50 * KM, step: 20 * KM },
  { above: 10 * KM, step: 10 * KM },
  { above: 5 * KM, step: 5 * KM },
  { above: 1 * KM, step: 1 * KM },
]

/** 円の間隔（m）。1km までは間隔を置かない（外の円だけ）。 */
export function ringStepM(withinM: number): number | null {
  return RING_STEPS.find((each) => withinM > each.above)?.step ?? null
}

/** 円の半径の列（m・小さい順・いちばん外がエリアの端）。 */
export function ringRadiiM(withinM: number): readonly number[] {
  const step = ringStepM(withinM)
  if (step === null) return [withinM]
  const inner = Array.from(
    { length: Math.ceil(withinM / step) - 1 },
    (_, index) => (index + 1) * step,
  )
  return [...inner.filter((radius) => withinM - radius >= step * MIN_GAP_TO_EDGE), withinM]
}

/** 円の言い方（「10km」「500m」・地図の円の上に書く）。 */
export function ringLabelsJa(radiiM: readonly number[]): readonly string[] {
  return radiiM.map(distanceLabel)
}

/** 起点の駅から N m のエリアの同心円（ほかのエリアは null）。 */
export function ringsOfArea(area: ResolvedArea): StationRings | null {
  if (area.type !== 'near') return null
  const radiiM = ringRadiiM(area.withinM)
  return {
    area: area.ref,
    origin: {
      grp: area.origin.grp,
      labelJa: area.origin.label,
      lon: area.origin.lon,
      lat: area.origin.lat,
    },
    radiiM: [...radiiM],
    labelsJa: [...ringLabelsJa(radiiM)],
  }
}

/** エリアの同心円（`near:` のエリアだけ・エリアの順）。無ければ空。 */
export function ringsOfAreas(areas: readonly ResolvedArea[]): StationRings[] {
  return areas.flatMap((area) => {
    const rings = ringsOfArea(area)
    return rings === null ? [] : [rings]
  })
}

/**
 * 楕円体（WGS84）の上の**測地線**（純関数・依存なし・2026-12-12・不動産 PR-4・`docs/261210_user_feedback_real_estate.md` §5.4）。
 *
 * 起点の駅からの同心円（10・20・30km…）を、DB が距離を測るのと同じ楕円体の上で描く。DB は駅の距離を PostGIS の geography
 * （楕円体の上の測地線）で測り、円の中か外かを決める（`station_distance_m`・`stations_matching_filters`）。地図の円がそれとずれると、
 * 「30km 以内」の駅が円の外に描かれる。
 *
 * 既存の `circlePolygon`（`geo.ts`）は緯度 1 度を 111,320m とする平面の近似で、半径 20km までの円（駅の半径・地点の円）には足りるが、
 * 30km では約 0.3%（約 90m）、100km では斜めの方向で 0.5km ほどずれる。ここは Vincenty の順解（direct）で、円周の点を楕円体の上の
 * 「起点から方位 θ・距離 r の点」として求める（誤差は 1mm 未満。PostGIS の `ST_Project` と照合した・`tests/geodesic.test.ts`）。
 */

/** WGS84 の長半径（m）と扁平率。 */
const WGS84_A = 6_378_137
const WGS84_F = 1 / 298.257223563
const WGS84_B = WGS84_A * (1 - WGS84_F)
/** 反復を止める σ の差（rad・約 0.006mm）と、反復の上限（近い点は 3〜4 回で収まる）。 */
const SIGMA_TOLERANCE = 1e-12
const MAX_ITERATIONS = 100

const toRad = (deg: number): number => (deg * Math.PI) / 180
const toDeg = (rad: number): number => (rad * 180) / Math.PI

/** 経緯度の 1 点（度）。 */
export type LonLatPoint = { readonly lon: number; readonly lat: number }

/** 出発点の更成緯度と方位から決まる、反復で使う量。 */
type DirectSetup = {
  readonly sinU1: number
  readonly cosU1: number
  readonly sinAlpha1: number
  readonly cosAlpha1: number
  readonly sigma1: number
  readonly sinAlpha: number
  readonly cosSqAlpha: number
  readonly a: number
  readonly b: number
}

function setupOf(latDeg: number, bearingDeg: number): DirectSetup {
  const tanU1 = (1 - WGS84_F) * Math.tan(toRad(latDeg))
  const cosU1 = 1 / Math.sqrt(1 + tanU1 * tanU1)
  const sinU1 = tanU1 * cosU1
  const alpha1 = toRad(bearingDeg)
  const sinAlpha1 = Math.sin(alpha1)
  const cosAlpha1 = Math.cos(alpha1)
  const sinAlpha = cosU1 * sinAlpha1
  const cosSqAlpha = 1 - sinAlpha * sinAlpha
  const uSq = (cosSqAlpha * (WGS84_A * WGS84_A - WGS84_B * WGS84_B)) / (WGS84_B * WGS84_B)
  const a = 1 + (uSq / 16384) * (4096 + uSq * (-768 + uSq * (320 - 175 * uSq)))
  const b = (uSq / 1024) * (256 + uSq * (-128 + uSq * (74 - 47 * uSq)))
  const sigma1 = Math.atan2(tanU1, cosAlpha1)
  return { sinU1, cosU1, sinAlpha1, cosAlpha1, sigma1, sinAlpha, cosSqAlpha, a, b }
}

/** 反復の 1 段で決まる量（σ と、2σm の余弦）。 */
type SigmaState = { readonly sigma: number; readonly cos2SigmaM: number }

function sigmaStep(setup: DirectSetup, distanceM: number, sigma: number): SigmaState {
  const cos2SigmaM = Math.cos(2 * setup.sigma1 + sigma)
  const sinSigma = Math.sin(sigma)
  const cosSigma = Math.cos(sigma)
  const c2 = cos2SigmaM * cos2SigmaM
  const deltaSigma =
    setup.b *
    sinSigma *
    (cos2SigmaM +
      (setup.b / 4) *
        (cosSigma * (-1 + 2 * c2) -
          (setup.b / 6) * cos2SigmaM * (-3 + 4 * sinSigma * sinSigma) * (-3 + 4 * c2)))
  return { sigma: distanceM / (WGS84_B * setup.a) + deltaSigma, cos2SigmaM }
}

/**
 * σ を収まるまで改める。100km までは 2 回で 1mm 未満に収まるが、遠いほど回数が要る（5,000km で 3〜4 回・`tests/geodesic.test.ts` が
 * 1,000km と 5,000km でも PostGIS と照合する）。地球の裏側の近く（収まらない）はこの用途で使わない。
 */
function solveSigma(setup: DirectSetup, distanceM: number): SigmaState {
  const first = distanceM / (WGS84_B * setup.a)
  const iterate = (sigma: number, count: number): SigmaState => {
    const next = sigmaStep(setup, distanceM, sigma)
    const settled = Math.abs(next.sigma - sigma) < SIGMA_TOLERANCE
    return settled || count >= MAX_ITERATIONS
      ? sigmaStep(setup, distanceM, next.sigma)
      : iterate(next.sigma, count + 1)
  }
  return iterate(first, 1)
}

/** 収まった σ から、到着点の緯度と経度の差（rad）。 */
function arrivalOf(setup: DirectSetup, state: SigmaState): { lat: number; dLon: number } {
  const { sinU1, cosU1, sinAlpha1, cosAlpha1, sinAlpha, cosSqAlpha } = setup
  const sinSigma = Math.sin(state.sigma)
  const cosSigma = Math.cos(state.sigma)
  const x = sinU1 * sinSigma - cosU1 * cosSigma * cosAlpha1
  const lat = Math.atan2(
    sinU1 * cosSigma + cosU1 * sinSigma * cosAlpha1,
    (1 - WGS84_F) * Math.sqrt(sinAlpha * sinAlpha + x * x),
  )
  const lambda = Math.atan2(sinSigma * sinAlpha1, cosU1 * cosSigma - sinU1 * sinSigma * cosAlpha1)
  const c = (WGS84_F / 16) * cosSqAlpha * (4 + WGS84_F * (4 - 3 * cosSqAlpha))
  const c2 = state.cos2SigmaM * state.cos2SigmaM
  const dLon =
    lambda -
    (1 - c) *
      WGS84_F *
      sinAlpha *
      (state.sigma + c * sinSigma * (state.cos2SigmaM + c * cosSigma * (-1 + 2 * c2)))
  return { lat, dLon }
}

/** 経度を −180〜180 度に戻す（日付変更線をまたいだ点・PostGIS の `ST_Project` と同じ書き方）。 */
function wrapLon(lon: number): number {
  return ((((lon + 180) % 360) + 360) % 360) - 180
}

/** 起点から方位 `bearingDeg`（北から時計回りの度）・距離 `distanceM` の点（楕円体の上の測地線・Vincenty の順解）。 */
export function destinationPoint(
  origin: LonLatPoint,
  bearingDeg: number,
  distanceM: number,
): LonLatPoint {
  if (distanceM === 0) return { lon: origin.lon, lat: origin.lat }
  const setup = setupOf(origin.lat, bearingDeg)
  const { lat, dLon } = arrivalOf(setup, solveSigma(setup, distanceM))
  return { lon: wrapLon(origin.lon + toDeg(dLon)), lat: toDeg(lat) }
}

/** 円周を何点で描くか（30km の円で 1 点の間が約 1.5km。拡大しても角が目立たない）。 */
export const GEODESIC_CIRCLE_SEGMENTS = 128

/**
 * 起点から距離 `radiusM` の点を、方位を等しく分けて並べた閉じた線（GeoJSON の LineString の座標・先頭と末尾が同じ）。
 * 楕円体の上の「起点から同じ距離」の線なので、DB が円の中と数える駅は、この線の内側に描かれる。
 */
export function geodesicCircle(
  origin: LonLatPoint,
  radiusM: number,
  segments: number = GEODESIC_CIRCLE_SEGMENTS,
): [number, number][] {
  const points = Array.from({ length: segments }, (_, index): [number, number] => {
    const point = destinationPoint(origin, (360 * index) / segments, radiusM)
    return [point.lon, point.lat]
  })
  const first = points[0]
  return first === undefined ? [] : [...points, first]
}

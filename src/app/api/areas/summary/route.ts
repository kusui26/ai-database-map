import { limitPerMinute } from '@/ai/rate-limit'
import { areaSummaryQuerySchema } from '@/shared/api'
import { isPointAreaRef } from '@/shared/area-ref'
import { isRadiusM } from '@/shared/constants'
import { loadAreaSummary } from '@/domain/area-summary/load'
import { BadRequestError, CACHE, clientIp, handle, json, rateLimited } from '@/lib/http'

export const runtime = 'nodejs'

/**
 * 地点から N m（`point:`）を含む要約の、1 分あたりの上限（IP・固定窓・2026-12-09・`docs/261208_PLAN_point_area.md` §5）。
 *
 * 地点の値は DB の関数が問い合わせのたびに数える（20km で数十〜数百 ms）。CDN は効くが、**座標が 1 つ違えば別のキャッシュキー**
 * なので、地点を変えて連打されると毎回 DB を引く。画面は地点を選ぶたび・半径を替えるたびに 1 回なので、地点の災害の照会
 * （`/api/hazard/point`）と同じ 30 回を置く。地点の無い要約（行政区域・沿線・駅から N m・範囲）には掛けない（前と同じ）。
 *
 * ⚠ **総量の蓋ではない。** IP ごと・インスタンスごとなので、分散した相手には効かない。閉じるのは「1 本のスクリプトがうっかり回す」場合。
 */
const POINT_SUMMARY_PER_MINUTE = 30

/**
 * GET /api/areas/summary?area=…&area=…&radiusM=&colorBy= — エリアの要約（2026-10-10 B5b・§6.12.7）。
 *
 * エリア（`area` を 1〜4 回繰り返す・2 つ以上は比較）の区域の値（年ごとの値・増減・作り方・出典・推計の当たり具合）、
 * 出せない値と理由、駅の分布（`radiusM` の円・既定 1km）、内訳、比較、色分けの条件と凡例（`colorBy`・省略＝人口の増減 5 年・
 * `none`＝色分けしない）、注記。知らないエリア・幅の無い沿線・色分けできない指標は 400 で理由を返す（黙って全国にしない）。
 * 地点から N m（`point:経度,緯度@m`）を含む要約は、IP ごとに 1 分 30 回まで（429）。
 */
export function GET(request: Request): Promise<Response> {
  return handle(async () => {
    const params = new URL(request.url).searchParams
    const query = areaSummaryQuerySchema.parse({
      areas: params.getAll('area'),
      radiusM: params.get('radiusM') ?? undefined,
      colorBy: params.get('colorBy') ?? undefined,
    })
    const radiusM = query.radiusM
    if (!isRadiusM(radiusM)) throw new BadRequestError(`集計半径が不正です: ${radiusM}`)
    if (query.areas.some(isPointAreaRef)) {
      const limited = limitPerMinute(`area-point:${clientIp(request)}`, POINT_SUMMARY_PER_MINUTE)
      if (!limited.ok) return rateLimited(limited.retryAfterMs)
    }
    const result = await loadAreaSummary({ areas: query.areas, radiusM, colorBy: query.colorBy })
    if (!result.ok) throw new BadRequestError(result.messageJa)
    return json(result.response, CACHE.hour)
  })
}

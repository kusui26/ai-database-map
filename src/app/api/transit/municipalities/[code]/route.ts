import { loadTransitMunicipality } from '@/domain/transit/municipality'
import { BadRequestError, CACHE, handle, json, NotFoundError } from '@/lib/http'
import { MUNICIPALITY_CODE_PATTERN } from '@/shared/transit'

export const runtime = 'nodejs'

/**
 * GET /api/transit/municipalities/[code] — バスが 1 路線だけの場所：**まち 1 つ**（2026-12-31・`docs/transit_data.md` §10）。
 *
 * コードは市区町村の 5 桁（政令指定都市は区。例 39209 土佐清水市・14109 横浜市港北区）。分け方ごとの人・1 路線だけの場所に住む人・
 * 地区の一覧・来る路線・地図の色分けのマス・国の一覧表の行と、そのまま出せる文（`summaryJa`）。
 */
export function GET(
  _request: Request,
  context: { params: Promise<{ code: string }> },
): Promise<Response> {
  return handle(async () => {
    const { code } = await context.params
    if (!MUNICIPALITY_CODE_PATTERN.test(code)) {
      throw new BadRequestError('市区町村のコードは 5 桁の数字です（例 39209 土佐清水市）。')
    }
    const municipality = await loadTransitMunicipality(code)
    if (municipality === null) {
      throw new NotFoundError(
        `市区町村が見つかりません: ${code}（政令指定都市は区ごとのコード。例 14109 横浜市港北区）`,
      )
    }
    return json(municipality, CACHE.hour)
  })
}

/**
 * GET /api/towns/[code] — 町丁目 1 つ（名前・市区町村・代表点・2026-12-09・`docs/261208_PLAN_point_area.md` §9・PR-5）。
 *
 * 地図の URL の町丁目（`?town=`）を、再読み込み・共有リンク・戻るで名前に戻す（地点のカードの見出し「日吉本町三丁目の代表点」）。
 * コードは選んだ町丁目で、打った言葉ではない（地点の `?pt` と同じく URL に載る）。データは年 1 回しか変わらないので 1 日持つ。
 */

import { townByCode } from '@/domain/towns/search'
import { BadRequestError, CACHE, handle, json, NotFoundError } from '@/lib/http'
import { TOWN_CODE_PATTERN } from '@/shared/town'

export const runtime = 'nodejs'

export function GET(
  _request: Request,
  context: { params: Promise<{ code: string }> },
): Promise<Response> {
  return handle(async () => {
    const { code } = await context.params
    if (!TOWN_CODE_PATTERN.test(code)) {
      throw new BadRequestError('町丁目のコードは 12 桁の数字です（大字町丁目コード）。')
    }
    const town = await townByCode(code)
    if (town === null) throw new NotFoundError(`町丁目が見つかりません: ${code}`)
    return json(town, CACHE.day)
  })
}

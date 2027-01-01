import { NextResponse } from 'next/server'
import { districtsCsv, districtsCsvName } from '@/domain/transit/csv'
import { CACHE, handle } from '@/lib/http'
import { districtQueryOf } from '@/shared/transit-query'
import { districtsFileAt } from '../municipality'

export const runtime = 'nodejs'

/**
 * GET /api/transit/municipalities/[code]/districts.csv — まちの、バスが 1 路線だけの**地区の一覧の CSV**（2026-12-31・PR-3）。
 *
 * 画面の一覧と同じもの（1 地区 1 行・人の多い順）に、2050 年・洪水・面積・わけ・路線の根拠・出典を足す。隣の `districts` と同じ条件で
 * 絞れる（`?maxTrips=5&order=trips`・AI の下書きの CSV）。
 */
export function GET(
  request: Request,
  context: { params: Promise<{ code: string }> },
): Promise<Response> {
  return handle(async () => {
    const query = districtQueryOf(new URL(request.url).searchParams)
    const file = await districtsFileAt((await context.params).code, query)
    const name = encodeURIComponent(districtsCsvName(file))
    return new NextResponse(districtsCsv(file), {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="districts-${file.list.code}.csv"; filename*=UTF-8''${name}`,
        'Cache-Control': CACHE.hour,
      },
    })
  })
}

import { NextResponse } from 'next/server'
import { districtsCsv, districtsCsvName } from '@/domain/transit/csv'
import { CACHE, handle } from '@/lib/http'
import { municipalityAt } from '../municipality'

export const runtime = 'nodejs'

/**
 * GET /api/transit/municipalities/[code]/districts.csv — まちの、バスが 1 路線だけの**地区の一覧の CSV**（2026-12-31・PR-3）。
 *
 * 画面の一覧と同じもの（1 地区 1 行・人の多い順）に、2050 年・洪水・面積・路線の根拠・出典を足す。
 */
export function GET(
  _request: Request,
  context: { params: Promise<{ code: string }> },
): Promise<Response> {
  return handle(async () => {
    const municipality = await municipalityAt((await context.params).code)
    const name = encodeURIComponent(districtsCsvName(municipality))
    return new NextResponse(districtsCsv(municipality), {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="districts-${municipality.code}.csv"; filename*=UTF-8''${name}`,
        'Cache-Control': CACHE.hour,
      },
    })
  })
}

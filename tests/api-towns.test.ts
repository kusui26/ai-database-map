/**
 * `GET /api/towns/[code]`（町丁目 1 つ・2026-12-09・`docs/261208_PLAN_point_area.md` §9・PR-5）を、DB の関数を差し替えて確かめる。
 *
 * - 12 桁のコード → 町丁目（共通の形）・1 日キャッシュ（データは年 1 回しか変わらない）
 * - 形の違うコードは 400（DB は引かない）・知らないコードは 404
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CACHE } from '@/lib/http'
import { townSchema } from '@/shared/town'

const db = vi.hoisted(() => ({ townsByCodes: vi.fn() }))

vi.mock('@/db/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/db/queries')>()
  return { ...actual, ...db }
})

const { GET } = await import('@/app/api/towns/[code]/route')

const HONCHO3_ROW = {
  code: '141090030003',
  prefName: '神奈川県',
  muniCode: '14109',
  muniName: '横浜市港北区',
  name: '日吉本町三丁目',
  lon: 139.637497,
  lat: 35.549862,
}

function get(code: string): Promise<Response> {
  return GET(new Request(`http://localhost/api/towns/${encodeURIComponent(code)}`), {
    params: Promise.resolve({ code }),
  })
}

beforeEach(() => {
  db.townsByCodes.mockReset()
  db.townsByCodes.mockImplementation(async (codes: readonly string[]) =>
    codes.includes(HONCHO3_ROW.code) ? [HONCHO3_ROW] : [],
  )
})

describe('GET /api/towns/[code]', () => {
  it('町丁目（名前・市区町村・都道府県・代表点）を返し、1 日キャッシュする', async () => {
    const response = await get('141090030003')
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe(CACHE.day)
    expect(townSchema.parse(await response.json())).toEqual({
      code: '141090030003',
      nameJa: '日吉本町三丁目',
      municipalityJa: '横浜市港北区',
      prefectureJa: '神奈川県',
      lon: 139.637497,
      lat: 35.549862,
    })
    expect(db.townsByCodes).toHaveBeenCalledWith(['141090030003'])
  })

  it.each([
    ['11 桁', '14109003000'],
    ['13 桁', '1410900300031'],
    ['数字でない', '14109003000a'],
    ['空', ''],
    ['全角の数字', '１４１０９００３０００３'],
  ])('形の違うコード（%s）は 400（DB は引かない）', async (_label, code) => {
    const response = await get(code)
    expect(response.status).toBe(400)
    expect(db.townsByCodes).not.toHaveBeenCalled()
  })

  it('知らないコードは 404', async () => {
    const response = await get('999999999999')
    expect(response.status).toBe(404)
    const body: unknown = await response.json()
    expect(JSON.stringify(body)).toContain('町丁目が見つかりません')
  })
})

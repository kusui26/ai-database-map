/**
 * 共通 API `GET /api/guide`（使い方ガイド・`docs/261128_fix_PLAN_app_description.md` §5）を本物のルートで確かめる。
 *
 * 見ること：応答はガイドそのもの（形を通り、`src/shared/guide.ts` と同じ）・1 日キャッシュ・DB を使わない
 * （DB が無くても返る）。AI と MCP（計画の PR-3）はここと同じものを読む。
 */

import { describe, expect, it, vi } from 'vitest'
import { appGuide, appGuideSchema } from '@/shared/guide'
import { CACHE } from '@/lib/http'

// DB に触れたら落ちるようにする（ガイドは DB 不要の自己記述）。
vi.mock('@/db/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/db/client')>()
  return {
    ...actual,
    db: () => {
      throw new Error('ガイドの API が DB に触れた')
    },
  }
})

const { GET } = await import('@/app/api/guide/route')

describe('GET /api/guide', () => {
  it('200 で、ガイドそのものを返す（形を通り、guide.ts と同じ）', async () => {
    const response = await GET()
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('application/json')
    const body: unknown = await response.json()
    expect(appGuideSchema.parse(body)).toEqual(appGuide)
  })

  it('デプロイでしか変わらないので 1 日キャッシュ', async () => {
    const response = await GET()
    expect(response.headers.get('cache-control')).toBe(CACHE.day)
  })

  it('できること 4 つ・例の質問（「試す」の id）・入っていないものが、画面と同じ言葉で入っている', async () => {
    const body = appGuideSchema.parse(await (await GET()).json())
    expect(body.jobs.map((job) => job.id)).toEqual(['know', 'find', 'hazard', 'future'])
    expect(body.jobs.flatMap((job) => job.examples.map((example) => example.id))).toEqual([
      'know',
      'find',
      'hazard',
      'future',
      'future-compare',
    ])
    expect(body.limits[0]?.titleJa).toBe(appGuide.limits[0]?.titleJa)
    expect(body.tagline.longJa).toBe(appGuide.tagline.longJa)
  })
})

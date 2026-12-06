/**
 * GET /api/guide — 使い方ガイド（このアプリで何ができるか・自己記述・DB 不要）。
 *
 * ひとこと・できること 4 つ（例の質問つき）・使われ方・入っていないもの・使い方・データの範囲を、**画面に出す言葉のまま**
 * 返す。説明用ページ（`/about`）・About・メタ情報と同じ源（`src/shared/guide.ts`）で、AI の「何ができる？」と MCP の
 * `instructions` もここから作る（`docs/261128_fix_PLAN_app_description.md` §5）。デプロイでしか変わらないので 1 日キャッシュ。
 */

import { appGuide } from '@/shared/guide'
import { CACHE, handle, json } from '@/lib/http'

export const runtime = 'nodejs'

export function GET(): Promise<Response> {
  return handle(async () => json(appGuide, CACHE.day))
}

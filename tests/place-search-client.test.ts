/**
 * 検索欄の問い合わせ（`components/search/placeQuery.ts`）と、町丁目の名前の付け方（`components/point/useTown.ts` の
 * `labeledTown`）・共通の型と呼び名（`shared/town.ts`）（2026-12-09・`docs/261208_PLAN_point_area.md` §9・PR-5）。
 *
 * - **打った言葉は URL に載せない**：POST の本文で送る（パスは固定・問い合わせの文字列なし）。地図の中心は本文に添える
 * - 取り消し（打ち直し）・すでに取り消された signal・時間切れ（10 秒）・失敗の応答・形の違う応答は投げる
 * - 町丁目の名前を付けるのは、地点がその代表点のときだけ（URL を書き換えた地点を「◯◯の代表点」と呼ばない）
 * - 検索欄はこの問い合わせだけを使う（GET の駅名検索 `/api/stations?q=` を使わない）
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchPlaces, PLACE_SEARCH_PATH, placeSearchBody } from '@/components/search/placeQuery'
import { labeledTown } from '@/components/point/useTown'
import {
  PLACE_QUERY_MAX_CHARS,
  placeSearchRequestSchema,
  TOWN_SOURCE,
  townCircleNameJa,
  townCircleNameWithMunicipalityJa,
  townFullNameJa,
  townPointLabelJa,
  type Town,
} from '@/shared/town'

const HONCHO3: Town = {
  code: '141090030003',
  nameJa: '日吉本町三丁目',
  municipalityJa: '横浜市港北区',
  prefectureJa: '神奈川県',
  lon: 139.637497,
  lat: 35.549862,
}

const ANSWER = { stations: [], towns: [HONCHO3] }

type Sent = { readonly url: string; readonly init: RequestInit | undefined }

const sent: Sent[] = []

function answering(response: () => Promise<Response>) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: typeof input === 'string' ? input : String(input), init })
    return response()
  })
}

function jsonResponse(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }),
  )
}

beforeEach(() => {
  sent.length = 0
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('fetchPlaces（POST の本文で送る）', () => {
  it('パスは固定（言葉は URL に無い）・POST・本文に言葉と地図の中心', async () => {
    vi.stubGlobal(
      'fetch',
      answering(() => jsonResponse(ANSWER)),
    )
    const found = await fetchPlaces(
      '日吉本町3-1-1',
      { lon: 139.64, lat: 35.55 },
      new AbortController().signal,
    )
    expect(found.towns.map((town) => town.code)).toEqual(['141090030003'])
    expect(sent).toHaveLength(1)
    expect(sent[0]?.url).toBe(PLACE_SEARCH_PATH)
    expect(PLACE_SEARCH_PATH).toBe('/api/places/search')
    expect(sent[0]?.init?.method).toBe('POST')
    expect(sent[0]?.init?.body).toBe(
      JSON.stringify({ q: '日吉本町3-1-1', center: [139.64, 35.55] }),
    )
  })

  it('地図の中心が無ければ言葉だけ', () => {
    expect(placeSearchBody('日吉', null)).toBe(JSON.stringify({ q: '日吉' }))
  })

  it('失敗の応答は投げる（言葉は誤りの文に入れない）', async () => {
    vi.stubGlobal(
      'fetch',
      answering(() => jsonResponse({ error: {} }, 502)),
    )
    const failed = fetchPlaces('日吉本町', null, new AbortController().signal)
    await expect(failed).rejects.toThrow('検索できませんでした（HTTP 502）')
    await expect(failed).rejects.not.toThrow('日吉本町')
  })

  it('形の違う応答は投げる（黙って空にしない）', async () => {
    vi.stubGlobal(
      'fetch',
      answering(() => jsonResponse({ stations: 'x' })),
    )
    await expect(fetchPlaces('日吉', null, new AbortController().signal)).rejects.toThrow()
  })

  it('打ち直し（呼び手の取り消し）で、問い合わせも取り消す', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_input: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
          }),
      ),
    )
    const controller = new AbortController()
    const pending = fetchPlaces('日吉', null, controller.signal)
    controller.abort()
    await expect(pending).rejects.toThrow('aborted')
  })

  it('すでに取り消された signal なら、問い合わせも取り消された状態で始める', async () => {
    const seen: (boolean | undefined)[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        seen.push(init?.signal?.aborted)
        return jsonResponse(ANSWER)
      }),
    )
    const controller = new AbortController()
    controller.abort()
    await fetchPlaces('日吉', null, controller.signal)
    expect(seen).toEqual([true])
  })

  it('10 秒で時間切れ（取り消す）', async () => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_input: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new Error('timeout')))
          }),
      ),
    )
    const pending = fetchPlaces('日吉', null, new AbortController().signal)
    const settled = expect(pending).rejects.toThrow('timeout')
    await vi.advanceTimersByTimeAsync(9_999)
    await vi.advanceTimersByTimeAsync(1)
    await settled
  })
})

describe('検索欄は POST の問い合わせだけを使う（言葉を URL に載せない）', () => {
  const source = readFileSync(join(process.cwd(), 'src/components/search/PlaceSearch.tsx'), 'utf8')

  it('fetchPlaces を使い、GET の駅名検索（/api/stations?q=）や ?q= を組み立てない', () => {
    expect(source).toContain("from './placeQuery'")
    expect(source).not.toContain('/api/stations')
    expect(source).not.toContain('?q=')
    expect(source).not.toContain('searchParams')
  })

  it('古い検索欄（StationSearch）は無い', () => {
    expect(() =>
      readFileSync(join(process.cwd(), 'src/components/StationSearch.tsx'), 'utf8'),
    ).toThrow()
  })
})

describe('placeSearchRequestSchema（本文の形）', () => {
  it('前後の空白を外し、1〜100 字', () => {
    expect(placeSearchRequestSchema.parse({ q: '  日吉 ' }).q).toBe('日吉')
    expect(placeSearchRequestSchema.safeParse({ q: '' }).success).toBe(false)
    expect(placeSearchRequestSchema.safeParse({ q: '  ' }).success).toBe(false)
    expect(
      placeSearchRequestSchema.safeParse({ q: 'あ'.repeat(PLACE_QUERY_MAX_CHARS) }).success,
    ).toBe(true)
    expect(
      placeSearchRequestSchema.safeParse({ q: 'あ'.repeat(PLACE_QUERY_MAX_CHARS + 1) }).success,
    ).toBe(false)
  })

  it('center は [経度, 緯度] の 2 つの数（無くてよい）', () => {
    expect(placeSearchRequestSchema.safeParse({ q: '日吉', center: [139.6, 35.5] }).success).toBe(
      true,
    )
    expect(placeSearchRequestSchema.safeParse({ q: '日吉' }).success).toBe(true)
    expect(placeSearchRequestSchema.safeParse({ q: '日吉', center: [139.6] }).success).toBe(false)
    expect(
      placeSearchRequestSchema.safeParse({ q: '日吉', center: [139.6, 35.5, 1] }).success,
    ).toBe(false)
  })
})

describe('labeledTown（町丁目の名前を付けるのは、地点がその代表点のときだけ）', () => {
  it('代表点（小数 5 桁に丸めた点）と同じ地点なら町丁目', () => {
    expect(labeledTown(HONCHO3, { lon: 139.6375, lat: 35.54986 })).toBe(HONCHO3)
  })

  it('違う地点・地点が無い・町丁目を読めていない → null（名前を付けない）', () => {
    expect(labeledTown(HONCHO3, { lon: 139.642, lat: 35.55 })).toBeNull()
    expect(labeledTown(HONCHO3, { lon: 139.63751, lat: 35.54986 })).toBeNull()
    expect(labeledTown(HONCHO3, null)).toBeNull()
    expect(labeledTown(undefined, { lon: 139.6375, lat: 35.54986 })).toBeNull()
  })
})

describe('呼び名（カード・円・候補で同じ言葉）', () => {
  it('代表点・円・市区町村を添えた円・候補の名前', () => {
    expect(townPointLabelJa(HONCHO3)).toBe('日吉本町三丁目の代表点')
    expect(townCircleNameJa(HONCHO3, 1000)).toBe('日吉本町三丁目の代表点から 1km')
    expect(townCircleNameJa(HONCHO3, 500)).toBe('日吉本町三丁目の代表点から 500m')
    expect(townCircleNameWithMunicipalityJa(HONCHO3, 2000)).toBe(
      '日吉本町三丁目（横浜市港北区）の代表点から 2km',
    )
    expect(townFullNameJa(HONCHO3)).toBe('横浜市港北区 日吉本町三丁目')
  })

  it('出典：約款の書き方（「位置参照情報 国土交通省」・整備年・ファイル・加工した者）と PDL1.0（URL・加工したこと）', () => {
    expect(TOWN_SOURCE.source).toBe(
      '位置参照情報 国土交通省（位置参照情報ダウンロードサービス https://nlftp.mlit.go.jp/isj/）令和7年度 大字・町丁目レベル位置参照情報（19.0b）をもとに AI Database Map が加工（検索のため名前の表記をそろえた）',
    )
    expect(TOWN_SOURCE.license).toContain('公共データ利用規約（第1.0版）')
    expect(TOWN_SOURCE.license).toContain('測量・各種の証明には使えない')
  })
})

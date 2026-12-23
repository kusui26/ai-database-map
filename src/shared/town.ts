/**
 * 住所（町丁目）の代表点（2026-12-09・`docs/261208_PLAN_point_area.md` §9・②-4・PR-5）。
 *
 * 国土交通省の位置参照情報（大字・町丁目レベル・2025 年度版）を自前の DB に持ち、地図の検索欄と AI の住所の問いが引く。
 * **住所を外のサービスに送らない**——検索の言葉は POST の本文で送り（URL に載せない）、サーバの記録にも残さない。
 *
 * 代表点は「町丁目の範囲の中の 1 点（中央とは限らない）」なので、円や災害は「◯◯の代表点」と名乗る（番地や建物の位置ではない）。
 * 整備は都市計画区域の範囲だけで、全国の町丁目がそろってはいない（見つからない住所がある）。
 *
 * 初期バンドル（地図）から読まれるので、ここでは zod を使ってよいが重い依存は持ち込まない。
 */

import { z } from 'zod'
import { stationSummarySchema } from './api'
import { distanceLabel, nearLabel } from './constants'

/** 大字町丁目コード（市区町村コード 5 桁＋7 桁）。 */
export const TOWN_CODE_PATTERN = /^\d{12}$/

/** 町丁目 1 つ（名前・市区町村・都道府県・代表点）。 */
export const townSchema = z.object({
  code: z.string().regex(TOWN_CODE_PATTERN),
  /** 「日吉本町三丁目」（原典のまま）。 */
  nameJa: z.string(),
  /** 「横浜市港北区」。 */
  municipalityJa: z.string(),
  prefectureJa: z.string(),
  lon: z.number(),
  lat: z.number(),
})
export type Town = z.infer<typeof townSchema>

/** 検索の言葉の長さの上限（住所 1 つ分。番地・建物名まで書いても収まる）。 */
export const PLACE_QUERY_MAX_CHARS = 100

/**
 * 駅名・住所の検索の本文（POST）。`center` は地図の中心 [経度, 緯度]（近い町丁目から並べる）。
 * 言葉は URL に載せない（GET の ?q= はサーバの記録に残る）。
 */
export const placeSearchRequestSchema = z.object({
  q: z.string().trim().min(1).max(PLACE_QUERY_MAX_CHARS),
  center: z.tuple([z.number(), z.number()]).optional(),
})
export type PlaceSearchRequest = z.infer<typeof placeSearchRequestSchema>

export const placeSearchResponseSchema = z.object({
  stations: z.array(stationSummarySchema),
  towns: z.array(townSchema),
})
export type PlaceSearchResponse = z.infer<typeof placeSearchResponseSchema>

/** 出典の部品（説明用ページの「住所（町丁目）」の段と、エリアの要約の出典で同じ言葉）。 */
const TOWN_SOURCE_PARTS = {
  /** 約款が求める出典の書き方（「位置参照情報 国土交通省」）。 */
  creditJa: '位置参照情報 国土交通省',
  serviceJa: '位置参照情報ダウンロードサービス',
  url: 'https://nlftp.mlit.go.jp/isj/',
  /** 整備年とファイル（版）。 */
  versionJa: '令和7年度 大字・町丁目レベル位置参照情報（19.0b）',
  /** 2025 年の人口を割り振るとき、新しい町の場所の手がかりに使ったファイル（版・2026-12-23・`pipeline/block_places.py`）。 */
  streetVersionJa: '令和7年度 街区レベル位置参照情報（24.0a）',
  /** 編集・加工した者と、何をしたか。 */
  editedJa: 'AI Database Map が加工（検索のため名前の表記をそろえた）',
  licenseJa: '公共データ利用規約（第1.0版）・位置参照情報利用約款（測量・各種の証明には使えない）',
} as const

/**
 * 町丁目の代表点の出典（説明用ページ・エリアの要約の出典・計画 §9.4）。ダウンロードの画面の位置参照情報利用約款
 * （「位置参照情報 国土交通省」・整備年・ファイル名・編集加工した者をできる限り添える）と、サイトの利用規約（公共データ利用規約
 * 第 1.0 版＝PDL1.0：出典の URL・加工したことを書く・国が作ったように見せない）の両方を満たす書き方。
 */
export const TOWN_SOURCE = {
  ...TOWN_SOURCE_PARTS,
  source: `${TOWN_SOURCE_PARTS.creditJa}（${TOWN_SOURCE_PARTS.serviceJa} ${TOWN_SOURCE_PARTS.url}）${TOWN_SOURCE_PARTS.versionJa}をもとに ${TOWN_SOURCE_PARTS.editedJa}`,
  license: TOWN_SOURCE_PARTS.licenseJa,
} as const

/** 代表点の呼び名（「日吉本町三丁目の代表点」）。カードの見出し・災害の照会・AI に渡す呼び名で同じ。 */
export function townPointLabelJa(town: Pick<Town, 'nameJa'>): string {
  return `${town.nameJa}の代表点`
}

/** 町丁目の代表点から N m の円の名前（「日吉本町三丁目の代表点から 1km」・要約の名前と色分けの凡例で同じ）。 */
export function townCircleNameJa(town: Pick<Town, 'nameJa'>, withinM: number): string {
  return nearLabel(townPointLabelJa(town), withinM)
}

/** 同じ名前の町丁目が並ぶとき（比べる）の円の名前：市区町村を添える（「本町一丁目（横浜市中区）の代表点から 1km」）。 */
export function townCircleNameWithMunicipalityJa(
  town: Pick<Town, 'nameJa' | 'municipalityJa'>,
  withinM: number,
): string {
  return `${town.nameJa}（${town.municipalityJa}）の代表点から ${distanceLabel(withinM)}`
}

/** 市区町村を添えた名前（「横浜市港北区 日吉本町三丁目」・候補の並び）。 */
export function townFullNameJa(town: Pick<Town, 'nameJa' | 'municipalityJa'>): string {
  return `${town.municipalityJa} ${town.nameJa}`
}

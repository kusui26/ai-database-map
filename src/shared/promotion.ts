/**
 * ⤢ 昇格の条件（チャットの図を、クリックUIと同じドロワー・モーダル・キャンバスで開くときの条件）。
 * サーバが作り、画面はそのまま使う（サーバと画面で共有する約束）。
 *
 * ## なぜサーバが作るか（2026-09-26）
 *
 * 以前は画面が、パネルとメッセージ内のツール呼び出しを照合して条件を推し量っていた（「ラベルが
 * 合う最初の呼び出し」）。同じ指標で呼び出しが 2 つあると、どちらの図も最初の呼び出しに結びつき、
 * ⤢ もキャンバスも**別の図の条件**で開いた（例：「該当 0 件」の図の条件で、100 点の図を開く）。
 * サーバは図を生んだ条件そのもの（副産物＝ツールの応答）を持っているので、推し量る必要が無い
 * （.claude/CLAUDE.md §2「意味づけは共通 API が持つ」）。
 */

import { z } from 'zod'
import { bboxSchema, orderSchema, rankSortSchema } from './api'
import { MAX_AREAS } from './area-ref'
import { categorySchema } from './catalog'
import { DETAIL_TABS } from './constants'

/** 絞り込み（空＝絞らない）。ランキングと散布で同じ意味。 */
const filtersShape = {
  prefectures: z.array(z.string()),
  operators: z.array(z.string()),
  routes: z.array(z.string()),
  /** 事業者種別のコード（表示名ではない）。 */
  routeTypes: z.array(z.number()),
  /**
   * 路線（運行系統）の路線コード。チャットの図は路線をこれで絞る（2026-10-08 L3）——⤢ で開いた図も
   * 同じ駅の集合になるように、条件に必ず載せる。
   */
  lines: z.array(z.number()).default([]),
  /**
   * 市区町村（前方一致の値・空＝絞らない）・範囲・起点の駅と半径（2026-10-08 B2）。⤢ で開いた図も同じ駅の集合に
   * なるように、条件に必ず載せる。起点の言い方（「竹橋から 5km」）は、開いた図が応答から引く。
   */
  municipality: z.string().default(''),
  bbox: bboxSchema.nullable().default(null),
  near: z.object({ grp: z.string(), radiusM: z.number() }).nullable().default(null),
  /** 信頼性の低い値（⚠）を除外する。 */
  excludeLowN: z.boolean(),
}

export const rankingPromotionSchema = z.object({
  kind: z.literal('ranking'),
  metricKey: z.string(),
  order: orderSchema,
  ...filtersShape,
  /**
   * 値の範囲（下限・上限・指標の単位）と近い順（2026-12-12・不動産 PR-5）。順位表が範囲・近い順を使ったときだけ載せる——⤢ で開いた
   * 図も同じ駅の集合・同じ並びになる（図の URL の `figMin`・`figMax`・`figSort`）。知らない受け手（開いたままの古い画面）は捨てる。
   */
  min: z.number().nullable().optional(),
  max: z.number().nullable().optional(),
  sort: rankSortSchema.optional(),
  /**
   * 答えの主役は地図（2026-12-12・不動産 PR-5）。この順位表は地図に「よく行く場所」の色分け（起点の印・同心円・札）を開いた
   * （`domain/style/origin.ts` の `originColoringOfRanking`）——キャンバスへ自動で開くと、その地図を覆う。エリアの答えと同じく、
   * どの幅でも会話の中に出し、⤢ で開く（`components/chat/presentation.ts`・`canvasTarget.ts`）。
   */
  mapFirst: z.literal(true).optional(),
})

export const scatterPromotionSchema = z.object({
  kind: z.literal('scatter'),
  xKey: z.string(),
  yKey: z.string(),
  ...filtersShape,
})

/**
 * エリアの図（2026-10-15 B5e・`docs/261001_fix_user_feedback_ui.md` §6.12.10）。回答と同じ要約・同じ色分けで開く：
 * エリアの文字列（1〜4・応答の正規の形）・駅の周りの半径・色分けの指標（サーバが決めた key。色分けしなかったら `none`）。
 */
export const areaPromotionSchema = z.object({
  kind: z.literal('area'),
  areas: z.array(z.string()).min(1).max(MAX_AREAS),
  radiusM: z.number().int(),
  colorBy: z.string(),
})

/** 駅詳細のタブ（`DETAIL_TABS` と同じ値）。 */
export const detailTabSchema = z.literal([...DETAIL_TABS])

/** 駅詳細（右ドロワーを駅＋焦点タブで開く）。 */
export const detailPromotionSchema = z.object({
  kind: z.literal('detail'),
  grp: z.string(),
  /** 聞かれた指標のカテゴリ（null＝焦点なし）。タブは `detailTabFor` で写す。 */
  category: categorySchema.nullable(),
  /**
   * 指標ではないタブで開く（「概要」＝駅周辺のプロフィール・2026-10-09 B4）。あれば `category` より先に見る。
   * カテゴリは指標カタログの語彙なので、概要をそこへ混ぜず別の欄にする（`DetailTab` の型を分けたのと同じ理由）。
   */
  tab: detailTabSchema.optional(),
})

export const panelPromotionSchema = z.discriminatedUnion('kind', [
  rankingPromotionSchema,
  scatterPromotionSchema,
  areaPromotionSchema,
  detailPromotionSchema,
])

/**
 * パネルと**同じ並び**の昇格。図の先頭パネル（駅カード・順位表・散布・エリアの要約）にだけ条件が入り、
 * それ以外（駅詳細の本文のグラフ・エリアの推移と内訳・ハザードのカード等）は null。
 */
export const panelPromotionsSchema = z.array(panelPromotionSchema.nullable())

export type RankingPromotion = z.infer<typeof rankingPromotionSchema>
export type ScatterPromotion = z.infer<typeof scatterPromotionSchema>
export type AreaPromotion = z.infer<typeof areaPromotionSchema>
export type DetailPromotion = z.infer<typeof detailPromotionSchema>
export type PanelPromotion = z.infer<typeof panelPromotionSchema>
export type PanelPromotions = z.infer<typeof panelPromotionsSchema>

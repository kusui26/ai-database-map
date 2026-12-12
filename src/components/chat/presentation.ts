/**
 * 回答の図を、チャットのどこに出すか（2026-10-02・`docs/261001_fix_user_feedback_ui.md` §4.4(b)）。
 *
 * 広い画面は、図の実体をチャットの外（キャンバス・右の駅詳細）に出し、チャットには参照のチップだけを残す。
 * それより狭いと、外に出す場所が無いか、出すとチャットを覆う。そこで**会話の中に図を出す**（compact）。
 * ⤢ で、クリックの UI と同じ場所（モーダル・駅詳細のシート）へ広げる。
 *
 * | 画面幅 | 駅詳細 | ランキング・散布 | エリア（2026-10-15 B5e） |
 * |---|---|---|---|
 * | 広い | チップ（右の駅詳細が自動で開く） | チップ（キャンバスが自動で開く） | **会話の中**（⤢ で列） |
 * | 狭い | チップ（右の駅詳細が自動で開く） | **会話の中** | **会話の中**（⤢ でモーダル） |
 * | 携帯 | **会話の中**（詳細のシートはチャットを覆うので自動では開かない） | **会話の中** | **会話の中** |
 *
 * エリアはどの幅でも会話の中に出し、図を自動では開かない——エリアの答えの主役は**地図の色分け**で、図を開くと地図を覆う
 * （広い画面の列でも、色分けした地図の一部を隠す）。図は ⤢ で、条件を変えたいときに開く。
 *
 * 地図に「よく行く場所」の色分けを開いた順位表（`mapFirst`・2026-12-12・不動産 PR-5）もエリアと同じ——広い画面のキャンバスは、
 * 起点の印・同心円・札のある地図をほとんど覆った（1440px で地図の 8 割と札の大半）。順位表は会話の中、札にも近い順の先頭と「一覧 ›」。
 */

import { type PanelPromotion } from '@/shared/promotion'

/**
 * 画面幅の区分。
 * - `phone`：チャットも駅詳細もボトムシート（重なる）。`useIsDesktop` が false
 * - `narrow`：チャットは左、駅詳細は右のパネル。キャンバスを併設する幅は無い
 * - `wide`：キャンバスを併設できる（`CANVAS_MIN_WIDTH_PX` 以上）
 */
export type Viewport = 'phone' | 'narrow' | 'wide'

/** 幅の判定（`useIsDesktop`・`useIsWide`）→ 区分。広いのにデスクトップでない組合せは無いので、携帯を先に見る。 */
export function viewportOf(isDesktop: boolean, isWide: boolean): Viewport {
  if (!isDesktop) return 'phone'
  return isWide ? 'wide' : 'narrow'
}

/** `chip`＝参照だけ（実体はチャットの外）／`inline`＝会話の中に compact で出す。 */
export type Presentation = 'chip' | 'inline'

/** 図の種類ごとの出し方（1 つの幅ぶん）。 */
type PresentationByKind = Readonly<Record<PanelPromotion['kind'], Presentation>>

const PRESENTATIONS: Readonly<Record<Viewport, PresentationByKind>> = {
  wide: { detail: 'chip', ranking: 'chip', scatter: 'chip', area: 'inline' },
  narrow: { detail: 'chip', ranking: 'inline', scatter: 'inline', area: 'inline' },
  phone: { detail: 'inline', ranking: 'inline', scatter: 'inline', area: 'inline' },
}

/** 出し方を決める図の種類。地図が主役の順位表（`mapFirst`）はエリアと同じ扱い。 */
function presentedKindOf(promotion: PanelPromotion): PanelPromotion['kind'] {
  return promotion.kind === 'ranking' && promotion.mapFirst === true ? 'area' : promotion.kind
}

/** 図（昇格の条件）× 画面幅 → 出し方。 */
export function presentationOf(promotion: PanelPromotion, viewport: Viewport): Presentation {
  return PRESENTATIONS[viewport][presentedKindOf(promotion)]
}

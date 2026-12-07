/**
 * 地図の長押しの判定（純関数・2026-12・`docs/261128_fix_PLAN_app_description.md` §7.2 ②-2）。
 *
 * 携帯で地図を長押しすると、その場所を選ぶ（PC は右クリック・`pointPicking.ts`）。長押しと見なすのは、
 * **指 1 本で、`LONG_PRESS_MS` のあいだ `PRESS_TOLERANCE_PX` より動かさなかった**ときだけ。2 本目の指（つまんで拡大）・
 * 地図を引きずる動き・指を離すのは、どれも取り消し。
 *
 * 時間は呼ぶ側のタイマーが数える（ここは押した位置と、動いた幅だけを見る）。
 */

/** 長押しと見なす時間（ms）。携帯の OS の長押し（約 500ms）に合わせる。 */
export const LONG_PRESS_MS = 500

/**
 * 長押しの間に許す指の揺れ（px）。地図のドラッグが始まる幅（MapLibre の clickTolerance 3px）より広くし、
 * 押している間の自然な揺れでは取り消さない。
 */
export const PRESS_TOLERANCE_PX = 10

/** 押した位置（地図の左上を原点とする px）。 */
export type Press = { readonly x: number; readonly y: number }

/** 押し始め。指 1 本のときだけ押した位置を返す（2 本以上は長押しではない＝null）。 */
export function pressStart(touchCount: number, x: number, y: number): Press | null {
  return touchCount === 1 ? { x, y } : null
}

/**
 * 押したまま指が動いた。指 1 本で、押した位置から許す幅の中なら押したまま（同じ `press`）、
 * それ以外（幅を出た・指が増えた・もう取り消している）は null。
 */
export function pressMove(
  press: Press | null,
  touchCount: number,
  x: number,
  y: number,
): Press | null {
  if (press === null || touchCount !== 1) return null
  return Math.hypot(x - press.x, y - press.y) <= PRESS_TOLERANCE_PX ? press : null
}

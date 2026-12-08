/**
 * 地図で選んだ地点を AI に渡す回の、道具の結果の断り方（純関数・2026-12・`docs/261128_fix_PLAN_app_description.md` §7.2 ②-2・PR-4）。
 *
 * 利用者が地図を右クリック・長押しして地点を選んでいる回だけ（チャットが `selectedPoint` を同送する）、2 か所に足す。
 * ほかの回のプロンプトと道具の結果は 1 文字も変えない（住所の断り〔`address-question.ts`〕・「この区」の守りと同じ作り）：
 * - システムプロンプトの節（`system-prompt.ts` の `pointContextPrompt`）：「ここ」はこの地点・災害は経度緯度で・近い駅
 * - 駅の値を返す道具（getStationDetail・getStationProfile）が**地点の近くの駅**を引いた結果に、断り方（`pointNote`・答え方の先頭）
 *
 * このアプリには地点のまわりの値が無い（人口・地価などは駅ごと・駅から半径）。「この場所の周りの人口は？」に近い駅の値で
 * 答えるなら、その駅の値だと断る（計画 §11「駅の値を、地点の値として黙って出す」をしない・住所の断りと同じ括弧の形）。
 * **断り方はこの結果の側だけに置く**——プロンプトの節に同じ規則を書いた版は、地点を選んだまま別の駅（「東京駅の人口推移」）を
 * 聞いた回の道具の選び方を変えた（駅の詳細 → 駅周辺のプロフィール・4 回中 4 回・2026-12-07・`pointContextPrompt` の注）。
 *
 * 断る駅を**地点の近くの駅**に絞るのは、地点を選んだまま「東京駅の人口推移は？」と別の駅を聞いた回に、要らない括弧を
 * 付けないため。近くの駅でも、質問がその駅の名前を言っていれば断らない（「日吉駅の人口は？」は駅そのものの問い）。
 */

import { MAP_POINT_LABEL_JA } from '@/shared/map-point'
import { type NearbyStation } from '@/shared/nearby-stations'
import { withResultNote, type ResultNote } from './result-note'

/** 値を言う最初の文に添える括弧（住所の断りと同じ形・`address-question.ts`）。 */
export const POINT_CAVEAT_JA = `「（${MAP_POINT_LABEL_JA}の値ではなく、◯◯駅から N km の範囲の値です）」`

/** 地点を選んでいる回に、近くの駅の値を返した結果へ添える断り方（`pointNote`）。 */
export const POINT_NOTE_JA =
  `利用者は地図で、駅ではない地点（${MAP_POINT_LABEL_JA}）を選んでいる。返した値は駅のまわり（駅から半径）の値で、` +
  `${MAP_POINT_LABEL_JA}の値ではない。いつもどおりに値を答え（answerGuide があれば、その答え方で）、` +
  `値を言う最初の文に${POINT_CAVEAT_JA}と括弧で必ず添える。`

/** 答え方（answerGuide）を持つ結果で、その先頭に置く 1 文。 */
export const POINT_GUIDE_LEAD_JA = `${MAP_POINT_LABEL_JA}の問い：値を言う最初の文に${POINT_CAVEAT_JA}と括弧で必ず添える。`

const POINT_RESULT_NOTE: ResultNote = {
  key: 'pointNote',
  noteJa: POINT_NOTE_JA,
  guideLeadJa: POINT_GUIDE_LEAD_JA,
}

/** 道具の結果に断り方を添える。オブジェクトでない結果と、失敗（`error`）の結果はそのまま返す。 */
export function withPointNote<T>(result: T): T {
  return withResultNote(result, POINT_RESULT_NOTE)
}

/** 全角の英数字・記号を半角へ寄せる（駅名と質問を同じ形で比べる）。 */
function normalized(text: string): string {
  return text.normalize('NFKC')
}

/** 断り方を添える駅：地点の近くの駅のうち、質問がその駅の名前を言っていない駅（grp）。 */
export function caveatStationGrps(
  stations: readonly NearbyStation[],
  question: string,
): ReadonlySet<string> {
  const text = normalized(question)
  const unnamed = stations.filter((station) => !text.includes(normalized(station.stationName)))
  return new Set(unnamed.map((station) => station.grp))
}

/** 中身を確かめていない、キーで読めるオブジェクト。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 道具の入力が、断り方を添える駅（`caveatStationGrps`）を指しているか。 */
export function targetsCaveatStation(input: unknown, grps: ReadonlySet<string>): boolean {
  return isRecord(input) && typeof input.grp === 'string' && grps.has(input.grp)
}

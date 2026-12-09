/**
 * 地図で選んだ地点を AI に渡す回の、道具の結果の断り方（純関数・2026-12・`docs/261128_fix_PLAN_app_description.md` §7.2 ②-2・PR-4）。
 *
 * 利用者が地図を右クリック・長押しして地点を選んでいる回だけ（チャットが `selectedPoint` を同送する）、2 か所に足す。
 * ほかの回のプロンプトと道具の結果は 1 文字も変えない（住所の断り〔`address-question.ts`〕・「この区」の守りと同じ作り）：
 * - システムプロンプトの節（`system-prompt.ts` の `pointContextPrompt`）：「ここ」はこの地点・災害は経度緯度で・近い駅
 * - 駅の値を返す道具（getStationDetail・getStationProfile）が**地点の近くの駅**を引いた結果に、断り方（`pointNote`・答え方の先頭）
 *
 * 地点のまわりの人口・年齢・将来の人口は、エリアの要約の「選んだ地点」（`here`）で数えられる（2026-12-09・
 * `docs/261208_PLAN_point_area.md` §7.1）。それでも近い駅の値（駅から半径）で答えるなら、その駅の値だと断る（計画 §11
 * 「駅の値を、地点の値として黙って出す」をしない・住所の断りと同じ括弧の形・D-5 で駅の道具に残した）。
 * **断り方はこの結果の側だけに置く**——プロンプトの節に同じ規則を書いた版は、地点を選んだまま別の駅（「東京駅の人口推移」）を
 * 聞いた回の道具の選び方を変えた（駅の詳細 → 駅周辺のプロフィール・4 回中 4 回・2026-12-07・`pointContextPrompt` の注）。
 *
 * 断る駅を**地点の近くの駅**に絞るのは、地点を選んだまま「東京駅の人口推移は？」と別の駅を聞いた回に、要らない括弧を
 * 付けないため。近くの駅でも、質問がその駅の名前を言っていれば断らない（「日吉駅の人口は？」は駅そのものの問い）。
 */

import { MAP_POINT_LABEL_JA, type MapPoint } from '@/shared/map-point'
import { type NearbyStation } from '@/shared/nearby-stations'
import { withResultNote, type ResultNote } from './result-note'

/**
 * その回のチャットが同送した、地図で選んだ地点と地図の半径（2026-12-09・`docs/261208_PLAN_point_area.md` §7.1・PR-4）。
 * エリアの要約の「選んだ地点」（`getAreaSummary` の `areas[].here`）は、この地点から円を描く。半径は、言われなければこの半径。
 */
export type SelectedPoint = { readonly point: MapPoint; readonly radiusM: number }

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

/** 地点を指す言い方（システムプロンプトの地点の節と同じ「ここ」「この場所」「この地点」）。 */
const POINT_WORDS = /ここ|この場所|この地点/

/** 質問が駅を名前で指しているか（駅名のすぐあとに「駅」＝「東京駅」「日吉駅」）。 */
export function namesStation(question: string, stationNames: readonly string[]): boolean {
  const text = normalized(question)
  return stationNames.some((name) => text.includes(`${normalized(name)}駅`))
}

/**
 * 地図で地点を選んでいる回に、エリアの要約の「選んだ地点」（`here`）と、その使い方の 1 行を見せるか（2026-12-09・
 * `docs/261208_PLAN_point_area.md` §7.1）。**駅を名前で聞き、地点（ここ・この場所・この地点）を言っていない問いには見せない**——
 * 見せるだけで、地点を選んだまま「東京駅の人口推移を教えて」と聞く回が、駅の詳細の前に駅周辺のプロフィールも呼ぶようになった
 * （本物の Gemini で 3 回中 2 回・1 行も足すと 3 回中 3 回・main は 3 回とも駅の詳細だけ）。見せない回のモデルへの入力は、地点を
 * 選んでいる main の回と同じ。駅を名前で言っていない問い（「この場所の周りの人口は？」「2050 年は？」）には見せる。
 */
export function showsPointArea(question: string, stationNames: readonly string[]): boolean {
  return POINT_WORDS.test(normalized(question)) || !namesStation(question, stationNames)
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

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
 *
 * **町丁目の代表点**（2026-12-09・`docs/261208_PLAN_point_area.md` §9・PR-5）：検索欄で町丁目を選んだ回と、問いの住所が町丁目に
 * 決まった回は、その代表点を「選んだ地点」として渡す（`townCode` つき）。円は町丁目の円（名前は「日吉本町三丁目の代表点から 1km」）、
 * 断り方の呼び名も「日吉本町三丁目の代表点」になる（`pointNoteFor`）。町丁目でない地点の回の断り方は前のまま。
 */

import { MAP_POINT_LABEL_JA, type MapPoint } from '@/shared/map-point'
import { type NearbyStation } from '@/shared/nearby-stations'
import { withKeFolded } from './area/keys'
import { withResultNote, type ResultNote } from './result-note'

/**
 * その回のチャットが同送した、地図で選んだ地点と地図の半径（2026-12-09・`docs/261208_PLAN_point_area.md` §7.1・PR-4）。
 * エリアの要約の「選んだ地点」（`getAreaSummary` の `areas[].here`）は、この地点から円を描く。半径は、言われなければこの半径。
 */
export type SelectedPoint = {
  readonly point: MapPoint
  readonly radiusM: number
  /** 町丁目の代表点なら、その町丁目のコード（円を町丁目の円にする・2026-12-09・PR-5）。地図で選んだ地点は無し。 */
  readonly townCode?: string | null
}

/** 値を言う最初の文に添える括弧（住所の断りと同じ形・`address-question.ts`）。`placeJa` は地点の呼び名。 */
function pointCaveatJa(placeJa: string): string {
  return `「（${placeJa}の値ではなく、◯◯駅から N km の範囲の値です）」`
}

/**
 * 断り方の頭の 1 文（だれが・どの地点を）。地図で選んだ地点は前のまま。町丁目の代表点は、検索欄で選んだ回も問いに住所を
 * 書いた回もあるので「地図で選んでいる」と言わない（モデルが「地図で選んだ◯◯」と書かないように）。
 */
function pointSubjectJa(placeJa: string): string {
  return placeJa === MAP_POINT_LABEL_JA
    ? `利用者は地図で、駅ではない地点（${placeJa}）を選んでいる。`
    : `利用者が聞いている場所は、駅ではない地点（${placeJa}）。`
}

/** 地点を選んでいる回に、近くの駅の値を返した結果へ添える断り方（`pointNote`）。 */
function pointNoteJa(placeJa: string): string {
  return (
    `${pointSubjectJa(placeJa)}返した値は駅のまわり（駅から半径）の値で、` +
    `${placeJa}の値ではない。いつもどおりに値を答え（answerGuide があれば、その答え方で）、` +
    `値を言う最初の文に${pointCaveatJa(placeJa)}と括弧で必ず添える。`
  )
}

/** 答え方（answerGuide）を持つ結果で、その先頭に置く 1 文。 */
function pointGuideLeadJa(placeJa: string): string {
  return `${placeJa}の問い：値を言う最初の文に${pointCaveatJa(placeJa)}と括弧で必ず添える。`
}

/** 地図で選んだ地点の断り方の 3 つ（前と同じ文）。 */
export const POINT_CAVEAT_JA = pointCaveatJa(MAP_POINT_LABEL_JA)
export const POINT_NOTE_JA = pointNoteJa(MAP_POINT_LABEL_JA)
export const POINT_GUIDE_LEAD_JA = pointGuideLeadJa(MAP_POINT_LABEL_JA)

/** 地点の呼び名ごとの断り方（町丁目の代表点なら「日吉本町三丁目の代表点の値ではなく…」）。 */
export function pointNoteFor(placeJa: string): ResultNote {
  return { key: 'pointNote', noteJa: pointNoteJa(placeJa), guideLeadJa: pointGuideLeadJa(placeJa) }
}

/** 道具の結果に断り方を添える（呼び名の既定は「選んだ地点」）。オブジェクトでない結果と、失敗（`error`）の結果はそのまま返す。 */
export function withPointNote<T>(result: T, placeJa: string = MAP_POINT_LABEL_JA): T {
  return withResultNote(result, pointNoteFor(placeJa))
}

/** 全角の英数字・記号を半角へ寄せ、「ヶ」の書き方を揃える（駅名と質問を同じ形で比べる：「霞が関駅」と霞ヶ関）。 */
function normalized(text: string): string {
  return withKeFolded(text.normalize('NFKC'))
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

/**
 * 断り方を添える駅：地点の近くの駅のうち、質問がその駅の名前を言っていない駅（grp）。`withEki` のときは「駅名＋駅」と書いた
 * ときだけ名前を言ったとみる——問いの住所の回（2026-12-09・PR-5）は、町の名前に駅の名前が入る（「日吉本町3丁目」に「日吉」）。
 */
export function caveatStationGrps(
  stations: readonly NearbyStation[],
  question: string,
  withEki: boolean = false,
): ReadonlySet<string> {
  const text = normalized(question)
  const named = (station: NearbyStation): boolean =>
    text.includes(`${normalized(station.stationName)}${withEki ? '駅' : ''}`)
  return new Set(stations.filter((station) => !named(station)).map((station) => station.grp))
}

/** 中身を確かめていない、キーで読めるオブジェクト。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 道具の入力が、断り方を添える駅（`caveatStationGrps`）を指しているか。 */
export function targetsCaveatStation(input: unknown, grps: ReadonlySet<string>): boolean {
  return isRecord(input) && typeof input.grp === 'string' && grps.has(input.grp)
}

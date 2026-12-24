/**
 * 割り振って作った 2025 年の人口を答えるときの添え方（純関数・**AI だけに渡す・画面には出さない**・2026-12-24・
 * `docs/261222_PLAN_population_2025_update.md` §8・§19.3・PR-3）。
 *
 * 作り方の文（カタログの `provisionalJa`）は PR-2 から返り値に入れてあったが、答えには一度も使われなかった（評価の答え 86 件で 0 回）。
 * それどころか、同じ返り値にある年齢別の推計と混ざって、国勢調査の人数を「2025年推計値」と言う回があった。欄を足すだけでは
 * 使われないので、**添える文字そのもの・その数・置き場所**を渡す（中古マンションの件数・平均築年数と同じ・`condoReadingJa`）。
 *
 * - 文は画面の値の下の 1 行と同じ（参考値の駅は「参考値です」まで）。括弧に入れるために、文末の「です。」だけを除く
 * - 条件は「その数を書いたら」。「2025年の人口を言うときは」では、年齢（2020 年）の答えにも付けた。丸めて書いた答え（「約25,500人」）は
 *   書き落としたので、「概数でも」と言う
 * - 置き場所は文の終わり。「括弧で添える」だけでは、数の前に入れて「人口（2025年は…値です）は 473,340人です」と書いた
 * - 同じ括弧は 1 度だけ（2 駅を比べる答えには、同じ添え方が 2 つ渡る）
 * - 作り方の違う値（市区町村の公表値など）と並べるときは、**どこの 2025 年かを括弧の中でも言う**——言わないと、同じ文にある
 *   公表値まで「割り振った値」と読める
 */

import { getEntry } from '@/shared/catalog'

/** 作り方の断りを添える値：いつの値か・断りの文（画面の値の下の 1 行と同じ）。 */
export type ProvisionalValue = { readonly year: number; readonly noteJa: string }

/** 指標の key → 割り振って作った値の断り（そうでない指標・年の無い指標・知らない key は null）。 */
export function provisionalOfKey(key: string): ProvisionalValue | null {
  const entry = getEntry(key)
  if (entry === undefined || entry.year === null || entry.provisionalJa === null) return null
  return { year: entry.year, noteJa: entry.provisionalJa }
}

/** 断りの文を、答えに添える括弧にする（「2025年は…値です。」→「（2025年は…値）」）。`ofJa` は、どこの値か（「選んだ地点から 1kmの」）。 */
export function provisionalCaveatJa(noteJa: string, ofJa = ''): string {
  return `（${ofJa}${noteJa.replace(/(?:です)?。$/, '')}）`
}

/**
 * 人口の数を返す道具（駅の詳細・駅周辺のプロフィール・エリアの要約）の添え方。`valueJa` はその数（「25,543 人」・エリアが 2 つ以上なら
 * 「・」でつなぐ）。`ofJa` は、作り方の違う値と並べて比べるときの、どこの値か（「東急東横線の沿線（駅から 1km）の」。要らなければ空）。
 */
export function provisionalValueGuideJa(
  { year, noteJa }: ProvisionalValue,
  valueJa: string,
  ofJa = '',
): string {
  return (
    `${ofJa}${year}年の人口（${valueJa}）を、概数でも答えに書いたら、その文の「。」の前に「${provisionalCaveatJa(noteJa, ofJa)}」と添える` +
    '（同じ括弧は 1 度だけ）。この数を書かない答えには添えない。'
  )
}

/**
 * 順位と散布の読み方。答えが駅の数を書くとは限らないので、いつの値か（`periodJa`「2020→2025年」）を言う文に添えさせる。`metricJa` は、
 * 期間の違う指標と組にする散布で、どちらの期間か（「人口増減率」——言わないと、コロナ前後の増減率まで 2020→2025 年と読める）。
 */
export function provisionalFigureReadingJa(
  { noteJa }: ProvisionalValue,
  periodJa: string,
  metricJa = '',
): string {
  const what = metricJa === '' ? 'いつの値か' : `${metricJa}がいつの値か`
  return `答えでは、${what}（${periodJa}）を言い、その文の「。」の前に「${provisionalCaveatJa(noteJa)}」と添える（1 度だけ）。`
}

/**
 * 住所らしい言い方（丁目・番地・◯番◯号）のある問いと、その回の断り方（純関数・2026-12・
 * `docs/261128_fix_PLAN_app_description.md` §7.2 ②-1）。
 *
 * このアプリには住所の地点の周りの値が無い（あるのは駅ごと・駅から半径の値と、区域の値だけ）。それなのに「横浜市港北区日吉本町3丁目の
 * 周り1kmの人口は？」に、AI は「日吉本町」で駅を探し、**日吉本町駅の周りの値を、断らずに住所の答えとして**返していた
 * （52,671 人・計画 §2.2）。数がもっともらしいので誤解を生む。
 *
 * この判定が真の回だけ、2 か所に断り方を足す。ほかの問いのプロンプトと道具の結果は 1 文字も変えない（「この区」の守り
 * 〔`area/ward-question.ts`〕と同じ作り）：
 * - システムプロンプトの節（`system-prompt.ts` の `addressQuestionPrompt`）——道具を呼ばずに答える回のため
 * - 値を返す道具の結果の `addressNote`（`tools.ts`）——本物の Gemini で、節だけでは 6 回中 3 回しか断らなかった。答え方を
 *   持つ道具（駅周辺のプロフィール）の回は断らず、断った回は断りの 1 文だけで値を言わなかった（2026-12-06）
 *
 * 断り方は「いつもどおりに値を答え、値を言う最初の文に括弧で添える」。「1 文目を断りの文にして、2 文目から値を答える」と
 * 書いたら、5 回中 5 回とも断りの 1 文で答えを終えた（文の型を写して終わる）。答えの組み立ては変えず、括弧を足すだけにする。
 * 括弧の中は、アプリの半径の言い方（「駅から 1km の範囲」）にする。「◯◯駅のまわりの値」では半径の入る場所が無く、
 * 「1kmの価値」「1kmの経済圏」と言葉を足した（5 回中 2 回）。
 *
 * **答え方（answerGuide）を持つ結果は、その先頭にも括弧を置く**（`ADDRESS_GUIDE_LEAD_JA`）。昼（11〜12 時台）は addressNote
 * だけで 8 回中 8 回断ったが、同じプロンプトで夕方（17〜18 時台）は 4 回中 1 回——落とした 3 回は、どれも駅周辺の
 * プロフィールの答え方（性格 → 位置 → 災害 → 見ていないこと）をなぞっていた（2026-12-06）。
 *
 * **駅名の「丁目」は住所ではない**：「本郷三丁目」「谷町四丁目」「西11丁目」のように、駅名にも「丁目」が入る。駅名のあとに
 * 「駅」が続けば、はじめから数えない。続かないときは、住所らしい言い方を含む駅名（`addressLikeStationNames`・全駅の索引から）を
 * 先に質問から外して見直す。以前は外さずに断り方を足し、「本郷三丁目から 3km 以内で人口が増えている駅は？」に
 * 「本郷三丁目の住所の地点ではなく…」と断った（3 回中 1 回・ほかの 2 回も要らない括弧を足した）。駅名を外すのはルートの
 * 判定なので、断り方には条件を付けない（「住所の地点を聞いているなら」「駅名を言っているだけなら書かない」は外した）。
 * 駅名の一覧を読めないときは足す側に倒す（駅名だけの問いに要らない括弧が付くことはあるが、住所を黙って読み替えるよりよい）。
 */

import { withResultNote, type ResultNote } from './result-note'

/** 丁目の数（算用数字・漢数字。全角の数字は先に半角へ寄せる）。 */
const CHOME_NUMBER = '[0-9一二三四五六七八九十]+'

/** 「3丁目」「三丁目」（すぐ後ろが「駅」なら駅名＝数えない：「新宿三丁目駅」）。 */
const CHOME = new RegExp(`${CHOME_NUMBER}丁目(?!駅)`)

/** 「番地」。 */
const BANCHI = /番地/

/** 「2番3号」（「3番線」「1番目」「上位10番」は数えない＝号まであるときだけ）。 */
const BAN_GO = new RegExp(`${CHOME_NUMBER}番${CHOME_NUMBER}号`)

/** 全角の数字・記号を半角へ寄せる（「３丁目」→「3丁目」・駅名と質問を同じ形で比べる）。 */
function normalized(text: string): string {
  return text.normalize('NFKC')
}

/** 住所らしい言い方（丁目・番地・◯番◯号）を含むか。 */
function hasAddressWords(text: string): boolean {
  return CHOME.test(text) || BANCHI.test(text) || BAN_GO.test(text)
}

/** 住所らしい言い方を含む駅名（「本郷三丁目」「西11丁目」）。長い名前から外せるよう、長い順に並べる。 */
export function addressLikeStationNames(names: readonly string[]): readonly string[] {
  const unique = [...new Set(names.map(normalized))].filter(hasAddressWords)
  return unique.sort((a, b) => b.length - a.length)
}

/**
 * 質問に住所らしい言い方があるか。`stationNames`（住所らしい言い方を含む駅名・`addressLikeStationNames`）は先に外す——
 * 「本郷三丁目から 3km」は駅名で、「新宿三丁目駅から日吉本町3丁目まで」は住所を含む。
 */
export function asksAboutAddress(question: string, stationNames: readonly string[] = []): boolean {
  const rest = stationNames.reduce((text, name) => text.split(name).join(' '), normalized(question))
  return hasAddressWords(rest)
}

/** 値を言う最初の文に添える括弧（駅の値と、区域の値）。 */
const ADDRESS_CAVEAT_JA =
  '「（住所の地点の値ではなく、◯◯駅から N km の範囲の値です）」' +
  '（区域の値なら「（住所の地点の値ではなく、◯◯区全体の値です）」）'

/**
 * 住所らしい問いの回に、値を返す道具の結果へ添える断り方（`addressNote`）。**いつもどおりに値を答え**（answerGuide が
 * あればその答え方で）、値を言う最初の文に括弧で添える（断りだけで終わらせない）。
 */
/**
 * 町丁目が決まらなかった住所の問いの、答えの最後の一言（2026-12-09・`docs/261208_PLAN_point_area.md` §9.3・PR-5）。地図の
 * 検索欄なら、住所を外（AI）に送らずに町丁目の代表点の周りが見られる。チャットで住所を聞き返すのではなく、こちらへ案内する。
 */
export const ADDRESS_SEARCH_TIP_JA =
  '「地図の検索欄（駅名・住所で検索）で市区町村から探すと、町丁目の代表点の周りの値が見られます」'

export const ADDRESS_NOTE_JA =
  'この質問は住所の言い方（丁目・番地）を含む。返した値は駅のまわり（駅から半径）か区域の値で、住所の地点の値ではない。' +
  'いつもどおりに値を答え（answerGuide があれば、その答え方で）、' +
  `値を言う最初の文に${ADDRESS_CAVEAT_JA}と括弧で必ず添える。` +
  `答えの最後に${ADDRESS_SEARCH_TIP_JA}と一言添える。`

/** 答え方（answerGuide）を持つ結果で、その先頭に置く 1 文。 */
export const ADDRESS_GUIDE_LEAD_JA = `住所の問い：値を言う最初の文に${ADDRESS_CAVEAT_JA}と括弧で必ず添える。`

/** 住所の問いの回に、値を返す道具の結果へ添えるもの（欄 `addressNote`・答え方の先頭・`result-note.ts`）。 */
const ADDRESS_RESULT_NOTE: ResultNote = {
  key: 'addressNote',
  noteJa: ADDRESS_NOTE_JA,
  guideLeadJa: ADDRESS_GUIDE_LEAD_JA,
}

/** 道具の結果に断り方を添える。オブジェクトでない結果と、失敗（`error`）の結果はそのまま返す。 */
export function withAddressNote<T>(result: T): T {
  return withResultNote(result, ADDRESS_RESULT_NOTE)
}

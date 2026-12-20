/**
 * チャットのスレッドを**どこまで送るか**（追従先）を決める純関数（2026-10-02）。
 *
 * 末尾まで送るのが基本。ただし**質問＋回答が枠より高い**ときに末尾へ送ると、回答の頭が上に隠れる
 * （災害のカードは会話の中に出るので背が高い）。そのときは**質問の頭を枠の上端**に合わせて止め、
 * 続きは利用者が読み進める（`docs/261001_fix_user_feedback_ui.md` §3.3）。
 *
 * **質問がまだ無い（最初の画面）なら頭（0）**（2026-12-20・`docs/261219_user_feedback_chat_station_bug.md` §18）。
 * 追う回答が無いので、ひとことから読む。以前は末尾へ送っていて、背の低い携帯では最初の画面が「ひとこと」の隠れた
 * 位置から出た（320×640 では、158px の枠に高さ 272px の最初の画面を 113px 送って出した）。ライブラリは下へしか
 * 送らないので、頭なら何も動かさない。
 */

/** 質問の頭の上に空ける余白（スレッドの上の余白 `py-3` と同じ）。 */
export const FOLLOW_MARGIN_PX = 12

/** 質問の吹き出しに付ける印（`ChatMessage`）。追従先を DOM から探すのに使う。 */
export const QUESTION_MARKER = { 'data-chat-question': '' } as const

/** 上の印を探すセレクタ（印の名前と同じものを、ここ 1 か所で持つ）。 */
export const QUESTION_SELECTOR = '[data-chat-question]'

/** 質問がまだ無いときの追従先（最初の画面の頭）。 */
export const FIRST_SCREEN_TOP_PX = 0

/**
 * 追従先の scrollTop。
 *
 * @param bottom_px 末尾まで送ったときの scrollTop
 * @param questionTop_px 最後の質問の頭（スレッドの中身の座標）。質問が無ければ（最初の画面）null
 * @param margin_px 質問の頭の上に空ける余白
 */
export function followScrollTop(
  bottom_px: number,
  questionTop_px: number | null,
  margin_px: number,
): number {
  if (questionTop_px === null) return FIRST_SCREEN_TOP_PX
  const bottom = Math.max(0, bottom_px)
  if (!Number.isFinite(questionTop_px)) return bottom
  return Math.max(0, Math.min(bottom, questionTop_px - margin_px))
}

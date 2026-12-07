/**
 * 説明の言葉の決まり（`docs/261128_fix_PLAN_app_description.md` §4.0・2026-12-06 の指摘）。
 * 使い方ガイド（`tests/guide.test.ts`）と、ガイドから作る AI の答え方・MCP の instructions
 * （`tests/app-guide-tool.test.ts`・`tests/mcp-instructions.test.ts`）が同じ言葉を見る。
 */

/** 11/28 の案で外した言葉と、読み手のテストで期待されてしまったもの（計画 付録 B）。どこにも出さない。 */
export const BANNED_WORDS: readonly string[] = [
  '住まい選び',
  'お店探し',
  'お店の場所',
  '街を選ぶ',
  '災害に備える',
  '住みやすさ',
  'おすすめ',
]

/** データに無いもの。入っていないもの（ガイドの limits）の行で「無い」と言うときだけ出す。 */
export const ONLY_IN_LIMITS_WORDS: readonly string[] = [
  '物件',
  '家賃',
  '治安',
  '学校',
  '口コミ',
  '評判',
]

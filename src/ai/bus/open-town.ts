/**
 * バスの画面（`/bus`）でまちを開いたまま、バスではない質問をされたとき、ふだんのシステムプロンプトに足す 1 節（2027-01-01・PR-4）。
 *
 * 「このまちの人口は増えている？」「この市の地価は？」はふだんの回が答える（国勢調査や地価の値を持っている）が、そのままでは、どのまちかを
 * 知らずに聞き返す。まちを開いていないとき・駅か地点を選んでいるとき・ふだんの地図では、何も足さない（入力は今までと同じ）。
 */

import { transitMunicipality, type TransitMunicipalityRow } from '@/db/transit'

function openTownLines({ label, name }: TransitMunicipalityRow): string {
  return [
    '',
    '# 現在の地図の状態（重要）',
    `ユーザーは、バスの地図で市区町村「${label}」を開いています。`,
    `- 「このまち」「この市」「ここ」や、場所を省いた質問は、**${label}**を指します（どのまちかを聞き返さない。市区町村を渡す引数には「${name}」を渡す）。`,
    '- ユーザーが別のまち・駅を言ったら、そちらを答えてください。',
  ].join('\n')
}

/** 開いているまちの 1 節。まちが無い・読めないときは空（まちなしで、今までどおり答える）。 */
export async function openTownPrompt(code: string | null): Promise<string> {
  if (code === null) return ''
  const row = await transitMunicipality(code).catch(() => null)
  return row === null ? '' : openTownLines(row)
}

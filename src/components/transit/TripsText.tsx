/**
 * 平日の本数（「5 本」「9 本／5 本」「週 2 日・8 本」「分からない／7 本」）。狭い列では、区切りの所でだけ折り返す——「／」は次の本数に付ける
 * （前に付けると「分からない／」が列からはみ出し、区切りだけの行ができた）。まちの札の一覧と、チャットの表で使う（2027-01-01・PR-4）。
 */
export function TripsText({ textJa }: { textJa: string }) {
  return textJa.split(/(?<=・)|(?=／)/).map((part, index) => (
    <span key={index} className="inline-block">
      {part}
    </span>
  ))
}

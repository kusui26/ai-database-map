/**
 * 平日の本数（「5 本」「9 本／5 本」「週 2 日・8 本」「分からない／7 本」）。まちの札の一覧と、チャットの表で使う（2027-01-01・PR-4）。
 *
 * 場所によって違う路線が来る地区では、路線ごとに行を分ける（となりの「来る路線」と同じ順）。区切りの「／」は読み上げにだけ残す——見える所に
 * 置くと、狭い列で「分からない」と「／」が別の行に割れた。「週 2 日・」の区切りでは折り返し、それより細かくは割らない（「分からな／い」に
 * しない。いちばん長い「分からない」が、列にちょうど入る）。
 */
export function TripsText({ textJa }: { textJa: string }) {
  return textJa.split('／').map((ofLine, index) => (
    <span key={index} className="block">
      {index > 0 && <span className="sr-only">／</span>}
      {ofLine.split(/(?<=・)/).map((part, at) => (
        <span key={at} className="inline-block whitespace-nowrap">
          {part}
        </span>
      ))}
    </span>
  ))
}

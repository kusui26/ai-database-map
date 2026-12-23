/**
 * 日本語の文を、決まった字数までの行に折り返す（純関数・2026-12-23）。
 *
 * canvas に描く字（Chart.js のツールチップ）は自分では折り返さず、長いと図の端で切れる。HTML の字に使う
 * `components/panels/phraseWrap.ts`（CSS の文節の折り返し）の代わりに、折り返してよい所をここで決める：
 * ひらがなと読点・中黒の続きの後ろ（「国勢調査の｜小地域の｜人口を」）。
 */

/** 文節の目安：ひらがなでない字の続きと、そのあとのひらがな・句読点の続き。 */
const PHRASE = /[^ぁ-ん、。・]*[ぁ-ん、。・]*/g

/** 文 → `maxChars` 字までの行（1 つの文節が長ければ、その行だけ超える。字は 1 つも落とさない）。 */
export function wrapJa(text: string, maxChars: number): string[] {
  const phrases = (text.match(PHRASE) ?? []).filter((phrase) => phrase !== '')
  return phrases.reduce<string[]>((lines, phrase) => {
    const last = lines.at(-1)
    return last !== undefined && last.length + phrase.length <= maxChars
      ? [...lines.slice(0, -1), `${last}${phrase}`]
      : [...lines, phrase]
  }, [])
}

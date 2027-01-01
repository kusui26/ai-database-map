/**
 * バスの答えで使わない言葉（純関数・2027-01-01・PR-4・`docs/transit_data.md` §12.4）。AI の答えを出す前に、文ごとに確かめる。
 *
 * 使わないわけ：数えているのは**住んでいる人**で、乗っている人ではない。廃止の予定のデータは無い。「無い」と言い切れるほど、公開データは
 * そろっていない。住む人やまちを下に見る言い方・まちどうしの順位・安全の約束はしない。
 *
 * 打ち消しと断りの文（「乗っている人の数ではありません」「廃止の予定は分かりません」）は正しいので、当てない。
 */

/** 打ち消し・分からない・決めるのは別の人、と言っている文。 */
const DISCLAIMED =
  /ません|分からな|わからな|ではな(?:く|い)|でな(?:く|い)|無い|ないデータ|対象外|決めるのは|言えな|不明|\bnot?\b|n't|\bcannot\b|unknown|no data/i

type Rule = {
  readonly pattern: RegExp
  /** 打ち消しの文なら使ってよいか。 */
  readonly unlessDisclaimed: boolean
}

const always = (pattern: RegExp): Rule => ({ pattern, unlessDisclaimed: false })
const claimed = (pattern: RegExp): Rule => ({ pattern, unlessDisclaimed: true })

const RULES: readonly Rule[] = [
  // 乗っている人の数に読める
  claimed(
    /利用者|乗客|お客(?:さん|様)|乗って(?:いる|いた)人|使って(?:いる|いた)人|利用して(?:いる|いた)人/,
  ),
  claimed(/\b(?:riders?|passengers?|users?|commuters?)\b/i),
  // 頼っている・困っている、と決めつける
  claimed(/頼(?:って|り|みの綱)|支え(?:て|られ)|日常の足|命綱|生命線|ライフライン/),
  claimed(/困(?:る|って|ります)|取り残され|見捨て|孤立/),
  claimed(/\b(?:rel(?:y|ies|iant|ying)|depend(?:s|ent|ing)?|stranded|isolated)\b/i),
  always(/交通弱者|交通難民|買い?物(?:難民|弱者)|陸の孤島|限界集落|過疎/),
  // 「無い」と言い切る（公開データに載っていないだけかもしれない）
  always(/足が(?:無|な)|バス停(?:が|は)(?:無い|ない|ありません|存在しません)/),
  always(/バス(?:が|は)(?:無い|ない|ありません|走っていません)/),
  // 廃止の話（予定のデータは無い）と、残す・やめるの意見。「1 本も来なくなった人は…」（過去とくらべた値）は、値にあるので使ってよい
  claimed(/廃止|減便|廃線|打ち切|無くな|(?<!来)なくな|消滅/),
  claimed(/\b(?:abolish|discontinu|cancel(?:l?ed)?|cut back|shut down)\w*/i),
  always(/(?:残す|やめる|減らす|増やす|見直す|統合する)べき|(?:廃止|減便)した(?:ほう|方)が/),
  // ある地区が国の「交通空白」だと言う（国の一覧表には、地区の名前が無い）
  claimed(
    /交通空白」?(?:地区|地域|地帯|地)?(?:に(?:入って|入り|当た|あた|該当|なって)|です|だ(?=。|$))/,
  ),
  // 安全の約束・AI が決めたように読める・言い過ぎ
  always(/安全です|安心です|心配(?:は)?(?:ありません|いりません)|問題(?:は)?ありません/),
  always(/AI ?が(?:分析|予測|計算|判断)|日本初|唯一/),
  // まちや届けを責める・まちどうしの順位
  claimed(/見落と|届け漏れ|サボ|怠/),
  claimed(/ワースト|(?:全国|県内|日本)で(?:いちばん|一番|最も|もっとも)/),
]

/** 文に分ける（「。」と改行・英文の終わり）。 */
export function sentencesOf(text: string): string[] {
  return text
    .split(/(?<=[。！？!?])|\n|(?<=\.)\s/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== '')
}

/** 使わない言葉（出てくる順）。無ければ空。 */
export function bannedWordsIn(text: string): string[] {
  return sentencesOf(text).flatMap((sentence) =>
    RULES.flatMap(({ pattern, unlessDisclaimed }) => {
      const found = pattern.exec(sentence)
      if (found === null || (unlessDisclaimed && DISCLAIMED.test(sentence))) return []
      return [found[0]]
    }),
  )
}

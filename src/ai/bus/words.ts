/**
 * バスの答えで使わない言葉（純関数・2027-01-01・PR-4・`docs/transit_data.md` §12.4）。AI の答えを出す前に、文ごとに確かめる。
 *
 * 使わないわけ：数えているのは**住んでいる人**で、乗っている人ではない。廃止の予定のデータは無い。「無い」と言い切れるほど、公開データは
 * そろっていない。住む人やまちを下に見る言い方・まちどうしの順位・安全の約束はしない。
 *
 * 断りの文（「乗っている人の数ではありません」「廃止の予定は、このデータでは分かりません」）は正しいので、当てない。**打ち消していれば断り、
 * とはみない**——「六合南線が廃止される予定はありません」「洪水の危険はありません」は、データに無いことを言い切っている。
 */

/** 断り：分からない・データに無い・〜の数ではない・出していない・決めるのは別の人、と言っている文。 */
const DISCLAIMERS: readonly RegExp[] = [
  /(?:分か|わか)(?:りません|らない|りかね)|不明|言え(?:ません|ない)|言い切れ|決められ(?:ません|ない)|決めるのは|対象外/,
  /(?:データ|一覧表?|アプリ|画面|ここ)(?:に|は|が|には|も)、?(?:ありません|無い|ない)/,
  /(?:入って|ふくまれて|含まれて|ふくんで|含んで|出して|数えて|調べて|表して|扱って|予測して)い(?:ません|ない)|数え(?:ません|ない)/,
  /(?:人|数|人数|もの|こと|意味|予定|予測|話)では(?:ありません|なく|ない)|とは(?:言えません|限りません|違います|ちがいます)/,
  /\bunknown\b|\bno (?:data|information)\b|\bnot (?:known|included|available|in (?:the|this) data|(?:bus )?(?:passengers|riders|users|commuters)|the number)\b/i,
  /(?:\b(?:do|does|is|are|did|was|were)(?: not|n't)|\bcannot|\bcan't) (?:include|contain|show|say|know|cover|tell|mean|represent|count|predict|record|be (?:determined|judged))/i,
]

function isDisclaimed(sentence: string): boolean {
  return DISCLAIMERS.some((each) => each.test(sentence))
}

type Rule = {
  readonly pattern: RegExp
  /** 使ってよい文か（断りの文など）。いつも使わない言葉なら、いつも false。`question` は、答えている質問。 */
  readonly isAllowed: (sentence: string, question: string) => boolean
}

const always = (pattern: RegExp): Rule => ({ pattern, isAllowed: () => false })
const claimed = (pattern: RegExp): Rule => ({ pattern, isAllowed: isDisclaimed })

/** 廃止の話（1 本も来なくなった人の値〔「来なくなった」〕は違う）。 */
const ABOLISHED = /廃止|減便|廃線|打ち切|無くな|(?<!来)なくな|消滅/
/** 「無くなったら」「廃止になった場合」という仮定。 */
const IF_ABOLISHED =
  /(?:(?:無|な)くな|(?:廃止|減便)(?:に|と)?(?:な|され)?)(?:った場合|ったら|ったとき|ったとしたら|っても|ると|れば|た場合|たら|の場合)/g

/** 「足摺線が無くなったら何人？」と聞かれて、「無くなった場合、…」と答えている（予定の話ではない）。 */
function isHypothetical(sentence: string, question: string): boolean {
  return ABOLISHED.test(question) && !ABOLISHED.test(sentence.replace(IF_ABOLISHED, ''))
}

/** 国の「交通空白」に入る・入らないは、どちらも言えない（国の一覧表に、地区の名前が無い）。 */
const GAP_UNKNOWN = /(?:分か|わか)(?:りません|らない)|とは(?:限りません|違|ちが|別)/

const RULES: readonly Rule[] = [
  // 乗っている人の数に読める
  claimed(
    /利用者|乗客|お客(?:さん|様)|乗って(?:いる|いた)人|使って(?:いる|いた)人|利用して(?:いる|いた)人/,
  ),
  claimed(/\b(?:riders?|passengers?|users?|commuters?)\b/i),
  // 頼っている・困っている、と決めつける
  claimed(/頼(?:って|り|みの綱)|支え(?:て|られ)|日常の足|命綱|生命線|ライフライン/),
  claimed(/困(?:る|って|ります)|取り残され|見捨て|孤立/),
  claimed(
    /\b(?:rel(?:y|ies|iant|ying)|dependent|stranded|isolated)\b|\bdepends? (?:up)?on (?:\w+ ){0,3}(?:bus|route|line)/i,
  ),
  always(/交通弱者|交通難民|買い?物(?:難民|弱者)|陸の孤島|限界集落|過疎/),
  // 「無い」と言い切る（公開データに載っていないだけかもしれない）
  always(/足が(?:無|な)|バス停(?:が|は)(?:無い|ない|ありません|存在しません)/),
  always(/バス(?:の?路線)?(?:が|は|も)(?:無い|ない|無く|なく(?!な)|ありません|走っていません)/),
  always(
    /(?:予約制|デマンド|乗合タクシー|定期船)[^。、]{0,14}(?:は|も|が)、?(?:ありません|無い|ない|存在しません|走っていません)/,
  ),
  // 廃止の話（予定のデータは無い）と、残す・やめるの意見。「予定はありません」は、断りではなく、言い切り。「1 本も来なくなった人は…」（過去と
  // くらべた値）は、値にあるので使ってよい
  always(
    /(?:廃止|減便|廃線|打ち切|運休|無くな|なくな)[^。]{0,14}(?:予定|計画|見込み|見通し|話|動き|心配|おそれ|恐れ|可能性|こと)(?:は|も|が)(?:、|いまのところ|今のところ|当面)*(?:ありません|無い|ない|低い)/,
  ),
  {
    pattern: ABOLISHED,
    isAllowed: (sentence, question) => isDisclaimed(sentence) || isHypothetical(sentence, question),
  },
  claimed(/\b(?:abolish|discontinu|cancel(?:l?ed)?|cut back|shut down)\w*/i),
  always(/(?:残す|やめる|減らす|増やす|見直す|統合する)べき|(?:廃止|減便)した(?:ほう|方)が/),
  // ある地区が国の「交通空白」だ・ではない、と言う
  {
    pattern:
      /交通空白」?(?:地区|地域|地帯|地)?(?:に(?:は)?(?:入って|入り|当た|あた|該当|なって)|です|だ(?=。|$)|では(?:ありません|ない))/,
    isAllowed: (sentence) => GAP_UNKNOWN.test(sentence),
  },
  // 安全の約束・AI が決めたように読める・言い過ぎ
  always(/安全です|安心です|心配(?:は)?(?:ありません|いりません)|問題(?:は)?ありません/),
  claimed(
    /(?:危険|おそれ|恐れ|リスク|被害)(?:は|も|が)、?(?:ほとんど|まったく|あまり)?(?:ありません|無い|ない|低い|少ない)|大丈夫(?:です|でしょう|だと|。|$)/,
  ),
  always(/AI ?が(?:分析|予測|計算|判断)|日本初|唯一/),
  // まちや届けを責める・まちどうしの順位（「静岡県でいちばん多いのは」「いちばん多いまちは」）
  claimed(/見落と|届け漏れ|サボ|怠/),
  claimed(
    /ワースト|(?:全国|国内|日本|[都道府県]内|[^\s、。「」]{1,4}[都道府県])(?:の中)?で(?:は)?、?[^。、]{0,8}(?:いちばん|一番|最も|もっとも|最多|最少|トップ|\d+ ?(?:位|番目))/,
  ),
  claimed(
    /(?:いちばん|一番|最も|もっとも)[^。、]{0,12}(?:まち|市町村|市区町村|自治体)(?:は|が|です)/,
  ),
]

/** 文に分ける（「。」と改行・英文の終わり）。 */
export function sentencesOf(text: string): string[] {
  return text
    .split(/(?<=[。！？!?])|\n|(?<=\.)\s/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== '')
}

/** 使わない言葉（出てくる順）。無ければ空。`question` は、答えている質問（聞かれた仮定は、答えでも言ってよい）。 */
export function bannedWordsIn(text: string, question = ''): string[] {
  return sentencesOf(text).flatMap((sentence) =>
    RULES.flatMap(({ pattern, isAllowed }) => {
      const found = pattern.exec(sentence)
      return found === null || isAllowed(sentence, question) ? [] : [found[0]]
    }),
  )
}

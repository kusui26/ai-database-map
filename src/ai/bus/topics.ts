/**
 * よく聞かれることへの、答えの手本（純関数・2027-01-01・PR-4・`docs/transit_data.md` §12.3）。
 *
 * 質問の言葉から見分けて、**その質問の回にだけ**、サーバが本当の値で作った文をプロンプトの終わりに渡す。「データに無いことは、こう答える」と
 * いう手本をいつも見せると、軽いモデルは、答えられる質問（「日曜も来る？」「いつの時刻表？」）まで、その形で「分かりません」と答えた。
 * AI が止まっているときと、書いた文を出せないときは、この文をそのまま答えにする（`fallback.ts`）。
 */

import { companiesJa, leaderLineJa } from './facts'
import { creditJa, METHOD_ANSWER_JA } from './knowledge'
import {
  adviceJa,
  againstNationJa,
  ASK_THERE_JA,
  bookedJa,
  colorsOfTownJa,
  COLORS_JA,
  COLORS_OF_NATION_JA,
  daysOffJa,
  FIND_TOWNS_JA,
  HOW_TO_USE_JA,
  livingHereJa,
  MERGED_JA,
  MOUNTAIN_JA,
  moveJa,
  myPlaceJa,
  nationFutureJa,
  nearRailJa,
  noneHereJa,
  noStopJa,
  NOT_OPENING_JA,
  notGapJa,
  oneInJa,
  rankingJa,
  ROLE_OF_AI_JA,
  routeJa,
  sharesJa,
  sinceJa,
  staleJa,
  timesJa,
  type TopicScene,
  tripsHereJa,
  TYPE_IN_KANJI_JA,
  undecidedJa,
  UNLISTED_JA,
  visitJa,
  WHAT_IS_THIS_JA,
  whyManyJa,
  whyOneLineJa,
} from './topic-sentences'

/** よく聞かれること 1 つ。上にあるものほど、先に見る。 */
type Topic = {
  readonly asks: RegExp
  /** この言葉があれば、別の話。 */
  readonly unless?: RegExp
  /** 地区か路線の名前が出てくるか、地図で場所を選んでいれば、まち全体の手本ではなく、そこの値で答える。 */
  readonly wholeTown?: true
  /** 手本だけで答えになる（道具で調べさせない）。 */
  readonly isWhole?: true
  /** データに無いことを聞いている（手本が「分かりません」と言う）。 */
  readonly isUnknown?: true
  readonly linesJa: (scene: TopicScene) => readonly string[]
}

/** これからの予定の話ではない：「足摺線が無くなったら何人？」という仮定・「もう廃止になった」・「減便を考えている」・昔とくらべる話・推計の話。 */
const NOT_PLAN =
  /たら|れば|場合|とき|なら|(?:廃止|減便)(?:に)?(?:なった|された)|(?:ほう|方)が|べき|考えて|影響|ランキング|予測|減り|減った|20\d\d|\bif\b/i
/** いつのデータかを聞いている。 */
const HOW_OLD =
  /古い|いつの(?:時|デ|も|情|ダ)|いつ時点|最新|更新|何年の(?:時|デ|ダ|も)|廃止(?:に)?(?:なった|された)|もう(?:無い|ない|走って)|(?:実際|現状)と(?:違|ちが)|outdated|up.to.date|how old|how recent/i

const TOPICS: readonly Topic[] = [
  {
    asks: /(?:似た|同じくらいの)(?:まち|町|市|村|自治体|規模)|(?:まち|町|市区町村|市町村|自治体)を(?:探|教|知|挙)/,
    isWhole: true,
    isUnknown: true,
    linesJa: () => FIND_TOWNS_JA,
  },
  {
    asks: /(?:人口|規模|割合|大きさ)[^。]{0,14}(?:まち|町|市|村|自治体)(?:は|を|って|で|の中)/,
    isWhole: true,
    isUnknown: true,
    linesJa: ({ town }) => (town === null ? FIND_TOWNS_JA : []),
  },
  {
    asks: /(?:一番|いちばん|最も|もっとも|ワースト|トップ|順位|ランキング|多い|少ない|すくない|ひどい|高い|低い)[^。]{0,12}(?:市|町|村|まち|県|自治体|会社)|(?:市|町|村|まち|県|自治体|会社)(?!の)[^。]{0,14}(?:一番|いちばん|ワースト|トップ|順位|ランキング)|何番目|何位|(?:which|what) (?:prefecture|city|town|municipality|company)/i,
    unless: /地区|エリア|駅|路線は/,
    linesJa: rankingJa,
  },
  {
    asks: /数え方|基準|定義|直線距離|何 ?(?:km|キロ|m(?![a-z])|メートル)|(?:どうやって|どのように|どう)(?:数え|計|測|調べ|集計)|how (?:did|do|was|were|is) .{0,20}(?:count|calculat|measur)/i,
    isWhole: true,
    unless: /交通空白/,
    linesJa: () => METHOD_ANSWER_JA,
  },
  {
    // オレンジの所を「空白」と呼んでいる（国の届け出や、ことばの意味を聞かれたときは違う）
    asks: /空白/,
    unless:
      /届|国の|国が|国土|定義|調査|リスト|一覧|候補|同じ|違|入って|該当|当た|とは|って何|意味/,
    wholeTown: true,
    linesJa: notGapJa,
  },
  {
    asks: /乗って(?:い)?る(?:人|の)|利用者(?!さん)|乗客|乗降|(?:何人|人数|どのくらいの人|どれくらいの人)[^。]{0,14}(?:乗|使|利用)|(?:乗|使|利用)[^。]{0,10}(?:何人|人数)|ridership|passengers?|riders?\b|how many[^.?]{0,24}(?:ride|use|take)/i,
    isWhole: true,
    isUnknown: true,
    linesJa: (scene) => [
      ['乗っている人の数は、このデータでは分かりません。', ...livingHereJa(scene)].join(''),
    ],
  },
  {
    asks: HOW_OLD,
    isWhole: true,
    linesJa: staleJa,
  },
  {
    asks: /廃止|減便|廃線|存続|(?:バス|路線|便|本数)[^。]{0,8}(?:減|無くな|なくな|残(?:る|り(?:ます|そう)|す)|やめ)|abolish|discontinu|cancel|cut back/i,
    unless: NOT_PLAN,
    isWhole: true,
    isUnknown: true,
    linesJa: (scene) => [
      '廃止や減便の予定は、このデータでは分かりません。バス会社か市町村の案内で確かめてください。',
      ...livingHereJa(scene),
    ],
  },
  {
    asks: /(?:朝|夜|夕方|昼|深夜|早朝)(?:の|に|は|も|おそ|遅|はや|早)[^。?]{0,8}(?:バス|便|来|走|何本)|終バス|最終(?:の)?(?:バス|便)|始発|何時|時刻(?:を|は|が)|時刻表(?:を|は|って|が|見)|timetable|(?:last|first) bus|what time/i,
    unless: /いつの|古い|最新|更新|公開|地区|一覧|候補/,
    wholeTown: true,
    isWhole: true,
    isUnknown: true,
    linesJa: timesJa,
  },
  {
    asks: /運賃|料金|いくら|半額|割引|定期券|乗り?換え|乗りかえ|行き方|(?<!歩いて|自転車で)(?:行|い)け(?:る|ます)|(?:役所|役場|空港|公園|温泉|スーパー|施設)[^。?]{0,4}(?:へ|に|まで)(?:行|い)(?:く|き)|バス代|補助|助成|バス停(?:は|って)?(?:どこ|の場所|の名前)|遅れ|遅延|混(?:ん|雑)|買い?物|病院|通院|通学|通勤|\bfare|ticket|how much (?:is|does)|\b(?:get|go|travel) to\b/i,
    unless: /地区|一覧|候補/,
    wholeTown: true,
    isWhole: true,
    isUnknown: true,
    linesJa: (scene) => [ASK_THERE_JA, ...companiesOf(scene), ...tripsHereJa(scene)],
  },
  {
    asks: /(?:\d+|何|数) ?年前|昔|以前|(?:前|むかし)(?:より|と(?:比べ|くらべ)|に比べ)|(?:これまで|今まで|いままで)に|この ?\d+ ?年|増えて(?:い)?(?:ます|る)|減って(?:い)?(?:ます|る)|years ago|since 20[01]\d/i,
    unless: /\d ?年後|将来|これから|この先|今後|20[345]\d/,
    linesJa: sinceJa,
  },
  {
    asks: /何人に ?(?:1|一) ?人|one (?:in|out of) (?:how many|every)/i,
    isWhole: true,
    linesJa: oneInJa,
  },
  {
    asks: /(?:他|ほか|よそ|別)の(?:市|町|村|まち|自治体)[^。?]{0,3}(?:と|より|に比べ)|全国(?:と|平均|に比べ|より|の中)|日本(?:全体|平均)|平均(?:と|より|に比べ)|(?:多|少な)い(?:方|ほう)(?:です|なの|なん|かな|[?？]|$)|national average|rest of (?:japan|the country)/i,
    linesJa: againstNationJa,
  },
  {
    asks: /合併|旧(?:町|村|市)|昔の(?:町|村)/,
    linesJa: () => MERGED_JA,
  },
  {
    asks: /(?:地区|うち|町内|集落|近所|ここ)[^。]{0,16}(?:出て|載って|のって|見つから|見当たら|入って)[^。]{0,3}(?:な|ませ|へん|ん(?:$|[？?、。]))/,
    linesJa: () => UNLISTED_JA,
  },
  {
    asks: /バス(?:停)?(?:に|が|は|も|の)?(?:乗れない|来ない|こない|無い|ない|見つからない)(?:所|ところ|とこ|場所|地域|地区|人|エリア)|バス停(?:が|から|まで)?[^。]{0,6}(?:遠い|遠く|離れ)|(?:500 ?m|500メートル) ?(?:以上|より)|no bus stop/i,
    unless: /日曜|土曜|土日|交通空白/,
    linesJa: noStopJa,
  },
  {
    asks: /(?:車|免許)[^。]{0,8}(?:な(?:く|し|い)|無(?:く|し|い)|返)[^。]{0,14}(?:暮らせ|住め|生活|平気|無理|大丈夫|困)|without (?:a |having a )?car|no car\b/i,
    unless: /候補|一覧|以上|以下/,
    isUnknown: true,
    linesJa: undecidedJa('車なしで暮らせるか'),
  },
  {
    asks: /便利|不便|暮らしやす|住みやす/,
    unless: /交通不便|地区|所|ところ|場所|候補|一覧|本数/,
    wholeTown: true,
    isUnknown: true,
    linesJa: undecidedJa('バスが便利かどうか'),
  },
  {
    asks: /(?:わし|わたし|私|俺|僕|うち|自分|自宅|実家|母|父|祖母|祖父|親)(?:の|が)?(?:住んで|家|近所|周り|まわり|周辺|近く|地区|あたり|辺り?|へん|ほう)|家の(?:近所|周り|まわり|周辺|近く)|(?:アパート|マンション|団地|建物|職場)(?:の)?(?:周辺|周り|まわり|近く)/,
    wholeTown: true,
    isWhole: true,
    linesJa: myPlaceJa,
  },
  {
    asks: /観光(?!バス)|旅行|(?:めぐ|巡)り|ラーメン|グルメ|名所|sightsee|tourist/i,
    wholeTown: true,
    isUnknown: true,
    linesJa: visitJa,
  },
  {
    asks: /(?:鉄道|電車|線路|新幹線|地下鉄)(?:の|から)?(?:近く|そば|沿い|沿線|周り|まわり|周辺)[^。]{0,10}(?:人|住)/,
    linesJa: nearRailJa,
  },
  {
    asks: /駅[^。]{0,10}(?:人口|地価|マンション|家賃|乗降|売上)/,
    linesJa: () => [
      '駅のまわりの人口や地価は、ふだんの地図で、バスのことと分けて聞くと分かります（「渋谷駅のまわりの人口は？」のように）。',
    ],
  },
  {
    asks: /(?:ひらがな|カタカナ|平仮名|片仮名|かな|ローマ字)(?:で|でも|入力|じゃ|は)/,
    isWhole: true,
    linesJa: () => TYPE_IN_KANJI_JA,
  },
  {
    asks: /山(?:の(?:ほう|方|中|上|奥|人)|奥|間|あい|手)[^。?]{0,12}(?:人|住|数|入)/,
    wholeTown: true,
    linesJa: () => MOUNTAIN_JA,
  },
  {
    asks: /(?:名前|市区?町村|まち|町名|文字)を?[^。?]{0,4}(?:入れ|入力|打っ|検索)[^。?]{0,16}(?:変わら|出(?:て)?(?:こ)?ない|開か|開け|動か|反応|だめ|ダメ)|(?:まち|市区?町村|町|市)の名前(?:が|も)[^。?]{0,4}(?:出(?:て)?(?:こ)?ない|見つから)|(?:画面|まち|地図)[^。?]{0,8}(?:変わらない|開かない|開けない|動かない)/,
    isWhole: true,
    linesJa: () => NOT_OPENING_JA,
  },
  {
    asks: /引っ?越|ひっこし|移住|住むなら|どこ(?:が|に)?(?:いい|良い|よい|住)|(?:おすすめ|オススメ|お勧め)の(?:まち|町|市|地区|所|場所)/,
    unless: /候補|一覧|デマンド|入れるなら|優先|置(?:く|き|い)/,
    wholeTown: true,
    isWhole: true,
    isUnknown: true,
    linesJa: moveJa,
  },
  {
    asks: /使い方|使いかた|操作|どうやって(?:使|見|開)|how (?:do|can) i use|how to use/i,
    isWhole: true,
    linesJa: () => HOW_TO_USE_JA,
  },
  {
    asks: /何が(?:分か|わか|見|でき)|何の(?:地図|画面|ページ)|何を(?:見る|する)(?:地図|画面|ページ)|使いみち|what (?:is|does) this (?:map|page|site)/i,
    isWhole: true,
    linesJa: () => WHAT_IS_THIS_JA,
  },
  {
    asks: /(?:AI|人工知能)(?:に|は|で|って|が|の)[^。]{0,14}(?:違|何が|何を|なに|できる|してくれ|役)/i,
    isWhole: true,
    linesJa: () => ROLE_OF_AI_JA,
  },
  {
    asks: /リニア|新駅|(?:駅|路線|バス|鉄道|電車)(?:が|も)?(?:新しく)?(?:できる|開業|開通|増える予定)/,
    linesJa: () => [
      '数えているのは、いま列車の来る駅と、いま走っているバスだけです。これからできる駅や路線は、入っていません。',
    ],
  },
  {
    asks: /駅(?:に|から)(?:いちばん|一番|最も)?(?:近い|遠い)[^。]{0,8}(?:地区|集落|側|ところ|所)/,
    unless: /遠い(?:場所|所|ところ)に/,
    linesJa: () => [
      '駅からの近さで、地区を絞ったり並べたりすることはできません。まちの地図で、薄い青（駅の近く）の外側を見てください。',
    ],
  },
  {
    asks: /オレンジ|(?<!景|々)色(?!々)|塗|水色|グレー|(?:青|赤)(?:い|く|の|っぽ)|orange|colou?r|\bblue\b|\bgr[ae]y\b/i,
    linesJa: ({ town }) =>
      town === null ? [COLORS_OF_NATION_JA, ...COLORS_JA] : [...COLORS_JA, ...colorsOfTownJa(town)],
  },
  {
    asks: /(?:なぜ|なんで|何で|どうして)[^。?]{0,8}(?:1 ?路線|一路線|バス(?:が)? ?1 ?本)|(?:1 ?路線|一路線)(?:だけ)?(?:の(?:場所|所|ところ))?(?:を|に|だと|って|は)[^。?]{0,10}(?:なぜ|なんで|どうして|何が(?:問題|困|まず|大事)|注目|わけ|理由)|why (?:only )?(?:one|a single) (?:bus|line|route)/i,
    unless: /多い|少ない|こんな|増え|わか(?:る|った)|分か(?:る|った)/,
    wholeTown: true,
    isWhole: true,
    linesJa: whyOneLineJa,
  },
  {
    // 昔とくらべる話は、上の「◯ 年前より」が先に受ける
    asks: /将来|これから|この先|今後|増え(?:る|てい[くき])|減(?:る|ってい[くき])|20[345]\d|\bfuture\b/i,
    unless: /年前|昔|以前|地区|廃止|減便|本数|便が|バスが/,
    isWhole: true,
    linesJa: nationFutureJa,
  },
  {
    asks: /(?:なん|何)で[^。?]{0,16}(?:多|少な|こんな)|(?:なぜ|どうして)[^。?]{0,16}(?:多|少な|こんな)|(?:多い|少ない)(?:の)?(?:は)?、?(?:なぜ|なんで|何で|どうして)|(?:多い|少ない)(?:理由|わけ|原因)|\bwhy\b[^.?]{0,30}(?:many|much|few|high|low)/i,
    unless: /本数|便|減便|廃止|日曜|土曜|高齢|75/,
    wholeTown: true,
    linesJa: whyManyJa,
  },
  {
    asks: /日曜|土曜|土日|週末|休日|祝日|にちよう|どよう|sunday|saturday|weekend|holiday/i,
    wholeTown: true,
    linesJa: daysOffJa,
  },
  {
    asks: /1 ?時間に|一時間に|何分おき|本数|何本|頻度|よく来|how often|frequen|how many (?:buses|times)/i,
    unless: /古い|いつの|最新|少な|順|以上|以下|一覧|候補/,
    wholeTown: true,
    linesJa: (scene) => [
      ...tripsHereJa(scene),
      ...leaderLineJa('mostTrips', scene.town?.districts ?? []),
    ],
  },
  {
    asks: /(?:どの|どこの)(?:地区|場所|エリア|所)?から|どこから(?:先|手|始|見)|優先|入れるなら|重点|どこに(?:入れ|置|作|つく|必要)|(?:危|厳し|きび|深刻|大変|困|不便)[^。]{0,8}(?:地区|所|場所|エリア|どこ)|(?:増や|通)(?:す|した)(?:べき|なら|ほうがいい|方がいい)|where (?:should|to start)|which (?:area|district)s? (?:first|should)/i,
    unless: /洪水|浸水|水害|津波|土砂/,
    linesJa: ({ town }) => (town === null ? [] : adviceJa(town)),
  },
  {
    asks: /デマンド|予約制|乗合タクシー|on-?demand/i,
    unless: /入れるなら|地区から/,
    wholeTown: true,
    linesJa: bookedJa,
  },
  {
    // 路線の名前の「北ルート」は違う
    asks: /一周|路線図|(?<![一-龠ァ-ヶA-Za-z0-9])ルート|経路|道順|どこを(?:通|走|回|まわ)|(?:島|市|町|村|区|県|まち)の?(?:外|そと)(?:から|まで|へ|に|と)|(?:隣|となり|よそ)の(?:市|町|村|まち|県)(?:から|まで|へ|に(?:行|い|も))|(?:市外|町外|村外|県外|島外)/,
    wholeTown: true,
    isWhole: true,
    linesJa: routeJa,
  },
  {
    asks: /船|フェリー|島(?:は|に|の|で|も|って|だけ)|\bisland|ferry|\bboat/i,
    unless: /離島は|島の?(?:外|そと)/,
    wholeTown: true,
    linesJa: (scene) => [
      ['島に住む人も、そのまちに住む人として数えています。', ...bookedJa(scene)].join(''),
    ],
  },
  {
    asks: /バリアフリー|リフト|ノンステップ|車(?:い|椅)す|車椅子|障害|wheelchair|accessib/i,
    isWhole: true,
    isUnknown: true,
    linesJa: (scene) => [
      'バスの車両のこと（リフトやノンステップ・車いすで乗れるか）は、このデータには入っていません。バス会社に確かめてください。',
      ...companiesOf(scene),
    ],
  },
  {
    asks: /スクールバス|通学バス|送迎|(?<!乗合|乗り合い|デマンド)タクシー|school bus/i,
    isWhole: true,
    linesJa: () => [
      '学校の子どもだけが乗るバス・施設の送迎のバス・ふつうのタクシーは、数えていません。',
      '予約制の交通（デマンド交通・乗合タクシー）は、公開データで乗り場が分かる所を「予約制の乗り物か定期船がある」に分けています。',
    ],
  },
  {
    asks: /載せ(?:たい|ても|るとき|るには|ていい)|使って(?:も)?(?:いい|よい|良い)|掲載|引用|転載|出典|クレジット|\bcredit|\bcite|publish/i,
    isWhole: true,
    linesJa: ({ nation }) => [
      creditJa(nation),
      '地図は、バスの画面で見られます（ふだんの地図からは、バスの答えの下の「バスの地図を開く」で行けます）。',
    ],
  },
  {
    asks: /円グラフ|グラフ|チャート|(?<!地)図に|pie chart|\bchart\b/i,
    linesJa: ({ town }) => [
      '円グラフは作れませんが、5 つの分け方の割合は、まちの札の帯で見られます。',
      ...(town === null ? [] : sharesJa(town)),
    ],
  },
  {
    asks: /駅(?:前)?(?:に|を|から)(?:来|入|着|出|通|発車|停|とま)[^。]{0,8}(?:バス|路線)|駅(?:前)?の(?:バス|路線)(?:の)?(?:本数|は|って|が)|駅(?:前)?発のバス/,
    wholeTown: true,
    isWhole: true,
    isUnknown: true,
    linesJa: () => [
      '駅に来るバスの路線と本数は、地図でその駅を選んでから「ここに来るバスは？」と聞くと分かります。',
    ],
  },
  {
    // 1 路線だけの場所が無いまちで、有るか・何人かを聞かれたとき（値の行だけを渡すと、「見つかりませんでした」で終わり、わけを言わなかった）
    asks: /1 ?(?:路線|本)|一路線|オレンジ|何人|人数|only one|how many/i,
    linesJa: noneHereJa,
  },
]

function companiesOf({ town }: TopicScene): readonly string[] {
  return town === null ? [] : companiesJa(town)
}

/** 手本の数の上限（いくつもの話に当たる長い質問で、手本ばかりにしない）。 */
const TOPICS_MAX = 2

/** 質問への、答えの手本。 */
export type Hints = {
  readonly linesJa: readonly string[]
  /** 手本だけで答えになる（道具で調べさせない）。 */
  readonly isWhole: boolean
  /** 手本に、答えがある（「分かりません」と言わせない）。 */
  readonly isKnown: boolean
}
export const NO_HINTS: Hints = { linesJa: [], isWhole: false, isKnown: false }

/** 同じ文を 2 度渡さない（ほかの行に、まるごと入っている行も外す）。 */
function withoutRepeats(lines: readonly string[]): string[] {
  const unique = [...new Set(lines)]
  return unique.filter((line) => !unique.some((other) => other !== line && other.includes(line)))
}

/** 質問の言葉に当たる手本。`isDetail` は、地区・路線・地図で選んだ場所のことを聞いているか。 */
export function topicHints(question: string, scene: TopicScene, isDetail: boolean): Hints {
  const text = question.normalize('NFKC')
  const found = TOPICS.filter(({ asks, unless }) => asks.test(text) && unless?.test(text) !== true)
    .filter(({ wholeTown }) => wholeTown !== true || !isDetail)
    .map((topic) => ({ ...topic, linesJa: topic.linesJa(scene) }))
    .filter(({ linesJa }) => linesJa.length > 0)
    .slice(0, TOPICS_MAX)
  return {
    linesJa: withoutRepeats(found.flatMap(({ linesJa }) => linesJa)),
    isWhole: !isDetail && found[0]?.isWhole === true,
    isKnown: found.length > 0 && found.every(({ isUnknown }) => isUnknown !== true),
  }
}

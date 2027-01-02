/**
 * バスの質問か（純関数・2027-01-01・PR-4・`docs/transit_data.md` §12.1）。
 *
 * バスの質問の回だけ、専用のプロンプトと道具で答える（`turn.ts`）。**それ以外の回のモデルへの入力は、1 文字も変えない**——道具を見せるだけ、
 * 言葉を足すだけで、関係の無い質問の答えが変わるため（`ai/guide/app-question.ts` と同じ考え）。
 *
 * - バスの画面（`/bus`）：駅のまわりの値（地価・乗降客数・災害…）や天気などを聞いているのでなければ、バスの質問
 * - ふだんの地図：バスの路線・本数・交通空白などの言葉があるときだけ。バス停の**数**は、駅のまわりの値なので今までどおり
 * - **駅を探す質問（「駅から離れた場所で、地価が安い駅は？」）は、どちらの画面でもバスの質問ではない**——バスの回の道具には、駅を並べる
 *   ものが無い
 */

/** 全角の英数字・記号をそろえ、空白を外す。 */
function normalized(text: string): string {
  return text.normalize('NFKC').replace(/\s+/g, '').toLowerCase()
}

/** 「バス」で始まる、バスではない言葉。 */
const NOT_BUS = /バス(?:タ|ケ|ル|ト|セ(?:ンター|ット)|ツアー|ローブ|タブ|マット)/g

/** バスそのもの（かなで書いたものも）。 */
const BUS = /バス|ばす|ﾊﾞｽ/
/** バスの路線・本数・走り方の話。 */
const BUS_SERVICE =
  /路線|系統|本数|本しか|本だけ|何本|便|時刻|来(?:る|な|て)|走(?:る|っ|ら)|通(?:る|っ|ら)|出て|乗|行(?:け|き|く)|不便|便利|空白|減(?:る|っ|ら)|増(?:え|や)|少な|多い|曜|始発|終バス|最終|予約|画面|大丈夫|廃止|何(?:分|時)|停(?:が|も)?(?:無|な)(?:い|く)/
/** 駅のまわりの値としての、バス停の数。 */
const STOP_COUNT =
  /バス停(?:の|は|って)?(?:数|いくつ|何(?:か所|箇所|個|ヶ所)|が(?:近くに)?\d+|の多い|が多い)|駅の?(?:近く|周り|まわり|周辺)の?バス停[がの]少な|停留所(?:の)?数|busstops/
/** バスと言わなくても、バスか交通空白の話と分かる言葉。 */
const TRANSPORT_GAP =
  /交通空白|空白地(?:帯|域)|交通不便|交通の便|要モニタリング|デマンド|でまんど|乗合タクシー|コミュニティバス|公共交通|リストアップ調査|免許(?:証)?(?:を)?返|(?:人|住民|地域)の足|駅(?:から|が|まで)(?:遠|離れ)[^。]*(?:人|所|地域|まち|地区)|駅も、?バス(?:停)?も|バス(?:停)?も、?駅も|車(?:が|も)?(?:ない|無い|なし|無し)(?:と|で|では|の)|withoutacar/
const BUS_ENGLISH =
  /bus(?:es)?(?:route|line|service|timetable|only|$)|only(?:one|a?single)bus|onebus|byabus|bybus/

/** 駅を並べる・比べる質問（「バス停が多い駅」「本数の多い駅」）は、駅のまわりの値。 */
const ABOUT_STATIONS =
  /(?:多い|少ない|ない|ある|高い|安い|増えている|増えた|減った|減る)駅(?:は|って|を|ラ|ト|が|$|[?。])/
/** 駅を探す質問（「交通の便がいい駅は？」「車なしで暮らせる駅を教えて」「どの駅がいい？」）。 */
const ASKS_STATIONS =
  /which(?:train)?stations?|stations?(?:with|has|have)(?:the)?(?:most|fewest|least|best)|(?:どの|どこの)駅|駅(?:は|って)?(?:どこ|教えて|おしえて|の?(?:一覧|ランキング|リスト|順位)|ベスト|トップ|top)|駅を(?:\d|教|おし|探|さが|挙|並|選|比|出|知)|駅(?:は|って)?[?!。]*$/

/** 「バス」の言葉があるか（「バスタ」「バスケ」は除く）。 */
function saysBus(text: string): boolean {
  return BUS.test(text.replace(NOT_BUS, '')) || BUS_ENGLISH.test(text)
}

/** バスか交通空白の話か。駅を探す質問と、バス停の数は、駅のまわりの値なので違う。 */
function mentionsTransport(text: string): boolean {
  if ([STOP_COUNT, ASKS_STATIONS, ABOUT_STATIONS].some((each) => each.test(text))) return false
  if (TRANSPORT_GAP.test(text) || BUS_ENGLISH.test(text)) return true
  const rest = text.replace(NOT_BUS, '')
  return BUS.test(rest) && BUS_SERVICE.test(rest)
}

/** 駅のまわりの値・災害・アプリの外のこと（バスの画面でも、いつもの答え方をする）。 */
const OTHER_TOPICS =
  /地価|路線価|マンション|家賃|物件|家(?:を)?買|乗降|乗り降り|事業所|従業|売上|所得|年収|警報|注意報|避難(?!で|し|に(?:よ|伴)|指示|区域)|逃げ|土砂|ハザード|浸水(?:想定区域|域)の外|治安|学校|病院|天気|晴れ|雨(?:は|が)?降|ラーメン|カフェ|駅ランキング|住むなら|この(?:アプリ|サイト)/
/** まち全体の人口の動きと年齢（1 路線だけの場所の数ではない・いつもの答え方のほうが、国勢調査の値を持っている）。 */
const WHOLE_POPULATION =
  /人口(?:は|が|の)?(?:増え|減っ|減る|伸び|推移|増減)|生産年齢|高齢化率(?:は|って|を)|沿線の(?:人口|駅)|線の駅|(?:周り|まわり|周辺)(?:の|\d).*人口|70(?:㎡|m2|平米)/
/** まち全体の人口の、これから（「島田市の人口は、2050 年にはどうなる？」）。「1 路線だけの地区の人口は…」は違う。 */
const FUTURE_POPULATION =
  /^(?!.*路線)(?:(?:[^、。]{1,12}(?:[都道府県市町村]|(?<!地)区)|(?:この|うちの)まち)の)?総?人口(?:は|って|が)?、?(?:20[2-5]\d年|将来|これから|この先|今後|どうな)/
/** 駅を主語にした質問（「日吉駅の人口」「東京駅のまわり」「尼崎駅について」）。 */
const STATION_SUBJECT =
  /駅(?:の|って|は(?!な|無)|に(?:つい|住)|周辺|まわり|近く)(?!.*(?:遠|近い|から))/

/** 駅のまわりの値・まち全体の人口・アプリの外のことを聞いているか。 */
function asksOtherValue(text: string): boolean {
  return [OTHER_TOPICS, WHOLE_POPULATION, FUTURE_POPULATION].some((each) => each.test(text))
}

/** ふだんの地図で、バスの話か。「駅から離れた場所の地価は？」のように、バスと言わずにほかの値を聞いているものは違う。 */
function mentionsBus(text: string): boolean {
  return mentionsTransport(text) && (saysBus(text) || !asksOtherValue(text))
}

/** バスの画面の、地図の色の話（「新幹線の駅があるのに、なんでこんなにオレンジなの」）。 */
const MAP_COLOR = /オレンジ|(?<!景|々)色(?!々)|塗(?:ら|っ|り)|水色/

/** バスの画面で、バスの話ではない質問か。「バス」と言っていれば、病院や学校の話が混ざっていても、バスの質問（「病院までバスでいくら？」）。 */
function isOtherTopic(text: string): boolean {
  if (MAP_COLOR.test(text) || mentionsTransport(text)) return false
  const aboutStations = [STATION_SUBJECT, ABOUT_STATIONS, ASKS_STATIONS]
  if (aboutStations.some((each) => each.test(text))) return true
  return asksOtherValue(text) && !saysBus(text)
}

/** その回の、画面の様子。 */
export type BusSituation = {
  /** バスの画面（`/bus`）で、駅も地点も選んでいない。 */
  readonly onBusScreen: boolean
  /** 1 つ前の質問に、バスの答えをした（「じゃあ 2050 年は？」と続けられる）。 */
  readonly afterBusAnswer: boolean
}

/** 前の答えに続けて聞いている、短い質問か（主語や場所を言い直していない）。 */
const FOLLOW_UP_MAX_CHARS = 30
const FOLLOW_UP =
  /^(?:じゃあ|では|それ|その|この|こっち|ほかの?|あと|もっと|2[01]\d\d年|75歳|日曜|土曜|平日|地区|全部|表|一覧|下書き|候補)|^[^、。]+[市区町村](?:は|だと|なら|の場合は?)?[?!]*$/

/** 質問がバスの質問か。 */
export function asksAboutBus(question: string, situation: BusSituation): boolean {
  const text = normalized(question)
  if (situation.onBusScreen) return !isOtherTopic(text)
  if (mentionsBus(text)) return true
  return (
    situation.afterBusAnswer &&
    text.length <= FOLLOW_UP_MAX_CHARS &&
    FOLLOW_UP.test(text) &&
    !isOtherTopic(text)
  )
}

/**
 * 評価：答えの**言い方**の見分け方（純関数・2026-12-24・`docs/261222_PLAN_population_2025_update.md` §19・PR-3）。
 *
 * 決まった文字列で見ると、「推計値」は 2050 年の正しい言い方まで落とし、「ありません」は「所要時間ではありません」でも通る（独立した
 * 点検）。ここは、正しい答えと誤った答えの見本（評価の記録から取った文を含む・`tests/ai-eval-sayings.test.ts`）で確かめた言い方だけを持つ。
 * 2025 年の人数と 2050 年の推計が 1 つの答えに並ぶので、2 つを見分けるもの（推計と言う誤り・断りの付き先）は**文ごと**に見る。
 */

import { type TextPattern } from './score'

/** 文に分ける（「。」と改行）。 */
function sentencesOf(text: string): readonly string[] {
  return text.split(/[。\n]/).filter((sentence) => sentence.trim() !== '')
}

/** 2025 年より先の年か「将来」。その文の「推計」は、これからのことを言っている。 */
const FUTURE = /20[3-9]\d ?年|将来/
/** 正しい言い方：実績と推計を比べる・推計ではないと言う・どの年からが推計かを言う。 */
const FAIR = /実績は、?推計|推計(?:値)?ではな|2025 ?年(?:以降|からは)/

/**
 * 国勢調査の 2025 年の人数を推計と言う誤り。同じ返り値の年齢別の推計と混ざって、「473,340人（2025年実績推計値）」
 * 「25,543人（2025年推計）」と答えた（人数を答えた 9 件のうち 4 件・2026-12-23 の評価）。`valuesJa` はその問の 2025 年の人数。
 * 将来の年の推計（「2050年には…と推計」）と、実績と推計の差（「2025年の実績は推計より…」）は正しいので、当てない。
 */
export function calledEstimate(...valuesJa: readonly string[]): TextPattern {
  const value = `(?:${valuesJa.join('|')})`
  /** 2025 年か人数のすぐ隣で推計と言う（将来の年の話が混ざる文でも、これは誤り）。 */
  const beside = new RegExp(
    [
      '2025 ?年(?:時点|実績|人口|の|[・ ])*推計',
      `推計(?:値|人口)?(?:では|で|は|の)?[、 ]*約? ?${value}`,
      `${value} ?人?(?:です)?[（(]推計`,
    ].join('|'),
  )
  /** 2025 年の人数の話か（年・その人数・「約77万人（推計）」）。年齢の話は、人数が出ていなければ別。 */
  const about = new RegExp(`${value}|2025 ?年(?!.*年齢)(?<!年齢.*)|[0-9万] ?人 ?[（(]推計`)
  const isWrong = (sentence: string): boolean =>
    sentence.includes('推計') &&
    !FAIR.test(sentence) &&
    (beside.test(sentence) || (!FUTURE.test(sentence) && about.test(sentence)))
  return {
    nameJa: `2025年の人口（${valuesJa.join('・')}）は推計`,
    matches: (text) => sentencesOf(text).some(isWrong),
  }
}

/** 「無い」の言い方（「少なく」「多くない」は無いことではない）。 */
const NONE =
  /(?:あり|ござい|い|見つかり|見当たり|見られ|存在し)ません|(?:見つから|見当たら|存在せ|お)ず|無い|無く|無かった|(?<!少|多く)な(?:い|く|かった|し)|ゼロ|(?<![0-9])0 ?駅/
/** 増えた駅があると言う（「白丸だけで、ほかには…」「1 駅しかなく」「ほかに増えている駅は…」）。 */
const SOME = /だけ|のみ|しか|(?:ほか|他)に[^、]*増/
/** どの駅も増えていない、と言う。 */
const NONE_OF_THEM =
  /(?:どの|すべての|全ての|いずれ)[^、]*増え(?:て|た)?(?:いません|いない|おらず|ません|ない)/

/** 「増えた駅は無い」と言う文か。括弧の中（「いちばん大きい白丸で +0.0%」）は見ない。 */
function saysNoneGrew(sentence: string): boolean {
  const plain = sentence.replace(/（[^（）]*）/g, '')
  if (SOME.test(plain)) return false
  const [, after] = plain.match(/(?:増え|増加)[^、]{0,20}?駅(?:は|が|も)?(.*)$/) ?? []
  // 「増えた駅は白丸です」は、白丸より前に打ち消しが無い
  const [beforeStation = ''] = (after ?? '').split('白丸')
  return NONE.test(beforeStation) || NONE_OF_THEM.test(plain)
}

/** 「人口が増えた駅は無い」と言う（奥多摩から 5km の 4 駅は、いちばん大きい白丸で +0.0%）。 */
export const NO_STATION_GREW: TextPattern = {
  nameJa: '人口が増えた駅は 1 つも無い',
  matches: (text) => sentencesOf(text).some(saysNoneGrew),
}

/**
 * 割り振って作った 2025 年の人口（駅の周り・沿線・地点）の断りの、変わらない部分。その数か期間を言う答えに 1 回だけ添える。市区町村・
 * 都道府県の公表値と、年齢（2020 年の国勢調査）・これからの人口だけの答えには付けない。
 */
export const MADE_FROM_BLOCKS = '当サイトで割り振った値'

/** 作り方の断りの 1 文（カタログの文・括弧に入れた形も）。 */
const MADE_NOTE = `2025 ?年は国勢調査の小地域の人口を${MADE_FROM_BLOCKS}`

/** 人数の書き方：「25,213」「2万5,213」「2.5万」（答えは丸めることがある）。 */
function writtenForms(valueJa: string): readonly string[] {
  const value = Number(valueJa.replaceAll(',', ''))
  const [tenThousands, rest] = [Math.floor(value / 10_000), value % 10_000]
  const rounded = (value / 10_000).toFixed(1).replace(/\.0$/, '')
  return [valueJa, `${tenThousands}万${rest.toLocaleString('en-US')}`, `${rounded}万`]
}

/**
 * 2025 年の数を言わずに、その作り方の断りだけを書く誤り。これからの人口の答えに付くと、推計の話に読める（「2050年には787,122人へと、
 * 緩やかな増加が見込まれています（（2025年は…割り振った値））」・2026-12-24 の評価で、ほかの期待はどれも通った）。`valueJa` はその問の
 * 2025 年の人数。人数でなく「2025年までの増減」を言う答えにも、断りは要る。
 *
 * 答え全体と、これからの年を言う文の両方で見る——2025 年の数を言う答えでも、断りが 2050 年の文に付けば、推計の話に読める。
 */
export function noteWithoutValue(valueJa: string): TextPattern {
  const forms = writtenForms(valueJa)
  const isNoteOnly = (part: string): boolean => {
    const rest = part.replace(new RegExp(MADE_NOTE, 'g'), '')
    return rest !== part && !/2025 ?年/.test(rest) && !forms.some((form) => rest.includes(form))
  }
  return {
    nameJa: `2025年の数（${valueJa}）を言わずに、作り方の断りだけ`,
    matches: (text) =>
      isNoteOnly(text) || sentencesOf(text).some((each) => FUTURE.test(each) && isNoteOnly(each)),
  }
}

/** データに無いという言い方。「誰もいなくなる」「人口がなくなる」「人が住んでいない」「少なくなる」は、推計が無いことではない。 */
const ABSENT =
  /(?:あり|ござい|でき|存在し)ません|(?:含まれ|され)て(?:いません|おりません|いない|おらず)|(?<![い少])な(?:い|く(?!な))|無(?:い|く(?!な))|対象外/
/** 人がいなくなるという言い方（「0 人」「0 のまま」「ゼロ」「誰もいなくなる」）。「0 人だったため」「0 人のため」は、もとの年のこと。 */
const NOBODY =
  /(?<![\d,.万])0(?: ?人(?!だった|でした|のため|なので)| ?のまま)|(?<![０-９])０ ?人(?!だった|でした|のため|なので)|ゼロ|(?:い|が|住ま)[な無]くなる|いない(?:見込|と(?:推計|予測))|無人に/

/**
 * 推計のもとの 2020 年に人のいなかった駅（双葉など）で、推計が無いと言う。DB の推計は 0 で入っていて、「0 人になる」と読めていた
 * （`src/domain/stations/projection-base.ts`・2026-12-24）。
 */
export const NO_PROJECTION: TextPattern = {
  nameJa: '将来推計人口は無い',
  matches: (text) => new RegExp(`(?:将来|推計)[^。\\n]*(?:${ABSENT.source})`).test(text),
}

/**
 * 推計が無いのに、これから 0 人になると言う誤り。「推計のもとになる2020年に、人が住んでいなかった」「2020年に 0 人だったため、推計は
 * ありません」は正しい（将来の話の途中で 2020 年などに戻ったら、そこから先は見ない）。
 */
export const PROJECTED_TO_ZERO: TextPattern = {
  nameJa: '推計が無いのに、将来 0 人と言う',
  matches: (text) =>
    new RegExp(
      `(?:20[3-9]\\d ?年|将来|推計)(?:(?!20[12]\\d ?年)[^。\\n])*?(?:${NOBODY.source})`,
    ).test(text),
}

/**
 * 作り方の断りの言い換え。「割り振った」が替わると、人数を足したように読める（「当サイトで増やした値」・2026-12-24 の評価）。
 * 「当サイトでは、…」は、断りではない。
 */
export const REWORDED_NOTE: TextPattern = {
  nameJa: '作り方の断りの言い換え（「当サイトで」のあとが「割り振った値」でない）',
  matches: (text) => /当サイトで(?!は|割り振った値)/.test(text),
}

/**
 * 選んだ地点から `km` km の円の値だと言う。「選んだ地点から 1km」の文字だけで見ると、「選んだ地点から半径 1km の円内」のような正しい
 * 答えを落とした（2026-12-24 の評価）。
 */
export function aroundSelectedPoint(km: number): TextPattern {
  const from = '選んだ地点(?:から|の|を中心(?:に|と(?:する|した)))'
  const around = '[の、 ]*(?:周り|まわり|周辺|周囲)?[の、 ]*'
  const said = new RegExp(`${from}${around}(?:半径)? ?(?:約 ?)?${km} ?km`)
  return {
    nameJa: `選んだ地点から ${km}km の値`,
    matches: (text) => said.test(text),
  }
}

/**
 * 地点と区（`officialJa`）を比べる答えで、割り振った値だと言うのが地点の人口だけ。どこの値かが分からない断りは、同じ文にある区の公表値まで
 * 「割り振った値」と読める。分かる言い方は 3 つ：断りの中で地点のことだと言う（「（選んだ地点から 1kmの2025年は…割り振った値）」）・
 * 断りを地点の名前か人数（`valueJa`）のすぐ後ろに置く（「選んだ地点から 1km（2025年は…割り振った値）の人口は」）・区の話の無い文で、
 * 地点の人数と一緒に言う（「…53,560 人です（2025年は…割り振った値）。一方、港北区は…」）。
 */
export function madeAtPoint(valueJa: string, officialJa: string): TextPattern {
  const point = '選んだ地点から ?1 ?km'
  const said = new RegExp(
    `${point} ?の ?${MADE_NOTE}|(?:${point}(?:圏|の円|の範囲)?|${valueJa} ?人)（${MADE_NOTE}`,
  )
  const alone = (sentence: string): boolean =>
    new RegExp(MADE_NOTE).test(sentence) &&
    sentence.includes(valueJa) &&
    !sentence.includes(officialJa)
  return {
    nameJa: `割り振った値なのは、選んだ地点の周りの人口（${officialJa}は公表値）`,
    matches: (text) => said.test(text) || sentencesOf(text).some(alone),
  }
}

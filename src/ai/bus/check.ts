/**
 * バスの答えを出す前の照合（純関数・2027-01-01・PR-4・`docs/transit_data.md` §12.4）。
 *
 * AI の文を、AI に渡した値（`facts.ts` の行）と照らす：すべての数字（`check-numbers.ts`）・数でない主張（`check-claims.ts`）・数え方の
 * 説明（`check-method.ts`）・使わない言葉（`words.ts`）・国の一覧表の片方だけを言うこと・渡していない路線の名前・地区の並べすぎ・書き損じ・答えの言語。
 * 1 つでも合わなければ、AI の文は出さず、書き直させるか、サーバの文に替える（`turn.ts`）。
 */

import { claimViolations } from './check-claims'
import { methodViolations } from './check-method'
import { numberViolations } from './check-numbers'
import { withLineNames } from './line-numbers'
import { givenNames, listedNames, mentionsIn, withoutNames } from './names'
import { plainText } from './text-numbers'
import { type CheckInput, type Violation } from './violation'
import { bannedWordsIn } from './words'

/** 国の届けは、「交通空白」と要モニタリング地区の両方を言う（片方だけだと、届けを言い落とす）。 */
function officialViolations(answer: string): Violation[] {
  const text = plainText(answer)
  const gap = /交通空白」?(?:地区)?(?:は|が|：|:)[^。]{0,12}\d+ ?地区/.test(text)
  const watch = /要モニタリング(?:地区)?(?:は|が|：|:)[^。]{0,12}\d+ ?地区/.test(text)
  return gap === watch
    ? []
    : [{ kind: 'official', detail: gap ? '交通空白だけ' : '要モニタリングだけ' }]
}

/** かぎかっこの中の、路線の名前らしいもの。 */
const LINE_LIKE = /「([^「」]{1,40}(?:線|系統|ルート|コース|号|便|バス))」/g

/** 渡した値にも質問にも無い路線の名前。 */
function nameViolations({ answer, question, facts }: CheckInput): Violation[] {
  const texts = [question, ...facts.map(({ textJa }) => textJa)].map(plainText)
  const known = [...texts, ...givenNames(facts)].join('\n')
  return [...plainText(answer).matchAll(LINE_LIKE)]
    .map(([, name = '']) => name)
    .filter((name) => !known.includes(name))
    .map((name) => ({ kind: 'name', detail: name }))
}

/** 文の中に並べてよい地区の数の上限（多いと読まれず、一部だけを全部のように見せる。全部は表とコピーと CSV にある）。 */
const DISTRICTS_IN_TEXT = 6
/** 路線の数の上限。「ここに来るバスは？」には、路線を並べるのが答えなので、地区より多くてよい。 */
const LINES_IN_TEXT = 15

/** 「・」でつないだ長い列挙（データに無いものの一覧を、丸ごと写した答えがあった）。 */
const LONG_LIST = /(?:[^。・\n]{1,20}・){7,}/

/** 渡した名前と、かぎかっこの中を除いた文（「・」の入った名前〔「宮若市・宗像市」「千21・千22・千23」〕を、列挙と取り違えない）。 */
function besidesNames(text: string, facts: CheckInput['facts']): string {
  return givenNames(facts)
    .sort((a, b) => b.length - a.length)
    .reduce((rest, name) => rest.replaceAll(name, ''), text.replaceAll(/「[^」]*」/g, ''))
}

/** 地区か路線を並べすぎていないか・長い列挙になっていないか。 */
function lengthViolations({ answer, facts }: CheckInput): Violation[] {
  const text = plainText(answer)
  const lines = new Set(listedNames(facts, 'lines'))
  const names = facts.flatMap(({ subjectJa }) => (subjectJa === null ? [] : [plainText(subjectJa)]))
  const listed = [...new Set(mentionsIn(text, names).map(({ nameJa }) => nameJa))]
  const lineCount = listed.filter((name) => lines.has(name)).length
  return lineCount > LINES_IN_TEXT ||
    listed.length - lineCount > DISTRICTS_IN_TEXT ||
    LONG_LIST.test(besidesNames(text, facts))
    ? [{ kind: 'long', detail: String(listed.length) }]
    : []
}

/** 答えの下の表や図のことを言う言葉。 */
const SAYS_PANEL =
  /(?:下|画面)の(?:下の)?(?:表|一覧|グラフ|図)|(?:表|グラフ)(?:に|を)(?:並|載|出|ご覧|示)|table below|chart below/i

/** 出していない表や図のことを言っていないか。 */
function panelViolations({ answer, hasPanel }: CheckInput): Violation[] {
  const said = SAYS_PANEL.exec(plainText(answer))?.[0]
  return hasPanel === false && said !== undefined ? [{ kind: 'panel', detail: said }] : []
}

/** 書き損じ：助詞が 2 つ続く（「国勢調査をのもとに」「並べたときにがいちばん」）・「5 つに分かりました」・字が落ちる（「本数がちばん多い」）・手本の目印が残る（「◯ 人」）。軽いモデルが、ときどき書く。 */
const GLITCH =
  /をの(?!り)|をが|がを|[きりいた]にが(?=[いも一-龠])|はを(?!り)|のの|をを|がが(?=[一-龠])|つに分か(?:り|っ)|(?<!い)ちばん|[◯○〇]|聞かれたこと/

/** 書き損じと、使わない言葉。名前の中の言葉（「しののめ号」「廃止代替路線」）は、渡した名前なので見ない。 */
function wordingViolations({ answer, question, facts, language }: CheckInput): Violation[] {
  const text = withoutNames(plainText(answer), givenNames(facts))
  const glitch = language === 'ja' ? GLITCH.exec(text) : null
  return [
    ...bannedWordsIn(text, plainText(question)).map((detail): Violation => ({
      kind: 'word',
      detail,
    })),
    ...(glitch === null ? [] : [{ kind: 'glitch', detail: glitch[0] } as const]),
  ]
}

/** 「このデータでは分かりません。」だけの答え。 */
const BARE =
  /^(?:申し訳(?:ありません|ございません)(?:が|。)?、?)?(?:(?:それ|その(?:こと|質問)|ご質問)(?:は|について(?:は)?)、?)?(?:(?:この|こちらの)?(?:データ|アプリ|数字|数)(?:だけ)?(?:では|には|からは)、?)?(?:分かりません|わかりません|お答えできません|ありません|入っていません)。?$/
const BARE_EN =
  /^(?:sorry,? )?(?:this|that|it)(?: information)? is(?: not|n't) (?:available|included|known)(?: (?:in|from) (?:the|this) data)?\.?$/i

/** 「分かりません」だけの答え（聞いた人に、何も渡さない）。 */
function bareViolations({ answer }: CheckInput): Violation[] {
  const text = plainText(answer).trim()
  return BARE.test(text) || BARE_EN.test(text) ? [{ kind: 'bare', detail: text }] : []
}

const KANA = /[ぁ-んァ-ヶ]/g
const LATIN = /[A-Za-z]/g

/** 質問の言語で答えているか（英語の質問に、日本語で答えない。名前の漢字とかなは入ってよい）。 */
function languageViolations({ answer, language }: CheckInput): Violation[] {
  const [kana, latin] = [KANA, LATIN].map((pattern) => answer.match(pattern)?.length ?? 0)
  const isJapanese = (kana ?? 0) * 2 >= (latin ?? 0)
  return isJapanese === (language === 'ja') ? [] : [{ kind: 'language', detail: language }]
}

/** 選んでいる場所を指す言葉。 */
const HERE = /ここ|この(?:駅|場所|地点|近く|辺り?|あたり|へん)/g

/** 照らす前に読み替える：番号や呼び名で言った路線を、渡した名前に。「ここ」を、選んでいる場所の名前に。 */
function readable(given: CheckInput): CheckInput {
  const { hereJa, facts } = given
  const answer = withLineNames(given.answer, facts)
  return { ...given, answer: hereJa === undefined ? answer : answer.replaceAll(HERE, hereJa) }
}

/** 答えを照らす。合わないことが無ければ空。 */
export function checkAnswer(given: CheckInput): Violation[] {
  if (given.answer.trim() === '') return [{ kind: 'empty', detail: '' }]
  const input = readable(given)
  return [
    ...numberViolations(input),
    ...claimViolations(input),
    ...methodViolations(input.answer),
    ...wordingViolations(input),
    ...officialViolations(input.answer),
    ...nameViolations(input),
    ...lengthViolations(input),
    ...bareViolations(input),
    ...panelViolations(input),
    ...languageViolations(input),
  ]
}

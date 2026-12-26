/**
 * 駅の検索の言葉から、会社名を読み分ける（純関数・2026-12-25・`docs/261001_fix_user_feedback_ui.md` §6.9.4）。
 *
 * 登録名は「東京」「大阪梅田」で、会社名は入っていないので、「JR東京」「阪急梅田」と打っても駅が見つからなかった。
 * 会社の言い方は、会社・路線の指定と同じ索引（`match.ts` の `NameIndex`）で読む。それに、駅の検索だけで使う言い方（`aliases.ts` の
 * `STATION_COMPANY_WORDS`：「地下鉄」「メトロ」「京都市営」…・合併した会社・かなで打った会社名）を足す。
 *
 * - 頭に付いた会社名（「JR東京」「阪急電車 梅田」「京王線新宿」「JRの新宿駅」）・後ろに空けて書いた会社名（「梅田 阪急」）・
 *   括弧の中の会社名（「尼崎(阪神)」＝検索の一覧と同じ書き方）
 * - 頭の会社名は 1 つに決まらないことがある（「JR東海大学前」は、JR東海の「大学前」とも、JR の「東海大学前」とも読める）。
 *   駅名を長く読む順に全部返し、駅が見つかる読み方を呼び手（`station-search.ts`）が選ぶ
 * - 市と都の名前そのまま（「名古屋市」「東京都」＝S12 では会社名）は、会社名として読まない。住所や施設の名前の頭なので、
 *   読むと「名古屋市役所」に「瑞穂区役所」を出す。会社としては「名古屋市営地下鉄」「都営」と書く
 */

import { COMPANY_READINGS, MERGED_COMPANIES, STATION_COMPANY_WORDS } from './aliases'
import { operatorsOfKey, type NameIndex } from './match'
import { nameKey } from './names'

/** 会社名と駅名に分けた読み方 1 つ。 */
export type CompanyReading = {
  /** 会社の言い方（打ったとおり・「JR」）。 */
  readonly company: string
  /** その会社（S12 の会社名・「JR」「地下鉄」は複数）。 */
  readonly operators: readonly string[]
  /** その会社の言い方の鍵の全部（「京成電鉄 成田」と打っても、駅名の「京成成田」に会社名が入っていると分かるように）。 */
  readonly nameKeys: readonly string[]
  /** その会社の言い方の読み（「京成うえの」から、駅名に会社名が入っている京成上野〔けいせいうえの〕を探すのに使う）。 */
  readonly spokenNames: readonly string[]
  /** 会社名を外した残り（打ったとおり・「東京」「新宿駅」）。 */
  readonly station: string
}

/** 駅の検索だけで使う会社の言い方の鍵 → S12 の会社名。 */
const STATION_COMPANIES: ReadonlyMap<string, readonly string[]> = new Map(
  Object.entries(STATION_COMPANY_WORDS).map(([word, operators]) => [nameKey(word), operators]),
)

/** 市と都の名前そのまま。 */
const MUNICIPALITY = /[市都]$/u

/** データの年のあとで合併した会社も足す（京成 → 京成と新京成）。 */
function withMerged(operators: readonly string[]): readonly string[] {
  return operators.flatMap((operator) => [operator, ...(MERGED_COMPANIES[operator] ?? [])])
}

/** 会社の言い方の鍵 → S12 の会社名（「富士急行線」「阪急電車」も。会社の言い方でなければ空）。 */
function operatorsOf(key: string, index: NameIndex): readonly string[] {
  if (MUNICIPALITY.test(key)) return []
  const forStations = operatorsOfKey(key, { operatorKeys: STATION_COMPANIES })
  return withMerged(forStations ?? operatorsOfKey(key, index) ?? [])
}

/** その会社を指す言い方の鍵（JR東日本なら「JR」も：駅名の「JR◯◯」に、会社名が入っていると分かるように）。 */
function nameKeysOf(operators: readonly string[], index: NameIndex): readonly string[] {
  return [...index.operatorKeys, ...STATION_COMPANIES]
    .filter(([, targets]) => targets.some((target) => operators.includes(target)))
    .map(([key]) => key)
}

/** その会社の言い方の読み（`COMPANY_READINGS`）。 */
function spokenNamesOf(operators: readonly string[], index: NameIndex): readonly string[] {
  return Object.entries(COMPANY_READINGS)
    .filter(([, word]) =>
      operatorsOf(nameKey(word), index).some((each) => operators.includes(each)),
    )
    .map(([reading]) => reading)
}

/** 会社の言い方・その会社・駅名をまとめる。 */
function readingOf(
  company: string,
  operators: readonly string[],
  station: string,
  index: NameIndex,
): CompanyReading {
  const nameKeys = nameKeysOf(operators, index)
  return { company, operators, nameKeys, spokenNames: spokenNamesOf(operators, index), station }
}

/** 「尼崎(阪神)」「梅田 阪急」の、駅名と、括弧の中・空けた後ろ。 */
const COMPANY_AFTER: readonly RegExp[] = [/^(.+?)\s*[(（]([^()（）]+)[)）]\s*$/u, /^(.+)\s+(\S+)$/u]

function readingsAfter(q: string, index: NameIndex): CompanyReading[] {
  return COMPANY_AFTER.flatMap((form) => {
    const [, station, company] = q.match(form) ?? []
    if (station === undefined || company === undefined) return []
    const operators = operatorsOf(nameKey(company), index)
    return operators.length > 0 ? [readingOf(company, operators, station.trim(), index)] : []
  })
}

/** 頭から、鍵が会社名になるところまで（打ったとおりの字）と、その残り。 */
function splitAfter(q: string, companyKey: string): readonly [string, string] | null {
  const chars = [...q]
  const end = chars.findIndex((_, i) => nameKey(chars.slice(0, i + 1).join('')) === companyKey)
  return end < 0 ? null : [chars.slice(0, end + 1).join(''), chars.slice(end + 1).join('')]
}

/** 会社名のすぐあとの「線」「電車」（「京王線新宿」「阪急電車 梅田」）と、間に置いた空白・中黒。 */
const JOINT = /^[\s・]*(?:線|電車)?[\s・]*/u

/** 会社名のあとの駅名。「の」で始まれば、外した形も（「JRの新宿」。「JRのしろ」＝能代は、外さない形で見つかる）。 */
function stationsAfter(rest: string): readonly string[] {
  const station = rest.replace(JOINT, '').trim()
  return station.startsWith('の') ? [station, station.slice(1).trim()] : [station]
}

/** `spelled`（会社の言い方の鍵・かなで打った会社名の鍵）で始まる言葉を、`companyKey` の会社と、残りの駅名に分ける。 */
function readingsWith(
  q: string,
  spelled: string,
  companyKey: string,
  index: NameIndex,
): CompanyReading[] {
  const [company, rest] = splitAfter(q, spelled) ?? []
  if (company === undefined || rest === undefined) return []
  const operators = operatorsOf(companyKey, index)
  return stationsAfter(rest).map((station) => readingOf(company.trim(), operators, station, index))
}

/** 頭に付いた会社名の読み方（会社名の短い順＝駅名を長く読む順）。「山陽線」も会社の言い方なら、「山陽」＋「線」とは読まない。 */
function readingsBefore(q: string, index: NameIndex): CompanyReading[] {
  const key = nameKey(q)
  return [...new Set([...STATION_COMPANIES.keys(), ...index.operatorPrefixKeys])]
    .filter((companyKey) => key.startsWith(companyKey) && !MUNICIPALITY.test(companyKey))
    .filter((companyKey, _, matched) => !matched.includes(`${companyKey}線`))
    .sort((a, b) => a.length - b.length)
    .flatMap((companyKey) => readingsWith(q, companyKey, companyKey, index))
}

/** 駅名が残っているか（会社名だけ・「駅」だけは、駅を指さない）。 */
function namesStation({ station }: CompanyReading): boolean {
  return station.replace(/[駅驛]$/u, '') !== ''
}

/** 会社名と駅名に分けた読み方（会社名が付いていなければ空）。 */
export function companyReadings(q: string, index: NameIndex): CompanyReading[] {
  return [...readingsAfter(q, index), ...readingsBefore(q, index)].filter(namesStation)
}

/**
 * かなで続けて打った言葉（「はんきゅううめだ」）の、会社名と駅名に分けた読み方。駅名の読みと取り違えないように、打ったとおりでは
 * 見つからないときだけ使う（「けいきゅうかわさき」は京急川崎駅の読みそのもの）。
 */
export function spokenCompanyReadings(q: string, index: NameIndex): CompanyReading[] {
  return Object.entries(COMPANY_READINGS)
    .flatMap(([reading, word]) => readingsWith(q, nameKey(reading), nameKey(word), index))
    .filter(namesStation)
}

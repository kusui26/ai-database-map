/**
 * 質問の言葉から、地区の条件を、決まりで読む（純関数・2027-01-01・PR-4）。**AI が止まっているときだけ**使う（`fallback.ts`）。
 *
 * 読める言い方は少しだけ（平日の本数・日曜・75 歳以上・人の数・上からいくつ）。画面に出す例（`chat/busExample.ts`）は、どれも読める。
 * **読めない言葉が 1 つでも残れば、何も読まない**——「平日 5 本以下で、病院に近い地区」から「平日 5 本以下」だけを読んで一覧を出すと、
 * 聞かれた条件の全部で絞ったように見える。
 */

import { type DistrictQuery } from '@/shared/transit'

type Reading = {
  readonly pattern: RegExp
  readonly read: (value: number) => DistrictQuery
}

const PERCENT_PER_TENTH = 10
const HALF_PERCENT = 50

/** 条件の言い方（空白を外した形）。 */
const READINGS: readonly Reading[] = [
  {
    pattern: /平日(?:の本数)?[がは]?(?:片道)?(\d+)本以下/,
    read: (maxTrips) => ({ maxTrips }),
  },
  {
    pattern: /平日(?:の本数)?[がは]?(?:片道)?(\d+)本以上/,
    read: (minTrips) => ({ minTrips }),
  },
  { pattern: /日曜日?[にはも]?(?:バスが)?(?:1本も)?来ない/, read: () => ({ sunday: 'none' }) },
  { pattern: /日曜日?[もにはが](?:バスが)?来る/, read: () => ({ sunday: 'some' }) },
  {
    pattern: /75歳以上(?:の割合|の人)?が半分以上/,
    read: () => ({ minOver75: HALF_PERCENT }),
  },
  {
    pattern: /75歳以上(?:の割合|の人)?が(\d+)%以上/,
    read: (minOver75) => ({ minOver75 }),
  },
  {
    pattern: /75歳以上(?:の割合|の人)?が(\d+)割以上/,
    read: (tenths) => ({ minOver75: tenths * PERCENT_PER_TENTH }),
  },
  { pattern: /(?:人口が|人が)?(\d+)人以上(?:が?住む)?/, read: (minPeople) => ({ minPeople }) },
  { pattern: /(?:人口が|人が)?(\d+)人以下(?:が?住む)?/, read: (maxPeople) => ({ maxPeople }) },
  {
    pattern: /(?:人口が|人が)?(\d+)人未満(?:が?住む)?/,
    read: (people) => ({ maxPeople: people - 1 }),
  },
  {
    pattern: /(?:人の多い(?:順[にで]?)?)?(?:上位|上から)?(\d+)(?:地区|つ|か所)/,
    read: (limit) => ({ limit }),
  },
]

/** 条件ではない言葉（頼み方・助詞）。 */
const FILLERS =
  /国の調査(?:の下調べ用)?に|このまち|候補|地区|場所|所|一覧|リスト|下書き|作って|つくって|出して|見せて|教えて|絞って|ください|だけ|[のをがはにでとも、。?!]/g

/** 読み進めた結果（残りの言葉と、読めた条件）。 */
type Progress = { readonly rest: string; readonly query: DistrictQuery }

function readOne({ rest, query }: Progress, { pattern, read }: Reading): Progress {
  const found = pattern.exec(rest)
  if (found === null) return { rest, query }
  return {
    rest: rest.replace(found[0], ''),
    query: { ...query, ...read(Number(found[1] ?? 0)) },
  }
}

/** 空白と、数の中の区切りを外す（「1,000 人以上」→「1000人以上」）。 */
function compact(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/\s+/g, '')
    .replace(/(?<=\d),(?=\d{3})/g, '')
}

/** 質問 → 条件（条件を言っていなければ空）。読めない言葉が残れば null。`names` は、質問の中のまちの名前（先に外す）。 */
export function spokenQueryOf(question: string, names: readonly string[]): DistrictQuery | null {
  const text = names.reduce((rest, name) => rest.replaceAll(name, ''), compact(question))
  const { rest, query } = READINGS.reduce(readOne, { rest: text, query: {} })
  return rest.replace(FILLERS, '') === '' ? query : null
}

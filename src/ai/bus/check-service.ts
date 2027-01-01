/**
 * バスの答えの中の、どの路線が来るか・日曜に来るかが、渡した値と逆でないか（純関数・2027-01-01・PR-4・`docs/transit_data.md` §12.4）。
 *
 * - **その地区に来ない路線**：「中浜に来るのは窪津線」（来るのは足摺線）
 * - **場所によって違う路線の来る地区を、1 つの路線だけと言う**：「足摺岬に来るのは足摺線だけ」（窪津線の来る所もある）
 * - **日曜に来る・来ない**：地区（日曜に 8 本来る中浜を「日曜に来ません」）・路線（土日は来ない六合南線を「日曜も来ます」）・まちの全体。
 *   所によって違う・時刻表が無い・値を渡していないなら、どちらも言い切れない
 */

import { type FactLine, type Service, type Sunday } from './facts'
import { type Named, namedIn, townsIn } from './names'
import { plainText } from './text-numbers'
import { type Violation } from './violation'

/** 地区 → 来る路線と、日曜に来るか。同じ地区の行が 2 つ以上あれば合わせる。 */
type Services = ReadonlyMap<string, Service>

function mergedWith(before: Service | undefined, service: Service): Service {
  if (before === undefined) return service
  return {
    ...before,
    lines: [...before.lines, ...service.lines],
    sunday: before.sunday === 'unknown' ? service.sunday : before.sunday,
  }
}

/** 来る路線の名前の全部（書き方の違いもふくむ）。 */
function namesOfLines({ lines }: Service): string[] {
  return lines.flatMap(({ namesJa }) => namesJa.map(plainText))
}

function servicesIn(facts: readonly FactLine[]): Services {
  return facts.reduce<Map<string, Service>>((found, { subjectJa, service }) => {
    if (subjectJa === null || service?.of !== 'district') return found
    const name = plainText(subjectJa)
    return found.set(name, mergedWith(found.get(name), service))
  }, new Map())
}

// --- 地区と路線の組 ----------------------------------------------------------------------------

/** 路線の名前のあとで、その路線のことを打ち消している（「足摺線は来ません」「窪津線以外」）。 */
const DENIED =
  /^[」』]?(?:は|が|も)?[^。、]{0,6}(?:来ない|来ません|通らない|通りません|ではな|以外)/

type Pair = { readonly district: string; readonly line: string }

/**
 * 文の中で、地区と一緒に言っている路線：地区のあと、次の地区までに出てくる路線。どの地区のあとにも無ければ、文のはじめの 1 路線を、全部の
 * 地区に付ける（「足摺線だけが来るのは、中浜と松尾です」）。
 */
function pairsIn(named: readonly Named[]): Pair[] {
  const following = named.flatMap(({ kind, nameJa }, index) => {
    const district = named.slice(0, index).findLast((each) => each.kind === 'district')
    return kind === 'line' && district !== undefined
      ? [{ district: district.nameJa, line: nameJa }]
      : []
  })
  if (following.length > 0) return following
  const [line, ...others] = new Set(
    named.filter((each) => each.kind === 'line').map((each) => each.nameJa),
  )
  if (line === undefined || others.length > 0) return []
  return named
    .filter(({ kind }) => kind === 'district')
    .map(({ nameJa }) => ({ district: nameJa, line }))
}

/** 路線の名前のすぐあとで、「だけ」と言っている。 */
const ONLY = /^[」』]?の?だけ/
/** 一部の所のことだと分かる言葉。 */
const PARTLY = /所(?:が|も|に|は|の)|場所によ|どれか|うち|一部|割合|人(?:が|は|も)|%/

/** 「だけ」と言っている文なら、ほかの路線の来る所もある地区。 */
function notOnly(
  sentence: string,
  named: readonly Named[],
  pairs: readonly Pair[],
  services: Services,
): string[] {
  const saysOnly = named.some(({ kind, end }) => kind === 'line' && ONLY.test(sentence.slice(end)))
  if (!saysOnly || PARTLY.test(sentence)) return []
  const districts = [...new Set(pairs.map(({ district }) => district))]
  return districts.filter((name) => {
    const said = pairs.filter(({ district }) => district === name).map(({ line }) => line)
    const lines = services.get(name)?.lines ?? []
    return lines.some(({ namesJa }) => !namesJa.some((each) => said.includes(plainText(each))))
  })
}

function lineViolations(
  sentence: string,
  facts: readonly FactLine[],
  services: Services,
): Violation[] {
  const named = namedIn(sentence, facts).filter(
    ({ kind, end }) => kind === 'district' || !DENIED.test(sentence.slice(end)),
  )
  const pairs = pairsIn(named)
  const missing = pairs.filter(({ district, line }) => {
    const service = services.get(district)
    return service !== undefined && !namesOfLines(service).includes(line)
  })
  const wrong = new Set(missing.map(({ district }) => district))
  const partly = notOnly(sentence, named, pairs, services).filter(
    (district) => !wrong.has(district),
  )
  return [
    ...missing.map(({ district, line }) => `${district}に来る「${line}」`),
    ...partly.map((district) => `${district}に来るのは…だけ`),
  ].map((detail): Violation => ({ kind: 'line', detail }))
}

// --- 日曜に来る・来ない --------------------------------------------------------------------------

const NO_SUNDAY =
  /日曜日?(?:に|は|には|にも)?[^。、]{0,10}(?:来ない|来ません|走らない|走りません|運休)/
/** 日曜も来る、という言い方（「毎日 5 本来ます」も）。 */
const SUNDAY_COMES =
  /(?:日曜日?(?:に|は|には|も|にも)|毎日)[^。、]{0,12}(?:来ます|走ります|来ている|走っている)/

/** 「来ないかどうかは分かりません」（言い切っていない）。 */
const UNSURE = /かどうか|分か(?:りません|らない)|わか(?:りません|らない)/

/** 節が言い切っていること：日曜に来る（true）・来ない（false）・言い切っていない（null）。 */
function saysSunday(clause: string): boolean | null {
  if (UNSURE.test(clause)) return null
  if (NO_SUNDAY.test(clause)) return false
  return SUNDAY_COMES.test(clause) ? true : null
}

/** 渡した値から言えないことか。一部の所のことだと言っていれば、全部の所で逆のときだけ。 */
function isWrong(comes: boolean, sunday: Sunday | undefined, isPartly: boolean): boolean {
  const [said, opposite] = comes ? ['comes', 'none'] : ['none', 'comes']
  return isPartly ? sunday === opposite : sunday !== said
}

/** 節の中の名前。無ければ、その前の節の名前（「中浜は、日曜も来ます」）。 */
function namesBefore(clauses: readonly (readonly string[])[], index: number): readonly string[] {
  return clauses.slice(0, index + 1).findLast((each) => each.length > 0) ?? []
}

/** 名前（地区か路線）ごとの、日曜の言い切りが値と逆のもの。 */
function sundayViolations(
  sentence: string,
  facts: readonly FactLine[],
  kind: Named['kind'],
  sundayOf: (nameJa: string) => Sunday | undefined,
): Violation[] {
  const clauses = sentence.split('、')
  const names = clauses.map((clause) =>
    namedIn(clause, facts).flatMap((each) => (each.kind === kind ? [each.nameJa] : [])),
  )
  return clauses.flatMap((clause, index) => {
    const comes = saysSunday(clause)
    if (comes === null) return []
    return namesBefore(names, index)
      .filter((name) => isWrong(comes, sundayOf(name), PARTLY.test(sentence)))
      .map((name): Violation => ({ kind: 'service', detail: `${name}：${clause}` }))
  })
}

/** 路線が日曜に来るか（路線の行と、地区の行から）。来ると分かる所が 1 つでもあれば、来る。値を渡していなければ undefined。 */
function sundayOfLine(facts: readonly FactLine[], nameJa: string): Sunday | undefined {
  const known = facts
    .flatMap(({ service }) => service?.lines ?? [])
    .filter(({ namesJa }) => namesJa.map(plainText).includes(nameJa))
    .map(({ sunday }) => sunday)
  return known.find((each) => each === 'comes') ?? known[0]
}

/** まち全体のこととして、日曜に来ない・来ると言い切っている文（「来ない所があります」は言い切りではない）。 */
const TOWN_NO_SUNDAY = /日曜日?(?:に|は|には|にも)?\s*(?:バスが|バスは|1 ?本も)?\s*来ません/
const TOWN_SUNDAY = /(?:日曜日?(?:に|は|には|も|にも)|毎日)[^。、]{0,8}来ます/

/** まち全体のことを、日曜に来る・来ないと言い切って、値と違うもの（まちが 2 つ以上なら、どのまちの話か決められないので見ない）。 */
function townSundayViolations(sentence: string, facts: readonly FactLine[]): Violation[] {
  const sunday = facts.find(({ service }) => service?.of === 'town')?.service?.sunday
  if (sunday === undefined || townsIn(facts).length > 0 || PARTLY.test(sentence)) return []
  const isWrongFor = (comes: boolean): boolean => isWrong(comes, sunday, false)
  const denied = TOWN_NO_SUNDAY.test(sentence) && isWrongFor(false)
  const claimed = TOWN_SUNDAY.test(sentence) && isWrongFor(true)
  return denied || claimed ? [{ kind: 'service', detail: sentence }] : []
}

/** 絞った条件の言葉（「条件（日曜に 1 本も来ない）には合いません」）。主張ではないので、読まない。 */
const CONDITION = /条件\([^)]*\)/g

/** 来る路線と、日曜に来るかについての、渡した値からは言えない主張。 */
export function serviceViolations(said: string, facts: readonly FactLine[]): Violation[] {
  const sentence = said.replace(CONDITION, '条件')
  const services = servicesIn(facts)
  const kinds = new Set(namedIn(sentence, facts).map(({ kind }) => kind))
  const sunday = kinds.has('district')
    ? sundayViolations(sentence, facts, 'district', (name) => services.get(name)?.sunday)
    : kinds.has('line')
      ? sundayViolations(sentence, facts, 'line', (name) => sundayOfLine(facts, name))
      : townSundayViolations(sentence, facts)
  return [...lineViolations(sentence, facts, services), ...sunday]
}

/**
 * 質問に合わせた、答えの手本を用意する（2027-01-01・PR-4）。どのまちのことかを決めて、`topics.ts` に渡す。
 *
 * まちが 2 つ以上・都道府県・同じ名前のいくつものまちなら、手本は作らない（1 つのまちの数を、全部のことのように言わせない）。
 */

import { placeNamesIn } from '@/domain/transit/place'
import { municipalityRows } from '@/domain/transit/search'
import { type TransitMunicipality, type TransitNation } from '@/shared/transit'
import { askedPlaceOf } from './asked-place'
import { type Hints, NO_HINTS, topicHints } from './topics'

/** 文章を書いてと頼んでいるか（「3 行でまとめて」「要望書の文章」「読み上げる用に」）。候補の一覧の下書きとは別。 */
export const WRITING = /まとめて|要約|文章|原稿|読み上げ|要望書|スピーチ|summar|write/i

/** 先の年を聞いているか（調べさせると、2025 年との比べと、年ごとの図が付く）。 */
export const ABOUT_FUTURE = /20[345]\d|将来|この先|これから|今後|何年後|年後/

/** まちの中の、場所や路線を聞いているか（「どのへん？」「足ずり線がなくなったら」「5系統は？」「八千代座の周りは？」）。 */
export const ABOUT_DETAIL =
  /どのへん|どのあたり|どの地区|どこの地区|[^路沿幹直支電]線|系統|(?<!こ|そ|駅|この|その|駅の)(?:の|、)?(?:周り|まわり|周辺|辺り|あたり|方面|ほう)(?:は|の|に|って|で|も)/

/**
 * 地区を挙げてほしいと聞いているか（「一番バスが少ない地区は？」「75 歳以上の人数を地区ごとに」「離れた住宅地」「1 日 3 本しか来ない所」）。
 * 「地区って何？」は違う。
 */
export const ABOUT_DISTRICTS =
  /\d ?本(?:以下|以上|未満|しか|だけ)[^。?]{0,6}(?:所|ところ|場所)|(?:地区|集落|住宅地|町内)(?:は|を|が|で|と|ごと|別|に|の?(?:名前|一覧)|、|[?。！!]|$)(?!何|なに)/

/** 地区か路線の名前のはじめ（「川根町笹間上」の「川根」・「大字」は外す）が、質問に出てくるか。 */
const NAME_HEAD_CHARS = 2
export function namesDetail(question: string, names: readonly string[]): boolean {
  const heads = names.map((name) => name.replace(/^大?字/, '').slice(0, NAME_HEAD_CHARS))
  return heads.some((head) => head.length === NAME_HEAD_CHARS && question.includes(head))
}

/** 路線を、番号か名前で言っている。 */
const LINE_NAMED = /[^路沿幹直支電]線|系統|\d ?番/

/** 「このまち」と、全国の値。 */
export type HintValues = {
  readonly town: TransitMunicipality | null
  readonly nation: TransitNation
  /** 地図で、駅か地点を選んでいるか（「日曜も来る？」は、その場所のこと）。 */
  readonly hasSpot: boolean
}

/** 聞かれているまち。名前が出てこなければ「このまち」（開いていなければ、全国の話なので null）。1 つに決まらなければ undefined。 */
async function askedTown(
  names: readonly string[],
  open: TransitMunicipality | null,
): Promise<TransitMunicipality | null | undefined> {
  const [name, ...others] = names
  if (name === undefined) return open
  if (others.length > 0) return undefined
  const place = await askedPlaceOf(name, open?.code ?? null)
  return place.kind === 'town' ? place.town.municipality : undefined
}

/** 質問への、答えの手本（無ければ空）。 */
export async function hintsFor(
  question: string,
  { town, nation, hasSpot }: HintValues,
): Promise<Hints> {
  const text = question.normalize('NFKC')
  if (WRITING.test(text)) return NO_HINTS
  const names = placeNamesIn(text, await municipalityRows())
  const asked = await askedTown(names, town)
  if (asked === undefined) return NO_HINTS
  const rest = names.reduce((left, name) => left.replaceAll(name, '／'), text)
  const known = [...(asked?.districts ?? []), ...(asked?.lines ?? [])].map(({ nameJa }) => nameJa)
  const isDetail = hasSpot || LINE_NAMED.test(rest) || namesDetail(rest, known)
  return topicHints(text, { town: asked, nation }, isDetail)
}

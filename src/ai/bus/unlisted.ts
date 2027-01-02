/**
 * 一覧にも、住所の町や駅にも無い名前で、地区を聞かれたとき、AI に渡す値（2027-01-02・PR-4・`docs/transit_data.md` §12.3。本当にある町や駅なら
 * `elsewhere.ts` が答える）。
 *
 * - **地域の呼び名**（「甑島」「五箇山」。一覧にあるのは「上甑町中甑」「下甑町手打」のような町丁目の名前）：本当の名前の一覧を見せて、当たるもの
 *   を選ばせ、もう一度調べさせる（何という名前で調べたかは、`asked-names.ts` が答えに添える）
 * - **施設や店**：場所はデータに無いので、一覧を見せない——見せると、覚えていることで、近くの町を選ぶ
 */

import { districtNamed } from '@/domain/transit/district-conditions'
import { type DistrictQuery, type TransitMunicipality } from '@/shared/transit'
import { type FactLine, generalFacts } from './facts'

/** 施設や店の名前らしい言葉。 */
const FACILITY =
  /駅|病院|医院|クリニック|学校|[高中小大]学|高校|保育|幼稚園|役所|役場|支所|公園|公民館|センター|ホール|図書館|体育館|会館|スーパー|モール|イオン|アウトレット|店|ホテル|旅館|温泉|空港|港$|城$|寺$|神社|工場|の里|パーク|ランド|館$/

/** 一覧を見せたときの、道具の返り値の使い方。 */
export const PICK_NAMES_JA =
  '聞かれた名前の地区は、一覧にありません。聞かれたのが島・旧町村・地域の呼び名で、factsJa の「地区の名前（のはじめ）の全部」の中に、そこに当たるものがあると分かるなら、**答える前に、当たる名前の全部を districts に入れて、getBusMunicipality をもう一度使う**。当たるものが無いか、分からなければ、districts を入れずに show を overview にして使い、はじめの answerJa の文で答える（当てずっぽうの名前は入れない）。'

type Listed = Pick<TransitMunicipality, 'districts'>

/** 一覧に、その名前の付く地区があるか。 */
export function isListedIn({ districts }: Listed, part: string): boolean {
  return districts.some(({ nameJa }) => districtNamed(nameJa, part))
}

/** 聞かれた名前のうち、一覧に当たる地区が 1 つも無いもの。 */
function missingNames(listed: Listed, { districts: asked = [] }: DistrictQuery): readonly string[] {
  return asked.filter((part) => !isListedIn(listed, part))
}

/** 合併する前の町や村の名前が頭に付いた地区（「上甑町平良」「川根町笹間上」）の、町や村の名前まで。 */
const OLD_TOWN = /^.{1,6}?[町村](?=.)/
function headOf(nameJa: string): string {
  return OLD_TOWN.exec(nameJa)?.[0] ?? nameJa
}

/**
 * 聞かれた名前の地区が 1 つも無いとき、一覧にある地区の名前（当たる地区があるか、施設の名前なら空）。**旧町村の名前は 1 つにまとめる**——
 * 「上甑町平良」「上甑町中甑」…と全部並べると、AI が選び落とし、島の半分の人数を、全部のように答えた。
 */
export function unlistedFacts(
  municipality: Pick<TransitMunicipality, 'districts'>,
  query: DistrictQuery,
): FactLine[] {
  const { districts: asked = [] } = query
  const isMissing = asked.length > 0 && missingNames(municipality, query).length === asked.length
  const names = [...new Set(municipality.districts.map(({ nameJa }) => headOf(nameJa)))]
  return !isMissing || names.length === 0 || asked.some((part) => FACILITY.test(part))
    ? []
    : generalFacts([`この一覧にある地区の名前（のはじめ）の全部：${names.join('・')}`])
}

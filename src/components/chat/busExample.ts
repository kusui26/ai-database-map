/**
 * バスの画面のチャットの、自分の言葉で聞くときの例（純関数・2027-01-01・PR-4）。条件をつけて頼めることを見せる——これは AI が読む。
 *
 * **そのまちで答えのある条件を選ぶ。** 時刻表の公開されていないまち（674）で「平日 5 本以下」を勧めると、「見つかりませんでした」になる。
 */

import { fewestTripsOf } from '@/domain/transit/district-order'
import { type TransitDistrict } from '@/shared/transit'

/** 例の条件の境。 */
const FEW_TRIPS = 5
const HALF_PERCENT = 50
const PERCENT = 100

/** 全国の画面の例（日曜に来ない地区が、いくつかあるまち）。 */
export const NATION_EXAMPLE_JA = '島田市で、日曜に来ない地区は？'

function hasFewTrips(district: TransitDistrict): boolean {
  const trips = fewestTripsOf(district)
  return trips !== null && trips <= FEW_TRIPS
}

/** まちの例。本数の少ない地区が無ければ 75 歳以上、それも無ければ数で絞る。 */
export function townExampleJa(districts: readonly TransitDistrict[]): string {
  if (districts.some(hasFewTrips)) {
    return `平日 ${FEW_TRIPS} 本以下の地区だけで、候補の一覧を作って`
  }
  return districts.some(({ over75 }) => Math.round(over75.share * PERCENT) >= HALF_PERCENT)
    ? '75 歳以上が半分以上の地区だけで、候補の一覧を作って'
    : '人の多い順に 5 地区だけで、候補の一覧を作って'
}

import { type DistrictsFile, loadDistrictsFile } from '@/domain/transit/csv'
import { loadDistrictList } from '@/domain/transit/district-list'
import { loadTransitMunicipality } from '@/domain/transit/municipality'
import { BadRequestError, NotFoundError } from '@/lib/http'
import {
  type DistrictQuery,
  type TransitDistrictList,
  type TransitMunicipality,
} from '@/shared/transit'
import { MUNICIPALITY_CODE_PATTERN } from '@/shared/transit-codes'

/** URL のコードで 1 つ読む（まち・地区の一覧・CSV で同じ断り方）。形が違えば 400、知らないコードは 404。 */
async function loadedAt<T>(code: string, load: (code: string) => Promise<T | null>): Promise<T> {
  if (!MUNICIPALITY_CODE_PATTERN.test(code)) {
    throw new BadRequestError('市区町村のコードは 5 桁の数字です（例 39209 土佐清水市）。')
  }
  const loaded = await load(code)
  if (loaded === null) {
    throw new NotFoundError(
      `市区町村が見つかりません: ${code}（政令指定都市は区ごとのコード。例 14109 横浜市港北区）`,
    )
  }
  return loaded
}

/** URL のコードのまち。 */
export function municipalityAt(code: string): Promise<TransitMunicipality> {
  return loadedAt(code, loadTransitMunicipality)
}

/** URL のコードのまちの、条件で絞った地区の一覧。 */
export function districtListAt(code: string, query: DistrictQuery): Promise<TransitDistrictList> {
  return loadedAt(code, (each) => loadDistrictList(each, query))
}

/** URL のコードのまちの、CSV にするもの。 */
export function districtsFileAt(code: string, query: DistrictQuery): Promise<DistrictsFile> {
  return loadedAt(code, (each) => loadDistrictsFile(each, query))
}

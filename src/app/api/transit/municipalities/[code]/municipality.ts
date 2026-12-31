import { loadTransitMunicipality } from '@/domain/transit/municipality'
import { BadRequestError, NotFoundError } from '@/lib/http'
import { type TransitMunicipality } from '@/shared/transit'
import { MUNICIPALITY_CODE_PATTERN } from '@/shared/transit-codes'

/** URL のコードのまち（JSON と CSV で同じ断り方）。形が違えば 400、知らないコードは 404。 */
export async function municipalityAt(code: string): Promise<TransitMunicipality> {
  if (!MUNICIPALITY_CODE_PATTERN.test(code)) {
    throw new BadRequestError('市区町村のコードは 5 桁の数字です（例 39209 土佐清水市）。')
  }
  const municipality = await loadTransitMunicipality(code)
  if (municipality === null) {
    throw new NotFoundError(
      `市区町村が見つかりません: ${code}（政令指定都市は区ごとのコード。例 14109 横浜市港北区）`,
    )
  }
  return municipality
}

/**
 * 順位・散布に、推計が無くて入らなかった駅の説明（2026-12-26・`docs/261222_PLAN_population_2025_update.md` §21）。
 *
 * もとの国勢調査の年に人のいなかった駅（双葉など）には推計が無く、順位にも散布にも入らない。黙って抜けると、「双葉町の駅の 2050 年の人口は？」に
 * 「当てはまる駅は 0 件でした」と答える——双葉は当てはまっていて、推計が無いだけ。抜けた駅と理由を AI に渡す。
 *
 * 渡すのは、抜けたことが答えに関わる回だけ（少ない順の順位と、図が 0 件のとき。呼ぶ側が決める）。多い順では、人のいなかった所は話に出ない。
 * 補助の照会なので、失敗しても順位は止めない。
 */

import { type CatalogEntry, requireEntry } from '@/shared/catalog'
import { stationMetricValues, type StationFilter } from '@/db/queries'
import { editionBaseEntryOf, noProjectionReasonJa } from '@/domain/stations/projection-base'

/** 推計が無くて入らなかった駅：説明の文と、条件に当てはまる駅が全部そうか。 */
export type MissingProjection = { readonly sentenceJa: string; readonly everyStation: boolean }

/** 駅の名前を並べる数の上限（多ければ数だけ言う。全国では空港や山の上の駅が 40 あまり）。 */
const MAX_LISTED_STATIONS = 10

function stationsJa(grps: readonly string[]): string {
  if (grps.length > MAX_LISTED_STATIONS) return `空港や山の上など、${grps.length} 駅`
  return grps.map((grp) => grp.replace(/#\d+$/, '')).join('・')
}

/** 1 つの版 × 半径（もとの年の人数の列）で、推計の無い駅。無ければ null。 */
async function missingFrom(
  base: CatalogEntry,
  filter: StationFilter,
): Promise<MissingProjection | null> {
  const { values } = await stationMetricValues(base.key, filter)
  const without = values.filter(({ value }) => (value ?? 0) === 0)
  if (without.length === 0) return null
  return {
    sentenceJa:
      `${stationsJa(without.map(({ grp }) => grp))} には推計が無い（${noProjectionReasonJa(base)}）ので、入っていない。` +
      '「0 人になる」という推計ではない。',
    everyStation: without.length === values.length,
  }
}

/** 図の指標（順位は 1 つ・散布は 2 つ）のうち将来推計について、入らなかった駅。将来推計でない・抜けた駅が無いときは null。 */
export async function missingProjection(
  keys: readonly string[],
  filter: StationFilter,
): Promise<MissingProjection | null> {
  const bases = new Set(keys.flatMap((key) => editionBaseEntryOf(requireEntry(key)) ?? []))
  try {
    const found = await Promise.all([...bases].map((base) => missingFrom(base, filter)))
    return found.find((missing) => missing !== null) ?? null
  } catch {
    return null
  }
}

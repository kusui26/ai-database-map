/**
 * build_dataset の列の意味の注意（純関数）：乗降客数は全社の合計であること（2026-12-13・プラグイン 0.8.26）と、2025 年の人口の
 * 作り方（2026-12-23）、将来推計の無い駅（2026-12-24）。
 *
 * 乗降客数は駅にある全社・全路線の合計で、会社別・路線別の内訳は無い。それが応答のどこにも書かれていなかったので、
 * 沿線の需要を見るモデルは、乗換駅の値の大きさ（渋谷 約 290 万人/日）や年ごとの段差を確かめようと、駅ごとに
 * getStationDetail を引いていた（東急東横線の需要分析で 6 回中 5 回・1 回に 6〜9 駅）。返るのは CSV と同じ値と会社名だけ
 * なので、会社名を CSV の識別列 operators に載せ、意味をこの注意で先に言う。応答（notes）と meta.json の両方に出す。
 */

import { type StationListItem } from '@/shared/api'
import { getEntry, type CatalogEntry } from '@/shared/catalog'
import { vintageLabel } from '@/domain/metrics'
import { projectionBaseEntryOf } from '@/domain/stations/projection-base'
import { type DatasetColumn } from './columns'
import { type DatasetShape, type DatasetValues } from './csv'

/** 乗降客数の列を頼んだ回の注意（会社の列が CSV にあるのは wide だけ）。 */
const PASSENGER_TOTAL_JA =
  '乗降客数とその増減率（pax_*・rate_covid・rate_yoy）は駅にある全社・全路線の合計で、会社別・路線別の内訳は無い。'
const PASSENGER_OPERATORS_JA: Record<DatasetShape, string> = {
  wide:
    '乗り入れる会社は operators 列（乗降の多い順・「・」区切り）——2 社以上の駅は、その路線だけの需要として読まない' +
    '（getStationDetail で駅ごとに確かめても、同じ値と会社名しか返らない）。',
  long: '乗り入れる会社は shape: "wide" の operators 列にある。',
}

/**
 * 作り方の断りのある列（割り振って作った 2025 年の人口・増減率。印の列は断りを持たない）の注意：「pop_2025_1km・
 * pop_gr_2025_2020_1km：2025年は…値です。」。文はカタログのまま（`provisionalJa`・画面の値の下の 1 行と同じ）。無ければ空。
 */
export function provisionalColumnNotes(columns: readonly DatasetColumn[]): readonly string[] {
  const keysByNote = columns.reduce((map, column) => {
    const note = getEntry(column.key)?.provisionalJa ?? null
    return note === null ? map : map.set(note, [...(map.get(note) ?? []), column.key])
  }, new Map<string, readonly string[]>())
  return [...keysByNote].map(([note, keys]) => `${keys.join('・')}：${note}`)
}

/** 推計のもとの年の列が同じ（版と半径が同じ）列のまとまり。 */
type ProjectionGroup = { readonly base: CatalogEntry; readonly keys: readonly string[] }

/** 将来推計人口と、その誤差の列（ほかの列は入れない）を、もとの年の列ごとにまとめる。 */
function projectionGroups(columns: readonly DatasetColumn[]): readonly ProjectionGroup[] {
  const groups = columns.reduce((map, { key }) => {
    const entry = getEntry(key)
    const base = entry === undefined ? null : projectionBaseEntryOf(entry)
    if (base === null) return map
    return map.set(base.key, { base, keys: [...(map.get(base.key)?.keys ?? []), key] })
  }, new Map<string, ProjectionGroup>())
  return [...groups.values()]
}

/** 推計の無い駅を見分けるのに要る、もとの年の列（値を引くときに足す。CSV には出さない）。 */
export function projectionBaseKeys(columns: readonly DatasetColumn[]): readonly string[] {
  return projectionGroups(columns).map(({ base }) => base.key)
}

/** 注記に並べる列の数の上限（残りは数で言う。列の一覧は `columns` にある）。 */
const MAX_LISTED_KEYS = 10

function listedKeysJa(keys: readonly string[]): string {
  const rest = keys.length - MAX_LISTED_KEYS
  return `${keys.slice(0, MAX_LISTED_KEYS).join('・')}${rest > 0 ? ` ほか ${rest} 列` : ''}`
}

/**
 * 推計の無い駅の注意。人数は「人のいない所は 0」で持つので、推計の 0 には「0 人になる」と「推計が無い」（もとの国勢調査の年に人が
 * いなかった双葉など）の 2 通りがある。駅の詳細は後者を出さない（`domain/stations/projection-base.ts`）が、CSV には 0 のまま入る
 * （H30 推計の誤差は -100 か空欄）。CSV にはもとの年の列が無く、値だけでは見分けられないので、駅の名前は全部挙げる（全国の 500m で 77）。
 * `values` には、頼んだ列のほかに `projectionBaseKeys` の列も入れておく。推計の無い駅が無ければ何も言わない。
 */
export function noProjectionNotes(
  columns: readonly DatasetColumn[],
  stations: readonly Pick<StationListItem, 'grp' | 'label'>[],
  values: DatasetValues,
): readonly string[] {
  return projectionGroups(columns).flatMap(({ base, keys }) => {
    const without = stations.filter(({ grp }) => values[grp]?.[base.key] === 0)
    if (without.length === 0 || base.vintage === null) return []
    const namesJa = without.map(({ label }) => label).join('・')
    const hasError = keys.some((key) => getEntry(key)?.kind === 'error')
    return [
      `${listedKeysJa(keys)}：${namesJa} には推計が無い（${vintageLabel(base.vintage)}の${base.year}年が 0 人）。` +
        `ここに挙げた駅の 0${hasError ? '（誤差の列は -100 か空欄）は' : ' は'}、「0 人になる」という推計ではない。ほかの駅の 0 は推計の値。`,
    ]
  })
}

/** 乗降客数（カテゴリ passenger）の値列があるときだけ、合計であることと会社の列の場所を言う。 */
export function passengerColumnNotes(
  columns: readonly DatasetColumn[],
  shape: DatasetShape,
): readonly string[] {
  const hasPassenger = columns.some(
    (column) => column.role === 'value' && column.category === 'passenger',
  )
  return hasPassenger ? [`${PASSENGER_TOTAL_JA}${PASSENGER_OPERATORS_JA[shape]}`] : []
}

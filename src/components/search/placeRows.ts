/**
 * 検索欄の一覧の行（純関数・2026-12-25・`docs/261001_fix_user_feedback_ui.md` §6.9.3）。
 *
 * ふだんの地図は、駅 → 町丁目。バスの画面（`/bus`・2026-12-31）は、その上に市区町村も出す。ただし、打った言葉が駅の名前そのもので、
 * 市区町村の名前そのものではないとき（「東京」「横浜」）は、その駅だけを市区町村より上に置く——Enter で、名前の途中が当たっただけの
 * まち（東京都の 1 つの区）を開かないように。ほかの駅は市区町村の下に回す（携帯でも、市区町村が一覧の下に隠れない）。
 */

import { foldedText } from '@/domain/towns/key'
import { isNamedBy, type NamedMunicipality } from '@/domain/transit/municipality-match'
import { type StationSummary } from '@/shared/api'
import { type Town } from '@/shared/town'

/** 検索の答え（駅と町丁目）。 */
export type PlaceRows = {
  readonly stations: readonly StationSummary[]
  readonly towns: readonly Town[]
}

export const NO_ROWS: PlaceRows = { stations: [], towns: [] }

/** 一覧の 1 行。 */
export type PlaceRow =
  | { readonly kind: 'municipality'; readonly municipality: NamedMunicipality }
  | { readonly kind: 'station'; readonly station: StationSummary }
  | { readonly kind: 'town'; readonly town: Town }

/** 見出しの付いたまとまり（空のものは作らない）。 */
export type PlaceGroup = { readonly headingJa: string; readonly rows: readonly PlaceRow[] }

const MUNICIPALITIES_JA = '市区町村（バスの地図）'
const STATIONS_JA = '駅'
const OTHER_STATIONS_JA = 'ほかの駅'
const TOWNS_JA = '住所（町丁目）'

/** 行の値（いま選ばれている行〈強調して見せ、Enter で開く行〉を指す文字）。 */
export function rowValue(row: PlaceRow): string {
  switch (row.kind) {
    case 'municipality':
      return `municipality:${row.municipality.code}`
    case 'station':
      return `station:${row.station.grp}`
    case 'town':
      return `town:${row.town.code}`
  }
}

/** 市区町村の行の値か（手元の一覧から引くので、駅と町丁目より先に、打った言葉のものに替わる）。 */
export function isMunicipalityValue(value: string): boolean {
  return value.startsWith('municipality:')
}

function stationGroup(headingJa: string, stations: readonly StationSummary[]): PlaceGroup {
  return { headingJa, rows: stations.map((station) => ({ kind: 'station', station })) }
}

/** いちばん近いまちが、打った言葉を名前に持つか（持てば、駅の答えが何であっても、いちばん上に出してよい）。 */
function leads(query: string, [best]: readonly NamedMunicipality[]): boolean {
  return best !== undefined && isNamedBy(query, best)
}

/** 市区町村より上に置く駅（打った言葉が名前そのもののもの）。 */
function stationsAbove(
  query: string,
  stations: readonly StationSummary[],
  municipalities: readonly NamedMunicipality[],
): readonly StationSummary[] {
  if (municipalities.length === 0 || leads(query, municipalities)) return []
  const typed = foldedText(query)
  return stations.filter(({ stationName }) => foldedText(stationName) === typed)
}

/** 一覧のまとまり（見せる順）。 */
export function groupsInOrder(
  query: string,
  { stations, towns }: PlaceRows,
  municipalities: readonly NamedMunicipality[],
): readonly PlaceGroup[] {
  const above = stationsAbove(query, stations, municipalities)
  const others = stations.filter((station) => !above.includes(station))
  const groups: readonly PlaceGroup[] = [
    stationGroup(STATIONS_JA, above),
    {
      headingJa: MUNICIPALITIES_JA,
      rows: municipalities.map((municipality) => ({ kind: 'municipality', municipality })),
    },
    stationGroup(above.length === 0 ? STATIONS_JA : OTHER_STATIONS_JA, others),
    { headingJa: TOWNS_JA, rows: towns.map((town) => ({ kind: 'town', town })) },
  ]
  return groups.filter(({ rows }) => rows.length > 0)
}

/**
 * いま見せてよい市区町村。駅の答えしだいで駅の下に回るものは、答えが届いてから出す（先に出すと、押そうとした行が下へ動く）。
 */
export function settledMunicipalities(
  query: string,
  municipalities: readonly NamedMunicipality[],
  waiting: boolean,
): readonly NamedMunicipality[] {
  return waiting && !leads(query, municipalities) ? [] : municipalities
}

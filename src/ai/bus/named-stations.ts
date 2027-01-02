/**
 * 質問に出てくる駅（2027-01-01・PR-4）。「横浜駅と大宮駅、どっちがバスの便がいい？」に、それぞれの駅から歩いて行けるバス停に来る路線の数と
 * 本数で答える。駅のまわりの値は、地図で駅を選んだときと同じもの（`domain/transit/point.ts`）。
 *
 * **同じ名前の駅を、黙って選ばない**——橋本市（和歌山県）を開いて「橋本駅から離れた住宅地は？」と聞いて、神奈川県の橋本駅の値を渡していた。
 * 質問に都道府県があればその駅、まちを開いていれば、そのまちに近い駅。どちらも無ければ、どこの駅のことを答えたかと、ほかにもあることを添える。
 */

import { searchStations } from '@/db/queries'
import { foldedText } from '@/domain/towns/key'
import { type StationSummary } from '@/shared/api'
import { distanceM } from '@/shared/geo'
import { townAt } from './asked-place'
import { type BusSpot } from './context'

/** 「駅」の前の、名前らしい言葉。 */
const BEFORE_STATION = /([^\s、。,.「」『』()（）?？!！をがはもにへとや・]{1,12})駅/g
/** 一度に答える駅の数の上限。 */
const STATIONS_MAX = 2

/** 駅の名前の候補：そのままと、「の」のあと（「東京の新宿駅」。「御茶ノ水」「虎ノ門」は、そのままで見つかる）。 */
function candidatesOf(word: string): readonly string[] {
  const last = word.split('の').at(-1) ?? ''
  return [...new Set([word, last])].filter((each) => each !== '')
}

/** 都道府県の短い名前（「福島県」→「福島」）。 */
function shortOf({ prefecture }: StationSummary): string {
  return prefecture.replace(/[都府県]$/, '')
}

/** 質問に、その駅の都道府県が出てくるか（「京都の大宮駅」）。駅の名前の中の「福島」は、都道府県のことではない。 */
function isInAskedPrefecture(station: StationSummary, question: string): boolean {
  return question.replaceAll(station.stationName, '').includes(shortOf(station))
}

/** 決め手の無いときの駅：都道府県と同じ名前の駅（福島駅は福島県）か、検索でいちばん上に出る駅。 */
function usualOf(first: StationSummary, same: readonly StationSummary[]): StationSummary {
  return same.find((each) => shortOf(each) === each.stationName) ?? first
}

/** 開いているまちに、いちばん近いもの。まちを開いていなければ null。 */
async function nearestToOpen(
  same: readonly StationSummary[],
  openCode: string | null,
): Promise<StationSummary | null> {
  const open = openCode === null ? null : await townAt(openCode)
  if (open === null) return null
  const [west, south, east, north] = open.municipality.bounds
  const far = ({ lon, lat }: StationSummary): number =>
    distanceM((west + east) / 2, (south + north) / 2, lon, lat)
  return [...same].sort((a, b) => far(a) - far(b))[0] ?? null
}

/** 選んだ駅と、決め手が無かったときの、同じ名前の駅のあるほかの都道府県。 */
type Picked = { readonly station: StationSummary; readonly othersJa: readonly string[] }

/** 同じ名前の駅から 1 つ（1 つしか無ければ、それ）。 */
async function pickedFrom(
  same: readonly StationSummary[],
  question: string,
  openCode: string | null,
): Promise<Picked | null> {
  const [first, ...rest] = same
  if (first === undefined) return null
  const [asked, ...more] = same.filter((each) => isInAskedPrefecture(each, question))
  const only = rest.length === 0 ? first : more.length === 0 ? asked : undefined
  const station = only ?? (await nearestToOpen(same, openCode))
  if (station !== null) return { station, othersJa: [] }
  const usual = usualOf(first, same)
  const others = same.filter((each) => each !== usual)
  return { station: usual, othersJa: others.map(({ prefecture }) => prefecture) }
}

/** その名前の駅。無ければ null。 */
async function stationNamed(
  word: string,
  question: string,
  openCode: string | null,
): Promise<BusSpot | null> {
  for (const name of candidatesOf(word)) {
    const found = await searchStations(name)
    const same = found.filter((each) => foldedText(each.stationName) === foldedText(name))
    const picked = await pickedFrom(same, question, openCode)
    if (picked !== null) {
      const { stationName, lon, lat } = picked.station
      return { nameJa: `${stationName}駅`, lon, lat, othersJa: picked.othersJa }
    }
  }
  return null
}

/** 質問に出てくる駅（読めなければ、無いものとして答える）。`openCode` は、開いているまち。 */
export async function stationsIn(
  question: string,
  openCode: string | null,
): Promise<readonly BusSpot[]> {
  const text = question.normalize('NFKC')
  const words = [...text.matchAll(BEFORE_STATION)].map(([, word = '']) => word)
  const found = await Promise.all(
    [...new Set(words)]
      .slice(0, STATIONS_MAX)
      .map((word) => stationNamed(word, text, openCode).catch(() => null)),
  )
  return found.flatMap((spot) => spot ?? [])
}

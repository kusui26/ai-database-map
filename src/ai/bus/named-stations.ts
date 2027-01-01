/**
 * 質問に出てくる駅（2027-01-01・PR-4）。「横浜駅と大宮駅、どっちがバスの便がいい？」に、それぞれの駅から歩いて行けるバス停に来る路線の数と
 * 本数で答える。駅のまわりの値は、地図で駅を選んだときと同じもの（`domain/transit/point.ts`）。
 */

import { searchStations } from '@/db/queries'
import { foldedText } from '@/domain/towns/key'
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

/** その名前の駅（同じ名前の駅がいくつもあれば、検索でいちばん上に出る駅）。無ければ null。 */
async function stationNamed(word: string): Promise<BusSpot | null> {
  for (const name of candidatesOf(word)) {
    const [first] = await searchStations(name)
    if (first !== undefined && foldedText(first.stationName) === foldedText(name)) {
      return { nameJa: `${first.stationName}駅`, lon: first.lon, lat: first.lat }
    }
  }
  return null
}

/** 質問に出てくる駅（読めなければ、無いものとして答える）。 */
export async function stationsIn(question: string): Promise<readonly BusSpot[]> {
  const words = [...question.normalize('NFKC').matchAll(BEFORE_STATION)].map(
    ([, word = '']) => word,
  )
  const found = await Promise.all(
    [...new Set(words)].slice(0, STATIONS_MAX).map((word) => stationNamed(word).catch(() => null)),
  )
  return found.flatMap((spot) => spot ?? [])
}

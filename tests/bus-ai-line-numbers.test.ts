/**
 * 番号で言った路線の照合（`src/ai/bus/line-numbers.ts`・2027-01-01・PR-4）。
 *
 * AI は「市バス２０５号系統」を、聞かれたとおりに「205系統」と書く。205 を路線の数と読んで正しい答えを止めず、**その番号の路線の、正しい値
 * だけを通す**。
 */

import { describe, expect, it } from 'vitest'
import { checkAnswer } from '@/ai/bus/check'
import {
  districtFacts,
  type FactLine,
  namesOfTown,
  ofTown,
  overviewFacts,
  townLineFacts,
  withNames,
} from '@/ai/bus/facts'
import { withLineNames } from '@/ai/bus/line-numbers'
import { municipalityOf } from '@/domain/transit/municipality'
import { townDistrict, townLine, townRow } from './fixtures/transit'

const LINES = [
  townLine({ id: 'a', name: '市バス２０５号系統', weekday: 95, saturday: 88, sunday: 88 }),
  townLine({ id: 'b', name: '市バス特２０５号系統', weekday: 12, saturday: 0, sunday: 0 }),
  townLine({ id: 'c', name: '40仙台港線', weekday: 7, saturday: 0, sunday: 0 }),
  townLine({ id: 'd', name: '540', weekday: 20, saturday: 20, sunday: 20 }),
  townLine({ id: 'e', name: '高12', weekday: 31, saturday: 30, sunday: 30 }),
  townLine({ id: 'f', name: '北12', weekday: 33, saturday: 30, sunday: 30 }),
  townLine({ id: 'g', name: '市内線【20】', weekday: 41, saturday: 30, sunday: 30 }),
  townLine({ id: 'h', name: '市内線【25】', weekday: 42, saturday: 30, sunday: 30 }),
  townLine({ id: 'i', name: '9中浜', weekday: 3, saturday: 0, sunday: 0 }),
  townLine({ id: 'k', name: '藤戸線【100】', weekday: 6, saturday: 0, sunday: 0 }),
  townLine({ id: 'l', name: '5東山', weekday: 6, saturday: 0, sunday: 0 }),
  townLine({ id: 'm', name: '30A系統／30系統', weekday: 8, saturday: 0, sunday: 0 }),
  townLine({ id: 'n', name: '武３１／武３１深夜', weekday: 118, saturday: 103, sunday: 84 }),
  townLine({ id: 'o', name: '41-2／41-3', weekday: 4, saturday: 0, sunday: 0 }),
  townLine({ id: 'p', name: '121 松尾線／122 松尾線', weekday: 10, saturday: 10, sunday: 10 }),
  townLine({ id: 'q', name: '駅前循環バス1番線／駅前循環バス2番線', weekday: 16, sunday: 14 }),
  townLine({ id: 'r', name: '3港線', weekday: 2, saturday: 0, sunday: 0 }),
  townLine({
    ...{ id: 'j', weekday: 5, saturday: 0, sunday: 0 },
    name: '70気賀三ケ日線（姫街道車庫、聖隷三方原病院、気賀、三ヶ日、猪鼻湖神社）',
  }),
]

function factsOf(lines: typeof LINES): readonly FactLine[] {
  const row = townRow()
  const districts = [...row.districts, townDistrict({ district: '3番丁', people: 20 })]
  const town = municipalityOf(townRow({ lines: [...row.lines, ...lines], districts }))
  const rows = [
    ...overviewFacts(town),
    ...districtFacts(town.districts),
    ...townLineFacts(town.lines),
  ]
  return ofTown(town.nameJa, withNames(namesOfTown(town), rows))
}
const FACTS = factsOf(LINES)

function kinds(answer: string, question = 'この番号の路線は？'): readonly string[] {
  return checkAnswer({ answer, question, facts: FACTS, language: 'ja' }).map(({ kind }) => kind)
}

describe('番号で言った路線を、渡した名前に読み替える', () => {
  const read = (text: string): string => withLineNames(text, FACTS)

  it('番号の路線が 1 つに決まれば、その名前に', () => {
    expect(read('205系統は、')).toBe('市バス205号系統は、')
    expect(read('205番のバスは、')).toBe('市バス205号系統のバスは、')
    expect(read('40番は、')).toBe('40仙台港線は、')
    expect(read('特205号系統は、')).toBe('市バス特205号系統は、')
    // 数字だけの名前は、かぎかっこに入れて読む（「540」を、ただの数にしない）
    expect(read('540系統は、')).toBe('「540」は、')
  })

  it('前の字が番号の一部でなければ、番号だけを読み替える', () => {
    expect(read('市内205系統は、')).toBe('市内市バス205号系統は、')
  })

  it('番号やかっこ書きを外した呼び名も、読み替える（長い名前を短く書いたものがあっても）', () => {
    expect(read('仙台港線は、')).toBe('40仙台港線は、')
    expect(read('40仙台港線は、')).toBe('40仙台港線は、')
    expect(read('藤戸線は、')).toBe('藤戸線【100】は、')
    // いくつかの名前をまとめた路線は、それぞれの名前でも
    expect(read('武31は、')).toBe('武31/武31深夜は、')
    expect(read('武31深夜は、')).toBe('武31/武31深夜は、')
    // 中に地区の名前（松尾）や番号（1番線）があっても、長いほうの名前で読む
    expect(read('121 松尾線は、')).toBe('121 松尾線/122 松尾線は、')
    expect(read('松尾は、')).toBe('松尾は、')
    expect(read('駅前循環バス1番線は、')).toBe('駅前循環バス1番線/駅前循環バス2番線は、')
    expect(read('気賀三ケ日線と70番は、')).toBe(
      '70気賀三ケ日線(姫街道車庫、聖隷三方原病院、気賀、三ヶ日、猪鼻湖神社)と70気賀三ケ日線(姫街道車庫、聖隷三方原病院、気賀、三ヶ日、猪鼻湖神社)は、',
    )
  })

  it('渡した名前の中にある番号は、読み替えない', () => {
    expect(read('市バス205号系統と「30A系統／30系統」は、')).toBe(
      '市バス205号系統と「30A系統/30系統」は、',
    )
    expect(read('30系統と30A系統／30系統は、')).toBe('30A系統/30系統と30A系統/30系統は、')
  })

  it('いくつかの路線が同じ呼び名になるとき・地区の名前と同じときは、そのまま', () => {
    expect(read('市内線は、')).toBe('市内線は、')
    expect(read('中浜は、')).toBe('中浜は、')
    expect(read('3番丁は、3番で')).toBe('3番丁は、3港線で')
    // 2 字の呼び名は、土地の名前などと見分けられない
    expect(read('東山のほうは、')).toBe('東山のほうは、')
  })

  it('決まらない番号・知らない番号・路線ではない数は、そのまま', () => {
    // 高12 と 北12
    expect(read('12系統は、')).toBe('12系統は、')
    expect(read('999系統は、')).toBe('999系統は、')
    expect(read('41-2番地は、')).toBe('41-2番地は、')
    expect(read('205 番目の地区・205番地・全部で 205 路線')).toBe(
      '205 番目の地区・205番地・全部で 205 路線',
    )
  })
})

describe('番号で言った路線の値を、照らす', () => {
  it('その路線の本数なら通し、違う本数なら止める', () => {
    expect(kinds('205系統は、平日は片道 95 本です。')).toEqual([])
    expect(kinds('205番のバスは、平日は片道 95 本・日曜は 88 本です。')).toEqual([])
    expect(kinds('540系統は、平日は片道 20 本です。')).toEqual([])
    expect(kinds('40番は、平日は片道 7 本です。')).toEqual([])
    // 特205系統の本数・どこにも無い本数
    expect(kinds('205系統は、平日は片道 12 本です。')).not.toEqual([])
    expect(kinds('205系統は、平日は片道 96 本です。')).not.toEqual([])
    expect(kinds('特205系統は、平日は片道 95 本です。')).not.toEqual([])
  })

  it('日曜に来るかも、その路線の値と照らす', () => {
    expect(kinds('205系統は、日曜も来ます。')).toEqual([])
    expect(kinds('40番は、日曜には来ません。')).toEqual([])
    expect(kinds('205系統は、日曜には来ません。')).toEqual(['service'])
    expect(kinds('40番は、日曜も来ます。')).toEqual(['service'])
  })

  it('渡していない番号は、止める', () => {
    expect(kinds('999系統が来ます。')).not.toEqual([])
    expect(kinds('「999系統」が来ます。')).not.toEqual([])
    expect(kinds('「205系統」が来ます。')).toEqual([])
  })

  it('番号を言わずに、名前の一部で言っても、値は照らす', () => {
    expect(kinds('「仙台港線」は、平日は片道 7 本です。')).toEqual([])
    expect(kinds('仙台港線は、平日は片道 7 本で、日曜には来ません。')).toEqual([])
    expect(kinds('仙台港線は、平日は片道 999 本です。')).not.toEqual([])
    expect(kinds('仙台港線は、平日は片道 95 本です。')).not.toEqual([])
    expect(kinds('仙台港線は、日曜も来ます。')).toEqual(['service'])
  })
})

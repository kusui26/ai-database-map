/**
 * 数え方の言い違い（純関数・2027-01-01・PR-4・`docs/transit_data.md` §12.4）。
 *
 * 数（1km・500m・250m）はどれも渡した値にあるので、数の照合では、組み合わせの誤りが分からない：「駅のまん中から測って」（測るのは、マスの
 * まん中から）・「駅から 500m 以内」（500m はバス停）。本物の AI が、長い説明を縮めるときに書いた。
 */

import { plainText } from './text-numbers'
import { type Violation } from './violation'

const M500 = String.raw`500 ?(?:m|メートル)`
const KM1 = String.raw`1 ?(?:km|キロ)(?:メートル)?`
const STOP = '(?:バス停|停留所)'
/** 決まりとして言っている（「500m 以内」「500m です」）。「500m ではなく」「500m 以内ではなく」は、打ち消している。 */
const AS_RULE = String.raw` ?(?:以内|より|以上|圏|です|で(?:見|数|測))(?! ?(?:ではな|じゃな|でな))`
/** 「◯◯から」「◯◯まで」のあと、距離まで。 */
const TO_DISTANCE = String.raw`(?:から|までは?|が|は)?[^、。\d]{0,6}`

/** 渡した説明と合わない言い方。 */
const WRONG: readonly RegExp[] = [
  // 測り始めるのは、マスのまん中
  /(?:駅|バス停|停留所|まち|市|町|村|区)の(?:まん中|真ん中|中心|中央)から[^、。]{0,6}(?:直線|測|\d)/,
  /cent(?:er|re) of (?:the |a |each )?(?:station|stop|town|city|district)/i,
  // 駅は 1km・バス停は 500m
  new RegExp(`駅${TO_DISTANCE}${M500}${AS_RULE}`),
  new RegExp(String.raw`${M500} ?(?:以内|圏内)[にの][^、。\d]{0,8}駅`),
  new RegExp(`${STOP}${TO_DISTANCE}${KM1}${AS_RULE}`),
  new RegExp(String.raw`${KM1} ?(?:以内|圏内)[にの][^、。\d]{0,8}${STOP}`),
  /500 ?m(?:eters|etres)? (?:of|from) (?:a|the|any) (?:train )?station/i,
  /1 ?km (?:of|from) (?:a|the|any) (?:bus )?stop/i,
  // マスの大きさは 250m
  /(?<!\d)(?!250 ?(?:m|メートル))\d+ ?(?:m|km|メートル|キロ) ?四方/,
]

/** 数え方の説明が、渡したものと違う所。 */
export function methodViolations(answer: string): Violation[] {
  const text = plainText(answer)
  return WRONG.flatMap((pattern) => {
    const found = pattern.exec(text)?.[0]
    return found === undefined ? [] : [{ kind: 'method', detail: found } as const]
  })
}

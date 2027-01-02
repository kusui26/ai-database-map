/**
 * 数え方の言い違い（`src/ai/bus/check-method.ts`・2027-01-01・PR-4）。数は合っていて、組み合わせが違う説明を、画面に出さない。
 */

import { describe, expect, it } from 'vitest'
import { methodViolations } from '@/ai/bus/check-method'
import { knowledgeFacts, METHOD_ANSWER_JA } from '@/ai/bus/knowledge'
import { nationOf } from '@/domain/transit/nation'
import { overviewRow } from './fixtures/transit'

const details = (answer: string): readonly string[] =>
  methodViolations(answer).map(({ kind, detail }) => {
    expect(kind).toBe('method')
    return detail
  })

describe('数え方の言い違い', () => {
  it('本物の AI が書いた誤り：測り始める所が、駅のまん中になっている', () => {
    const said =
      '駅のまん中から直線で測って、1km 以内に列車の来る駅があるか、500m 以内に平日のバスが何路線来るかを調べ、住んでいる人を 5 つに分けています。'
    expect(details(said)).toEqual(['駅のまん中から直線で測'])
  })

  it.each([
    'バス停の中心から 500m を測っています。',
    '島田市の中心から直線で測ります。',
    '駅から 500m 以内を、駅の近くとしています。',
    '駅までは 500m です。',
    '駅が５００ｍより遠い所です。',
    '500m 以内に列車の来る駅があるかを見ます。',
    'バス停から 1km 以内を見ています。',
    'バス停までは 1 キロで見ています。',
    '1km 以内のバス停を数えています。',
    '500m 四方のマスに分けています。',
    '1km 四方のマスで数えています。',
    'It measures from the center of the station.',
    'within 500 m of a train station',
    'within 1 km of a bus stop',
  ])('「%s」は止める', (answer) => expect(details(answer)).toHaveLength(1))

  it.each([
    'マスのまん中から直線で測って、駅は 1km、バス停は 500m までを見ています。',
    '駅まで 1km より遠く、500m 以内に来るバスが 1 路線だけの場所です。',
    '駅から 500m ではなく、1km で見ています。',
    '駅から 500m 以内ではなく、1km 以内で見ています。',
    'バス停は 500m、駅は 1km です。',
    '250m 四方のマスに分けています。',
    'まちの中心からの距離は、このデータには入っていません。',
    'いちばん近い駅は金谷駅（直線で 500m）、その次は島田駅です。',
    '1km 以内に駅もバスもない場所です。',
    'We measure from the center of each 250 m cell: a station within 1 km, a bus stop within 500 m.',
  ])('「%s」は止めない', (answer) => expect(details(answer)).toEqual([]))

  it('決まった答えは、距離を言う文の中で、直線で測ったと言う（ほかの文が落ちても、残るように）', () => {
    const [distance] = METHOD_ANSWER_JA.filter((text) => text.includes('500m 以内'))
    expect(distance).toMatch(/^直線で測って、駅が 1km より遠く、500m 以内に/)
  })

  it('AI に渡す説明と、決まった答えは、どれも止めない', () => {
    const given = knowledgeFacts(nationOf(overviewRow())).map(({ textJa }) => textJa)
    for (const text of [...given, ...METHOD_ANSWER_JA]) expect(details(text), text).toEqual([])
  })
})

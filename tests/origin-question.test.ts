/**
 * よく行く場所・予算を聞く問いと、所要時間を聞く問いか（`src/ai/origin-question.ts`・2026-12-12・不動産 PR-5・計画 §7.1）。
 *
 * よく行く場所・予算の回（か中古マンションの回）だけ、ランキングの値の範囲と近い順の引数とその使い方の行を見せ、所要時間の回だけ
 * 所要時間のデータが無いことの行を見せる。当たらない問いのプロンプトと道具の型は、足す前（main）と同じ。言葉が似ていても当てては
 * いけない言い方（災害の「何分後」「何分かかる」・地点の「近い駅は」・駅を運営する「運営会社」・駅からの「徒歩15分以内」）を
 * 押さえる。評価の問いのうち当たるのは、この PR で足した問いだけ。
 */

import { describe, expect, it } from 'vitest'
import { asksAboutOrigin, asksAboutTravelTime } from '@/ai/origin-question'
import { EVAL_CASES } from '@/ai/eval/cases'

describe('asksAboutOrigin（よく行く場所・予算）', () => {
  it.each([
    '会社は大手町。30km 以内で、70㎡換算 6,000 万円以下の駅は？',
    '職場の近くで住む駅を探したい',
    '勤務先から 20km 以内の駅',
    '勤め先が新宿です',
    '通勤しやすい駅は？',
    '子どもの通学に便利な駅',
    'よく行く場所から 10km 以内',
    '大手町から近い順に並べて',
    '距離順に見せて',
    '予算は 5,000 万円です',
    '6,000万円以下の駅',
    '６０００万円以下の駅は？',
    '1億円以下で探したい',
    '5千万円以下の駅',
    '4,500万まで',
    '7000万円未満の駅',
  ])('当てる：%s', (question) => {
    expect(asksAboutOrigin(question)).toBe(true)
  })

  it.each([
    '東京駅の人口推移を教えて',
    'この場所に近い駅は？',
    '東急の運営会社の駅で人口が増えている駅は？',
    '鉄道会社ごとの乗降客数',
    'バス会社の路線',
    '東急東横線沿線の人口は2050年までにどれだけ減る？',
    '人口が 1 万人以上の駅',
    '竹橋５km範囲で最も地価が高い駅はどれ？',
    '新宿まで電車で 30 分以内で、安い駅は？',
  ])('当てない：%s', (question) => {
    expect(asksAboutOrigin(question)).toBe(false)
  })
})

describe('asksAboutTravelTime（電車の所要時間）', () => {
  it.each([
    '新宿まで電車で 30 分以内で、安い駅は？',
    '東京駅まで 45 分以内の駅',
    '通勤30分圏の駅',
    '大手町に２０分で行ける駅',
    '品川まで何分で行ける？',
    '所要時間が短い駅',
    '通勤時間を考えて選びたい',
    '乗車時間 40 分くらいの駅',
  ])('当てる：%s', (question) => {
    expect(asksAboutTravelTime(question)).toBe(true)
  })

  it.each([
    '亀有駅は氾濫が起きたら何分後に浸水しますか？',
    '亀有駅から浸水域の外まで、どの道を通ればいい？何分かかる？',
    '駅から徒歩15分以内のマンションの価格は？',
    '徒歩 10 分以内の取引だけ見たい',
    '会社は大手町。30km 以内で安い駅は？',
    '東京駅の人口推移を教えて',
  ])('当てない：%s', (question) => {
    expect(asksAboutTravelTime(question)).toBe(false)
  })

  it('徒歩の分を外しても、電車の分が残れば当てる', () => {
    expect(asksAboutTravelTime('駅から徒歩5分で、新宿まで電車で 20 分以内')).toBe(true)
  })
})

describe('評価の問い', () => {
  /** この PR（不動産 PR-5）で足した、よく行く場所・所要時間の問い。 */
  const ORIGIN_CASES = ['condo-near-max']
  const TRAVEL_TIME_CASES = ['condo-travel-time']

  it('当たるのは、足した問いだけ（ほかの問いのプロンプトと型は main と同じ）', () => {
    const origin = EVAL_CASES.filter((each) => asksAboutOrigin(each.query)).map((each) => each.id)
    const travel = EVAL_CASES.filter((each) => asksAboutTravelTime(each.query)).map(
      (each) => each.id,
    )
    expect(origin).toEqual(ORIGIN_CASES)
    expect(travel).toEqual(TRAVEL_TIME_CASES)
  })
})

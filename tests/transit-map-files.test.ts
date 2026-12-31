/**
 * 全国の地図の四角（`public/transit/*.json`・`pipeline/transit_squares.py`）と、塗り分けの決まり（2026-12-31・PR-3）。
 *
 * ファイルは画面が読む作り置きなので、壊れたまま載せても型検査は気づかない。形・四角の重なり・まちのつながり・取った日を、
 * ここで本物のファイルで確かめる（人の和が全国の値と合うことは、書き出すスクリプトが確かめる）。
 */

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { squareFeatures } from '@/components/map/transitFeatures'
import { TRANSIT_CLASSES } from '@/shared/transit'
import {
  SHARE_STEPS,
  shareStepOf,
  SQUARE_LEVELS,
  TRANSIT_PLACES_PATH,
  transitPlacesSchema,
  transitSquaresSchema,
} from '@/shared/transit-map'

const read = (path: string): unknown => JSON.parse(readFileSync(`public${path}`, 'utf8'))
const places = transitPlacesSchema.parse(read(TRANSIT_PLACES_PATH))
const levels = SQUARE_LEVELS.map((level) => ({
  level,
  squares: transitSquaresSchema.parse(read(level.path)),
}))

describe('塗り分けの段', () => {
  it('割合の小さい順で、すき間も重なりも無い（境目の値は上の段）', () => {
    expect(SHARE_STEPS.map(({ minPercent }) => minPercent)).toEqual([0, 10, 30, 60])
    const labels = [0, 0.5, 9, 10, 29, 30, 59, 60, 100].map(
      (percent) => shareStepOf(percent).labelJa,
    )
    expect(labels).toEqual([
      '10% 未満',
      '10% 未満',
      '10% 未満',
      '10〜30%',
      '10〜30%',
      '30〜60%',
      '30〜60%',
      '60% 以上',
      '60% 以上',
    ])
  })

  it('段の色はどれも違い、分け方の色のうち「1 路線だけ」と同じ色相の濃さで並ぶ', () => {
    expect(new Set(SHARE_STEPS.map(({ color }) => color)).size).toBe(SHARE_STEPS.length)
    const one = TRANSIT_CLASSES.find(({ id }) => id === 'one')
    expect(SHARE_STEPS[2]?.color).toBe(one?.color)
  })
})

describe('四角の細かさ', () => {
  it('粗い順に、切り替えのズームが上がる。はじめの 1 枚は、いちばん引いた地図から出る', () => {
    const sides = SQUARE_LEVELS.map(({ cellsPerSide }) => cellsPerSide)
    const zooms = SQUARE_LEVELS.map(({ minZoom }) => minZoom)
    expect(sides).toEqual([...sides].sort((a, b) => b - a))
    expect(zooms).toEqual([...zooms].sort((a, b) => a - b))
    expect(zooms[0]).toBe(0)
  })
})

describe('四角のファイル', () => {
  it.each(levels)('$level.path：形が決まりどおりで、四角は重ならない', ({ level, squares }) => {
    expect(squares.cellsPerSide).toBe(level.cellsPerSide)
    const all = Object.values(squares.municipalities)
    expect(all.every((values) => values.length > 0 && values.length % 3 === 0)).toBe(true)
    const features = squareFeatures(squares).features
    // 割合は % の切り捨て。0 より大きく 1 に届かないものだけ 0.5（いるのに「0%」と言わない）
    const percents = features.map(({ properties }) => properties.percent)
    const written = (percent: number) => percent === 0.5 || Number.isInteger(percent)
    expect(percents.every((percent) => percent <= 100 && written(percent))).toBe(true)
    expect(percents).toContain(0)
    expect(percents).toContain(0.5)
    const places = all.flat().filter((_value, index) => index % 3 !== 2)
    expect(places.every(Number.isInteger)).toBe(true)
    const corners = features.map(({ geometry }) => geometry.coordinates[0]?.[0]?.join())
    expect(new Set(corners).size).toBe(features.length)
  })

  it.each(levels)(
    '$level.path：まちのコードはどれも、名前の一覧にある。4 つの段がどれも出る',
    ({ squares }) => {
      const unknown = Object.keys(squares.municipalities).filter(
        (code) => places.municipalities[code] === undefined,
      )
      expect(unknown).toEqual([])
      const colors = new Set(
        squareFeatures(squares).features.map(({ properties }) => properties.color),
      )
      expect(colors).toEqual(new Set(SHARE_STEPS.map(({ color }) => color)))
    },
  )

  it('いちばん細かい四角では、ほとんどのまちの名前が付く（小さなまちが、となりに隠れない）', () => {
    const finest = levels.at(-1)?.squares.municipalities ?? {}
    const share = Object.keys(finest).length / Object.keys(places.municipalities).length
    expect(share).toBeGreaterThan(0.97)
  })

  it('どのファイルも、同じ日の時刻表から作ってある', () => {
    expect(new Set([places.takenOn, ...levels.map(({ squares }) => squares.takenOn)]).size).toBe(1)
  })
})

describe('まちの名前と置き場所', () => {
  it('全国の市区町村（政令指定都市は区）が、日本の中に置いてある', () => {
    const all = Object.entries(places.municipalities)
    expect(all.length).toBe(1_891)
    expect(places.municipalities['39209']?.slice(0, 2)).toEqual(['高知県', '土佐清水市'])
    expect(places.municipalities['14100']).toBeUndefined()
    const outside = all.filter(
      ([, [, , lon, lat]]) => lon < 122.9 || lon > 154 || lat < 20.4 || lat > 45.6,
    )
    expect(outside).toEqual([])
  })

  it('列車の来ない駅は、駅の番号（名前#番号）で並ぶ', () => {
    expect(places.closedStations.length).toBeGreaterThan(300)
    expect(places.closedStations.every((grp) => /#\d+$/.test(grp))).toBe(true)
  })
})

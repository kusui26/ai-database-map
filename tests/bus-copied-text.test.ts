/**
 * チャットの地区の表の「コピー」（`src/components/transit/copiedText.ts`・2027-01-01・PR-4）。
 */

import { describe, expect, it } from 'vitest'
import { copiedText } from '@/components/transit/copiedText'
import { type BusDistrictsPanel } from '@/shared/protocol'
import { panelFixture } from './fixtures/panels'

function panel(over: Partial<BusDistrictsPanel>): BusDistrictsPanel {
  const fixture = panelFixture('busDistricts')
  if (fixture.type !== 'busDistricts') throw new Error('見本の型が違う')
  return { ...fixture, total: fixture.rows.length, listed: fixture.rows.length, ...over }
}

describe('表のコピー', () => {
  it('下書きは、地区・人口・面積・わけ。人口は区切りの無い数（表計算ソフトで足せる）', () => {
    const rows = panel({}).rows.map((row) => ({ ...row, people: 3_852 }))
    expect(copiedText(panel({ draft: true, rows }))).toBe(
      [
        '地区\t人口\t面積（km²）\tわけ',
        'グリーンハイツ\t3852\t0.34\tバスは「窪津線」だけ・平日は片道 5 本・75 歳以上 22%',
      ].join('\n'),
    )
  })

  it('一覧は、画面の表と同じ 5 列', () => {
    expect(copiedText(panel({ draft: false })).split('\n')).toEqual([
      '地区\t人\t来る路線\t75歳以上\t平日（片道）',
      'グリーンハイツ\t703\t窪津線\t22%\t5 本',
    ])
  })

  it('途中までの表なら、最後の行でそう言う（貼った先で、全部のように読まれない）', () => {
    const last = copiedText(panel({ total: 416, listed: 416, orderJa: '人の多い順' }))
      .split('\n')
      .at(-1)
    expect(last).toBe('（人の多い順に 1 地区まで。416 地区の全部は CSV にあります）')
  })

  it('「◯ 地区だけ」と頼まれた一覧なら、全部のうちのいくつかだと言う（CSV に全部あるとは言わない——CSV も同じ一覧）', () => {
    const last = (listed: number) =>
      copiedText(panel({ total: 118, listed, orderJa: '人の多い順' }))
        .split('\n')
        .at(-1)
    expect(last(1)).toBe('（118 地区のうち、人の多い順に 1 地区）')
    // 頼まれた数が、会話の表に載る数より多いときは、CSV に頼まれた数だけある
    expect(last(100)).toBe('（人の多い順に 1 地区まで。100 地区の全部は CSV にあります）')
  })

  it('地区の一部の人だけを数えた行があれば、断りの列を足す（下書きは「わけ」に入っている）', () => {
    const partlyJa = '地区の 5,562 人のうち、条件に合う路線の来る所の人だけ'
    const rows = panel({}).rows.flatMap((row) => [row, { ...row, nameJa: '中津川', partlyJa }])
    expect(copiedText(panel({ draft: false, rows, total: 2, listed: 2 })).split('\n')).toEqual([
      '地区\t人\t来る路線\t75歳以上\t平日（片道）\t注意',
      'グリーンハイツ\t703\t窪津線\t22%\t5 本\t',
      `中津川\t703\t窪津線\t22%\t5 本\t${partlyJa}`,
    ])
    expect(copiedText(panel({ draft: true, rows, total: 2, listed: 2 })).split('\n')[0]).toBe(
      '地区\t人口\t面積（km²）\tわけ',
    )
  })
})

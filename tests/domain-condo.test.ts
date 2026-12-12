/**
 * 中古マンション（2026-12-10・PR-2・`docs/261210_user_feedback_real_estate.md` §5.5）：駅詳細のタブ（今の値の表・推移の図）と、
 * 概要の 1 行・AI の要約。値は本番の build の 3 駅（`fixtures/condo.ts`）。
 *
 * 固定すること：
 * - 表：70㎡換算は 10 万円に丸める・⚠ は値の行と注記・件数の内訳は注記・10 件未満は「出せません」と件数だけ
 * - 図：取引価格情報の線（主）と成約価格情報の線（灰色）・今の値の印・値の無い年は null（線を切る）・どの線にも値の無い最初の年は落とす・
 *   点の補足（件数と平均築年数・20 件未満は ⚠）・増減率のチップ・⚠ の注意は該当するときだけ
 * - AI の要約：系列ごとに名前・端点・補足（今の値と線の値を取り違えない）
 */

import { describe, expect, it } from 'vitest'
import { buildStationDetail } from '@/domain/stations/presenter'
import {
  condoGrowthSpansJa,
  condoMeanMedianGapJa,
  condoNowPanel,
  condoPanels,
  condoRankingReadingJa,
  condoReadingJa,
  condoTrendPanel,
  countAgeJa,
} from '@/domain/stations/condo'
import { panelSchema, type TrendChartPanel } from '@/shared/protocol'
import { CATEGORY_COLORS, DEEMPHASIS_COLOR } from '@/shared/constants'
import { getEntry } from '@/shared/catalog'
import { summarizePanels } from '@/ai/assemble'
import {
  HIYOSHI_CONDO,
  HIYOSHI_STATION,
  KUNUGIYAMA_CONDO,
  KUNUGIYAMA_STATION,
  SHUNTOKUMICHI_CONDO,
  SHUNTOKUMICHI_STATION,
} from './fixtures/condo'

const hiyoshi = buildStationDetail(HIYOSHI_STATION, HIYOSHI_CONDO)
const kunugiyama = buildStationDetail(KUNUGIYAMA_STATION, KUNUGIYAMA_CONDO)
const shuntokumichi = buildStationDetail(SHUNTOKUMICHI_STATION, SHUNTOKUMICHI_CONDO)
const empty = buildStationDetail(SHUNTOKUMICHI_STATION, new Map())

/** いまの期間（カタログの今の値の項目が持つ）。 */
const PERIOD = getEntry('condo70')?.periodJa ?? ''

function trendOf(detail: typeof hiyoshi): TrendChartPanel {
  const panel = condoTrendPanel(detail)
  if (panel === null) throw new Error('推移の図がありません')
  return panel
}

const seriesNamed = (panel: TrendChartPanel, label: string) =>
  panel.series.find((series) => series.label === label)

describe('今の値の表', () => {
  it('期間はカタログの今の値の項目から（2 年分・四半期ごとに作り直すと変わる）', () => {
    expect(PERIOD).toMatch(/^\d{4}年\d{1,2}月〜\d{4}年\d{1,2}月$/)
  })

  it('日吉：70㎡換算・中央値は 10 万円に丸める。築年数・面積・件数・期間。内訳は注記', () => {
    const table = condoNowPanel(hiyoshi)
    expect(table.title).toBe('中古マンション（70㎡換算）')
    expect(table.rows).toEqual([
      { label: '70㎡換算（平均）', value: '6,060 万円', flagged: false },
      { label: '中央値', value: '5,640 万円', flagged: false },
      { label: '平均築年数', value: '25.7 年', flagged: false },
      { label: '平均面積', value: '67.1 ㎡', flagged: false },
      { label: '件数', value: '250 件', flagged: false },
      { label: '期間', value: PERIOD, flagged: false },
    ])
    expect(table.note).toBe('件数の内訳：取引価格情報 76 件・成約価格情報 174 件')
  })

  it('くぬぎ山（13 件）：値の行に ⚠、注記に参考値であること', () => {
    const table = condoNowPanel(kunugiyama)
    expect(table.rows[0]).toEqual({ label: '70㎡換算（平均）', value: '1,930 万円', flagged: true })
    // ⚠ は値の行だけ（同じ件数で決まる中央値・築年数に重ねない）
    expect(table.rows.filter((row) => row.flagged)).toHaveLength(1)
    expect(table.note).toBe(
      '件数の内訳：取引価格情報 4 件・成約価格情報 9 件。件数が20件未満のため参考値です',
    )
  })

  it('JR俊徳道（4 件）：値は出せないと言い、件数と期間だけ（注記なし）', () => {
    const table = condoNowPanel(shuntokumichi)
    expect(table.rows).toEqual([
      { label: '70㎡換算（平均）', value: '出せません（10件未満）', flagged: false },
      { label: '件数', value: '4 件', flagged: false },
      { label: '期間', value: PERIOD, flagged: false },
    ])
    expect(table.note).toBeNull()
  })

  it('取引の無い駅：件数は 0 件（値の行が無い＝0 件）', () => {
    expect(condoNowPanel(empty).rows[1]).toEqual({ label: '件数', value: '0 件', flagged: false })
  })
})

describe('推移の図', () => {
  const panel = trendOf(hiyoshi)

  it('万円・10 万円に丸める書式・凡例つき（線が 2 本と印）', () => {
    expect(panel.unit).toBe('万円')
    expect(panel.format).toBe('man_yen')
    expect(panel.category).toBe('condo')
    expect(panel.legend).toBe(true)
    expect(panel.series.map((series) => series.label)).toEqual([
      '取引価格情報',
      '成約価格情報',
      '今の値（両方の取引の平均）',
    ])
  })

  it('取引価格情報の線はカテゴリ色、成約価格情報の線は灰色（emphasis）、今の値はカテゴリ色の印', () => {
    expect(seriesNamed(panel, '取引価格情報')?.color).toBe(CATEGORY_COLORS.condo)
    expect(seriesNamed(panel, '成約価格情報')?.color).toBe(DEEMPHASIS_COLOR)
    const marker = panel.series.at(-1)
    expect(marker?.marker).toBe(true)
    expect(marker?.color).toBe(CATEGORY_COLORS.condo)
    expect(panel.series.filter((series) => series.marker === true)).toHaveLength(1)
  })

  it('どの線にも値の無い 2007 年（5 件）は落とし、2008〜2026 年を目盛りに置く', () => {
    const torihiki = seriesNamed(panel, '取引価格情報')
    expect(torihiki?.points.map((point) => point.x)).toEqual(
      Array.from({ length: 19 }, (_, index) => 2008 + index),
    )
  })

  it('点の補足は件数と平均築年数（平均は築年数で動く）', () => {
    const torihiki = seriesNamed(panel, '取引価格情報')
    expect(torihiki?.points[0]).toEqual({ x: 2008, y: 3694.7, note: '23件・平均築13.0年' })
    expect(torihiki?.points.at(-1)).toEqual({ x: 2026, y: 6433.2, note: '76件・平均築25.3年' })
  })

  it('成約価格情報の線は 2023 年から（カタログの点の年だけ・目盛りは線どうしの和で揃う）', () => {
    const points = seriesNamed(panel, '成約価格情報')?.points ?? []
    expect(points.map((point) => point.x)).toEqual([2023, 2024, 2025, 2026])
    expect(points.find((point) => point.x === 2023)).toEqual({
      x: 2023,
      y: 4700.5,
      note: '115件・平均築23.8年',
    })
  })

  it('今の値の印は最新の年に 1 点（両方の取引の平均＝表の 70㎡換算と同じ値）', () => {
    expect(panel.series.at(-1)?.points).toEqual([
      { x: 2026, y: 6064.5, note: '250件・平均築25.7年' },
    ])
  })

  it('増減率のチップ（取引価格情報の線・5・10・15 年・符号つき）', () => {
    expect(panel.stats).toEqual([
      { label: '2021→2026年', value: '+43.5%', flagged: false },
      { label: '2016→2026年', value: '+74.2%', flagged: false },
      { label: '2011→2026年', value: '+67.3%', flagged: false },
    ])
  })

  it('20 件未満の値が無ければ注意を出さない', () => {
    expect(panel.flags).toEqual([])
  })

  it('くぬぎ山：成約価格情報の線は無い（値の無い線は出さない）・印は 13 件 ⚠・2009 年から', () => {
    const short = trendOf(kunugiyama)
    expect(short.series.map((series) => series.label)).toEqual([
      '取引価格情報',
      '今の値（両方の取引の平均）',
    ])
    expect(short.series[0]?.points[0]?.x).toBe(2009)
    expect(short.series.at(-1)?.points).toEqual([
      { x: 2026, y: 1932.6, note: '13件⚠・平均築21.8年' },
    ])
  })

  it('くぬぎ山：10 件に届かない年は null（2015 年は前後に値の無い点）・補足に ⚠', () => {
    const points = trendOf(kunugiyama).series[0]?.points ?? []
    const at = (x: number) => points.find((point) => point.x === x)
    expect(at(2014)).toEqual({ x: 2014, y: null })
    expect(at(2015)).toEqual({ x: 2015, y: 1566.3, note: '13件⚠・平均築14.0年' })
    expect(at(2016)).toEqual({ x: 2016, y: null })
    expect(at(2026)).toEqual({ x: 2026, y: null })
  })

  it('くぬぎ山：20 件未満の値があるので注意を 1 つ・増減率は無い', () => {
    const short = trendOf(kunugiyama)
    expect(short.flags).toEqual([{ label: '件数が20件未満の値は参考値', level: 'warn' }])
    expect(short.stats).toEqual([])
  })

  it('JR俊徳道・取引の無い駅：図を出さない（表だけ）', () => {
    expect(condoTrendPanel(shuntokumichi)).toBeNull()
    expect(condoTrendPanel(empty)).toBeNull()
    expect(condoPanels(shuntokumichi).map((each) => each.type)).toEqual(['statTable'])
  })
})

describe('タブの Panel[]', () => {
  it('表 → 図の順。すべて GUI Chat Protocol の形', () => {
    for (const detail of [hiyoshi, kunugiyama, shuntokumichi, empty]) {
      for (const panel of condoPanels(detail)) expect(panelSchema.parse(panel)).toEqual(panel)
    }
    expect(condoPanels(hiyoshi).map((each) => each.type)).toEqual(['statTable', 'trendChart'])
  })

  it('チャットの中は compact（表も図も）', () => {
    expect(condoPanels(hiyoshi, 'compact').map((each) => each.size)).toEqual(['compact', 'compact'])
  })
})

describe('件数と平均築年数の言い方', () => {
  it('件数・⚠・平均築年数（小数 1 桁）。片方だけでも、両方無ければ undefined', () => {
    expect(countAgeJa(1250, 8, false)).toBe('1,250件・平均築8.0年')
    expect(countAgeJa(13, 21.8, true)).toBe('13件⚠・平均築21.8年')
    expect(countAgeJa(13, null, false)).toBe('13件')
    expect(countAgeJa(null, 21.8, false)).toBe('平均築21.8年')
    expect(countAgeJa(null, null, true)).toBeUndefined()
  })
})

describe('AI の要約（パネルと同じ数）', () => {
  it('系列ごとに名前・端点・補足（今の値を線の値と取り違えない）・増減率', () => {
    const text = summarizePanels(condoPanels(hiyoshi, 'compact'))
    expect(text).toContain(
      '70㎡換算の推移（2年ずつの平均）: 取引価格情報 2008年 3,690（23件・平均築13.0年） → 2026年 6,430（76件・平均築25.3年）' +
        '・成約価格情報 2023年 4,700（115件・平均築23.8年） → 2026年 5,900（174件・平均築25.9年）' +
        '・今の値（両方の取引の平均） 2026年 6,060（250件・平均築25.7年）',
    )
    expect(text).toContain('2021→2026年 +43.5%・2016→2026年 +74.2%・2011→2026年 +67.3%')
    expect(text).toContain(
      `中古マンション（70㎡換算）: 70㎡換算（平均） 6,060 万円・中央値 5,640 万円・平均築年数 25.7 年・平均面積 67.1 ㎡・件数 250 件・期間 ${PERIOD}`,
    )
  })

  it('⚠ の駅は、図の注意と点の補足で ⚠ が AI に届く', () => {
    const text = summarizePanels(condoPanels(kunugiyama, 'compact'))
    expect(text).toContain('今の値（両方の取引の平均） 2026年 1,930（13件⚠・平均築21.8年）')
    expect(text).toContain('⚠件数が20件未満の値は参考値')
  })
})

describe('AI に渡す読み方（2026-12-12・不動産 PR-5・計画 §7.1）', () => {
  it('増減率の期間は、カタログの増減率の項目の年から長さを書く（短い順・年の差が長さ）', () => {
    const spans = condoGrowthSpansJa()
    const parts = spans.split('、')
    expect(parts.map((part) => part.split('＝')[0])).toEqual(['5 年', '10 年', '15 年'])
    for (const part of parts) {
      const match = /^(\d+) 年＝(\d{4})→(\d{4})年$/.exec(part)
      expect(match, part).not.toBeNull()
      expect(Number(match?.[3]) - Number(match?.[2])).toBe(Number(match?.[1]))
    }
    for (const span of [5, 10, 15]) {
      const entry = getEntry(`condo70_gr_${span}y`)
      expect(spans).toContain(`${span} 年＝${entry?.yearBase}→${entry?.year}年`)
    }
  })

  it('順位の読み方：取引の平均で物件の価格ではない・行の件数と平均築年数を添える・期間はカタログの今の値の期間', () => {
    const reading = condoRankingReadingJa()
    expect(reading).toContain('70㎡に換算した平均')
    expect(reading).toContain('個々の物件・売り出しの価格ではない。')
    expect(reading).toContain('行の note（件数・平均築年数）も添える')
    expect(reading).toContain(`徒歩15分以内・${getEntry('condo70')?.periodJa}`)
    expect(reading).not.toContain('安い順')
  })

  it('順位の読み方：添え方は先頭の行の例で渡し、安い順は平均築年数に触れさせる（2026-12-12・A/B の 1 組目）', () => {
    const reading = condoRankingReadingJa({
      exampleJa: '江戸川台 870 万円（32件・平均築45.9年）',
      cheapFirst: true,
    })
    expect(reading).toContain(
      '駅の値を言うときは、その行の note を括弧で添える（例「江戸川台 870 万円（32件・平均築45.9年）」）。',
    )
    expect(reading).toContain(
      '安い順の答えには、先頭の駅を例の形で書き、古い物件の取引が多い駅は安く出ることを一言添える。',
    )
    expect(reading).not.toContain('行の note（件数・平均築年数）も添える')
  })

  it('駅の詳細の読み方：件数と平均築年数は、添える文字そのものと置き場所を渡す（値の無い駅は前の言い方）', () => {
    expect(condoReadingJa('日吉', hiyoshi)).toContain(
      '答えでは今の値（6,060 万円）も言い、その文に「（250件・平均築25.7年）」と括弧で添える（平均は築年数で動く。増減率の文には添えない）。',
    )
    expect(condoReadingJa('くぬぎ山', kunugiyama)).toMatch(
      /答えでは今の値（[\d,]+ 万円）も言い、その文に「（13件⚠・平均築[\d.]+年）」/,
    )
    expect(condoReadingJa('JR俊徳道', shuntokumichi)).toContain('値には件数と平均築年数を添える。')
    expect(condoReadingJa('日吉')).toContain('値には件数と平均築年数を添える。')
  })
})

describe('平均と中央値の差が大きい駅の読み方（2026-12-12・不動産 PR-5・計画 §7.1）', () => {
  /** 日吉の値で、平均と中央値だけを差し替えた駅。 */
  function withMeanMedian(mean: number, median: number) {
    const values = new Map(HIYOSHI_CONDO)
    values.set('condo70', mean)
    values.set('condo70_med', median)
    return buildStationDetail(HIYOSHI_STATION, values)
  }

  it('差が 15% 以上なら、向きと割合と値を言う（高い・低い）', () => {
    expect(condoMeanMedianGapJa(withMeanMedian(6900, 5800))).toBe(
      '平均（6,900 万円）は中央値（5,800 万円）より 19% 高い——一部の高い取引が平均を引き上げている。答えでもそう言う。',
    )
    expect(condoMeanMedianGapJa(withMeanMedian(4000, 5000))).toBe(
      '平均（4,000 万円）は中央値（5,000 万円）より 20% 低い——一部の安い取引が平均を引き下げている。答えでもそう言う。',
    )
  })

  it('境目は言う数（整数に丸めた %）で比べる：15% と言う駅は言う・14% と言う駅は言わない（日吉は +7.5%）', () => {
    // 5,750 ÷ 5,000 − 1 は割り算の端数で 0.1499…——言う数は 15% なので言う
    expect(condoMeanMedianGapJa(withMeanMedian(5750, 5000))).toContain('15% 高い')
    expect(condoMeanMedianGapJa(withMeanMedian(4250, 5000))).toContain('15% 低い')
    expect(condoMeanMedianGapJa(withMeanMedian(5725, 5000))).toContain('15% 高い')
    expect(condoMeanMedianGapJa(withMeanMedian(5720, 5000))).toBeNull()
    expect(condoMeanMedianGapJa(withMeanMedian(4280, 5000))).toBeNull()
    expect(condoMeanMedianGapJa(hiyoshi)).toBeNull()
  })

  it('どちらかの値が無い駅（10 件未満）・中央値が 0 の駅は言わない', () => {
    expect(condoMeanMedianGapJa(shuntokumichi)).toBeNull()
    expect(condoMeanMedianGapJa(empty)).toBeNull()
    expect(condoMeanMedianGapJa(withMeanMedian(5000, 0))).toBeNull()
  })

  it('駅の詳細の読み方の末尾に足す（差の小さい駅は足さない）', () => {
    const wide = withMeanMedian(6900, 5800)
    expect(condoReadingJa('日吉', wide).endsWith(condoMeanMedianGapJa(wide) ?? '×')).toBe(true)
    expect(condoReadingJa('日吉', hiyoshi).endsWith('年。')).toBe(true)
    expect(condoReadingJa('日吉', hiyoshi)).not.toContain('中央値')
  })
})

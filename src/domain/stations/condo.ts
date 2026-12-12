/**
 * ドメイン：駅詳細 → 「中古マンション」タブの Panel（純関数・2026-12-10・計画書 `docs/261210_user_feedback_real_estate.md` §5.5）。
 *
 * 1. **今の値の表**：70㎡換算（平均）・中央値・平均築年数・平均面積・件数・期間。件数の内訳（取引価格情報・成約価格情報）は注記。
 *    値の無い駅（10 件未満）は「件数が少なく出せません」と件数・期間だけ
 * 2. **推移の図**：取引価格情報の線（2007 年〜・増減率もこの線）と成約価格情報の線（2023 年〜）、今の値（両方の取引の平均）の印。
 *    点のホバーに件数と平均築年数（平均は築年数で動く・§3.6）。上のチップに増減率（5・10・15 年）
 *
 * - 値・期間・⚠ はカタログと値の束が決める。key は `pipeline/condo_rules.py` の名前（今の値は期間を key に持たない・§3.11）
 * - 推移は**取引価格情報の線を主に、成約価格情報の線を灰色に**（dataviz の emphasis。増減率と 20 年の推移は取引価格情報の線・D-2）
 * - 件数が 10 件に届かない年は線を切る（つながない）。どちらの線にも値の無い最初の年は出さない
 */

import { type DetailPoint, type StationDetail } from '@/shared/api'
import { entries, getEntry } from '@/shared/catalog'
import {
  type Panel,
  type PanelSize,
  type PanelStat,
  type ReliabilityFlag,
  type StatTablePanel,
  type TrendChartPanel,
  type TrendSeries,
} from '@/shared/protocol'
import { CATEGORY_COLORS, DEEMPHASIS_COLOR } from '@/shared/constants'
import { formatNumber, formatWithUnit, type MetricFormat } from '@/shared/format'

/** 今の値の key（期間を key に持たない・四半期ごとに作り直しても同じ）。 */
export const CONDO_KEYS = {
  price: 'condo70',
  median: 'condo70_med',
  count: 'condo_n',
  countTorihiki: 'condo_n_torihiki',
  countSeiyaku: 'condo_n_seiyaku',
  age: 'condo_age',
  area: 'condo_area',
} as const

/** 増減率のファミリ（取引価格情報の線・5・10・15 年）。 */
const GROWTH_FAMILY = 'condo70_gr'

/** 推移の 1 本の線（点の 70㎡換算・件数・平均築年数のファミリ）。 */
type CondoLine = {
  readonly label: string
  readonly price: string
  readonly count: string
  readonly age: string
  readonly color: string
}

/** 2 本の線（D-2：推移は情報ごとに分ける・2 つの割合が年で変わるので合わせない）。 */
const CONDO_LINES: readonly CondoLine[] = [
  {
    label: '取引価格情報',
    price: 'condo70_t',
    count: 'condo_n_t',
    age: 'condo_age_t',
    color: CATEGORY_COLORS.condo,
  },
  {
    label: '成約価格情報',
    price: 'condo70_s',
    count: 'condo_n_s',
    age: 'condo_age_s',
    color: DEEMPHASIS_COLOR,
  },
]

const TITLE_NOW = '中古マンション（70㎡換算）'
const TITLE_TREND = '70㎡換算の推移（2年ずつの平均）'
const MARKER_LABEL = '今の値（両方の取引の平均）'
/** 値を出す件数（D-6）。言い方にだけ使う（値の有無は DB の行が決める）。 */
const MIN_COUNT = 10

/** 値の束から、key の点（無ければ undefined）。 */
function pointOf(detail: StationDetail, key: string): DetailPoint | undefined {
  return detail.series.flatMap((series) => series.points).find((point) => point.key === key)
}

/** key の値（無ければ null）。 */
function valueOf(detail: StationDetail, key: string): number | null {
  return pointOf(detail, key)?.value ?? null
}

/** ファミリの点を年で引けるように（半径に依らない指標なので 1 本）。 */
function pointsByYear(detail: StationDetail, family: string): ReadonlyMap<number, DetailPoint> {
  const series = detail.series.find((each) => each.baseMetric === family)
  return new Map(
    (series?.points ?? []).flatMap((point) => (point.year === null ? [] : [[point.year, point]])),
  )
}

/** カタログにある線の年（昇順）。値の無い年も目盛りに置く（線を切る）ため、駅の値ではなくカタログから。 */
function lineYears(family: string): number[] {
  return entries
    .flatMap((entry) => (entry.baseMetric === family && entry.year !== null ? [entry.year] : []))
    .sort((a, b) => a - b)
}

/** 件数と平均築年数の言い方（「76件・平均築25.3年」・20 件未満は ⚠）。どちらも無ければ undefined。 */
export function countAgeJa(
  count: number | null,
  age: number | null,
  flagged: boolean,
): string | undefined {
  const parts = [
    count === null ? null : `${formatNumber(count, 'int')}件${flagged ? '⚠' : ''}`,
    age === null ? null : `平均築${formatNumber(age, 'decimal1')}年`,
  ].filter((part): part is string => part !== null)
  return parts.length === 0 ? undefined : parts.join('・')
}

/** 図の点（補足があれば添える。無い点に `note: undefined` の項目を作らない）。 */
function chartPoint(x: number, y: number, note: string | undefined): TrendSeries['points'][number] {
  return note === undefined ? { x, y } : { x, y, note }
}

/** 線 1 本の点（カタログの全部の年・値の無い年は null＝線を切る・点の補足に件数と平均築年数）。 */
function linePoints(detail: StationDetail, line: CondoLine): TrendSeries['points'] {
  const prices = pointsByYear(detail, line.price)
  const counts = pointsByYear(detail, line.count)
  const ages = pointsByYear(detail, line.age)
  return lineYears(line.price).map((year) => {
    const price = prices.get(year)
    if (price === undefined || price.value === null) return { x: year, y: null }
    const count = counts.get(year)?.value ?? null
    return chartPoint(
      year,
      price.value,
      countAgeJa(count, ages.get(year)?.value ?? null, price.flagged),
    )
  })
}

/** 今の値の印（両方の取引の平均・最新の窓の年に置く）。値が無ければ null。 */
function currentMarker(detail: StationDetail): TrendSeries | null {
  const price = pointOf(detail, CONDO_KEYS.price)
  if (price === undefined || price.value === null || price.year === null) return null
  const note = countAgeJa(
    valueOf(detail, CONDO_KEYS.count),
    valueOf(detail, CONDO_KEYS.age),
    price.flagged,
  )
  const point = chartPoint(price.year, price.value, note)
  return { label: MARKER_LABEL, points: [point], color: CATEGORY_COLORS.condo, marker: true }
}

/** どの線にも値の無い最初の年を落とす（2007 年から値のある駅は少ない）。 */
function trimLeading(series: readonly TrendSeries[]): TrendSeries[] {
  const valued = series.flatMap((each) => each.points.filter((point) => point.y !== null))
  const first = Math.min(...valued.map((point) => point.x))
  return series.map((each) => ({
    ...each,
    points: each.points.filter((point) => point.x >= first),
  }))
}

/** 増減率のチップ（取引価格情報の線・「2021→2026年 +28.2%」・値のある期間だけ）。 */
function growthStats(detail: StationDetail): PanelStat[] {
  const series = detail.series.find((each) => each.baseMetric === GROWTH_FAMILY)
  return (series?.points ?? []).flatMap((point) =>
    point.value === null || point.year === null || point.yearBase === null
      ? []
      : [
          {
            label: `${point.yearBase}→${point.year}年`,
            value: point.formatted,
            flagged: point.flagged,
          },
        ],
  )
}

/** 図に描く点（2 本の線の値のある点と今の値）のどれかが 20 件未満か。 */
function hasFlaggedPoint(detail: StationDetail): boolean {
  const history = CONDO_LINES.flatMap((line) => [...pointsByYear(detail, line.price).values()])
  const plotted = [...history, pointOf(detail, CONDO_KEYS.price)]
  return plotted.some((point) => point !== undefined && point.value !== null && point.flagged)
}

/** 推移の図の注意（20 件未満の点か、それを使う増減率があるときだけ）。 */
function trendFlags(detail: StationDetail, stats: readonly PanelStat[]): ReliabilityFlag[] {
  return hasFlaggedPoint(detail) || stats.some((stat) => stat.flagged)
    ? [{ label: '件数が20件未満の値は参考値', level: 'warn' }]
    : []
}

/** 値のある線（2 本のうち）。 */
function valuedLines(detail: StationDetail): TrendSeries[] {
  return CONDO_LINES.map((line) => ({
    label: line.label,
    points: linePoints(detail, line),
    color: line.color,
  })).filter((line) => line.points.some((point) => point.y !== null))
}

/** 推移の図。どの線にも値が無ければ null（今の値だけなら表で足りる）。 */
export function condoTrendPanel(
  detail: StationDetail,
  size: PanelSize = 'full',
): TrendChartPanel | null {
  const lines = valuedLines(detail)
  if (lines.length === 0) return null
  const marker = currentMarker(detail)
  const stats = growthStats(detail)
  return {
    type: 'trendChart',
    title: TITLE_TREND,
    unit: '万円',
    format: 'man_yen',
    category: 'condo',
    flags: trendFlags(detail, stats),
    series: trimLeading([...lines, ...(marker === null ? [] : [marker])]),
    stats,
    legend: true,
    size,
  }
}

/**
 * AI に渡す読み方（**画面には出さない**・2026-12-11）。値は最寄駅ごとの取引の平均で、駅の周りの半径では集計していない。
 * 道具の結果に半径が無くても、AI は自分で渡した半径（`radiusM: 1000`）を「くぬぎ山駅周辺（半径1km）の…」と書いた。
 * 駅の呼び名に「駅」を足さない（「富山駅」という電停がある）。
 *
 * 2026-12-12（PR-5・計画 §7.1）：個々の物件の価格ではないこと、値に件数と平均築年数を添えること（D-12）、増減率の期間の長さ
 * （チップは「2011→2026年」と年で書くので、AI は 15 年の増減を「10年前から」と言った・PR-2 の確かめ）を足した。
 */
export function condoReadingJa(stationLabel: string, detail: StationDetail | null = null): string {
  const period = currentPeriodJa()
  const when = period === null ? '' : `・${period}`
  const gap = detail === null ? null : condoMeanMedianGapJa(detail)
  return (
    `中古マンションの値は、最寄駅が「${stationLabel}」の取引（徒歩15分以内${when}）の平均。答えでもそう言う。` +
    `${NOT_LISTING_JA}${noteInstructionJa(detail)}増減率の期間：${condoGrowthSpansJa()}。${gap ?? ''}`
  )
}

/** 今の値（「6,060 万円」）と、添える件数と平均築年数（「250件・平均築25.7年」・推移の図の今の値の印と同じ言い方）。値の無い駅は null。 */
function currentValueNoteJa(
  detail: StationDetail | null,
): { readonly valueJa: string; readonly noteJa: string } | null {
  const price = detail === null ? undefined : pointOf(detail, CONDO_KEYS.price)
  if (detail === null || price === undefined || price.value === null) return null
  const count = valueOf(detail, CONDO_KEYS.count)
  const noteJa = countAgeJa(count, valueOf(detail, CONDO_KEYS.age), price.flagged)
  if (noteJa === undefined) return null
  return { valueJa: formatWithUnit(price.value, MAN_YEN.format, MAN_YEN.unit), noteJa }
}

/**
 * 件数と平均築年数の添え方（2026-12-12・PR-5）。「値には件数と平均築年数を添える」とだけ書いた版は、本物の Gemini が平均築年数だけを
 * 添えて件数を落とした（A/B の 1 組目）。住所の断り方（2026-12-06）と同じく、添える文字そのもの（「（250件・平均築25.7年）」）と
 * 置き場所を渡す。置き場所は今の値の文（「値を言う最初の文」の版は、推移の問いで増減率の文に添えた——件数と築年数は今の窓のもので、
 * 増減率のものではない・A/B の 2・3 組目）。推移の問いでも今の値を言わせる（言わせない版は、推移の答えが件数にも築年数にも触れ
 * なかった・計画 §7.1）。値の無い駅は前の言い方。
 */
function noteInstructionJa(detail: StationDetail | null): string {
  const current = currentValueNoteJa(detail)
  return current === null
    ? '値には件数と平均築年数を添える。'
    : `答えでは今の値（${current.valueJa}）も言い、その文に「（${current.noteJa}）」と括弧で添える（平均は築年数で動く。増減率の文には添えない）。`
}

/**
 * 平均と中央値が大きく違うとみなす差（中央値に対する割合・%）。値のある 2,502 駅の差の中央は +2.1%、15% 以上は 13%（320 駅・
 * 2026-12-12 に `data/derived/station_condo.csv` で数えた）。比べるのは**言う数**（整数に丸めた %）——割り算の端数（5,750 ÷ 5,000 − 1 は
 * 0.1499…）で、言う数が 15% なのに言わない駅を作らない。
 */
const MEAN_MEDIAN_GAP_PERCENT = 15

/**
 * 平均と中央値の差が大きい駅の読み方（AI に渡す・**画面には出さない**・2026-12-12・PR-5・計画 §7.1「平均と中央値の差が大きい駅は、
 * そう言う」）。差が 15% 以上のときだけ「平均（6,900 万円）は中央値（5,800 万円）より 19% 高い——一部の高い取引が平均を引き上げて
 * いる」。差の小さい駅・どちらかの値が無い駅は null（読み方は前のまま）。
 */
export function condoMeanMedianGapJa(detail: StationDetail): string | null {
  const mean = valueOf(detail, CONDO_KEYS.price)
  const median = valueOf(detail, CONDO_KEYS.median)
  if (mean === null || median === null || median <= 0) return null
  const percent = Math.round(Math.abs(mean / median - 1) * 100)
  if (percent < MEAN_MEDIAN_GAP_PERCENT) return null
  const [direction, cause] =
    mean > median
      ? ['高い', '一部の高い取引が平均を引き上げている']
      : ['低い', '一部の安い取引が平均を引き下げている']
  const man = (value: number): string => formatWithUnit(value, MAN_YEN.format, MAN_YEN.unit)
  return `平均（${man(mean)}）は中央値（${man(median)}）より ${percent}% ${direction}——${cause}。答えでもそう言う。`
}

/** 個々の物件の価格ではないこと（AI に渡す読み方の 1 文）。 */
const NOT_LISTING_JA = '個々の物件・売り出しの価格ではない。'

/** 順位の読み方の材料：添え方の例（「荒川区役所前 5,780 万円（17件・平均築21.4年）」・先頭の行）と、安い順か。 */
export type CondoRankingReading = {
  readonly exampleJa: string | null
  readonly cheapFirst: boolean
}

/**
 * 順位の道具に渡す読み方（70㎡換算の順位だけ・**画面には出さない**・2026-12-12・PR-5・計画 §7.1・D-12）。行ごとの件数と平均築年数は
 * 行の `note`（共通 API の `noteJa`）。添え方は先頭の行の例で渡す（言い方だけでは、A/B の 1 組目で件数も築年数も添えなかった）。
 * 安い順は、上位に古い物件の取引が多い駅が来やすい（§3.6）——先頭の駅を例の形で書かせ（平均築年数が答えに出る）、そのことを一言
 * 添えさせる（「上位の駅の平均築年数にも触れる」の版は、3 組のうち 1 組しか築年数に触れなかった）。
 */
export function condoRankingReadingJa(
  reading: CondoRankingReading = { exampleJa: null, cheapFirst: false },
): string {
  const period = currentPeriodJa()
  const when = period === null ? '' : `・${period}`
  const attach =
    reading.exampleJa === null
      ? '値を言うときは、行の note（件数・平均築年数）も添える。'
      : `駅の値を言うときは、その行の note を括弧で添える（例「${reading.exampleJa}」）。`
  const cheap = reading.cheapFirst
    ? '安い順の答えには、先頭の駅を例の形で書き、古い物件の取引が多い駅は安く出ることを一言添える。'
    : ''
  return (
    `値は、各駅を最寄駅とする中古マンションの取引（徒歩15分以内${when}）を 70㎡に換算した平均。${NOT_LISTING_JA}` +
    `${attach}${cheap}`
  )
}

/** 期間の言い方（カタログの今の値の項目が持つ・「2024年7月〜2026年6月」）。 */
function currentPeriodJa(): string | null {
  return getEntry(CONDO_KEYS.price)?.periodJa ?? null
}

/** 増減率の期間の長さと年（「5 年＝2021→2026年、10 年＝2016→2026年、15 年＝2011→2026年」・カタログの増減率の項目から）。 */
export function condoGrowthSpansJa(): string {
  return entries
    .flatMap((entry) =>
      entry.baseMetric === GROWTH_FAMILY && entry.year !== null && entry.yearBase !== null
        ? [{ year: entry.year, base: entry.yearBase }]
        : [],
    )
    .sort((a, b) => b.base - a.base)
    .map(({ year, base }) => `${year - base} 年＝${base}→${year}年`)
    .join('、')
}

/** 単位つきの行（値が無ければ出さない）。 */
function valueRow(
  label: string,
  value: number | null,
  unit: { readonly format: MetricFormat; readonly unit: string },
  flagged = false,
): PanelStat[] {
  return value === null
    ? []
    : [{ label, value: formatWithUnit(value, unit.format, unit.unit), flagged }]
}

const MAN_YEN = { format: 'man_yen', unit: '万円' } as const
const YEARS = { format: 'decimal1', unit: '年' } as const
const SQUARE_M = { format: 'decimal1', unit: '㎡' } as const
const COUNT = { format: 'int', unit: '件' } as const

/** 件数の内訳の注記（「件数の内訳：取引価格情報 76 件・成約価格情報 174 件」）。 */
function breakdownNote(detail: StationDetail): string | null {
  const torihiki = valueOf(detail, CONDO_KEYS.countTorihiki) ?? 0
  const seiyaku = valueOf(detail, CONDO_KEYS.countSeiyaku) ?? 0
  if (torihiki + seiyaku === 0) return null
  return `件数の内訳：取引価格情報 ${formatNumber(torihiki, 'int')} 件・成約価格情報 ${formatNumber(seiyaku, 'int')} 件`
}

/** 期間の行（カタログに無ければ出さない）。 */
function periodRow(): PanelStat[] {
  const period = currentPeriodJa()
  return period === null ? [] : [{ label: '期間', value: period, flagged: false }]
}

/** 値の無い駅（10 件未満）の表：出せないこと・件数・期間。 */
function shortTable(detail: StationDetail, size: PanelSize): StatTablePanel {
  const count = valueOf(detail, CONDO_KEYS.count) ?? 0
  return {
    type: 'statTable',
    title: TITLE_NOW,
    rows: [
      { label: '70㎡換算（平均）', value: `出せません（${MIN_COUNT}件未満）`, flagged: false },
      { label: '件数', value: `${formatNumber(count, 'int')} 件`, flagged: false },
      ...periodRow(),
    ],
    note: null,
    size,
  }
}

/** 今の値の表。 */
export function condoNowPanel(detail: StationDetail, size: PanelSize = 'full'): StatTablePanel {
  const price = pointOf(detail, CONDO_KEYS.price)
  if (price === undefined || price.value === null) return shortTable(detail, size)
  const notes = [
    breakdownNote(detail),
    price.flagged ? '件数が20件未満のため参考値です' : null,
  ].filter((note): note is string => note !== null)
  return {
    type: 'statTable',
    title: TITLE_NOW,
    rows: [
      ...valueRow('70㎡換算（平均）', price.value, MAN_YEN, price.flagged),
      ...valueRow('中央値', valueOf(detail, CONDO_KEYS.median), MAN_YEN),
      ...valueRow('平均築年数', valueOf(detail, CONDO_KEYS.age), YEARS),
      ...valueRow('平均面積', valueOf(detail, CONDO_KEYS.area), SQUARE_M),
      ...valueRow('件数', valueOf(detail, CONDO_KEYS.count), COUNT),
      ...periodRow(),
    ],
    note: notes.length === 0 ? null : notes.join('。'),
    size,
  }
}

/** 中古マンションタブ 1 枚分の Panel[]（今の値の表 → 推移の図）。半径に依らない（半径の切り替えで変わらない）。 */
export function condoPanels(detail: StationDetail, size: PanelSize = 'full'): Panel[] {
  const trend = condoTrendPanel(detail, size)
  return [condoNowPanel(detail, size), ...(trend === null ? [] : [trend])]
}

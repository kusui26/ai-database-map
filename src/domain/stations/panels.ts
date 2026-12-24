/**
 * ドメイン：StationDetail → GUI Chat Protocol の Panel（純関数）。
 *
 * クリック（P5 の詳細パネル）と会話（Step2 のチャット）は、この同一の Panel[] を消費する
 * （.claude/CLAUDE.md §2「API こそがプロダクト」）。UI にメトリクスの意味づけを埋めない。
 * 各カテゴリ（乗降・人口・所得・地価・バス・事業所・従業者）の Panel を選択半径で組み立てる。
 */

import { type MetricSeries, type StationDetail, type StationRow } from '@/shared/api'
import {
  type Bar,
  type Panel,
  type PanelSize,
  type PanelStat,
  type ReliabilityFlag,
  type StationCardPanel,
  type StatTablePanel,
  type TrendChartPanel,
  type TrendSeries,
} from '@/shared/protocol'
import { CATEGORY_COLORS, RADII_M, radiusLabel } from '@/shared/constants'
import { formatNumber, formatWithUnit } from '@/shared/format'
import { baseMetricLabel, vintageLabel } from '@/domain/metrics'
import { provisionalFlagLabel, provisionalPointNote } from '@/domain/metrics/provisional'
import { ageStructurePanel } from './age-structure'
import {
  H30_VINTAGE,
  isWithoutProjection,
  projectionBaseNoteJa,
  R6_BASE_YEAR,
  R6_VINTAGE,
} from './projection-base'
import { chartPoint, seriesAt, toXY } from './series'

/** バス「現行」の代表年（P11 2022年度＋P36 2023年度 → 2023）。2点折れ線の現在側の x。 */
const BUS_CURRENT_YEAR = 2023

/** 最新乗降客数の整形（int・人/日）。単位の意味づけはドメインが持つ（UI に埋めない）。 */
export function formatPaxLatest(value: number | null): string {
  return formatWithUnit(value, 'int', '人/日')
}

/** 駅の信頼性バッジ（時系列の完全性など・カード見出し級の注意）。 */
function stationBadges(station: StationRow): ReliabilityFlag[] {
  if (station.levelComplete === false) {
    return [{ label: '乗降 時系列に欠損あり', level: 'warn' }]
  }
  return []
}

/** 駅カード Panel（駅名・県・延べ事業者数・最新乗降客・信頼性バッジ）。 */
export function stationCardPanel(
  detail: StationDetail,
  size: PanelSize = 'full',
): StationCardPanel {
  return stationCardPanelOf(detail.station, size)
}

/** 駅の属性だけから駅カードを作る（駅周辺のプロフィールのように、系列を持たない応答から・2026-10-09 B4）。 */
export function stationCardPanelOf(s: StationRow, size: PanelSize = 'full'): StationCardPanel {
  return {
    type: 'stationCard',
    grp: s.grp,
    stationName: s.stationName,
    label: s.label,
    prefecture: s.prefecture,
    // 具体的な社名（P5d の operators）。欠損時は延べ社数にフォールバック。
    operators: s.operators ?? (s.nOp === null ? null : `延べ${s.nOp}社`),
    paxLatest: s.paxLatest,
    badges: stationBadges(s),
    size,
  }
}

/** pax_rate 系列 → 要約スタッツ（前年比 → コロナ前後比の順・整形済み文字列＋フラグ）。 */
function paxRateStats(rate: MetricSeries | undefined): PanelStat[] {
  if (rate === undefined) return []
  const byKey = new Map(rate.points.map((point) => [point.key, point]))
  const LABELS: readonly { key: string; label: string }[] = [
    { key: 'rate_yoy', label: '前年比' },
    { key: 'rate_covid', label: 'コロナ前後比' },
  ]
  return LABELS.flatMap(({ key, label }) => {
    const point = byKey.get(key)
    return point === undefined ? [] : [{ label, value: point.formatted, flagged: point.flagged }]
  })
}

/** 乗降客数の推移 Panel（折れ線＋前年比/コロナ前後比の KPI）。 */
export function paxTrendPanel(detail: StationDetail, size: PanelSize = 'full'): TrendChartPanel {
  const pax = detail.series.find((series) => series.baseMetric === 'pax')
  const rate = detail.series.find((series) => series.baseMetric === 'pax_rate')
  return {
    type: 'trendChart',
    title: '乗降客数の推移',
    unit: pax?.unit ?? '人/日',
    format: pax?.format ?? 'int',
    category: 'passenger',
    flags: [],
    series: [
      { label: baseMetricLabel('pax'), points: toXY(pax), color: CATEGORY_COLORS.passenger },
    ],
    stats: paxRateStats(rate),
    size,
  }
}

/** 割り振って作った年の人口に注意の印が立っている駅だけの注意（2025 年・D-10）。無ければ空。 */
function provisionalFlags(detail: StationDetail, radiusM: number): ReliabilityFlag[] {
  const points = seriesAt(detail, 'pop', radiusM)?.points ?? []
  return points.flatMap((point): ReliabilityFlag[] => {
    const label = point.flagged ? provisionalFlagLabel(point.key) : null
    return label === null ? [] : [{ label, level: 'warn' }]
  })
}

/**
 * 将来推計の断り：もとの年に人がいなかったので無い（`projection-base.ts` が外す）か、2025 年の人口を反映していない（食い違う駅だけ）。
 * どちらでもない駅では空。
 */
function projectionFlags(detail: StationDetail, radiusM: number): ReliabilityFlag[] {
  if (isWithoutProjection(detail, radiusM)) {
    const noneJa = `将来推計人口と、${R6_BASE_YEAR}年以降の年齢別の人口は無い`
    return [{ label: `${noneJa}（${R6_BASE_YEAR}年に人が住んでいなかったため）`, level: 'info' }]
  }
  const noteJa = projectionBaseNoteJa(detail, radiusM)
  if (noteJa === null) return []
  return [{ label: `${vintageLabel(R6_VINTAGE)}：${noteJa.replace(/。$/, '')}`, level: 'info' }]
}

/** 人口タブの信頼性フラグ（2025 年の参考値・lowbase 警告・将来推計の断り・H30 推計誤差・500m 秘匿割合）。 */
function populationFlags(detail: StationDetail, radiusM: number): ReliabilityFlag[] {
  const flags: ReliabilityFlag[] = provisionalFlags(detail, radiusM)

  const growth = seriesAt(detail, 'pop_gr', radiusM)
  if (growth?.points.some((point) => point.flagged) === true) {
    flags.push({ label: '母数が小さく増減率は参考値', level: 'warn' })
  }

  flags.push(...projectionFlags(detail, radiusM))

  const errPoint = seriesAt(detail, 'pop_err', radiusM, 2018)?.points[0]
  if (errPoint !== undefined && errPoint.value !== null) {
    flags.push({ label: `H30推計は2020年実績を ${errPoint.formatted} 乖離`, level: 'info' })
  }

  if (radiusM === 500) {
    const hidden = seriesAt(detail, 'pop_hidden_ratio', radiusM)?.points.at(-1)
    if (hidden !== undefined && hidden.value !== null) {
      flags.push({
        label: `500m圏は秘匿・合算メッシュ割合 ${hidden.formatted}（${hidden.year}年）`,
        level: 'info',
      })
    }
  }

  return flags
}

/**
 * 実績の点。割り振って作った年（2025 年）の点だけ、作り方の断りを補足に持つ（ホバーと AI の要約に出る）。線は分けない——どの年も
 * 国勢調査の人数を円に割り振った値で、2025 年だけ印を変えると、中古マンションの「今の値」の印と意味が混ざる（D-4）。
 */
function actualPoints(series: MetricSeries | undefined): ReturnType<typeof chartPoint>[] {
  return (series?.points ?? []).flatMap((point) =>
    point.year === null
      ? []
      : [
          chartPoint(
            point.year,
            point.value,
            point.value === null ? undefined : provisionalPointNote(point.key),
          ),
        ],
  )
}

/**
 * 将来推計の線（R6・前の版の H30）。R6 が無い所（2020 年に人がいなかった）では、H30 だけを出さない——当たり具合を見比べるための線で、
 * 1 本だけだと今の推計に見える。H30 だけが無い所（2015 年は避難で人のいなかった浪江など）は、R6 だけを出す。
 */
function projectionLines(detail: StationDetail, radiusM: number): readonly TrendSeries[] {
  const predR6 = seriesAt(detail, 'pop_pred', radiusM, R6_VINTAGE)
  const predH30 = seriesAt(detail, 'pop_pred', radiusM, H30_VINTAGE)
  if (predR6 === undefined) return []
  const lines: readonly TrendSeries[] = [
    { label: 'R6推計', points: toXY(predR6), color: CATEGORY_COLORS.population, dashed: true },
    {
      label: 'H30推計',
      points: toXY(predH30),
      color: CATEGORY_COLORS.population_forecast,
      dashed: true,
    },
  ]
  return lines.filter(({ points }) => points.length > 0)
}

/** 人口の重ねチャート Panel（実績実線＋R6/H30 推計破線・凡例トグルは Chart.js が担う）。 */
function populationTrendPanel(
  detail: StationDetail,
  radiusM: number,
  size: PanelSize,
): TrendChartPanel {
  const actual = seriesAt(detail, 'pop', radiusM)
  const projections = projectionLines(detail, radiusM)
  const linesJa = projections.length === 0 ? '実績' : '実績・将来推計'
  return {
    type: 'trendChart',
    title: `人口の推移（${linesJa}・${radiusLabel(radiusM)}圏）`,
    unit: actual?.unit ?? '人',
    format: actual?.format ?? 'int',
    category: 'population',
    flags: populationFlags(detail, radiusM),
    series: [
      { label: '実績', points: actualPoints(actual), color: CATEGORY_COLORS.population },
      ...projections,
    ],
    size,
  }
}

/** 国勢調査の間隔（年）。 */
const CENSUS_INTERVAL_YEARS = 5

/**
 * 人口増減率の表に出す年の組（`docs/261222_PLAN_population_2025_update.md` D-6・2026-12-24）：続く国勢調査の 5 年ごとの組と、
 * 各年からいちばん新しい年への組。途中の年で終わる長い組（1995→2020年など）は出さない——2025 年が入って 15 行になり、「今まで」の組が
 * 2 通り並んだ。順位・散布・データセットでは今までどおり選べる。並びは系列のまま（続く 5 年 → 長い組は新しい年から）。
 */
function shownGrowth(series: MetricSeries | undefined): MetricSeries | undefined {
  if (series === undefined) return undefined
  const newest = Math.max(...series.points.map((point) => point.year ?? 0))
  const points = series.points.filter(
    ({ year, yearBase }) =>
      year === newest || (year ?? 0) - (yearBase ?? 0) === CENSUS_INTERVAL_YEARS,
  )
  return { ...series, points }
}

/**
 * 人口増減率のミニ表 Panel（選択半径の年の組・lowbase は各行 ⚠）。押すと開くに畳む（D-5）。
 * 行の無い駅（その半径に人が住んでいない駅＝500m で 29 駅など）では出さない（事業所・従業者の増減率と同じ）。
 */
function populationGrowthTable(detail: StationDetail, radiusM: number, size: PanelSize): Panel[] {
  const rows = growthRows(shownGrowth(seriesAt(detail, 'pop_gr', radiusM)))
  if (rows.length === 0) return []
  return [{ type: 'statTable', title: '人口増減率', rows, note: null, folded: true, size }]
}

/**
 * 人口タブ 1 枚分の Panel[]（人口の推移 → 年齢別の人口 → 人口増減率）。選択半径で再計算（再フェッチ不要）。
 *
 * 人口増減率の表は、タブでもチャットの中（compact）でも「人口増減率（行の数）」の 1 行に畳む（計画書 261122 D-5）——
 * 年齢の図を足しても、タブとチャットが大きく伸びないように。畳んでも行は消さない：AI への要約
 * （`summarizePanels(panelsForStationDetail)`）はこのパネルから作るので、出さないと AI が増減率を読めなくなる。
 * 年齢の図は、年齢の表に無い駅（と、配備の切り替わりの間の古い応答）では出さない。
 */
export function populationPanels(
  detail: StationDetail,
  radiusM: number,
  size: PanelSize = 'full',
): Panel[] {
  const age = ageStructurePanel(detail, radiusM, size)
  return [
    populationTrendPanel(detail, radiusM, size),
    ...(age === null ? [] : [age]),
    ...populationGrowthTable(detail, radiusM, size),
  ]
}

/** 増減率系列 → ミニ表の行（yearBase→year ラベル・整形済み値・lown フラグ）。接頭辞付与可。 */
function growthRows(series: MetricSeries | undefined, prefix = ''): PanelStat[] {
  return (series?.points ?? []).map((point) => ({
    label: `${prefix}${point.yearBase ?? '?'}→${point.year ?? '?'}`,
    value: point.formatted,
    flagged: point.flagged,
  }))
}

/** 地価タブ：最寄公示カード＋半径別中央値バー＋増減率表（500m/20km はカタログで自動フォールド）。 */
export function landPricePanels(
  detail: StationDetail,
  radiusM: number,
  size: PanelSize = 'full',
): Panel[] {
  const panels: Panel[] = []

  // 最寄の地価公示（半径非依存）：価格・用途・距離
  const near = detail.series.find((series) => series.baseMetric === 'lp_near')
  const price = near?.points.find((point) => point.key === 'lp_near_price')
  const dist = near?.points.find((point) => point.key === 'lp_near_dist_m')
  const nearRows: PanelStat[] = []
  if (price !== undefined) {
    nearRows.push({
      label: '公示価格',
      value: formatWithUnit(price.value, 'yen', '円/㎡'),
      flagged: false,
    })
  }
  if (detail.station.lpNearUse !== null) {
    nearRows.push({ label: '用途', value: detail.station.lpNearUse, flagged: false })
  }
  if (dist !== undefined) {
    nearRows.push({
      label: '最寄地点まで',
      value: formatWithUnit(dist.value, 'int', 'm'),
      flagged: false,
    })
  }
  if (nearRows.length > 0) {
    panels.push({ type: 'statTable', title: '最寄の地価公示', rows: nearRows, note: null, size })
  }

  // 中央値の推移（選択半径の折れ線＝乗降/人口と同形式・P5e）。20km は lp_med なし＝自動フォールド。
  const lpMed = seriesAt(detail, 'lp_med', radiusM)
  if (lpMed !== undefined && lpMed.points.some((point) => point.value !== null)) {
    panels.push({
      type: 'trendChart',
      title: `地価中央値の推移（${radiusLabel(radiusM)}圏）`,
      unit: '円/㎡',
      format: 'yen',
      category: 'land_price',
      flags: lpMed.points.some((point) => point.flagged)
        ? [{ label: '公示地点が少なく中央値は参考値', level: 'warn' }]
        : [],
      series: [{ label: '地価中央値', points: toXY(lpMed), color: CATEGORY_COLORS.land_price }],
      size,
    })
  }

  // 中央値（半径別・最新年）：500m〜10km の横棒＝空間比較の補助（20km はデータなし＝自動フォールド）。
  const medBars: Bar[] = RADII_M.flatMap((radius) => {
    const point = seriesAt(detail, 'lp_med', radius)?.points.at(-1)
    if (point === undefined || point.value === null) return []
    return [
      {
        label: radiusLabel(radius),
        value: point.value,
        formatted: point.formatted,
        flagged: point.flagged,
        emphasis: radius === radiusM,
      },
    ]
  })
  if (medBars.length > 0) {
    panels.push({
      type: 'barChart',
      title: '地価中央値（半径別・最新年）',
      unit: '円/㎡',
      format: 'yen',
      category: 'land_price',
      bars: medBars,
      flags: [],
      note: null,
      size,
    })
  }

  // 増減率（選択半径・5 期間）：500m/20km は非対応 → 注記
  const growth = seriesAt(detail, 'lp_gr', radiusM)
  const grRows = growthRows(growth)
  panels.push({
    type: 'statTable',
    title: `地価増減率（${radiusLabel(radiusM)}圏）`,
    rows: grRows,
    note:
      grRows.length === 0
        ? `${radiusLabel(radiusM)}圏は公示地価の増減率が非対応です（500m・20km は算出対象外）。`
        : null,
    size,
  })

  return panels
}

/** バスタブ：2010→現在の対比バー＋一般/高速内訳・対2010年増減率（lown ⚠）。 */
export function busPanels(
  detail: StationDetail,
  radiusM: number,
  size: PanelSize = 'full',
): Panel[] {
  const panels: Panel[] = []

  // 停留所数の推移：2010年度 → 現在の 2 点折れ線（データは2時点のみ・P5e）
  const now = seriesAt(detail, 'bus_n', radiusM)?.points[0]
  const y2010 = seriesAt(detail, 'bus_n2010', radiusM)?.points[0]
  const busPoints: { x: number; y: number | null }[] = []
  if (y2010 !== undefined && y2010.value !== null) busPoints.push({ x: 2010, y: y2010.value })
  if (now !== undefined && now.value !== null) busPoints.push({ x: BUS_CURRENT_YEAR, y: now.value })
  if (busPoints.length > 0) {
    panels.push({
      type: 'trendChart',
      title: `バス停留所数の推移（${radiusLabel(radiusM)}圏）`,
      unit: '箇所',
      format: 'int',
      category: 'bus',
      flags: [],
      series: [{ label: 'バス停留所数', points: busPoints, color: CATEGORY_COLORS.bus }],
      size,
    })
  }

  const local = seriesAt(detail, 'bus_n_local', radiusM)?.points[0]
  const highway = seriesAt(detail, 'bus_n_hw', radiusM)?.points[0]
  const growth = seriesAt(detail, 'bus_gr', radiusM)?.points[0]
  const rows: PanelStat[] = []
  if (local !== undefined) {
    rows.push({
      label: '一般バス停',
      value: formatWithUnit(local.value, 'int', '箇所'),
      flagged: false,
    })
  }
  if (highway !== undefined) {
    rows.push({
      label: '高速バス停',
      value: formatWithUnit(highway.value, 'int', '箇所'),
      flagged: false,
    })
  }
  if (growth !== undefined) {
    rows.push({ label: '対2010年 増減率', value: growth.formatted, flagged: growth.flagged })
  }
  if (rows.length > 0) {
    panels.push({ type: 'statTable', title: '内訳・増減', rows, note: null, size })
  }

  return panels
}

/** 事業所タブ：事業所数の推移（3 時点）＋増減率（9年/5年・estab_gr_lown ⚠）。従業者は独立タブ。 */
export function establishmentPanels(
  detail: StationDetail,
  radiusM: number,
  size: PanelSize = 'full',
): Panel[] {
  const panels: Panel[] = []

  const estab = seriesAt(detail, 'estab_n', radiusM)
  if (estab !== undefined && estab.points.length > 0) {
    panels.push({
      type: 'trendChart',
      title: '事業所数の推移',
      unit: estab.unit,
      format: estab.format,
      category: 'establishment',
      flags: [],
      series: [{ label: '事業所数', points: toXY(estab), color: CATEGORY_COLORS.establishment }],
      size,
    })
  }

  const rows = growthRows(seriesAt(detail, 'estab_gr', radiusM))
  if (rows.length > 0) {
    panels.push({ type: 'statTable', title: '事業所数 増減率', rows, note: null, size })
  }

  return panels
}

/** 従業者タブ：従業者数の推移（3 時点）＋増減率（9年/5年・estab_gr_lown ⚠）。 */
export function employeePanels(
  detail: StationDetail,
  radiusM: number,
  size: PanelSize = 'full',
): Panel[] {
  const panels: Panel[] = []

  const emp = seriesAt(detail, 'emp_n', radiusM)
  if (emp !== undefined && emp.points.length > 0) {
    panels.push({
      type: 'trendChart',
      title: '従業者数の推移',
      unit: emp.unit,
      format: emp.format,
      category: 'employee',
      flags: [],
      series: [{ label: '従業者数', points: toXY(emp), color: CATEGORY_COLORS.employee }],
      size,
    })
  }

  const rows = growthRows(seriesAt(detail, 'emp_gr', radiusM))
  if (rows.length > 0) {
    panels.push({ type: 'statTable', title: '従業者数 増減率', rows, note: null, size })
  }

  return panels
}

/**
 * 所得タブ：1 人当たり課税対象所得の推移 ＋ 半径別 ＋ 総額 ＋ 1 人当たりの増減率（docs/income.md §6）。
 *
 * 政令市（`inc_city_only`）は**点ごとのバッジではなくタブの注記**にする。所得は市区町村単位でしか
 * 公表されないので 500m〜1km ではどの駅も自区市町村の平均になり（docs/income.md §11 の限界 #1）、
 * 「政令市かどうか」は点の属性というより駅の置かれた条件だから。
 */
export function incomePanels(
  detail: StationDetail,
  radiusM: number,
  size: PanelSize = 'full',
): Panel[] {
  const panels: Panel[] = []
  const radius = radiusLabel(radiusM)

  const perCapita = seriesAt(detail, 'inc_pc', radiusM)
  const total = seriesAt(detail, 'inc_total', radiusM)
  // 総額の notice が政令市フラグ（カタログ駆動）。1 点でも立てばこの半径は市平均が主。
  const cityOnly = total?.points.some((point) => point.flagged) === true
  const lowDenominator = perCapita?.points.some((point) => point.flagged) === true

  if (perCapita !== undefined && perCapita.points.some((point) => point.value !== null)) {
    panels.push({
      type: 'trendChart',
      title: `1人当たり課税対象所得の推移（${radius}圏）`,
      unit: perCapita.unit,
      format: perCapita.format,
      category: 'income',
      flags: lowDenominator
        ? [{ label: '納税義務者が少なく1人当たりは参考値', level: 'warn' }]
        : [],
      series: [
        {
          label: baseMetricLabel('inc_pc'),
          points: toXY(perCapita),
          color: CATEGORY_COLORS.income,
        },
      ],
      stats: incomeStats(perCapita),
      size,
    })
  }

  // 半径別（最新年度）：都心に近いほど高いか／周辺と比べてどうかを空間で見る。
  const perCapitaBars: Bar[] = RADII_M.flatMap((candidate) => {
    const point = seriesAt(detail, 'inc_pc', candidate)?.points.at(-1)
    if (point === undefined || point.value === null) return []
    return [
      {
        label: radiusLabel(candidate),
        value: point.value,
        formatted: point.formatted,
        flagged: point.flagged,
        emphasis: candidate === radiusM,
      },
    ]
  })
  if (perCapitaBars.length > 0) {
    panels.push({
      type: 'barChart',
      title: '1人当たり課税対象所得（半径別・最新年度）',
      unit: perCapita?.unit ?? '万円/人',
      format: perCapita?.format ?? 'decimal1',
      category: 'income',
      bars: perCapitaBars,
      flags: [],
      note: null,
      size,
    })
  }

  panels.push(
    ...withNoteOnLast(
      [
        ...incomeTotalTable(total, radius, size),
        ...incomeGrowthTable(seriesAt(detail, 'inc_gr', radiusM), radius, size),
      ],
      incomeNote(cityOnly),
    ),
  )

  return panels
}

/**
 * 課税対象所得の総額（規模）の表：最新年度の 1 行。
 *
 * 総額（規模）と 1 人当たりの増減率は**主語が違う**ので表を分ける。1 つの表に混ぜていた頃は
 * 「+57.0%」が総額の増減率に見え、さらに行が 2 列のセルに収まらず隣の列の文字と重なっていた
 * （docs/260816_stat_table_layout.md）。主語は表題・行は年次にすると、人口・地価・事業所と同じ形になる。
 */
function incomeTotalTable(
  total: MetricSeries | undefined,
  radius: string,
  size: PanelSize,
): StatTablePanel[] {
  const latest = total?.points.at(-1)
  if (latest === undefined) return []
  const row: PanelStat = {
    label: `${latest.year ?? '?'}年度`,
    value: formatWithUnit(latest.value, total?.format ?? 'int', total?.unit ?? '百万円'),
    flagged: false,
  }
  return [
    { type: 'statTable', title: `課税対象所得 総額（${radius}圏）`, rows: [row], note: null, size },
  ]
}

/** 1 人当たり課税対象所得の増減率の表（カタログの `inc_gr` は 1 人当たりの率）。 */
function incomeGrowthTable(
  growth: MetricSeries | undefined,
  radius: string,
  size: PanelSize,
): StatTablePanel[] {
  const rows = growthRows(growth)
  if (rows.length === 0) return []
  return [
    {
      type: 'statTable',
      title: `1人当たり課税対象所得 増減率（${radius}圏）`,
      rows,
      note: null,
      size,
    },
  ]
}

/** 注記（所得の定義・按分・政令市）はタブ全体に効くので、最後の表にだけ添える。 */
function withNoteOnLast(tables: StatTablePanel[], note: string): StatTablePanel[] {
  return tables.map((table, index) => (index === tables.length - 1 ? { ...table, note } : table))
}

/** 全国の市区町村の 1 人当たり課税対象所得 中央値（2025年度・docs/income.md §1）。 */
const INCOME_NATIONWIDE_MEDIAN = 309.9

/** 1 人当たり所得の要約（最新年度の水準と、全国の市区町村中央値との比）。 */
function incomeStats(series: MetricSeries): PanelStat[] {
  const latest = series.points.at(-1)
  if (latest === undefined || latest.value === null) return []
  const ratio = (latest.value / INCOME_NATIONWIDE_MEDIAN - 1) * 100
  return [
    { label: `${latest.year ?? '?'}年度`, value: latest.formatted, flagged: latest.flagged },
    {
      label: '全国の市区町村中央値比',
      value: formatNumber(ratio, 'percent1', { signed: true }),
      flagged: latest.flagged,
    },
  ]
}

/** 所得タブの注記（読み違えやすい 2 点＋政令市のときだけ粒度）。 */
function incomeNote(cityOnly: boolean): string {
  const notes = [
    '「所得」は給与収入ではなく給与所得控除後の額です（N年度の課税＝N−1年の所得）。',
    '市区町村の値を半径内の15〜64歳人口で按分しています。',
  ]
  if (cityOnly) {
    notes.push('この半径の納税義務者は過半が政令指定都市に属するため、値は市全体の平均が主です。')
  }
  return notes.join('')
}

// --- 売上（docs/sales.md §7・260816） ------------------------------------

/** 積み上げの内訳（下から小売・飲食宿泊・娯楽）。同系色の濃淡で「1 つの全体の部分」に見せる。 */
const SALES_BREAKDOWN: readonly { baseMetric: string; label: string; color: string }[] = [
  { baseMetric: 'sales_retail', label: '小売', color: CATEGORY_COLORS.sales },
  { baseMetric: 'sales_food', label: '飲食・宿泊', color: '#fb923c' }, // orange-400
  { baseMetric: 'sales_leisure', label: '娯楽ほか', color: '#fdba74' }, // orange-300
]

/** 産業別の従業者数 増減率（マス→内訳の順）。売上は推計なので、変化の裏取りは実測のこちら。 */
const SALES_EMPLOYEE_GROWTH: readonly { baseMetric: string; label: string }[] = [
  { baseMetric: 'emp_dest_gr', label: '3業種計' },
  { baseMetric: 'emp_trade_gr', label: '卸売・小売' },
  { baseMetric: 'emp_food_gr', label: '宿泊・飲食' },
  { baseMetric: 'emp_life_gr', label: '生活関連・娯楽' },
]

/** 売上タブの注記（推計であること・業種の定義・対象期間・母集団の揃え方）。 */
const SALES_NOTE = [
  '売上は推計値です（500mメッシュの産業別従業者数 × その市区町村の従業者1人当たり売上）。従業者数は実測。',
  '小売は卸売を含まず、娯楽は本社の一括計上を除いています（卸売・製造業は含みません）。',
  '対象期間は2016年調査＝2015年、2021年調査＝2020年（コロナ1年目）の各1年間です。',
  '2021年の小売は個人経営分を推計で足して2016年と母集団を揃えています。',
].join('')

/** 増減率系列の期間ラベル（`2016→2021年`）。年はカタログ由来で、表示に直書きしない。 */
function spanLabel(series: MetricSeries | undefined): string {
  const point = series?.points.at(-1)
  return point === undefined ? '' : `${point.yearBase ?? '?'}→${point.year ?? '?'}年`
}

/**
 * 売上タブの注意（低分母と増減率の信頼性は、該当するときだけ出す）。
 *
 * 増減率のフラグは「低分母」と「娯楽の集計定義が年で揃わない」の OR（`sales_gr_unrel`）。
 * どちらかは値からは区別できないので、両方を含む 1 文にする（docs/sales.md §5.3・§12-9）。
 */
function salesFlags(dest: MetricSeries, growth: MetricSeries | undefined): ReliabilityFlag[] {
  const flags: ReliabilityFlag[] = []
  if (dest.points.some((point) => point.flagged)) {
    flags.push({ label: '半径内の対象従業者が少なく推計は参考値', level: 'warn' })
  }
  if (growth?.points.some((point) => point.flagged) === true) {
    flags.push({
      label: '増減率は参考値（分母が小さい、または娯楽の集計定義が年で揃わない）',
      level: 'warn',
    })
  }
  return flags
}

/** 売上の要約（最新調査の合計 → 前回調査比）。マス→変化の順に読ませる（§13）。 */
function salesStats(dest: MetricSeries, growth: MetricSeries | undefined): PanelStat[] {
  const latest = dest.points.at(-1)
  if (latest === undefined || latest.value === null) return []
  const change = growth?.points.at(-1)
  const changeStat: PanelStat[] =
    change === undefined || change.value === null
      ? []
      : [{ label: `${change.yearBase ?? '?'}年調査比`, value: change.formatted, flagged: change.flagged }]
  return [
    {
      label: `${latest.year ?? '?'}年調査 合計`,
      value: formatWithUnit(latest.value, dest.format, dest.unit),
      flagged: latest.flagged,
    },
    ...changeStat,
  ]
}

/**
 * 売上タブ：目的地としての売上の積み上げ（2 時点）→ 半径別 → 産業別従業者の増減率。
 *
 * 読む順は**マス（合計と増減率）→ 内訳（業種）→ 空間（半径）→ 実測（従業者）**。
 * 売上は市区町村値をメッシュの従業者数で按分した**推計**なので、変化の裏取りに使える
 * **実測の従業者数**を同じタブに置く（docs/sales.md §11 の限界 1）。
 */
export function salesPanels(
  detail: StationDetail,
  radiusM: number,
  size: PanelSize = 'full',
): Panel[] {
  const panels: Panel[] = []
  const radius = radiusLabel(radiusM)
  const dest = seriesAt(detail, 'sales_dest', radiusM)
  const destGrowth = seriesAt(detail, 'sales_dest_gr', radiusM)

  if (dest !== undefined && dest.points.some((point) => point.value !== null)) {
    panels.push({
      type: 'trendChart',
      title: `目的地としての売上（${radius}圏）`,
      unit: dest.unit,
      format: dest.format,
      category: 'sales',
      stacked: true, // 2 時点 × 3 業種の積み上げ縦棒（合計と内訳を 1 枚で読む）
      // 棒の上に出す合計は、内訳の丸め和ではなく目的地計そのもの（KPI と 0.1 もズレないように）
      totals: toXY(dest),
      flags: salesFlags(dest, destGrowth),
      series: SALES_BREAKDOWN.map(({ baseMetric, label, color }) => ({
        label,
        points: toXY(seriesAt(detail, baseMetric, radiusM)),
        color,
      })),
      stats: salesStats(dest, destGrowth),
      size,
    })
  }

  // 半径別（最新調査）：半径を広げたときの伸び方＝商圏の広がり。
  const destBars: Bar[] = RADII_M.flatMap((candidate) => {
    const point = seriesAt(detail, 'sales_dest', candidate)?.points.at(-1)
    if (point === undefined || point.value === null) return []
    return [
      {
        label: radiusLabel(candidate),
        value: point.value,
        formatted: point.formatted,
        flagged: point.flagged,
        emphasis: candidate === radiusM,
      },
    ]
  })
  if (destBars.length > 0) {
    const latestYear = dest?.points.at(-1)?.year
    panels.push({
      type: 'barChart',
      title: `目的地としての売上（半径別${latestYear === undefined ? '' : `・${latestYear}年調査`}）`,
      unit: dest?.unit ?? '億円',
      format: dest?.format ?? 'decimal1',
      category: 'sales',
      bars: destBars,
      flags: [],
      note: null,
      size,
    })
  }

  const employeeRows: PanelStat[] = SALES_EMPLOYEE_GROWTH.flatMap(({ baseMetric, label }) => {
    const point = seriesAt(detail, baseMetric, radiusM)?.points.at(-1)
    if (point === undefined || point.value === null) return []
    return [{ label, value: point.formatted, flagged: point.flagged }]
  })
  if (employeeRows.length > 0) {
    const span = spanLabel(seriesAt(detail, 'emp_dest_gr', radiusM))
    panels.push({
      type: 'statTable',
      title: `産業別の従業者数 増減率（実測${span === '' ? '' : `・${span}`}・${radius}圏）`,
      rows: employeeRows,
      note: SALES_NOTE,
      size,
    })
  }

  return panels
}

/** 乗降タブ 1 枚分の Panel[]（駅カード → 推移チャート）。UI/AI が同一配列を描画する。 */
export function passengerPanels(detail: StationDetail, size: PanelSize = 'full'): Panel[] {
  return [stationCardPanel(detail, size), paxTrendPanel(detail, size)]
}

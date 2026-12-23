/**
 * build_dataset の CSV 組み立て（純関数・I/O なし・`docs/260828_research_claude_auth.md` §5.3）。
 *
 * - 列名は既存の命名規約 `{接頭辞}_{年}_{半径}` のカタログキーそのまま——アプリ・ドキュメント・
 *   CSV で語彙が一致する
 * - 値の欠損は**空欄**（データ無し）。フラグ列の欠損は **0**（値 0 は DB に保存しない規約・260816——
 *   欠損＝0 と同義）。この非対称は notes / meta.json に明記する
 * - RFC 4180：カンマ・引用符・改行を含むフィールドは引用する
 */

import { type StationListItem } from '@/shared/api'
import { type DatasetColumnRole } from './columns'

export type DatasetShape = 'wide' | 'long'

/**
 * CSV 組み立てに要る最小の列情報（key と役割・注意だけのフラグ列か）。
 * カタログ由来の `DatasetColumn` も、ハザードの `HazardDatasetColumn`（260903 PR-6）も
 * この形を満たす——組み立ては列の**出自を知らない**。
 */
export type DatasetCsvColumn = {
  readonly key: string
  readonly role: DatasetColumnRole
  readonly noticeOnly?: true
}

/**
 * 駅の識別列（wide の先頭）。municipality_code は他の市区町村統計との結合キー。
 * operators はその駅に乗り入れる会社（乗降の多い順・「・」区切り・2026-12-13）——乗降客数は駅にある全社の合計なので、
 * 他社と共用の駅を CSV で見分けるのに使う（以前は駅ごとに getStationDetail を引かせていた）。
 */
export const DATASET_ID_HEADERS = [
  'grp',
  'station_name',
  'prefecture',
  'municipality',
  'municipality_code',
  'lon',
  'lat',
  'operators',
] as const

/** long 形式の識別列（key / value の前）。 */
const DATASET_LONG_ID_HEADERS = ['grp', 'station_name', 'prefecture'] as const

/** long 形式の列。 */
export const DATASET_LONG_HEADERS = [...DATASET_LONG_ID_HEADERS, 'key', 'value'] as const

/**
 * CSV の形ごとの識別列（meta.json の idColumns）。以前は long でも wide の列を返し、long の CSV に無い列
 * （municipality・lon・lat）を指していた——operators を足すと 1 つ増えるので、形に合わせた（2026-12-13）。
 */
export function datasetIdColumns(shape: DatasetShape): readonly string[] {
  return shape === 'wide' ? DATASET_ID_HEADERS : DATASET_LONG_ID_HEADERS
}

/**
 * grp → { key → value }（`dataset_rows` RPC の返り＝数値。ハザードサマリの結合列
 * （順序尺度の文字列・260903 PR-6）も同じ地図で運ぶため、値は number | string）。
 */
export type DatasetValues = Readonly<Record<string, Readonly<Record<string, number | string>>>>

/** RFC 4180 のフィールド引用。 */
function csvField(raw: string): string {
  return /[",\n\r]/.test(raw) ? `"${raw.replaceAll('"', '""')}"` : raw
}

/** セル値（欠損：値列＝空欄・フラグ列＝0）。undefined を返したら「行ごと出さない」（long）。 */
function cellFor(column: DatasetCsvColumn, value: number | string | undefined): string | undefined {
  if (typeof value === 'number') return String(value)
  if (typeof value === 'string' && value.length > 0) return value
  return column.role === 'flag' ? '0' : undefined
}

/** 駅の識別セル（DATASET_ID_HEADERS と同順。駅名は表示名 label を使う）。 */
function idCells(station: StationListItem): readonly string[] {
  return [
    station.grp,
    station.label,
    station.prefecture,
    station.municipality ?? '',
    station.municipalityCode ?? '',
    String(station.lon),
    String(station.lat),
    station.operators ?? '',
  ]
}

function wideRow(
  station: StationListItem,
  values: DatasetValues,
  columns: readonly DatasetCsvColumn[],
): readonly string[] {
  const row = values[station.grp] ?? {}
  return [...idCells(station), ...columns.map((column) => cellFor(column, row[column.key]) ?? '')]
}

function longRows(
  station: StationListItem,
  values: DatasetValues,
  columns: readonly DatasetCsvColumn[],
): readonly (readonly string[])[] {
  const row = values[station.grp] ?? {}
  return columns.flatMap((column) => {
    const cell = cellFor(column, row[column.key])
    if (cell === undefined) return [] // 値列の欠損は行を作らない（NaN 非格納の規約と同じ）
    return [[station.grp, station.label, station.prefecture, column.key, cell]]
  })
}

/** 全行（ヘッダ含む）を 2 次元で返す（CSV 文字列とプレビューの共通材料）。 */
function tableFor(
  stations: readonly StationListItem[],
  values: DatasetValues,
  columns: readonly DatasetCsvColumn[],
  shape: DatasetShape,
): readonly (readonly string[])[] {
  if (shape === 'wide') {
    return [
      [...DATASET_ID_HEADERS, ...columns.map((column) => column.key)],
      ...stations.map((station) => wideRow(station, values, columns)),
    ]
  }
  return [
    [...DATASET_LONG_HEADERS],
    ...stations.flatMap((station) => longRows(station, values, columns)),
  ]
}

/** CSV 文字列（UTF-8・LF・末尾改行あり・BOM なし＝pandas 既定で崩れない）。 */
export function buildDatasetCsv(
  stations: readonly StationListItem[],
  values: DatasetValues,
  columns: readonly DatasetCsvColumn[],
  shape: DatasetShape,
): string {
  const lines = tableFor(stations, values, columns, shape).map((row) => row.map(csvField).join(','))
  lines.push('') // 末尾改行
  return lines.join('\n')
}

/** データ行数（ヘッダを除く）。 */
export function datasetRowCount(
  stations: readonly StationListItem[],
  values: DatasetValues,
  columns: readonly DatasetCsvColumn[],
  shape: DatasetShape,
): number {
  return tableFor(stations, values, columns, shape).length - 1
}

export type DatasetPreview = {
  readonly header: readonly string[]
  readonly rows: readonly (readonly string[])[]
}

/** プレビュー行の上限（応答を要約に保つ・§5.3「返すのはスキーマとプレビューだけ」）。 */
export const DATASET_PREVIEW_ROWS = 5

/** 先頭 5 行のプレビュー（LLM が列の並びと値の形を確認するためだけの窓）。 */
export function datasetPreview(
  stations: readonly StationListItem[],
  values: DatasetValues,
  columns: readonly DatasetCsvColumn[],
  shape: DatasetShape,
): DatasetPreview {
  const table = tableFor(stations, values, columns, shape)
  const header = table[0] ?? []
  return { header, rows: table.slice(1, 1 + DATASET_PREVIEW_ROWS) }
}

/** 欠損の多い列を上位から並べる（多い順・同数はキー順で決定的）。 */
function topMissing(missingByKey: ReadonlyMap<string, number>): string {
  return [...missingByKey.entries()]
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([key, count]) => `${key}=${count}`)
    .join('・')
}

/**
 * フラグ列の読み方。除外に使うフラグと、注意だけのフラグ（2025 年の人口の参考値・年齢不詳・コロナ前後比の被覆など）で、すすめる
 * 使い方が違う（2026-12-23・以前はどちらにも「除外するか注記」と書いていた）——注意だけの行は値を使えるので、除外すると
 * かえって悪くなる（人口が増えた駅の上位 50 が、本物と 47 → 31 駅しか重ならなくなる・`docs/261222_PLAN_population_2025_update.md` §4.6）。
 *
 * コロナ前後比の注意（`flag_covid`）は、除外に使う極端値（`flag_covid_lown`）の行でも 1 になる。注意だけのほうの文が「除外せず」と
 * 言い切ると、除外する行まで残させる（御厨 +4,778%）ので、除外のフラグも 1 の行はそちらに従うと言う。
 */
function flagNotes(flagColumns: readonly DatasetCsvColumn[]): string[] {
  const notices = flagColumns.filter((column) => column.noticeOnly === true)
  const hasExcluding = notices.length < flagColumns.length
  const unless = hasExcluding ? '（除外のフラグ列も 1 の行は、そちらに従う）' : ''
  return [
    ...(hasExcluding
      ? [
          'フラグ列は 1=注意（低分母・極端値など）・0=該当なし。該当行は除外するか注記して使うこと。',
        ]
      : []),
    ...(notices.length > 0
      ? [
          `注意だけのフラグ列（${notices.map((column) => column.key).join('・')}）は 1=注意・0=該当なし。これだけが 1 の行は値を使えるので、除外せず、注記して使うこと${unless}。`,
        ]
      : []),
  ]
}

/**
 * データの注意書き（欠損・フラグ）。**黙って使わせない**ための同梱情報で、
 * ツール応答の notes と meta.json の両方に載せる（§5.4-4）。
 */
export function datasetNotes(
  stations: readonly StationListItem[],
  values: DatasetValues,
  columns: readonly DatasetCsvColumn[],
): readonly string[] {
  const notes: string[] = []
  const missingByKey = new Map<string, number>()
  let totalMissing = 0
  for (const column of columns) {
    if (column.role !== 'value') continue
    const missing = stations.filter(
      (station) => (values[station.grp] ?? {})[column.key] === undefined,
    ).length
    missingByKey.set(column.key, missing)
    totalMissing += missing
  }
  if (totalMissing > 0) {
    notes.push(
      `値の欠損（空欄）が合計 ${totalMissing} セルあります（多い列: ${topMissing(missingByKey)}）。欠損を黙って 0 扱いしないこと。`,
    )
  }
  const flagColumns = columns.filter((column) => column.role === 'flag')
  if (flagColumns.length > 0) {
    const flagged = flagColumns
      .map((column) => {
        const count = stations.filter((station) => {
          const value = (values[station.grp] ?? {})[column.key]
          return typeof value === 'number' && value >= 1
        }).length
        return { key: column.key, count }
      })
      .filter((item) => item.count > 0)
    notes.push(...flagNotes(flagColumns))
    if (flagged.length > 0) {
      notes.push(`フラグが立つ駅: ${flagged.map((item) => `${item.key}=${item.count}`).join('・')}`)
    }
  }
  return notes
}

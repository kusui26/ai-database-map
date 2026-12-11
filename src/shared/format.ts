/**
 * 数値の表示整形（カタログの `format` 指定に従う・純関数）。
 *
 * すべて `tabular-nums`（tnum）前提の桁揃え表示。欠損（null/undefined/NaN）は「—」。
 * 意味づけ（単位・format）はカタログが持つ（.claude/CLAUDE.md §2）。UI はこの関数のみを使う。
 */

/** カタログの format 語彙（catalog.json の `format`）。 */
export type MetricFormat = 'int' | 'decimal1' | 'percent1' | 'ratio1' | 'yen' | 'man_yen'

/**
 * `man_yen`（万円の金額）を丸める単位（万円）。中古マンションの 70㎡換算は、有効数字 2 桁の取引価格の平均なので
 * 10 万円より細かい桁に意味が無い（`docs/261210_user_feedback_real_estate.md` §3.1）。1 億円以上も「11,400」のまま書く
 * ——表は単位（万円）を見出しに出すので、「1億1,400」と書くと「1億（万円）」と読み違えられる。
 */
const MAN_YEN_STEP = 10

/** 欠損値の表示（em dash）。 */
export const MISSING = '—'

export type FormatOptions = {
  /** 増減率など「変化量」に符号（+）を付ける。 */
  readonly signed?: boolean
}

const isMissing = (value: number | null | undefined): value is null | undefined =>
  value === null || value === undefined || Number.isNaN(value)

/** 整数部を3桁区切りにし、小数を `decimals` 桁で丸める（ロケール非依存・決定的）。 */
const fixedGrouped = (value: number, decimals: number): string => {
  const negative = value < 0
  const [intPart, fracPart] = Math.abs(value).toFixed(decimals).split('.')
  const grouped = (intPart ?? '0').replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const body = fracPart ? `${grouped}.${fracPart}` : grouped
  return negative ? `-${body}` : body
}

/** 絶対値の表示 `absBody` に、値の符号（+/-）を明示的に付す。 */
const withSign = (value: number, absBody: string): string =>
  value >= 0 ? `+${absBody}` : `-${absBody}`

/** 数値を format 指定で文字列化する（単位は付けない）。 */
export function formatNumber(
  value: number | null | undefined,
  format: MetricFormat | null,
  options: FormatOptions = {},
): string {
  if (isMissing(value)) return MISSING
  switch (format) {
    case 'int':
    case 'yen':
      return fixedGrouped(value, 0)
    case 'man_yen':
      return fixedGrouped(Math.round(value / MAN_YEN_STEP) * MAN_YEN_STEP, 0)
    case 'decimal1':
      return fixedGrouped(value, 1)
    case 'percent1':
      return options.signed
        ? withSign(value, `${fixedGrouped(Math.abs(value), 1)}%`)
        : `${fixedGrouped(value, 1)}%`
    case 'ratio1':
      // 0–1 の割合を ×100 して % 表示
      return `${fixedGrouped(value * 100, 1)}%`
    case null:
      return fixedGrouped(value, 0)
  }
}

/** チャート軸向けの簡約表記（万・億で桁を抑える）。ラベル幅を詰めてプロット領域を広く保つ。 */
export function formatCompact(value: number | null | undefined): string {
  if (isMissing(value)) return MISSING
  const abs = Math.abs(value)
  if (abs >= 1e8) return `${fixedGrouped(value / 1e8, 1)}億`
  if (abs >= 1e4) return `${fixedGrouped(value / 1e4, 1)}万`
  return fixedGrouped(value, 0)
}

/**
 * 軸の目盛と点の数（`formatCompact`）。ただし万円の金額（`man_yen`）は 3 桁区切りのまま——単位（万円）を図の外に書くので、
 * 12,000 を「1.2万」と書くと「1.2万 万円」と読める（2026-12-10 中古マンション）。
 */
export function formatTick(value: number | null | undefined, format: MetricFormat | null): string {
  if (format !== 'man_yen' || isMissing(value)) return formatCompact(value)
  return fixedGrouped(value, 0)
}

/**
 * 単位から書式を決める（書式を持たないパネル＝散布の軸だけが使う。ほかはカタログの `format`）。
 * 万円は中古マンションの 70㎡換算（`man_yen`・10 万円に丸める）——カタログで「万円」の項目はそれだけ。
 */
export function formatOfUnit(unit: string | null): MetricFormat {
  if (unit === '%') return 'percent1'
  if (unit === '円/㎡') return 'yen'
  if (unit === '万円') return 'man_yen'
  if (unit === null) return 'decimal1'
  return 'int'
}

/** 数値＋単位で文字列化する（欠損は単位を付けず「—」）。円/㎡ などはカタログ単位を後置。 */
export function formatWithUnit(
  value: number | null | undefined,
  format: MetricFormat | null,
  unit: string | null,
  options: FormatOptions = {},
): string {
  if (isMissing(value)) return MISSING
  const num = formatNumber(value, format, options)
  // % は数値に含まれるため単位重複を避ける
  if (unit === null || unit === '%') return num
  return `${num} ${unit}`
}

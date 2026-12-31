/**
 * CSV の書き方（RFC 4180：カンマ・引用符・改行を含む欄は引用する・純関数）。駅×指標の CSV とバスの地区の一覧が使う。
 */

function csvField(raw: string): string {
  return /[",\n\r]/.test(raw) ? `"${raw.replaceAll('"', '""')}"` : raw
}

/** 1 行（行末の改行は付けない）。 */
export function csvLine(cells: readonly string[]): string {
  return cells.map(csvField).join(',')
}

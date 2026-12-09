/**
 * 住所（町丁目）の代表点の表を作る（2026-12-09・`docs/261208_PLAN_point_area.md` §9・PR-5）。
 *
 *     python3 pipeline/fetch_towns.py           # 原典（大字・町丁目レベル位置参照情報・47 都道府県の zip）
 *     npx -y tsx pipeline/build_towns.ts        # → data/derived/towns.csv
 *     python3 pipeline/load_towns.py            # → DB（public.towns）
 *
 * 探すための鍵（`key`）は、共通 API が利用者の入力に当てるのと**同じ関数**（`src/domain/towns/key.ts` の `townKey`）で作る。
 * 原典の名前と座標は変えない（名前は前後の空白だけ外す）。測地系は原典のまま（JGD2000）——JGD2011 とのずれは最大でも
 * 約 6m（2011 年の地震・国土地理院）で、代表点が町丁目の中のどこか（中央とは限らない）という幅よりずっと小さい。
 *
 * 原典の手当て（2025 年度版で見つけたもの）：
 * - 大字町丁目コードの末尾に空白がある行（12,081 行）→ 空白を外す（どれも 12 桁になる）
 * - 「（大字なし）」の行（1 行）→ 地名ではないので入れない
 * - 同じコードの行（5 組）→ 1 つにする。名前に算用数字の無い行（「塩草が丘一丁目」）を、無ければ先の行を残す
 *   （瀬戸市の「塩草が丘1丁目」と「塩草が丘一丁目」は同じコード・同じ場所。浜松市中央区の瓜内町・法枝町は同じコードで 2 か所）
 */

import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { townKey } from '@/domain/towns/key'

const ROOT = resolve(import.meta.dirname, '..')
const VERSION = '19.0b'
const RAW_DIR = join(ROOT, 'data', 'towns_raw', VERSION)
const OUT = join(ROOT, 'data', 'derived', 'towns.csv')
const PREFECTURE_COUNT = 47
const CODE_DIGITS = 12
/** 地名ではない行の名前。 */
const NOT_PLACE_NAMES: readonly string[] = ['（大字なし）']
/** 数えられる範囲（共通 API の地点の範囲・`shared/area-ref.ts` の POINT_AREA_BOUNDS と同じ）。 */
const BOUNDS = { west: 122, south: 20, east: 154, north: 46 }
/** 確かめる 1 件（計画 付録 A：日吉本町三丁目は 35.549862, 139.637497）。 */
const KNOWN = { code: '141090030003', name: '日吉本町三丁目', lat: 35.549862, lon: 139.637497 }

export const TOWN_COLUMNS = [
  'code',
  'pref_code',
  'pref_name',
  'muni_code',
  'muni_name',
  'name',
  'key',
  'kind',
  'lon',
  'lat',
] as const

type Town = {
  readonly code: string
  readonly prefCode: string
  readonly prefName: string
  readonly muniCode: string
  readonly muniName: string
  readonly name: string
  readonly key: string
  readonly kind: number
  readonly lon: number
  readonly lat: number
}

/** 引用符でくくった項目（`"…"`・中の `""` は `"`）。 */
const QUOTED_FIELD = /"((?:[^"]|"")*)"/g

/**
 * 引用符つきの CSV の 1 行 → 項目。原典は全項目が `"…"` なので、引用符の外に区切りの「,」以外が残る行は、原典の形が変わった
 * として止める（項目がずれたまま読まない）。
 */
function csvFields(line: string): string[] {
  const fields = [...line.matchAll(QUOTED_FIELD)].map((match) =>
    (match[1] ?? '').replaceAll('""', '"'),
  )
  const outside = line.replace(QUOTED_FIELD, '').replaceAll(',', '').trim()
  if (outside !== '') {
    throw new Error(`引用符の外に文字がある行（原典の形が変わった）: ${line.slice(0, 80)}`)
  }
  return fields
}

/** zip の中の CSV（Shift_JIS）を読む。 */
function readCsv(zipPath: string): string[][] {
  const members = execFileSync('unzip', ['-Z1', zipPath], { encoding: 'utf-8' }).split('\n')
  const csv = members.find((member) => member.endsWith('.csv'))
  if (csv === undefined) throw new Error(`CSV が無い: ${zipPath}`)
  const bytes = execFileSync('unzip', ['-p', zipPath, csv], { maxBuffer: 64 << 20 })
  const text = new TextDecoder('shift_jis').decode(bytes)
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .map(csvFields)
}

function townOf(fields: readonly string[]): Town {
  const [prefCode, prefName, muniCode, muniName, code, name, lat, lon, , kind] = fields
  const cleanName = (name ?? '').trim()
  return {
    code: (code ?? '').trim(),
    prefCode: (prefCode ?? '').trim(),
    prefName: (prefName ?? '').trim(),
    muniCode: (muniCode ?? '').trim(),
    muniName: (muniName ?? '').trim(),
    name: cleanName,
    key: townKey(cleanName),
    kind: Number(kind),
    lon: Number(lon),
    lat: Number(lat),
  }
}

/** 同じコードの行のうち、残す方（名前に算用数字が無い方・同じなら先の行）。 */
function preferred(a: Town, b: Town): Town {
  const digits = (town: Town): boolean => /\d/.test(town.name.normalize('NFKC'))
  return digits(a) && !digits(b) ? b : a
}

/** 同じコードを 1 つに（並びは原典のまま）。捨てた行も返す。 */
function uniqueByCode(towns: readonly Town[]): { kept: Town[]; dropped: Town[] } {
  const byCode = towns.reduce((map, town) => {
    const seen = map.get(town.code)
    return map.set(town.code, seen === undefined ? town : preferred(seen, town))
  }, new Map<string, Town>())
  const kept = [...byCode.values()]
  const keptSet = new Set(kept)
  return { kept, dropped: towns.filter((town) => !keptSet.has(town)) }
}

function problemsOf(towns: readonly Town[], prefCodes: ReadonlySet<string>): string[] {
  const outOfBounds = towns.filter(
    (t) =>
      !(t.lon >= BOUNDS.west && t.lon <= BOUNDS.east && t.lat >= BOUNDS.south && t.lat <= BOUNDS.north),
  )
  const badCode = towns.filter((t) => !new RegExp(`^\\d{${CODE_DIGITS}}$`).test(t.code))
  const emptyKey = towns.filter((t) => t.key === '')
  const known = towns.find((t) => t.code === KNOWN.code)
  return [
    ...(prefCodes.size === PREFECTURE_COUNT ? [] : [`都道府県が ${prefCodes.size}（${PREFECTURE_COUNT} のはず）`]),
    ...(outOfBounds.length === 0 ? [] : [`範囲の外 ${outOfBounds.length} 行`]),
    ...(badCode.length === 0 ? [] : [`12 桁でないコード ${badCode.length} 行`]),
    ...(emptyKey.length === 0 ? [] : [`鍵が空 ${emptyKey.length} 行`]),
    ...(known?.name === KNOWN.name && known.lat === KNOWN.lat && known.lon === KNOWN.lon
      ? []
      : [`日吉本町三丁目が違う：${JSON.stringify(known)}`]),
  ]
}

function csvCell(value: string | number): string {
  const text = String(value)
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

function rowOf(town: Town): string {
  const cells = [
    town.code,
    town.prefCode,
    town.prefName,
    town.muniCode,
    town.muniName,
    town.name,
    town.key,
    town.kind,
    town.lon,
    town.lat,
  ]
  return cells.map(csvCell).join(',')
}

function main(): void {
  const zips = readdirSync(RAW_DIR)
    .filter((file) => file.endsWith('.zip'))
    .sort()
  const raw = zips.flatMap((zip) => readCsv(join(RAW_DIR, zip)).slice(1).map(townOf))
  const places = raw.filter((town) => !NOT_PLACE_NAMES.includes(town.name))
  const { kept, dropped } = uniqueByCode(places)
  const prefCodes = new Set(kept.map((town) => town.prefCode))
  const problems = problemsOf(kept, prefCodes)
  if (problems.length > 0) throw new Error(`町丁目の表を作れない：${problems.join('／')}`)
  mkdirSync(join(ROOT, 'data', 'derived'), { recursive: true })
  writeFileSync(OUT, [TOWN_COLUMNS.join(','), ...kept.map(rowOf)].join('\n') + '\n')
  console.log(`原典 ${raw.length} 行（${zips.length} 都道府県）→ ${kept.length} 行 → ${OUT}`)
  console.log(`入れない行：地名でない ${raw.length - places.length}・同じコード ${dropped.length}`)
  dropped.forEach((town) => console.log(`  同じコードで捨てた：${town.code} ${town.muniName} ${town.name}`))
}

main()

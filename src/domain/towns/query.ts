/**
 * 検索欄の住所 → 町丁目の探し方（純関数・2026-12-09・`docs/261208_PLAN_point_area.md` §9.2・PR-5）。
 *
 * 1. 頭の都道府県（「神奈川県」）と市区町村（「横浜市港北区」「港北区」「横浜市」「佐波郡玉村町」「玉村町」）を外し、絞り込みにする。
 *    市区町村の名前が町の名前でもある（「府中町1丁目」）ことがあるので、外さない読み方も後ろに足す
 * 2. 残り（町丁目の部分）から、探す鍵（`townKey` の形）を優先の順に作る。番地・号は捨てて町丁目まで：
 *    - 「3丁目」「三丁目」：丁目まで（「日吉本町3丁目1-1」→「日吉本町三丁目」）
 *    - 「3-1-1」「3の1」：先頭の数を丁目とみた鍵（「日吉本町三」→ 前方一致で三丁目）と、数を外した鍵（丁目の無い大字の番地）
 *    - 「1234番地」「12番」「5号」：数から後ろを外す（「番町」「番丁」は町の名前なので外さない）
 *    - 末尾の数（「上田1234」）：数のままの鍵と、数を外した鍵
 * 3. 探す側（`search.ts`）は、読み方を順に試し、見つかった最初の読み方の結果を出す
 *
 * 読むのは軽くそろえた形（`foldedText`：全角・空白・ゆれる字。数はそのまま）で、番地を読み分けてから鍵（`townKey`）にする。
 * 「の」は「ノ」にそろうので、番地の区切りの「3の1」は「3ノ1」として読む。
 */

import { type TownMunicipality } from '@/db/queries'
import { foldedText, townKey } from './key'

/** 市区町村の名前（鍵の形）→ その名前が指す市区町村（同じ名前は複数：「中区」）。 */
export type MunicipalityIndex = {
  readonly prefectures: ReadonlyMap<string, string>
  readonly municipalities: ReadonlyMap<string, readonly TownMunicipality[]>
}

/** 町丁目の探し方 1 つ（鍵の前方一致と絞り込み）。 */
export type TownAttempt = {
  readonly key: string
  readonly prefCode: string | null
  readonly muniCodes: readonly string[] | null
}

/** 政令市の区（「横浜市港北区」→ 市「横浜市」と区「港北区」）。 */
const CITY_WARD = /^(.+?市)(.+区)$/
/**
 * 郡の町村（「佐波郡玉村町」→「玉村町」）。町・村で終わる名前だけ——市の名前の中の「郡」（「小郡市」「蒲郡市」「大和郡山市」）を
 * 郡と読むと「市」「山市」という呼び方ができ、「市ケ谷」の頭を小郡市と読んでしまう。
 */
const COUNTY_TOWN = /^.+?郡(.+[町村])$/

/** 市区町村 1 つの呼び方（正式名・区だけ・市だけ・郡を外した名前）。 */
function namesOf(municipality: TownMunicipality): string[] {
  const { muniName } = municipality
  const ward = CITY_WARD.exec(muniName)
  const county = COUNTY_TOWN.exec(muniName)
  return [
    muniName,
    ...(ward === null ? [] : [ward[1], ward[2]]),
    ...(county === null ? [] : [county[1]]),
  ]
    .filter((name): name is string => name !== undefined)
    .map(townKey)
}

/** 市区町村 1 つ → （呼び方, 市区町村）の組（同じ呼び方は 1 つにする：「府中町」の正式名と郡を外した名前が同じでない限り別）。 */
function nameEntries(municipality: TownMunicipality): [string, TownMunicipality][] {
  return [...new Set(namesOf(municipality))].map((name) => [name, municipality])
}

/** 市区町村の一覧 → 呼び方の索引（都道府県の名前も）。 */
export function buildMunicipalityIndex(
  municipalities: readonly TownMunicipality[],
): MunicipalityIndex {
  const prefectures = new Map(municipalities.map((each) => [townKey(each.prefName), each.prefCode]))
  const byName = municipalities
    .flatMap(nameEntries)
    .reduce<Map<string, TownMunicipality[]>>(
      (index, [name, municipality]) => index.set(name, [...(index.get(name) ?? []), municipality]),
      new Map(),
    )
  return { prefectures, municipalities: byName }
}

/** 文字列の頭にある、索引の中でいちばん長い名前（無ければ null）。 */
function longestPrefix<T>(text: string, names: ReadonlyMap<string, T>): string | null {
  const found = [...names.keys()].filter((name) => text.startsWith(name))
  return found.reduce<string | null>(
    (best, name) => (best === null || name.length > best.length ? name : best),
    null,
  )
}

/** 町丁目の部分（軽くそろえた形）→ 探す鍵（優先の順・空と重なりを除く）。 */
export function townKeysOf(townText: string): string[] {
  return [...new Set(rawKeysOf(foldedText(townText)).map(townKey))].filter((key) => key !== '')
}

/**
 * 町の名前のあとの数（丁目かもしれず、番地かもしれない）：丁目とみた鍵（「北一条西二丁目」——前方一致だけだと「二十丁目」にも
 * 当たる）→ 数のままの鍵（「日吉本町三」）→ 数を外した鍵（丁目の無い大字の番地）。町の名前が無ければ探さない（「1-1-1」）。
 */
function numberedKeys(base: string, digits: string): string[] {
  return base === '' ? [] : [`${base}${digits}丁目`, `${base}${digits}`, base]
}

function rawKeysOf(text: string): string[] {
  const chome = /^(.*?\d+丁目)/.exec(text) ?? /^(.*?[〇一二三四五六七八九十]+丁目)/.exec(text)
  if (chome?.[1] !== undefined) return [chome[1]]
  const dashed = /^(.*?)(\d+)(?:[-ー−‐―]|ノ(?=\d))\d/.exec(text)
  if (dashed !== null) return numberedKeys(dashed[1] ?? '', dashed[2] ?? '')
  const banchi = /^(.*?)\d+(?:番地|番(?![町丁])|号)/.exec(text)
  if (banchi !== null) return banchi[1] === undefined || banchi[1] === '' ? [] : [banchi[1]]
  const trailing = /^(.*?)(\d+)$/.exec(text)
  if (trailing !== null) return numberedKeys(trailing[1] ?? '', trailing[2] ?? '')
  return [text]
}

/** 頭の都道府県を外す（無ければそのまま）。 */
function withoutPrefecture(
  text: string,
  index: MunicipalityIndex,
): { readonly prefCode: string | null; readonly rest: string } {
  const name = longestPrefix(text, index.prefectures)
  if (name === null) return { prefCode: null, rest: text }
  return { prefCode: index.prefectures.get(name) ?? null, rest: text.slice(name.length) }
}

/** 頭の市区町村（都道府県で絞る）。見つからなければ null。 */
function municipalityPrefix(
  text: string,
  prefCode: string | null,
  index: MunicipalityIndex,
): { readonly muniCodes: string[]; readonly rest: string } | null {
  const name = longestPrefix(text, index.municipalities)
  if (name === null) return null
  const matches = (index.municipalities.get(name) ?? []).filter(
    (each) => prefCode === null || each.prefCode === prefCode,
  )
  if (matches.length === 0) return null
  return {
    muniCodes: [...new Set(matches.map((each) => each.muniCode))],
    rest: text.slice(name.length),
  }
}

/**
 * 検索欄の言葉 → 町丁目の探し方（優先の順）。町丁目の部分が無ければ空（「港北区」だけなら町丁目は探さない）。
 * 言葉は軽くそろえてから読む（`foldedText`：全角・空白・ヶ/ケのゆれ）。
 */
export function townAttempts(query: string, index: MunicipalityIndex): TownAttempt[] {
  const text = foldedText(query)
  const { prefCode, rest } = withoutPrefecture(text, index)
  const municipality = municipalityPrefix(rest, prefCode, index)
  const withMunicipality =
    municipality === null || municipality.rest === ''
      ? []
      : townKeysOf(municipality.rest).map((key) => ({
          key,
          prefCode,
          muniCodes: municipality.muniCodes,
        }))
  const whole = townKeysOf(rest).map((key) => ({ key, prefCode, muniCodes: null }))
  return [...withMunicipality, ...whole]
}

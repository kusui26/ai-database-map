/**
 * 「竹橋から 5km」の起点の駅を決める（純関数・2026-10-08 B2）。
 *
 * 駅名の完全一致（末尾の「駅」は除き、「ヶ」の書き方は揃えて引く＝「霞が関」→ 霞ヶ関）か grp。grp は 1 つの駅を指すので、ほかの条件で
 * 絞らない。同じ名前の駅（府中は 4 か所・日本橋は東京と大阪）は手がかりで絞り、決まらなければ候補を返して聞き返す（推測で選ばない）。
 * 手がかりは 2 通り：
 *
 * - **対象の駅を絞る条件に添えた起点**（一覧・順位・散布・データセットの near・`resolveOriginFor`）：都道府県・市区町村は対象の駅の
 *   条件で、起点は県の外でもよい（2026-12-25）。距離・県・乗降客数ではっきり決まればそれ（`reach.ts`）、割れたら地図の範囲で決める
 * - **起点そのものの都道府県**（エリアの要約の `prefecture`・`resolveOrigin`）：その県の駅から、地図の範囲で決める
 *
 * 書き方だけが違う別の駅が 3 組ある（自由が丘は東京都目黒区・自由ヶ丘は名古屋市）。**書いたとおりの名前の駅で答えが出るなら、それ**を使い、
 * 出ないときだけもう 1 駅を見る。書いたのと違う名前の駅に決めたとき・もう 1 駅のつもりに見えるときは、そう言う（2026-12-25）。
 *
 * 当たらなければ、名前に含む駅を近い名前として返す。
 */

import { type CatalogStation } from '@/db/queries'
import { type Viewport } from '@/shared/viewport'
import { decidePlace, type PlaceCandidate, type PlaceDecision } from './decide'
import { isSpelledAs, placeKey, stationKeys } from './keys'
import { type AreaIndex } from './place-index'
import {
  type AreaProblem,
  candidatePlace,
  listNames,
  MAX_AREA_CANDIDATES,
  type StationCandidate,
} from './problems'
import { clearOrigin, type OriginTarget, otherOrigins, plausibleOrigins, reaches } from './reach'

export type OriginResult =
  | {
      readonly ok: true
      readonly station: CatalogStation
      readonly notes: readonly string[]
      /** 説明に挙げたほかの駅（無ければ空）。 */
      readonly others: readonly CatalogStation[]
    }
  | { readonly ok: false; readonly problem: AreaProblem }

/** 近い名前として挙げる数。 */
const MAX_DID_YOU_MEAN = 5

/** 駅の見せ方（「府中（東京都府中市）」）。 */
export function stationPlace(station: CatalogStation): string {
  return `${station.name}（${station.prefecture}${station.municipality ?? ''}）`
}

/** 並べた駅の中に、同じ市区町村の同じ名前の駅がほかにもあるか（尼崎の阪神と JR など、全国で 11 組）。 */
function hasTwin(station: CatalogStation, stations: readonly CatalogStation[]): boolean {
  const place = stationPlace(station)
  return stations.some((other) => other.grp !== station.grp && stationPlace(other) === place)
}

/** 会社の入った表示名（「尼崎（阪神電気鉄道）」）。会社が市なら「長田（神戸市営）」——「神戸市」のままでは場所と紛れる。 */
function labelWithOperator({ label }: CatalogStation): string {
  return label.replace(/市）$/, '市営）')
}

/**
 * 並べて見せる候補。場所まで同じ駅は、名前を会社の入った表示名にする——場所だけでは「尼崎（兵庫県尼崎市）・尼崎（兵庫県尼崎市）」に
 * なり、利用者に聞けない。
 */
function toCandidates(stations: readonly CatalogStation[]): StationCandidate[] {
  return stations.map((station) => ({
    station: station.grp,
    name: hasTwin(station, stations) ? labelWithOperator(station) : station.name,
    prefecture: station.prefecture,
    municipality: station.municipality,
  }))
}

/** 並べて見せる駅の言い方（「府中（東京都府中市）」・場所まで同じ駅は「尼崎（阪神電気鉄道・兵庫県尼崎市）」）。 */
function placesOf(stations: readonly CatalogStation[]): string[] {
  return toCandidates(stations).map(candidatePlace)
}

/** 名前で当たる駅（乗降の多い順）。 */
function stationsNamed(input: string, index: AreaIndex): CatalogStation[] {
  const hit = stationKeys(input)
    .map((key) => index.stationsByKey.get(key) ?? [])
    .find((list) => list.length > 0)
  return [...(hit ?? [])].sort((a, b) => (b.paxLatest ?? 0) - (a.paxLatest ?? 0))
}

/** 名前で当たった駅のうち、書いたとおりの名前の駅（「自由ヶ丘」なら名古屋の 1 駅。「霞が関」のように、その名前の駅が無ければ空）。 */
function literalStations(
  input: string,
  stations: readonly CatalogStation[],
): readonly CatalogStation[] {
  return stations.filter((station) => isSpelledAs(input, station.name))
}

/** 名前に含む駅（近い名前・乗降の多い順）。 */
function similarStations(input: string, index: AreaIndex): string[] {
  const [key = ''] = stationKeys(input)
  if (key.length === 0) return []
  const matches = [...index.stationsByGrp.values()].filter((station) =>
    placeKey(station.name).includes(key),
  )
  return matches
    .sort((a, b) => (b.paxLatest ?? 0) - (a.paxLatest ?? 0))
    .slice(0, MAX_DID_YOU_MEAN)
    .map(stationPlace)
}

function unknownStation(input: string, index: AreaIndex): AreaProblem {
  const didYouMean = similarStations(input, index)
  return {
    input,
    problem: `起点の駅「${input}」が見つかりません。駅名を確かめるか、searchStations で調べた grp を near.station に渡してください。`,
    ...(didYouMean.length > 0 ? { didYouMean } : {}),
  }
}

/**
 * どの駅か決まらないとき。`whyJa`＝決まらない理由（候補を並べる括弧の手前まで）。`retryJa`＝grp のほかの呼び直し方（起点の都道府県を
 * 受ける道具だけ）。
 */
function askWhich(
  input: string,
  whyJa: string,
  stations: readonly CatalogStation[],
  retryJa = '',
): AreaProblem {
  return {
    input,
    problem: `${whyJa}（${listNames(placesOf(stations))}）。どの駅か利用者に聞くか、${retryJa}candidates の station（grp）で呼び直してください。`,
    candidates: toCandidates(stations.slice(0, MAX_AREA_CANDIDATES)),
  }
}

/** 1 つに決めた駅（決め方と、ほかの候補）。 */
type ChosenPlace = Extract<PlaceDecision<CatalogStation>, { kind: 'one' }>

/** 決め方 → 説明（1 つしか無ければ書かない）。 */
function originNotes(input: string, decision: ChosenPlace): string[] {
  if (decision.others.length === 0) return []
  const [chosen, ...rest] = placesOf([decision.item, ...decision.others])
  const others = listNames(rest)
  return decision.how === 'viewport'
    ? [`起点の「${input}」は、地図の表示範囲にある ${chosen} にしました（ほかの候補：${others}）。`]
    : [`起点の「${input}」は ${chosen} として扱いました（ほかに ${others} があります）。`]
}

/** 起点が、指定された起点の都道府県の外にしか無いとき（「竹橋」× 大阪府）。 */
function outOfScope(
  input: string,
  prefectures: readonly string[],
  found: readonly CatalogStation[],
): AreaProblem {
  const problem = `起点の「${input}」は ${prefectures.join('・')} にありません（${listNames(placesOf(found))}）。`
  return { input, problem, candidates: toCandidates(found.slice(0, MAX_AREA_CANDIDATES)) }
}

/** ほかの駅が、決めた駅と同じ名前か（書き方だけが違う駅は、同じ名前ではない）。 */
export function haveSameName(station: CatalogStation, others: readonly CatalogStation[]): boolean {
  return others.every(({ name }) => name === station.name)
}

/** 答えに書かせる文（どの駅から測ったかが、利用者に見えるように）。 */
function tellInAnswer(station: CatalogStation, others: readonly CatalogStation[]): string {
  const [chosenJa, ...othersJa] = placesOf([station, ...others])
  const kindJa = haveSameName(station, others) ? '同じ名前の駅' : '名前の似た駅'
  return `答えに、次の文をそのまま添えてください：「起点は${chosenJa}です（${kindJa}：${listNames(othersJa)}）。」`
}

/** 決めた駅と、その説明。答えにも書かせるのは、`tells`（対象の場所を手がかりに決めた）か、名前の似た駅を挙げるとき。 */
function decided(input: string, decision: ChosenPlace, tells: boolean): OriginResult {
  const { item: station, others } = decision
  const notes = originNotes(input, decision)
  const isTold = others.length > 0 && (tells || !haveSameName(station, others))
  return {
    ok: true,
    station,
    notes: isTold ? [...notes, tellInAnswer(station, others)] : notes,
    others,
  }
}

/** 駅 → 決め方の候補（駅名で当たった駅はどれも強い・点は駅の位置）。 */
function placeCandidate(station: CatalogStation): PlaceCandidate<CatalogStation> {
  return { item: station, strong: true, points: [{ lon: station.lon, lat: station.lat }] }
}

/** 名前を見なければどの駅のつもりに見えるか：地図に 1 駅だけ映っていればその駅、でなければ乗降のいちばん多い駅（`pool` の先頭）。 */
function likeliest(
  pool: readonly CatalogStation[],
  viewport: Viewport | null,
): CatalogStation | undefined {
  const seen = decidePlace(pool.map(placeCandidate), viewport)
  return seen.kind === 'one' ? seen.item : pool[0]
}

/**
 * 残った候補から 1 つに決める（地図の範囲で決まらなければ聞き返す）。書いたとおりの名前の駅があれば、その中で決める。それでも名前の似た
 * 駅のつもりに見えるときは、その駅を説明に挙げる（「自由ヶ丘」は名古屋の駅にし、乗降が 11 倍の東京の自由が丘を挙げる）。
 */
function decideAmong(
  input: string,
  pool: readonly CatalogStation[],
  viewport: Viewport | null,
  retryJa: string,
): OriginResult {
  const literal = literalStations(input, pool)
  const named = literal.length > 0 ? literal : pool
  const decision = decidePlace(named.map(placeCandidate), viewport)
  if (decision.kind === 'one') {
    const seeming = likeliest(pool, viewport)
    const similar = pool.filter((station) => station === seeming && !named.includes(station))
    return decided(input, { ...decision, others: [...decision.others, ...similar] }, false)
  }
  const items = decision.kind === 'ambiguous' ? decision.items : named
  const whyJa = `起点の「${input}」という駅は ${items.length} か所にあります`
  return { ok: false, problem: askWhich(input, whyJa, items, retryJa) }
}

/** grp で指した駅（県や距離では絞らない——候補の grp で、必ず呼び直せる）。 */
function stationOfGrp(input: string, index: AreaIndex): OriginResult | null {
  const station = index.stationsByGrp.get(input.trim())
  return station === undefined ? null : { ok: true, station, notes: [], others: [] }
}

/** 起点の駅を、起点そのものの都道府県（無ければ全国）の中から決める（エリアの要約・警報）。 */
export function resolveOrigin(
  input: string,
  prefectures: readonly string[],
  viewport: Viewport | null,
  index: AreaIndex,
): OriginResult {
  const byGrp = stationOfGrp(input, index)
  if (byGrp !== null) return byGrp
  const found = stationsNamed(input, index)
  if (found.length === 0) return { ok: false, problem: unknownStation(input, index) }
  const scoped =
    prefectures.length === 0 ? found : found.filter((s) => prefectures.includes(s.prefecture))
  if (scoped.length === 0) return { ok: false, problem: outOfScope(input, prefectures, found) }
  return decideAmong(input, scoped, viewport, 'prefecture を添えるか、')
}

/**
 * 対象の場所があるときに見る駅（`found`＝名前で当たった駅）。書いたとおりの名前の駅が頼まれた距離で届けば、それだけ（「静岡県の駅を、
 * 自由ヶ丘から 80km 以内で」は名古屋）。届くのが名前の似た駅だけなら、それも（「東京都の駅を、自由ヶ丘から 5km 以内で」は東京の自由が丘）。
 * どちらも届かなければ、ありうる近さにあるかで同じように見る（0 件の説明を、どの駅から言うか）。
 */
function poolFor(
  input: string,
  found: readonly CatalogStation[],
  target: OriginTarget,
): readonly CatalogStation[] {
  const reaching = found.filter((station) => reaches(station, target))
  const likely = reaching.length > 0 ? reaching : plausibleOrigins(found, target)
  const literal = literalStations(input, found)
  return literal.some((station) => likely.includes(station)) ? literal : found
}

/** 対象の場所を手がかりに決めたとき、説明に挙げるほかの駅。書いたのと違う名前の駅に決めたら、書いたとおりの名前の駅も必ず挙げる。 */
function othersFor(
  input: string,
  chosen: CatalogStation,
  pool: readonly CatalogStation[],
  target: OriginTarget,
): CatalogStation[] {
  const nearby = otherOrigins(chosen, pool, target)
  const literal = literalStations(input, pool)
  const renamed = literal.includes(chosen) ? [] : literal
  return pool.filter((station) => nearby.includes(station) || renamed.includes(station))
}

/**
 * 同じ名前の駅（`pool`・乗降の多い順）から、対象の場所を手がかりに決める。はっきり決まらなければ、地図の範囲で決めるか、
 * ありうる駅を全部挙げて聞き返す。
 */
function decideFor(
  input: string,
  pool: readonly CatalogStation[],
  target: OriginTarget,
  viewport: Viewport | null,
): OriginResult {
  const plausible = plausibleOrigins(pool, target)
  const clear = clearOrigin(plausible, target)
  const decision: PlaceDecision<CatalogStation> =
    clear === null
      ? decidePlace(plausible.map(placeCandidate), viewport)
      : { kind: 'one', item: clear, how: 'strong', others: [] }
  if (decision.kind !== 'one') {
    const whyJa = `起点の「${input}」は 1 つに決まりません`
    return { ok: false, problem: askWhich(input, whyJa, plausible) }
  }
  const others = othersFor(input, decision.item, pool, target)
  return decided(input, { ...decision, others }, true)
}

/**
 * 起点の駅を、対象の場所（`target`・無ければ全国）を手がかりに決める（一覧・順位・散布・データセットの near）。
 * 名前が 1 つの駅だけを指せば、遠くてもその駅（0 件になる理由は `nearest-match.ts` が言う）。
 */
export function resolveOriginFor(
  input: string,
  target: OriginTarget | null,
  viewport: Viewport | null,
  index: AreaIndex,
): OriginResult {
  const byGrp = stationOfGrp(input, index)
  if (byGrp !== null) return byGrp
  const found = stationsNamed(input, index)
  if (found.length === 0) return { ok: false, problem: unknownStation(input, index) }
  if (target !== null) return decideFor(input, poolFor(input, found, target), target, viewport)
  return decideAmong(input, found, viewport, '')
}

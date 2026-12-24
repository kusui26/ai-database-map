/**
 * ドメイン：**作り方の断り**の出し方（純関数・2026-12-23・`docs/261222_PLAN_population_2025_update.md` §7.2・D-4）。
 *
 * 国の 2025 年のメッシュが出るまで、2025 年の人口は国勢調査の小地域の人口を割り振った値で、国がそのまま公表した値ではない。
 * その文はカタログが持ち（`provisionalJa`・`provisionalFlagJa`）、ここはどこにどう出すかだけを決める——画面・AI・データセットが
 * 同じ文で言う。国のメッシュに置き換えてカタログから外せば、どこにも出なくなる。
 */

import { baseMetricLabel } from '@/domain/metrics'
import { type CatalogEntry, getEntry } from '@/shared/catalog'

/**
 * 値のすぐ下の 1 行。注意の印（`noticeFlagKey`）が立っている駅だけ、参考値であることを続ける
 * （「2025年は…割り振った値です。この駅の周りは町の番号や区切りが変わったため、参考値です。」）。断りの無い指標は null。
 */
export function provisionalNoteJa(entry: CatalogEntry, flagged: boolean): string | null {
  if (entry.provisionalJa === null) return null
  const flagJa = flagged ? (entry.provisionalFlagJa ?? '') : ''
  return `${entry.provisionalJa}${flagJa}`
}

/**
 * 断りが 1 つの駅のこと（「この駅の周りは…参考値です。」）を言うか。ほかのエリアや駅と並べて比べるときは、どの駅のことかを添える——
 * 「この駅」だけでは、2 つ並んだどちらか分からない（2026-12-24・PR-3）。
 */
export function isAboutOneStation(noteJa: string): boolean {
  return noteJa.includes('この駅')
}

/** 文末の「。」を除く（括弧の中や、句点を付けない札に置くとき）。 */
function withoutPeriod(sentence: string): string {
  return sentence.replace(/。$/, '')
}

/** 図の点の補足（値の後ろに括弧で添える）。断りの無い指標・知らない key は undefined。 */
export function provisionalPointNote(key: string): string | undefined {
  const note = getEntry(key)?.provisionalJa ?? null
  return note === null ? undefined : withoutPeriod(note)
}

/** 印の立っている点の注意の札（「2025年の人口：この駅の周りは…参考値です」）。年か断りの無い指標は null。 */
export function provisionalFlagLabel(key: string): string | null {
  const entry = getEntry(key)
  if (entry === undefined || entry.year === null || entry.provisionalFlagJa === null) return null
  return `${entry.year}年の${baseMetricLabel(entry.baseMetric)}：${withoutPeriod(entry.provisionalFlagJa)}`
}

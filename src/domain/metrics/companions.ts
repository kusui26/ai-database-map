/**
 * ドメイン：値に**添える**件数・平均築年数（純関数・2026-12-12・不動産 PR-4・`docs/261210_user_feedback_real_estate.md` §5.4・D-12）。
 *
 * 中古マンションの 70㎡換算は、値だけを並べると古い物件の多い駅が安く見える（§3.6）。だから第 1 段では、値を出すところ
 * （地図のホバー・順位表の行・地図の札の近い順の行）に**いつも件数と平均築年数を添える**（D-12）。何を添えるかはここが決め、
 * 共通 API（`/api/ranking` の行・`/api/stations/classes` の駅）が `noteJa` として返す——画面は書くだけ。
 *
 * 添える値を持つ指標だけが対象（いまは 70㎡換算だけ）。ほかの指標の応答は以前と同じ形。
 */

import { CONDO_KEYS, countAgeJa } from '@/domain/stations/condo'

/** 駅ごとの値（grp → 列の key → 値・値の無いセルは key が無い）。`dataset_rows` の返りと同じ形。 */
export type StationValues = Readonly<Record<string, Readonly<Record<string, number>>>>

/** 添える値（列の key）と、その値の言い方（言えなければ undefined）。 */
export type Companion = {
  readonly keys: readonly string[]
  readonly noteJa: (values: Readonly<Record<string, number>>) => string | undefined
}

/** 70㎡換算に添える件数と平均築年数（「208件・平均築31.2年」）。 */
const CONDO_PRICE_COMPANION: Companion = {
  keys: [CONDO_KEYS.count, CONDO_KEYS.age],
  // ⚠ は値の側に付く（行の `flagged`・段の「参考値（⚠）」）ので、ここには付けない。
  noteJa: (values) =>
    countAgeJa(values[CONDO_KEYS.count] ?? null, values[CONDO_KEYS.age] ?? null, false),
}

const COMPANIONS: ReadonlyMap<string, Companion> = new Map([
  [CONDO_KEYS.price, CONDO_PRICE_COMPANION],
])

/** 指標に添える値（無ければ null）。 */
export function companionOf(metricKey: string): Companion | null {
  return COMPANIONS.get(metricKey) ?? null
}

/** 駅ごとの値 → 駅ごとの添え書き（言い方の無い駅は入れない）。 */
export function companionNotes(
  companion: Companion,
  values: StationValues,
): ReadonlyMap<string, string> {
  const notes = Object.entries(values).flatMap(([grp, row]): [string, string][] => {
    const note = companion.noteJa(row)
    return note === undefined ? [] : [[grp, note]]
  })
  return new Map(notes)
}

/**
 * 列ごとの駅の値（key → grp → 値・値の無い駅は null）を、駅ごとの値（`StationValues`）に組み替える。
 * 色分けは列ごとにエリアの駅の値を引く（`station_metric_values`）ので、この形で受けて `companionNotes` に渡す。
 */
export function stationValuesOf(
  byKey: ReadonlyMap<string, ReadonlyMap<string, number | null>>,
): StationValues {
  const cells = [...byKey].flatMap(([key, values]) =>
    [...values].flatMap(([grp, value]): [string, string, number][] =>
      value === null ? [] : [[grp, key, value]],
    ),
  )
  const merged = cells.reduce(
    (rows, [grp, key, value]) => rows.set(grp, { ...rows.get(grp), [key]: value }),
    new Map<string, Record<string, number>>(),
  )
  return Object.fromEntries(merged)
}

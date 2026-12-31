'use client'

/**
 * バスの画面（`/bus`）のヘッダの検索欄で、市区町村も探す（2026-12-31・PR-3）。
 *
 * 駅名・住所の欄に「島田市」と打つと、以前は「該当なし」で行き止まりだった。バスの画面のあいだだけ、まちの名前とも比べる。
 * この欄には住所も打たれるので、**打った言葉は URL に載せない**（`PlaceSearch` の決まり）——まちの名前の一覧を手元に読み、
 * 画面の中で比べる。比べ方は共通 API と同じ（`municipality-match.ts`）。
 */

import { useEffect, useMemo, useState } from 'react'
import { municipalitiesMatching, type NamedMunicipality } from '@/domain/transit/municipality-match'
import { type TransitPlaces } from '@/shared/transit-map'

/** 一覧に出すまちの数（駅と町丁目が下に隠れない数）。 */
const LIMIT = 5
/** 一覧の人口の単位（千人）。 */
const PEOPLE_PER_THOUSAND = 1_000
const NONE: readonly NamedMunicipality[] = []

export function namedMunicipalities({ municipalities }: TransitPlaces): NamedMunicipality[] {
  return Object.entries(municipalities).map(([code, [prefecture, name, , , thousand]]) => ({
    code,
    name,
    label: `${prefecture}${name}`,
    prefecture,
    people: thousand * PEOPLE_PER_THOUSAND,
  }))
}

/** まちの名前の一覧（`wanted` になったら読む。読めなければ、次に `query` が替わったときに読み直す）。 */
function useAllMunicipalities(wanted: boolean, query: string): readonly NamedMunicipality[] {
  const [all, setAll] = useState(NONE)
  const loaded = all !== NONE
  useEffect(() => {
    if (!wanted || loaded) return
    let stopped = false
    // ふだんの地図には要らないので、バスの画面で初めて読み込む。
    import('@/components/map/transitData')
      .then(({ loadPlaces }) => loadPlaces())
      .then((places) => {
        if (!stopped) setAll(namedMunicipalities(places))
      })
      .catch((error: unknown) => console.error('まちの名前の一覧を読めませんでした', error))
    return () => {
      stopped = true
    }
  }, [wanted, loaded, query])
  return all
}

/** 打った言葉に当たるまち（`active` でなければ、何も読まず、何も返さない）。 */
export function useMunicipalities(query: string, active: boolean): readonly NamedMunicipality[] {
  const all = useAllMunicipalities(active, query)
  return useMemo(
    () => (active ? municipalitiesMatching(query, all).slice(0, LIMIT) : NONE),
    [query, active, all],
  )
}

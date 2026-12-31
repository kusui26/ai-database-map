'use client'

/**
 * 駅名・住所の検索欄（cmdk・250ms 待ってからサーバで探す・2026-12-09 から住所も・`docs/261208_PLAN_point_area.md` §9.2・PR-5）。
 *
 * - 駅を選ぶと `?grp`（地図がその駅へ寄り、駅詳細が開く）
 * - 町丁目を選ぶと、その代表点を地点にする（`?pt` と `?town`・地図が寄り、地点のカードが「日吉本町三丁目の代表点」と名乗る）
 * - **打った言葉は URL に載せない**：本文で送る（`POST /api/places/search`・`placeQuery.ts`）。住所は外のサービスに送らない
 * - 地図の中心を添えて、近い町丁目から並べる（中心は打った時点の値。地図を動かしただけでは探し直さない）
 * - Enter は、打った言葉の答えの、いちばん上の行を開く（`useSelectedRow`・答えを待っているあいだの Enter は `useHeldEnter`）。
 *   矢印やマウスで選び直せばその行
 * - バスの画面（`/bus`）では、市区町村も探せる（押すと、そのまちのバスの地図を開く・`useMunicipalities.ts`・2026-12-31）
 * - 一覧は、欄に触れると出て（フォーカスが入る・打つ・押す）、Escape か、欄を離れると閉じる。駅を開いたあとも、続けて次の言葉を打てる
 *   （2026-12-26・`docs/261001_fix_user_feedback_ui.md` §6.9.5）
 */

import { useEffect, useState } from 'react'
import { type StationSummary } from '@/shared/api'
import { type Town } from '@/shared/town'
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import { useMapUrlState } from '@/components/map/useMapUrlState'
import { useBusUrlState } from '@/components/transit/useBusUrlState'
import { primeTown } from '@/components/point/useTown'
import { type NamedMunicipality } from '@/domain/transit/municipality-match'
import { useMapStore } from '@/stores/mapStore'
import { fetchPlaces } from './placeQuery'
import {
  firstRow,
  municipalityRow,
  NO_ROWS,
  type PlaceRows,
  stationRow,
  townRow,
} from './placeRows'
import { isListKey, useHeldEnter } from './useHeldEnter'
import { useMunicipalities } from './useMunicipalities'

const DEBOUNCE_MS = 250

/** 検索欄の言葉（題・読み上げ・案内の文字で同じ）。 */
export const PLACE_SEARCH_LABEL_JA = '駅名・住所で検索'
export const PLACE_SEARCH_PLACEHOLDER_JA = '駅名・住所で検索…'
/** バスの画面では、市区町村も探せることを言う。 */
export const BUS_SEARCH_PLACEHOLDER_JA = '市区町村・駅名・住所で検索…'
/** まとまりの見出し。 */
export const MUNICIPALITIES_HEADING_JA = '市区町村（バスの地図）'
export const STATIONS_HEADING_JA = '駅'
export const TOWNS_HEADING_JA = '住所（町丁目）'
/** 見つからないとき。 */
export const PLACE_EMPTY_JA = '該当する駅・町丁目がありません'
/** 探せなかったとき（通信の失敗・時間切れ）。「該当なし」と言わない——無いのではなく、探せていない。 */
export const PLACE_ERROR_JA = '検索できませんでした'

type PlaceResults = {
  readonly results: PlaceRows
  readonly loading: boolean
  /** 最後の問い合わせが失敗した（通信・時間切れ）。 */
  readonly failed: boolean
}

function SearchIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="none" aria-hidden className="size-4 shrink-0 text-slate-400">
      <circle cx="9" cy="9" r="6" stroke="currentColor" strokeWidth="1.6" />
      <path d="m14 14 3.5 3.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  )
}

/** 駅の 1 行。search_label（例「尼崎（阪神電気鉄道・兵庫県）」）で同名駅を区別。駅名を太字、括弧を淡色に。 */
function StationItem({ station, onSelect }: { station: StationSummary; onSelect: () => void }) {
  const searchLabel = station.searchLabel ?? `${station.stationName}（${station.prefecture}）`
  const suffix = searchLabel.startsWith(station.stationName)
    ? searchLabel.slice(station.stationName.length)
    : ''
  return (
    <CommandItem value={stationRow(station)} onSelect={onSelect}>
      <span className="min-w-0 flex-1 truncate">
        <span className="font-medium text-slate-800">
          {suffix ? station.stationName : searchLabel}
        </span>
        {suffix && <span className="text-slate-400">{suffix}</span>}
      </span>
    </CommandItem>
  )
}

/** 市区町村の 1 行（バスの画面だけ）。 */
function MunicipalityItem({
  municipality,
  onSelect,
}: {
  municipality: NamedMunicipality
  onSelect: () => void
}) {
  return (
    <CommandItem value={municipalityRow(municipality)} onSelect={onSelect}>
      <span className="min-w-0 flex-1 truncate">
        <span className="font-medium text-slate-800">{municipality.name}</span>
        <span className="ml-1.5 text-slate-400">{municipality.prefecture}</span>
      </span>
    </CommandItem>
  )
}

/** 町丁目の 1 行（町丁目を太字、都道府県と市区町村を淡色に）。 */
function TownItem({ town, onSelect }: { town: Town; onSelect: () => void }) {
  return (
    <CommandItem value={townRow(town)} onSelect={onSelect}>
      <span className="min-w-0 flex-1 truncate">
        <span className="font-medium text-slate-800">{town.nameJa}</span>
        <span className="ml-1.5 text-slate-400">
          {town.prefectureJa}
          {town.municipalityJa}
        </span>
      </span>
    </CommandItem>
  )
}

/**
 * 打つたびに（250ms 待ってから）探す。打ち直したら前の問い合わせを取り消し、取り消した問い合わせの答え（と失敗）は捨てる
 * ——捨てないと、打っている間に一覧が空に戻ったり、古い言葉の答えが新しい言葉の答えを上書きしたりする。
 */
function usePlaceResults(query: string): PlaceResults {
  const [results, setResults] = useState<PlaceRows>(NO_ROWS)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const q = query.trim()
    if (q === '') {
      setResults(NO_ROWS)
      setLoading(false)
      setFailed(false)
      return
    }
    const controller = new AbortController()
    const current = (): boolean => !controller.signal.aborted
    setLoading(true)
    const timer = setTimeout(() => {
      const center = useMapStore.getState().center
      fetchPlaces(q, center, controller.signal)
        .then((found) => {
          if (!current()) return
          setResults(found)
          setFailed(false)
        })
        .catch(() => {
          if (!current()) return
          setResults(NO_ROWS)
          setFailed(true)
        })
        .finally(() => {
          if (current()) setLoading(false)
        })
    }, DEBOUNCE_MS)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [query])
  return { results, loading, failed }
}

/**
 * 選ばれている行（強調して見せ、Enter で開く）。**新しい答えが届くたびに、いちばん上の行へ戻す**——cmdk に任せると、前の答えの行を
 * 選んだままになる。「船」（先頭は西船橋）に続けて「橋」と打つと、先頭は船橋なのに Enter で西船橋が開く。「立」（先頭は立川）に続けて
 * 「石」と打つと、選んでいた行が消えて Enter で何も開かない。
 */
function useSelectedRow(
  results: PlaceRows,
  first: string,
): readonly [string, (row: string) => void] {
  const [selected, setSelected] = useState('')
  useEffect(() => setSelected(first), [results, first])
  return [selected, setSelected]
}

export function PlaceSearch() {
  const { setGrp, setPoint, selectTown } = useMapUrlState()
  const { active: busOpen, openMunicipality } = useBusUrlState()
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const { results, loading, failed } = usePlaceResults(query)
  const municipalities = useMunicipalities(query, busOpen)
  const first = firstRow(results, municipalities)
  const [selected, setSelected] = useSelectedRow(results, first)

  // フォーカスが入ったときだけ開くのでは足りない：Enter で駅を開いたあとも、Escape で閉じたあとも、フォーカスは欄に残っている。
  const openList = (): void => setOpen(true)
  const editQuery = (text: string): void => {
    setQuery(text)
    openList()
  }
  const openStation = ({ grp }: StationSummary): void => {
    void setGrp(grp)
    setQuery('')
  }
  const openTown = (town: Town): void => {
    // 名前を先にキャッシュへ（カードの見出しが一瞬「選んだ地点」と出ないように）。
    primeTown(town)
    selectTown(town)
    setQuery('')
  }
  // 選んでいた駅・地点は外す（外さないと、まちの札が駅詳細・地点のカードの裏に隠れたままになる）。
  const openTownMap = ({ code }: NamedMunicipality): void => {
    setGrp(null)
    setPoint(null)
    openMunicipality(code)
    setQuery('')
  }
  const openFirst = (): void => {
    const [municipality] = municipalities
    const [station] = results.stations
    const [town] = results.towns
    if (municipality !== undefined) openTownMap(municipality)
    else if (station !== undefined) openStation(station)
    else if (town !== undefined) openTown(town)
  }
  const { holdEnter, dropEnter } = useHeldEnter({
    query,
    waiting: loading,
    rowChosen: selected !== first,
    openFirst,
  })
  const showList = open && query.trim() !== ''
  const empty = first === ''

  return (
    <div className="relative w-full">
      <Command
        shouldFilter={false}
        value={selected}
        onValueChange={setSelected}
        className="overflow-visible"
        label={PLACE_SEARCH_LABEL_JA}
      >
        <div className="flex items-center gap-2 rounded-xl bg-white/90 px-3 shadow-lg ring-1 ring-slate-200 backdrop-blur">
          <SearchIcon />
          <CommandInput
            value={query}
            onValueChange={editQuery}
            onFocus={openList}
            onClick={openList}
            onBlur={() => {
              dropEnter()
              setTimeout(() => setOpen(false), 150)
            }}
            onKeyDown={(e) => {
              holdEnter(e)
              if (!isListKey('Escape', e)) return
              dropEnter()
              setOpen(false)
            }}
            placeholder={busOpen ? BUS_SEARCH_PLACEHOLDER_JA : PLACE_SEARCH_PLACEHOLDER_JA}
          />
        </div>
        {showList && (
          <div className="absolute inset-x-0 top-full z-20 mt-1.5 overflow-hidden rounded-xl bg-white/95 shadow-xl ring-1 ring-slate-200 backdrop-blur">
            <CommandList>
              {loading && empty && (
                <div className="py-6 text-center text-sm text-slate-400">検索中…</div>
              )}
              {!loading && empty && (
                <div className="py-6 text-center text-sm text-slate-400">
                  {failed ? PLACE_ERROR_JA : PLACE_EMPTY_JA}
                </div>
              )}
              {municipalities.length > 0 && (
                <CommandGroup heading={MUNICIPALITIES_HEADING_JA}>
                  {municipalities.map((municipality) => (
                    <MunicipalityItem
                      key={municipality.code}
                      municipality={municipality}
                      onSelect={() => openTownMap(municipality)}
                    />
                  ))}
                </CommandGroup>
              )}
              {results.stations.length > 0 && (
                <CommandGroup heading={STATIONS_HEADING_JA}>
                  {results.stations.map((station) => (
                    <StationItem
                      key={station.grp}
                      station={station}
                      onSelect={() => openStation(station)}
                    />
                  ))}
                </CommandGroup>
              )}
              {results.towns.length > 0 && (
                <CommandGroup heading={TOWNS_HEADING_JA}>
                  {results.towns.map((town) => (
                    <TownItem key={town.code} town={town} onSelect={() => openTown(town)} />
                  ))}
                </CommandGroup>
              )}
            </CommandList>
          </div>
        )}
      </Command>
    </div>
  )
}

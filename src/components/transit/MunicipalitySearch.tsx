'use client'

/**
 * 「自分のまちで見る」：市区町村の名前で探す欄（2026-12-31・PR-3）。
 *
 * 打つと候補が下に並ぶ。Enter と「見る」は、いちばん上の候補（矢印で選び直せばその行）を開く。答えを待っているあいだの Enter は預かり、
 * 答えが届いてから開く（駅名・住所の検索欄と同じ・`useHeldEnter`）。人の数は並べない——まちの順位に見せないため。
 */

import { useEffect, useState } from 'react'
import { Command, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { useHeldEnter } from '@/components/search/useHeldEnter'
import { type TransitMunicipalityHit } from '@/shared/transit'
import { useMunicipalityHits, type MunicipalityHits } from './useTransitData'

export const MUNICIPALITY_SEARCH_JA = '自分のまちで見る'
const PLACEHOLDER_JA = '市区町村の名前'

/** 例のまち。市の交通の案内と照らして選んだ（`docs/transit_data.md` §11）。 */
export const EXAMPLE_MUNICIPALITIES: readonly { readonly code: string; readonly nameJa: string }[] =
  [
    { code: '39209', nameJa: '土佐清水市' },
    { code: '22209', nameJa: '島田市' },
    { code: '14109', nameJa: '横浜市港北区' },
    { code: '13229', nameJa: '西東京市' },
  ]

/** 候補の出ないときの 1 文。 */
function emptyJa(query: string, waiting: boolean, failed: boolean): string {
  if (waiting) return '探しています…'
  if (failed) return '検索できませんでした。少し待ってから、もう一度お試しください。'
  return `「${query.trim()}」という市区町村は見つかりませんでした。`
}

function Hit({ hit, onOpen }: { hit: TransitMunicipalityHit; onOpen: (code: string) => void }) {
  const prefecture = hit.labelJa.slice(0, hit.labelJa.length - hit.nameJa.length)
  return (
    <CommandItem value={hit.code} onSelect={() => onOpen(hit.code)}>
      <span className="min-w-0 truncate">
        <span className="font-medium text-slate-900">{hit.nameJa}</span>
        <span className="ml-1.5 text-slate-500">{prefecture}</span>
      </span>
    </CommandItem>
  )
}

/** 例のまち（押すとすぐ開く）。 */
function Examples({ onOpen }: { onOpen: (code: string) => void }) {
  return (
    <ul className="flex flex-wrap gap-1.5">
      {EXAMPLE_MUNICIPALITIES.map(({ code, nameJa }) => (
        <li key={code}>
          <button
            type="button"
            onClick={() => onOpen(code)}
            className="rounded-full bg-white px-2.5 py-1 text-xs font-medium text-indigo-700 ring-1 ring-slate-200 transition-colors hover:bg-indigo-50"
          >
            {nameJa}
          </button>
        </li>
      ))}
    </ul>
  )
}

/** 候補の並び。無ければ、わけの 1 文。 */
function Hits({
  query,
  found: { hits, waiting, failed },
  onOpen,
}: {
  query: string
  found: MunicipalityHits
  onOpen: (code: string) => void
}) {
  return (
    <CommandList className="rounded-lg bg-white ring-1 ring-orange-200">
      {hits.length === 0 ? (
        <p role="status" className="px-3 py-2.5 text-sm text-slate-600">
          {emptyJa(query, waiting, failed)}
        </p>
      ) : (
        hits.map((hit) => <Hit key={hit.code} hit={hit} onOpen={onOpen} />)
      )}
    </CommandList>
  )
}

/** 選んでいる行（強調して見せ、Enter と「見る」で開く）。新しい答えが届くたびに、いちばん上の行へ戻す。 */
function useSelected(first: string): readonly [string, (code: string) => void] {
  const [selected, setSelected] = useState('')
  useEffect(() => setSelected(first), [first])
  return [selected, setSelected]
}

type SearchProps = {
  readonly onOpen: (code: string) => void
  /** 欄に触れた（携帯の引き出しを広げる）。 */
  readonly onFocus: () => void
  readonly autoFocus?: boolean
}

function SearchBox({ onOpen, onFocus, autoFocus = false }: SearchProps) {
  const [query, setQuery] = useState('')
  const found = useMunicipalityHits(query)
  const first = found.hits[0]?.code ?? ''
  const [selected, setSelected] = useSelected(first)
  const open = (code: string): void => {
    if (code !== '') onOpen(code)
  }
  const { holdEnter, dropEnter } = useHeldEnter({
    query,
    waiting: found.waiting,
    rowChosen: selected !== first,
    openFirst: () => open(first),
  })
  return (
    <Command
      shouldFilter={false}
      value={selected}
      onValueChange={setSelected}
      label={MUNICIPALITY_SEARCH_JA}
      className="gap-2"
    >
      <div className="flex gap-2">
        <CommandInput
          value={query}
          onValueChange={setQuery}
          onFocus={onFocus}
          onBlur={dropEnter}
          onKeyDown={holdEnter}
          autoFocus={autoFocus}
          placeholder={PLACEHOLDER_JA}
          className="min-w-0 flex-1 rounded-lg bg-white px-3 text-base ring-1 ring-slate-300"
        />
        <button
          type="button"
          onClick={() => open(selected)}
          disabled={selected === ''}
          className="shrink-0 rounded-lg bg-[#c2410c] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#9a3412] disabled:bg-orange-300"
        >
          見る
        </button>
      </div>
      {query.trim() !== '' && <Hits query={query} found={found} onOpen={onOpen} />}
    </Command>
  )
}

export function MunicipalitySearch(props: SearchProps) {
  return (
    <section className="flex flex-col gap-2 rounded-xl bg-orange-50 p-3 ring-1 ring-orange-200">
      <h2 className="text-sm font-semibold text-slate-900">{MUNICIPALITY_SEARCH_JA}</h2>
      <SearchBox {...props} />
      {/* 例は検索の部品（cmdk）の外に置く——中に置くと、キーボードの Enter が候補のほうに取られて押せない。 */}
      <Examples onOpen={props.onOpen} />
    </section>
  )
}

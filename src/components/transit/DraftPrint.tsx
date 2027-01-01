'use client'

/**
 * チャットの地区の表の印刷（2027-01-01・PR-4）：まちの札の印刷（`PrintSheet`）と同じ紙に、条件で絞った一覧を載せる。下書きには、話し合い
 * で書き込む欄を付ける。まちの値と、条件どおりの一覧の全部を、共通 API から読んでから印刷を開く。読めなければ、ボタンがそう言う
 * （押しても何も起きない、にしない）。
 */

import { useEffect } from 'react'
import useSWR from 'swr'
import { fetchJson } from '@/lib/fetch-json'
import { type BusDistrictsPanel } from '@/shared/protocol'
import { transitDistrictListSchema, type TransitDistrictList } from '@/shared/transit'
import { type MapImage } from '@/stores/mapStore'
import { PrintSheet } from './PrintSheet'
import { type Loaded, useTransitMunicipality } from './useTransitData'

const FETCH_TIMEOUT_MS = 15_000

/** 条件どおりの一覧の全部（表は途中までのことがある）。 */
function useDistrictList({ code, queryString }: BusDistrictsPanel): Loaded<TransitDistrictList> {
  const { data, error } = useSWR(
    `/api/transit/municipalities/${code}/districts${queryString}`,
    (path: string) =>
      fetchJson(path, transitDistrictListSchema, {
        timeoutMs: FETCH_TIMEOUT_MS,
        fallbackJa: '地区の一覧を取得できませんでした',
      }),
    { revalidateOnFocus: false },
  )
  return { data, error: error instanceof Error ? error : undefined }
}

export function DraftPrint({
  panel,
  image,
  onDone,
  onFail,
}: {
  panel: BusDistrictsPanel
  image: MapImage | null
  onDone: () => void
  onFail: () => void
}) {
  const municipality = useTransitMunicipality(panel.code)
  const list = useDistrictList(panel)
  const failed = municipality.error !== undefined || list.error !== undefined
  useEffect(() => {
    if (failed) onFail()
  }, [failed, onFail])
  if (municipality.data === undefined || list.data === undefined) return null
  return (
    <PrintSheet
      municipality={municipality.data}
      job={{
        image,
        order: list.data.order,
        narrowed: { list: list.data, draft: panel.draft, notesJa: panel.notesJa },
      }}
      onDone={onDone}
    />
  )
}

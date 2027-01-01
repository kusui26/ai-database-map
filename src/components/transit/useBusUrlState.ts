'use client'

/**
 * バスの画面（`/bus`）の URL の状態（2026-12-31・PR-3）。
 *
 * `/bus` は別のアプリではなく、同じ地図に「バスが 1 路線だけの場所」の色分けを開いた状態のこと。`?m=市区町村のコード`（5 桁・政令指定都市は
 * 区）があればそのまち、無ければ全国。まちを選ぶ・閉じるは、場所を移る操作なので履歴に積む（「戻る」で前のまち・全国に戻る）。
 * `/bus` でないページでは、`?m=` があっても何もしない（ふだんの地図は前と同じ）。
 */

import { useCallback } from 'react'
import { usePathname } from 'next/navigation'
import { createParser, type HistoryOptions, useQueryState } from 'nuqs'
import { MUNICIPALITY_CODE_PATTERN } from '@/shared/transit-codes'

export const BUS_PATH = '/bus'

/** まちのコード（5 桁の数字でなければ「選んでいない」）。 */
const municipalityParser = createParser({
  parse: (value: string) => (MUNICIPALITY_CODE_PATTERN.test(value) ? value : null),
  serialize: (value: string) => value,
}).withOptions({ history: 'push' })

const MUNICIPALITY_PARAM = 'm'

/**
 * いまの URL で開いているまち（全国なら null・バスの画面でなければ undefined）。**部品の持つ値ではなく、URL を読む**——携帯でチャットを閉じた
 * あとに届いた答えは、もう描き直されない部品の古い値と比べて、移った先から引き戻した。
 */
export function openTownInUrl(): string | null | undefined {
  if (window.location.pathname !== BUS_PATH) return undefined
  const code = new URLSearchParams(window.location.search).get(MUNICIPALITY_PARAM)
  return code !== null && MUNICIPALITY_CODE_PATTERN.test(code) ? code : null
}

export type BusUrlState = {
  /** バスの画面を開いているか。 */
  readonly active: boolean
  /** 選んでいるまち（全国なら null）。 */
  readonly code: string | null
  /** まちを開く。履歴は積む（チャットの答えは、その答えの約束に従う・`chat/answerHistory.ts`）。 */
  readonly openMunicipality: (code: string, history?: HistoryOptions) => void
  readonly openNation: () => void
}

export function useBusUrlState(): BusUrlState {
  const active = usePathname() === BUS_PATH
  const [code, setCode] = useQueryState(MUNICIPALITY_PARAM, municipalityParser)
  // 開いているまちをもう一度選んでも、何も書かない（同じ URL の履歴を積まない・`map/selection.ts` と同じ考え）。
  const openMunicipality = useCallback(
    (next: string, history: HistoryOptions = 'push') => {
      if (next !== code) void setCode(next, { history })
    },
    [code, setCode],
  )
  const openNation = useCallback(() => void setCode(null), [setCode])
  return { active, code: active ? code : null, openMunicipality, openNation }
}

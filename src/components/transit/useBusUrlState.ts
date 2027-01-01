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
  const [code, setCode] = useQueryState('m', municipalityParser)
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

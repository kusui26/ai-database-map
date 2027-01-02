'use client'

/**
 * チャットの地区の表の、コピー・CSV・印刷（2027-01-01・PR-4）。どれも、表と同じ条件のもの。
 *
 * - コピー：地区と人（下書きは面積とわけも）を、表計算ソフトやメールに貼れる形（タブ区切り）で写す
 * - CSV：共通 API（`…/districts.csv?条件`）。いちばん多いまちの 416 地区も全部入る
 * - 印刷：バスの画面のときだけ（紙に、開いている地図を添えるため）。携帯では出さない
 */

import { useCallback, useState } from 'react'
import dynamic from 'next/dynamic'
import { useBriefly } from '@/hooks/useBriefly'
import { type BusDistrictsPanel } from '@/shared/protocol'
import { type MapImage, useMapStore } from '@/stores/mapStore'
import { copiedText } from './copiedText'
import { useBusUrlState } from './useBusUrlState'

/** 印刷の紙（まちの値の読み取りを含む）は、印刷を押すまで読み込まない。 */
const DraftPrint = dynamic(() => import('./DraftPrint').then((mod) => mod.DraftPrint), {
  ssr: false,
})

const ACTION_CLASS = 'underline-offset-2 hover:underline'
/** 「コピーしました」などを出しておく時間。 */
const NOTICE_MS = 2_000

function CopyButton({ panel }: { panel: BusDistrictsPanel }) {
  const [notice, show] = useBriefly<'コピーしました' | 'コピーできません'>(NOTICE_MS)
  const copy = (): void => {
    navigator.clipboard
      .writeText(copiedText(panel))
      .then(() => show('コピーしました'))
      .catch(() => show('コピーできません'))
  }
  return (
    <button type="button" onClick={copy} aria-live="polite" className={ACTION_CLASS}>
      {notice ?? 'コピー'}
    </button>
  )
}

/** 紙に添える地図。いま開いているまちのもの——別のまちの表なら、地図は添えない（null）。 */
function useMapImageOf(panelCode: string): () => MapImage | null {
  const { code } = useBusUrlState()
  const capture = useMapStore((state) => state.captureTransitMap)
  return () => (code === panelCode ? (capture?.() ?? null) : null)
}

function PrintButton({ panel }: { panel: BusDistrictsPanel }) {
  const [notice, show] = useBriefly<'印刷できません'>(NOTICE_MS)
  const mapImage = useMapImageOf(panel.code)
  // 印刷しているあいだだけ、添える地図を持つ（無ければ image が null）。
  const [job, setJob] = useState<{ readonly image: MapImage | null } | null>(null)
  const finish = useCallback(() => setJob(null), [])
  const fail = useCallback(() => {
    setJob(null)
    show('印刷できません')
  }, [show])
  return (
    <>
      <button
        type="button"
        onClick={() => setJob({ image: mapImage() })}
        aria-live="polite"
        className={`${ACTION_CLASS} max-sm:hidden`}
      >
        {notice ?? '印刷'}
      </button>
      {job !== null && <DraftPrint panel={panel} image={job.image} onDone={finish} onFail={fail} />}
    </>
  )
}

export function BusDistrictActions({ panel }: { panel: BusDistrictsPanel }) {
  const { active } = useBusUrlState()
  return (
    <p className="flex shrink-0 gap-2.5 text-xs font-medium text-indigo-700">
      <CopyButton panel={panel} />
      <a
        href={`/api/transit/municipalities/${panel.code}/districts.csv${panel.queryString}`}
        download
        className={ACTION_CLASS}
      >
        CSV
      </a>
      {active && <PrintButton panel={panel} />}
    </p>
  )
}

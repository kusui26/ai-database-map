'use client'

/**
 * 地図で選んだ地点のカード（2026-12・`docs/261128_fix_PLAN_app_description.md` §7.2 ②-2・PR-4）。
 *
 * 住宅の検討は駅から始まり、最後は購入予定の場所のまわりを知りたくなる（計画 §1 の声 ②）。地図を右クリック（PC）・
 * 長押し（携帯）した地点について、**データを作り足さずに言えること**だけを出す：
 *
 * 1. **近くの駅**（直線距離・近い順に 3 駅）。押すと、その駅のまわり（人口・地価など＝駅ごとの値）を開く
 * 2. **その地点の災害リスク**（もし起きたら）——現在地のカードと同じ共通 API・同じパネル（`hazardCard`）
 *
 * 地点のまわりの人口・地価は**出さない**（駅ごと・駅から半径の値しか無い。駅の値を地点の値として黙って出さない・計画 §11）。
 *
 * - 広い画面：駅詳細と同じ右の枠（駅と地点は同時に選ばない・`useMapUrlState.ts`）。高さは中身まで
 * - 携帯：地図の下に重ねるカード（地図は触れたまま・選び直せる）。**チャットを開いている間は隠す**——チャットのシートと
 *   下で重なる。地点は選んだままで、チャットは「現在の対象：選んだ地点」として AI に渡す
 */

import { type ReactNode } from 'react'
import { PANEL_WIDTH_CSS } from '@/shared/constants'
import { MAP_POINT_LABEL_JA, type MapPoint } from '@/shared/map-point'
import { type NearbyStation } from '@/shared/nearby-stations'
import {
  hazardCardPanel,
  HAZARD_TENSE_ASSUMED_JA,
  HAZARD_TENSE_ASSUMED_NOTE_JA,
} from '@/domain/hazard/panels'
import { useMapUrlState } from '@/components/map/useMapUrlState'
import { POINT_SHEET_HEIGHT_RATIO } from '@/components/map/padding'
import { PanelRenderer } from '@/components/panels/PanelRenderer'
import { PHRASE_WRAP_CLASS } from '@/components/panels/phraseWrap'
import { useHazardPoint } from '@/components/hazard/useHazardPoint'
import { useIsDesktop } from '@/hooks/useIsDesktop'
import { useChatStore } from '@/stores/chatStore'
import { messageJaOf } from '@/lib/fetch-json'
import { useNearbyStations } from './useNearbyStations'

/** 近くの駅の段の題と、その添え書き（距離の測り方）。 */
export const NEARBY_TITLE_JA = '近くの駅'
export const NEARBY_NOTE_JA = '直線距離'
/** 駅の行の押せることの言い方（押すと、その駅のまわりを開く）。 */
export const NEARBY_OPEN_JA = 'まわりを見る'
/** 駅の行の下の 1 行。地点のまわりの値が無いこと（駅ごとの値であること）を、押す前に言う。 */
export const NEARBY_VALUES_NOTE_JA = '人口・地価などは、駅のまわりの値です。'
/**
 * カードの中の災害のパネルの見出し（`placeJa`）。カードの見出しがもう「選んだ地点」と言うので、続けて同じ語を重ねない。
 * AI が同じ地点を引くときの呼び名は「選んだ地点」のまま（チャットの中では、どの地点かを言う必要がある）。
 */
export const POINT_HAZARD_PLACE_JA = 'この地点'

function CloseButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`${MAP_POINT_LABEL_JA}を閉じる`}
      className="shrink-0 rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600"
    >
      <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
      </svg>
    </button>
  )
}

/** 段の見出し（題と、小さな添え書き）。 */
function SectionHeading({ titleJa, noteJa }: { titleJa: string; noteJa: string }) {
  return (
    <div className="mb-1.5 flex flex-wrap items-baseline gap-x-2">
      <h3 className="text-sm font-bold text-slate-900">{titleJa}</h3>
      {/* 狭い幅で語の途中（「ありま｜せん」）で割れないよう、文節で折り返す。 */}
      <p className={`text-[11px] text-slate-500 ${PHRASE_WRAP_CLASS}`}>{noteJa}</p>
    </div>
  )
}

/** 取れていないときの 1 文（「無い」と読ませない）。 */
function Pending({ children }: { children: ReactNode }) {
  return <p className="rounded-xl bg-slate-50 p-3 text-center text-sm text-slate-400">{children}</p>
}

/** 近くの駅の 1 行（押すと、その駅のまわりを開く）。 */
function StationRow({
  station,
  onOpen,
}: {
  station: NearbyStation
  onOpen: (grp: string) => void
}) {
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen(station.grp)}
        title={`${station.stationName}駅の${NEARBY_OPEN_JA}`}
        className="flex w-full items-center justify-between gap-3 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-indigo-50"
      >
        <span className="min-w-0 truncate">
          <span className="text-sm font-semibold text-slate-900">{station.stationName}</span>
          <span className="ml-2 text-xs text-slate-500 tabular-nums">{station.distanceJa}</span>
        </span>
        <span className="shrink-0 text-xs font-semibold text-indigo-700">{NEARBY_OPEN_JA} ›</span>
      </button>
    </li>
  )
}

/** ① 近くの駅（直線距離・近い順）。 */
function NearbySection({ point, onOpen }: { point: MapPoint; onOpen: (grp: string) => void }) {
  const { stations, isLoading, error } = useNearbyStations(point)
  return (
    <section>
      <SectionHeading titleJa={NEARBY_TITLE_JA} noteJa={NEARBY_NOTE_JA} />
      {stations === undefined ? (
        <Pending>
          {isLoading
            ? '近くの駅を探しています…'
            : messageJaOf(error, '近くの駅を取得できませんでした。')}
        </Pending>
      ) : stations.length === 0 ? (
        <Pending>近くに駅が見つかりませんでした。</Pending>
      ) : (
        <>
          <ul className="-mx-2">
            {stations.map((station) => (
              <StationRow key={station.grp} station={station} onOpen={onOpen} />
            ))}
          </ul>
          <p className={`mt-1 text-[11px] text-slate-500 ${PHRASE_WRAP_CLASS}`}>
            {NEARBY_VALUES_NOTE_JA}
          </p>
        </>
      )}
    </section>
  )
}

/** ② その地点の災害リスク（もし起きたら）。現在地のカードと同じパネル。 */
function HazardSection({ point }: { point: MapPoint }) {
  const {
    point: hazard,
    isLoading,
    error,
  } = useHazardPoint({
    lon: point.lon,
    lat: point.lat,
    placeJa: POINT_HAZARD_PLACE_JA,
  })
  return (
    <section className="border-t border-slate-100 pt-3">
      <SectionHeading titleJa={HAZARD_TENSE_ASSUMED_JA} noteJa={HAZARD_TENSE_ASSUMED_NOTE_JA} />
      {hazard === undefined ? (
        <Pending>
          {isLoading
            ? '災害リスクを調べています…'
            : messageJaOf(error, '災害の情報を取得できませんでした。')}
        </Pending>
      ) : (
        <PanelRenderer panel={hazardCardPanel(hazard, 'compact')} />
      )}
    </section>
  )
}

/** カードの中身（広い画面・携帯で共通）。 */
function PointBody({
  point,
  onClose,
  onOpenStation,
}: {
  point: MapPoint
  onClose: () => void
  onOpenStation: (grp: string) => void
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex items-center justify-between gap-2 border-b border-slate-100 px-4 pt-3 pb-2">
        <h2 className="text-base font-bold text-slate-900">{MAP_POINT_LABEL_JA}</h2>
        <CloseButton onClick={onClose} />
      </header>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
        <NearbySection point={point} onOpen={onOpenStation} />
        <HazardSection point={point} />
      </div>
    </div>
  )
}

export function PointCard() {
  const { point, setPoint, setGrp } = useMapUrlState()
  const isDesktop = useIsDesktop()
  const chatOpen = useChatStore((state) => state.open)
  if (point === null) return null
  // 携帯ではチャットのシートと下で重なるので、チャットを開いている間は隠す（地点は選んだまま）。
  if (!isDesktop && chatOpen) return null

  const body = (
    <PointBody
      // 地点が替わったら中身を作り直す（前の地点の駅・災害を、新しい地点の見出しの下に残さない）。
      key={`${point.lon},${point.lat}`}
      point={point}
      onClose={() => setPoint(null)}
      onOpenStation={(grp) => setGrp(grp)}
    />
  )

  if (isDesktop) {
    return (
      <aside
        aria-label={MAP_POINT_LABEL_JA}
        style={{ width: PANEL_WIDTH_CSS }}
        // 駅詳細と同じ右の枠（z-20＝浮遊パネルの段・上はヘッダの下・下は地図の出典の帯を空ける）。高さは中身まで。
        className="pointer-events-auto absolute top-20 right-3 z-20 flex max-h-[calc(100%-7.25rem)] flex-col overflow-hidden rounded-2xl bg-white shadow-2xl ring-1 ring-slate-200"
      >
        {body}
      </aside>
    )
  }

  return (
    <aside
      aria-label={MAP_POINT_LABEL_JA}
      // 地図の下に重ねる（地図は上で触れる）。高さの上限は、寄せるときに避ける高さと同じ（`map/padding.ts`）。
      style={{ maxHeight: `${POINT_SHEET_HEIGHT_RATIO * 100}dvh` }}
      className="pointer-events-auto fixed inset-x-0 bottom-0 z-20 flex flex-col rounded-t-2xl bg-white pb-[env(safe-area-inset-bottom)] shadow-[0_-8px_24px_rgb(15_23_42/0.12)] ring-1 ring-slate-200"
    >
      {body}
    </aside>
  )
}

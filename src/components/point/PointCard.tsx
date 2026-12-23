'use client'

/**
 * 地図で選んだ地点のカード（2026-12・`docs/261128_fix_PLAN_app_description.md` §7.2 ②-2・PR-4）。
 *
 * 住宅の検討は駅から始まり、最後は購入予定の場所のまわりを知りたくなる（計画 §1 の声 ②）。地図を右クリック（PC）・
 * 長押し（携帯）した地点について：
 *
 * 1. **近くの駅**（直線距離・近い順に 3 駅）。押すと、その駅のまわり（地価・バス停など＝駅ごとの値）を開く。下に
 *    「◆日吉をよく行く場所にする」（いちばん近い駅を起点に、中古マンションの色分けと同心円・2026-12-12・不動産 PR-4・
 *    `docs/261210_user_feedback_real_estate.md` §5.1。地点そのものは起点にしない・D-9——ボタンの言葉が起点の駅を名乗る）
 * 2. **このまわり（ヘッダの半径）**：地点の円の人口・高齢化率・将来の人口（2026-12-09・`docs/261208_PLAN_point_area.md` §6.1）。
 *    エリアの要約と同じ共通 API（`area=point:経度,緯度@半径`）を読み、駅の値と同じ按分で数えた値を 3 行まで。「くわしく」で
 *    この地点のエリアの図を開く（推移・年齢・事業所と従業者・ほかの区域と比べる）。半径を替えたら、この段だけ読み直す
 * 3. **その地点の災害リスク**（もし起きたら）——現在地のカードと同じ共通 API・同じパネル（`hazardCard`）
 *
 * 地価・バス停は**地点では出さない**（駅ごとの値しか無い。駅の値を地点の値として黙って出さない）——近くの駅の下の 1 行で言う。
 *
 * - 広い画面：駅詳細と同じ右の枠（駅と地点は同時に選ばない・`useMapUrlState.ts`）。高さは中身まで
 * - 携帯：地図の下に重ねるカード（地図は触れたまま・選び直せる）。**チャットを開いている間は隠す**——チャットのシートと
 *   下で重なる。地点は選んだままで、チャットは「現在の対象：選んだ地点」として AI に渡す
 *
 * **検索欄で住所（町丁目）を選んだとき**（2026-12-09・`docs/261208_PLAN_point_area.md` §9・PR-5）：地点はその町丁目の代表点で、
 * 見出しを「日吉本町三丁目の代表点」とし、「番地の位置ではありません」と添える（代表点は町丁目の中の 1 点で、中央とは限らない）。
 * 「このまわり」は町丁目の円（`area=town:コード@半径`・名前は「日吉本町三丁目の代表点から 1km」）。値は地点の円と同じ。
 */

import { type ReactNode } from 'react'
import { formatAreaRef } from '@/shared/area-ref'
import { NO_COLORING, PANEL_WIDTH_CSS, type RadiusM } from '@/shared/constants'
import { MAP_POINT_LABEL_JA, type MapPoint } from '@/shared/map-point'
import { townPointLabelJa, type Town } from '@/shared/town'
import { type NearbyStation } from '@/shared/nearby-stations'
import {
  hazardCardPanel,
  HAZARD_TENSE_ASSUMED_JA,
  HAZARD_TENSE_ASSUMED_NOTE_JA,
} from '@/domain/hazard/panels'
import {
  pointAroundTitleJa,
  pointCardAround,
  type PointCardAround,
} from '@/domain/area-summary/point-card'
import { useMapUrlState } from '@/components/map/useMapUrlState'
import { POINT_SHEET_HEIGHT_RATIO } from '@/components/map/padding'
import { PanelRenderer } from '@/components/panels/PanelRenderer'
import { PHRASE_WRAP_CLASS } from '@/components/panels/phraseWrap'
import { useHazardPoint } from '@/components/hazard/useHazardPoint'
import { useAreaSummary } from '@/components/area/useAreaSummary'
import { useFigureUrl } from '@/components/figure/useFigureUrl'
import { useIsDesktop } from '@/hooks/useIsDesktop'
import { useChatStore } from '@/stores/chatStore'
import { messageJaOf } from '@/lib/fetch-json'
import { cn } from '@/lib/utils'
import { OriginButton, ORIGIN_BUTTON_JA } from '@/components/coloring/OriginButton'
import { useNearbyStations } from './useNearbyStations'
import { labeledTown, useTown } from './useTown'

/** 近くの駅の段の題と、その添え書き（距離の測り方）。 */
export const NEARBY_TITLE_JA = '近くの駅'
export const NEARBY_NOTE_JA = '直線距離'
/** 駅の行の押せることの言い方（押すと、その駅のまわりを開く）。 */
export const NEARBY_OPEN_JA = 'まわりを見る'
/**
 * 駅の行の下の 1 行。地点では出さない値（駅ごとの値であること）を、押す前に言う（D-5・`docs/261208_PLAN_point_area.md` §10）。
 * 人口・年齢・将来の人口は「このまわり」の段が地点の値で出すので、地価・バス停だけを言う（地点で数えるのは PR-6・②-3b）。
 */
export const NEARBY_VALUES_NOTE_JA = '地価・バス停は、駅のまわりの値です。'
/** 「このまわり」の段から、この地点のエリアの図を開くボタンの言葉。 */
export const AROUND_MORE_JA = 'くわしく'
/**
 * カードの中の災害のパネルの見出し（`placeJa`）。カードの見出しがもう「選んだ地点」と言うので、続けて同じ語を重ねない。
 * AI が同じ地点を引くときの呼び名は「選んだ地点」のまま（チャットの中では、どの地点かを言う必要がある）。
 */
export const POINT_HAZARD_PLACE_JA = 'この地点'
/** 町丁目の代表点のカードの添え書き（代表点は町丁目の中の 1 点・番地や建物の位置ではない）。 */
export const TOWN_POINT_NOTE_JA = '番地の位置ではありません'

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

/** いちばん近い駅を、よく行く場所にする（「◆日吉をよく行く場所にする」＝起点が駅であることを言う）。 */
function NearestOrigin({ station }: { station: NearbyStation | undefined }) {
  if (station === undefined) return null
  return (
    <OriginButton
      grp={station.grp}
      label={`${station.stationName}を${ORIGIN_BUTTON_JA}`}
      className="mt-1.5"
    />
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
          <NearestOrigin station={stations[0]} />
          <p className={`mt-1 text-[11px] text-slate-500 ${PHRASE_WRAP_CLASS}`}>
            {NEARBY_VALUES_NOTE_JA}
          </p>
        </>
      )}
    </section>
  )
}

/** 「このまわり」の 3 行まで（短い名前と、要約の見出しの文・作り方の断りは値のすぐ下に）。値が無ければ代わりの 1 文。 */
function AroundLines({ around, stale }: { around: PointCardAround; stale: boolean }) {
  if (around.emptyJa !== null) {
    return <p className={`text-sm text-slate-500 ${PHRASE_WRAP_CLASS}`}>{around.emptyJa}</p>
  }
  return (
    <dl aria-busy={stale} className={cn('space-y-1 transition-opacity', stale && 'opacity-50')}>
      {around.lines.map((line) => (
        <div key={line.id} className="flex items-baseline gap-2">
          <dt className="w-16 shrink-0 text-xs text-slate-500">{line.labelJa}</dt>
          <dd
            className={`min-w-0 text-sm font-medium text-slate-900 tabular-nums ${PHRASE_WRAP_CLASS}`}
          >
            {line.valueJa}
            {line.noteJa !== null && (
              <span className="mt-0.5 block text-[11px] font-normal text-slate-400">
                {line.noteJa}
              </span>
            )}
          </dd>
        </div>
      ))}
    </dl>
  )
}

/**
 * ② このまわり（ヘッダの半径）：地点の円の人口・高齢化率・将来の人口（エリアの要約と同じ共通 API・色分けはしない）。
 * 半径を替えた直後は、前の半径の値を薄く出したまま待つ（同じ地点のときだけ——地点が替わればカードごと作り直す）。
 */
function AroundSection({
  point,
  town,
  radiusM,
  onOpenFigure,
}: {
  point: MapPoint
  town: Town | null
  radiusM: RadiusM
  onOpenFigure: (ref: string) => void
}) {
  // 町丁目の代表点なら町丁目の円（名前が「◯◯の代表点から 1km」になる・値は地点の円と同じ）。
  const ref =
    town === null
      ? formatAreaRef({ type: 'point', point, withinM: radiusM })
      : formatAreaRef({ type: 'town', code: town.code, withinM: radiusM })
  const { summary, latest, error } = useAreaSummary(
    { areas: [ref], radiusM, colorBy: NO_COLORING },
    true,
  )
  const area = error === undefined ? (summary ?? latest)?.areas[0] : summary?.areas[0]
  return (
    <section className="border-t border-slate-100 pt-3">
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-bold text-slate-900">{pointAroundTitleJa(radiusM)}</h3>
        <button
          type="button"
          onClick={() => onOpenFigure(ref)}
          title="この地点のエリアの図を開く（推移・年齢・事業所・ほかの区域と比べる）"
          className="shrink-0 rounded-md px-1 text-xs font-semibold text-indigo-700 transition-colors hover:bg-indigo-50"
        >
          {AROUND_MORE_JA} ›
        </button>
      </div>
      {area === undefined ? (
        <Pending>
          {error === undefined
            ? 'このまわりを数えています…'
            : messageJaOf(error, 'このまわりの人口を取得できませんでした。')}
        </Pending>
      ) : (
        <AroundLines around={pointCardAround(area)} stale={summary === undefined} />
      )}
    </section>
  )
}

/** ③ その地点の災害リスク（もし起きたら）。現在地のカードと同じパネル。 */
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

/** カードの見出し（町丁目の代表点なら町丁目の名前と、市区町村・番地の位置ではないこと）。 */
function PointHeading({ town }: { town: Town | null }) {
  if (town === null) {
    return <h2 className="text-base font-bold text-slate-900">{MAP_POINT_LABEL_JA}</h2>
  }
  return (
    <div className="min-w-0">
      <h2 className="truncate text-base font-bold text-slate-900">{townPointLabelJa(town)}</h2>
      <p className={`text-[11px] text-slate-500 ${PHRASE_WRAP_CLASS}`}>
        {town.municipalityJa}・{TOWN_POINT_NOTE_JA}
      </p>
    </div>
  )
}

/** カードの中身（広い画面・携帯で共通）。 */
function PointBody({
  point,
  town,
  radiusM,
  onClose,
  onOpenStation,
  onOpenFigure,
}: {
  point: MapPoint
  town: Town | null
  radiusM: RadiusM
  onClose: () => void
  onOpenStation: (grp: string) => void
  onOpenFigure: (ref: string) => void
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex items-center justify-between gap-2 border-b border-slate-100 px-4 pt-3 pb-2">
        <PointHeading town={town} />
        <CloseButton onClick={onClose} />
      </header>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
        <NearbySection point={point} onOpen={onOpenStation} />
        <AroundSection point={point} town={town} radiusM={radiusM} onOpenFigure={onOpenFigure} />
        <HazardSection point={point} />
      </div>
    </div>
  )
}

export function PointCard() {
  const { point, town: townCode, setPoint, setGrp, radiusM } = useMapUrlState()
  // 町丁目の名前は、地点がその代表点のときだけ付ける（`useTown.ts`）。
  const town = labeledTown(useTown(townCode), point)
  const { openFigure } = useFigureUrl()
  const isDesktop = useIsDesktop()
  const chatOpen = useChatStore((state) => state.open)
  if (point === null) return null
  // 携帯ではチャットのシートと下で重なるので、チャットを開いている間は隠す（地点は選んだまま）。
  if (!isDesktop && chatOpen) return null

  const body = (
    <PointBody
      // 地点か町丁目が替わったら中身を作り直す（前の地点の駅・まわり・災害を、新しい地点の見出しの下に残さない）。
      key={`${point.lon},${point.lat},${town?.code ?? ''}`}
      point={point}
      town={town}
      radiusM={radiusM}
      onClose={() => setPoint(null)}
      onOpenStation={(grp) => setGrp(grp)}
      // この地点のエリアの図（色分けは既定＝図と同じ）。広い画面はキャンバスの列、狭い画面はモーダル。
      onOpenFigure={(ref) => openFigure({ kind: 'area', areas: [ref], radiusM, colorBy: null })}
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

'use client'

/**
 * 広い画面で「図」を出す併設パネル＝キャンバス（260802）。
 *
 * テキストはチャットの吹き出しに残し、散布・ランキングはここに出して**手動でも操作できる**
 * ようにする。中身はモーダルとまったく同じ `ScatterBody` / `RankingBody`（PR #45 で切り出し）。
 *
 * - **既定では出さない**：図が開いていない（URL に `?fig` が無い）間は描画しない＝初期表示で地図を隠さない。
 * - 幅は散布ダイアログと同じ **896px を上限**にし、チャートの実寸（864×432＝2.00:1）を保つ。
 * - 駅を選ぶと右に詳細ドロワーが開くため、そのぶん右端を空けて重ならないようにする（地図で選んだ地点のカードも同じ枠・2026-12-09）。
 *
 * 2026-10-02：図は URL（`figure/url.ts`）から読む。チャットの回答・⤢ に加えて **FAB の図もここに出る**
 * （図の出し方を 1 つにした・計画書 §12-6）。閉じるとブラウザの「戻る」で開き直せる。
 *
 * 2026-10-15 B5e：**エリアの図は細い列**（`AREA_COLUMN_WIDTH_PX`＝チャットと同じ幅）でチャットの右に並べる。中身は縦に積む
 * パネルで、地図の色分けを図と並べて見るため——896px で開くと、色分けした地図のほとんどを覆う。地図は寄せるときに列を避ける。
 * 列は FAB の行の上で止める（列の下に FAB が見える。ランキング・散布のキャンバスは FAB を覆う）。
 */

import { type ReactNode } from 'react'
import {
  FAB_ROW_HEIGHT_PX,
  MAP_ATTRIBUTION_STRIP_PX,
  PANEL_GAP_PX,
  PANEL_WIDTH_PX,
} from '@/shared/constants'
import { useChatStore } from '@/stores/chatStore'
import { AREA_COLUMN_WIDTH_PX, useIsWide } from '@/hooks/useIsWide'
import { useMapUrlState } from '@/components/map/useMapUrlState'
import { type Figure } from '@/components/figure/url'
import { useFigureHost, type FigureHost } from '@/components/figure/useFigureHost'
import { ScatterBody } from '@/components/scatter/ScatterBody'
import { RankingBody } from '@/components/ranking/RankingBody'
import { AreaBody } from '@/components/area/AreaBody'

// 左右端はパネル幅の共通定数から算出する（260804）。直書きすると、パネル幅を変えたときに
// キャンバスがドロワーと重なる。
/** チャット（左余白＋幅）の右隣に置くときの左端。 */
const LEFT_WITH_CHAT_PX = PANEL_GAP_PX + PANEL_WIDTH_PX + PANEL_GAP_PX
/** チャットを閉じているときの左端（他パネルと同じ余白）。 */
const LEFT_ALONE_PX = PANEL_GAP_PX
/**
 * 右の枠（駅詳細ドロワー・地点のカード。幅＋余白）を避けるときの右端。地点のカードも駅詳細と同じ右の枠に出るので同じだけ空ける
 * （2026-12-09・`docs/261208_PLAN_point_area.md` §6.2——以前は駅詳細だけを避けていて、1128〜1295px でエリアの図の列が
 * 地点のカードに重なった）。
 */
const RIGHT_WITH_DETAIL_PX = PANEL_WIDTH_PX + PANEL_GAP_PX + PANEL_GAP_PX
/** 通常の右端（他パネルと同じ余白）。 */
const RIGHT_PX = PANEL_GAP_PX
/** 散布ダイアログと同じ最大幅（`max-w-4xl`）。 */
const MAX_WIDTH_PX = 896
/** エリアの図の列の下端（出典の帯と FAB の行の上・FAB を列の下に見せる）。 */
const AREA_COLUMN_BOTTOM_PX = MAP_ATTRIBUTION_STRIP_PX + FAB_ROW_HEIGHT_PX + PANEL_GAP_PX

/** 図の題。 */
const FIGURE_TITLES_JA: Readonly<Record<Figure['kind'], string>> = {
  ranking: 'ランキング',
  scatter: '散布図',
  area: 'エリア',
}

function CloseIcon() {
  return (
    <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
    </svg>
  )
}

/**
 * 図の中身。key＝外から図が変わったときだけ作り直す（戻る/進む・⤢・AI・FAB。条件の書き戻しでは作り直さない）。
 * 図の中で駅を選んでも閉じない（キャンバスは見比べる場所）。地図と詳細ドロワーだけが動く。
 */
function FigureBody({
  host,
  figure,
  onSelect,
}: {
  host: FigureHost
  figure: Figure
  onSelect: (grp: string) => void
}): ReactNode {
  const { bodyKey, onConditions } = host
  switch (figure.kind) {
    case 'scatter':
      return (
        <ScatterBody
          key={bodyKey}
          initial={figure}
          active
          onSelect={onSelect}
          onConditions={onConditions}
        />
      )
    case 'ranking':
      return (
        <RankingBody
          key={bodyKey}
          initial={figure}
          active
          onSelect={onSelect}
          onConditions={onConditions}
        />
      )
    case 'area':
      return <AreaBody key={bodyKey} initial={figure} active onConditions={onConditions} />
  }
}

export function ChatCanvas() {
  const host = useFigureHost()
  const { figure, close } = host
  const chatOpen = useChatStore((state) => state.open)
  const isWide = useIsWide()
  const { grp, setGrp, point } = useMapUrlState()

  // narrow・モバイルはモーダル（PromotionHost）が担当する。図が無ければ何も出さない。
  if (!isWide || figure === null) return null

  const onSelect = (selected: string): void => void setGrp(selected)
  // 右の枠（駅詳細か地点のカード）が出ているか。駅と地点は同時に選ばない（`useMapUrlState.ts`）。
  const rightPanelOpen = grp !== null || point !== null

  return (
    <aside
      aria-label="キャンバス"
      style={{
        left: chatOpen ? LEFT_WITH_CHAT_PX : LEFT_ALONE_PX,
        right: rightPanelOpen ? RIGHT_WITH_DETAIL_PX : RIGHT_PX,
        ...(figure.kind === 'area'
          ? { maxWidth: AREA_COLUMN_WIDTH_PX, bottom: AREA_COLUMN_BOTTOM_PX }
          : { maxWidth: MAX_WIDTH_PX }),
      }}
      // z-20＝浮遊パネルの段。ヘッダ（z-30）の駅名検索の候補が前に出る（`MapShell.tsx`）。
      className="absolute top-20 bottom-3 z-20 flex flex-col overflow-hidden rounded-2xl bg-white/95 shadow-2xl ring-1 ring-slate-200 backdrop-blur transition-[left,right] duration-300 ease-out"
    >
      <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
        <h2 className="font-semibold text-slate-900">{FIGURE_TITLES_JA[figure.kind]}</h2>
        <button
          type="button"
          onClick={close}
          aria-label="キャンバスを閉じる"
          className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600"
        >
          <CloseIcon />
        </button>
      </div>

      <FigureBody host={host} figure={figure} onSelect={onSelect} />
    </aside>
  )
}

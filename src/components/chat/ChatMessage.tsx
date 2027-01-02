'use client'

/**
 * チャット 1 メッセージの描画。ユーザーは右吹き出し、アシスタントは本文（駅名チップ化）＋図。
 *
 * 図は、画面幅に応じて**参照チップ**（実体はキャンバス・右の駅詳細・260802）か、**会話の中**
 * （compact・⤢ で拡大・2026-10-02）に出す。出し分けは `presentation.ts`。
 * 昇格先が無いグループ（markdown・ハザードのカード等）は、どの幅でもその場に描く。
 */

import Link from 'next/link'
import { ANSWER_ORIGIN_LABELS_JA, type AnswerOrigin } from '@/shared/answer-origin'
import { type MapResponse } from '@/shared/protocol'
import { PanelStack } from '@/components/panels/PanelRenderer'
import { useMapUrlState } from '@/components/map/useMapUrlState'
import { BUS_PATH, useBusUrlState } from '@/components/transit/useBusUrlState'
import { type ChatUIMessage } from './types'
import { buildPanelGroups, type PanelGroup } from './panelGroups'
import { QUESTION_MARKER } from './followScroll'
import {
  answerOriginOf,
  displayTextOf,
  mapResponseOf,
  panelPromotionsOf,
  textOf,
} from './messageParts'
import { InlineFigure } from './InlineFigure'
import { PanelChip } from './PanelChip'
import { presentationOf, type Viewport } from './presentation'
import { RichText } from './richText'

/** 応答に出た駅名 → grp（本文リンク化の辞書。確実に grp が分かる範囲に限定）。 */
function nameToGrp(response: MapResponse): Map<string, string> {
  const dict = new Map<string, string>()
  for (const panel of response.panels) {
    if (panel.type === 'stationCard') dict.set(panel.stationName, panel.grp)
    else if (panel.type === 'rankingTable') {
      for (const row of panel.rows) dict.set(row.name, row.grp)
    } else if (panel.type === 'scatter') {
      for (const point of panel.points) dict.set(point.name, point.grp)
    }
  }
  return dict
}

/** 回答の 1 グループ（図 1 つ・または昇格先の無いパネル）。 */
function AnswerGroup({ group, viewport }: { group: PanelGroup; viewport: Viewport }) {
  const { setGrp } = useMapUrlState()
  const promotion = group.promotion

  if (promotion === null) {
    // 昇格先が無い＝図ではない（markdown 等）。テキストと同じ扱いでその場に出す。
    return (
      <div className="rounded-xl bg-white p-3 ring-1 ring-slate-200">
        <PanelStack panels={group.panels} onSelect={(grp) => void setGrp(grp)} />
      </div>
    )
  }
  return presentationOf(promotion, viewport) === 'inline' ? (
    <InlineFigure group={group} promotion={promotion} />
  ) : (
    <PanelChip group={group} promotion={promotion} />
  )
}

/**
 * バスの答えの下の 1 行（2027-01-01・PR-4）：文をだれが書いたか（データから直接・AI が書いて照合済み）。ふだんの地図で聞いたときは、
 * バスの地図への入口も出す（答えたまちを開く）。ほかの質問の答えには出さない。
 */
function BusAnswerFooter({
  origin,
  response,
}: {
  origin: AnswerOrigin
  response: MapResponse | null
}) {
  const { active } = useBusUrlState()
  const opened = response?.mapActions.find((action) => action.type === 'showMunicipality')
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1 text-[11px] text-slate-500">
      <span className="flex items-center gap-1">
        <svg viewBox="0 0 24 24" className="size-3.5 text-emerald-600" fill="none" aria-hidden>
          <path
            d="M5 12.5l4.5 4.5L19 7.5"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        {ANSWER_ORIGIN_LABELS_JA[origin]}
      </span>
      {!active && (
        <Link
          href={opened === undefined ? BUS_PATH : `${BUS_PATH}?m=${opened.code}`}
          prefetch={false}
          className="font-medium text-indigo-700 underline-offset-2 hover:underline"
        >
          バスの地図を開く →
        </Link>
      )}
    </p>
  )
}

export function ChatMessage({ message, viewport }: { message: ChatUIMessage; viewport: Viewport }) {
  const { setGrp } = useMapUrlState()

  if (message.role === 'user') {
    // 印＝回答が長いとき、スレッドをこの質問の頭で止める（`useChatScroll`・追従先）。
    return (
      <div
        {...QUESTION_MARKER}
        className="ml-auto max-w-[85%] rounded-2xl rounded-br-sm bg-indigo-600 px-3 py-2 text-sm whitespace-pre-wrap text-white"
      >
        {textOf(message.parts)}
      </div>
    )
  }

  const text = displayTextOf(message.parts)
  const origin = answerOriginOf(message.parts)
  const response = mapResponseOf(message.parts)
  const groups =
    response === null ? [] : buildPanelGroups(response.panels, panelPromotionsOf(message.parts))
  const dict = response === null ? new Map<string, string>() : nameToGrp(response)

  return (
    <div className="mr-auto max-w-full space-y-2">
      {text.length > 0 && (
        <div className="rounded-2xl rounded-bl-sm bg-white px-3 py-2 text-sm leading-relaxed text-slate-700 ring-1 ring-slate-200">
          <RichText text={text} nameToGrp={dict} onSelect={(grp) => void setGrp(grp)} />
        </div>
      )}
      {origin !== null && <BusAnswerFooter origin={origin} response={response} />}
      {groups.map((group, index) => (
        <AnswerGroup key={index} group={group} viewport={viewport} />
      ))}
    </div>
  )
}

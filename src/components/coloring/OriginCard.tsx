'use client'

/**
 * よく行く場所の**札**（地図の右下・携帯は下の引き出し・2026-12-12・不動産 PR-4・`docs/261210_user_feedback_real_estate.md` §5.2・§5.3）。
 *
 * 色分けの凡例を広げたもの（専用の新しい状態は持たない）。色分けのエリアが「起点の駅から N m」1 つだけのときに、凡例の代わりに出す
 * （AI の「竹橋から 5km の人口」も同じ札）。
 *
 * 1. 題：◆起点の駅から N km（地図の起点の印と同じ菱形）と、色分けの指標の名前。✕ で色分けを消す（戻るで戻せる）
 * 2. 条件：直線距離（10・20・30・50km）と上限（水準の指標だけ）
 * 3. 近い順：「6,000 万円以下 424 駅（近い順）」と先頭の 3 駅・「一覧 ›」（値と結論を先に・`ui-text-density`）
 * 4. 凡例：段（範囲・駅の数）・参考値（⚠）・上限より高い駅（白い輪）
 * 5. 注記は「距離は直線距離」と値の無い駅の数・出典の 1 行だけ（物件の価格ではない・築年数で動く、は説明用ページと AI の答え）
 *
 * 文はすべて共通 API とドメインが決めたもの（凡例の段・上限の言い方・近い順の行）。ここで組み立てるのは並べ方だけ。
 */

import { type ReactNode } from 'react'
import { coloringNotesJa, isColored } from '@/domain/style/coloring'
import { boundReferenceOf, boundStepOf, type ColoringOrigin } from '@/domain/style/origin'
import { type StationClassesResponse } from '@/shared/area-summary'
import { distanceLabel } from '@/shared/constants'
import { PHRASE_WRAP_CLASS } from '@/components/panels/phraseWrap'
import { cn } from '@/lib/utils'
import { ChevronIcon, CloseIcon, LegendRows } from './ColoringLegend'
import { OriginDiamond } from './OriginDiamond'
import { MaxControl, RadiusChips } from './OriginConditions'
import { nearListHeadingJa, OriginList } from './OriginList'
import { type NearListState } from './useNearList'

/** 札の題（「大手町から 30km」。届く前は半径だけ）。 */
function titleOf(origin: ColoringOrigin, classes: StationClassesResponse | undefined): string {
  return classes?.areaLabelsJa[0] ?? `よく行く場所から ${distanceLabel(origin.withinM)}`
}

/** 札の注記（距離の測り方・値の無い駅の数）。凡例の長い注意は出さない（計画 §5.6）。 */
export function originNotesJa(classes: StationClassesResponse): readonly string[] {
  const missing = classes.legend.missingCount
  return ['距離は直線距離。', ...(missing === 0 ? [] : [`値の無い ${missing} 駅は描いていない。`])]
}

export type OriginCardActions = {
  readonly onRadius: (withinM: number) => void
  readonly onMax: (max: number | null) => void
  readonly onClose: () => void
  readonly onSelectStation: (grp: string) => void
  readonly onOpenList: () => void
}

export type OriginCardProps = {
  readonly origin: ColoringOrigin
  readonly max: number | null
  readonly classes: StationClassesResponse | undefined
  /** `classes` が前の上限の結果か（上限を替えて新しい結果を待っている・薄く出す）。 */
  readonly stale: boolean
  readonly isLoading: boolean
  readonly errorJa: string | null
  readonly near: NearListState
  readonly actions: OriginCardActions
}

function Header({
  props,
  open,
  summaryShown,
  onToggle,
}: {
  props: OriginCardProps
  /** 開閉の印の向き（広い画面は札の開閉・携帯は引き出しを広げたか）。 */
  open: boolean
  /** 題の下に近い順の見出しを出すか（中身を隠しているときだけ）。 */
  summaryShown: boolean
  onToggle: () => void
}) {
  const { origin, classes, isLoading, errorJa, near } = props
  const sub =
    errorJa !== null
      ? '色分けできませんでした'
      : (classes?.legend.titleJa ?? (isLoading ? '読み込み中…' : ''))
  const summary = near.list === undefined ? null : nearListHeadingJa(near.list)
  return (
    <div className="flex items-start gap-1">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex min-w-0 flex-1 items-start gap-1.5 text-left"
      >
        <OriginDiamond className="mt-0.5" />
        <span className="min-w-0 flex-1">
          <span className="block text-[13px] leading-5 font-bold text-slate-900">
            {titleOf(origin, classes)}
          </span>
          <span className={`block text-[11px] leading-4 text-slate-500 ${PHRASE_WRAP_CLASS}`}>
            {sub}
          </span>
          {summaryShown && summary !== null && (
            <span className="mt-0.5 block text-[11px] leading-4 font-semibold text-slate-700 tabular-nums">
              {summary}
            </span>
          )}
        </span>
        <span className="mt-1 text-slate-400">
          <ChevronIcon open={open} />
        </span>
      </button>
      <button
        type="button"
        onClick={props.actions.onClose}
        aria-label="よく行く場所の色分けを消す"
        className="rounded-md p-1 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600"
      >
        <CloseIcon />
      </button>
    </div>
  )
}

/** 条件（半径と、水準の指標なら上限）。上限の欄は条件が替わったら文を合わせる（戻る・進むで手元の文を残さない）。 */
function Conditions({ props }: { props: OriginCardProps }) {
  const { origin, max, classes, actions } = props
  const legend = classes?.legend
  const reference = legend === undefined ? null : boundReferenceOf(legend)
  // 上限は水準の指標で使う。増減の指標でも、上限が付いていれば（AI・URL）外せるように欄を出す。
  const showMax = legend === undefined || legend.scheme === 'sequential' || max !== null
  return (
    <div className="space-y-1.5">
      <RadiusChips withinM={origin.withinM} onChange={actions.onRadius} />
      {showMax && (
        <MaxControl
          max={max}
          unit={legend?.unit ?? null}
          step={boundStepOf(reference ?? max)}
          reference={reference}
          onChange={actions.onMax}
        />
      )}
    </div>
  )
}

/**
 * 凡例（段・参考値・上限より高い駅）。色分けしなかったときは理由と「駅は色を付けずに強調して出している」（凡例と同じ言葉・
 * 強調の色の点が何かを言う）。
 */
function Legend({ classes }: { classes: StationClassesResponse }) {
  if (isColored(classes.legend)) return <LegendRows classes={classes} />
  const [reason, plain] = coloringNotesJa(classes)
  return (
    <>
      <p className="mt-2 rounded-md bg-amber-50 px-1.5 py-1 text-[11px] leading-4 text-amber-800">
        {reason}
      </p>
      {plain !== undefined && <p className="mt-1 text-[11px] leading-4 text-slate-500">{plain}</p>}
    </>
  )
}

/** 札の下の注記と出典。 */
function Footer({ classes }: { classes: StationClassesResponse }) {
  return (
    <div className="mt-2 space-y-0.5 text-[11px] leading-4 text-slate-500">
      {originNotesJa(classes).map((note) => (
        <p key={note}>{note}</p>
      ))}
      <p className="text-[10px] text-slate-400">出典: {classes.legend.sourceJa}</p>
    </div>
  )
}

/** 札の中身の出し方：開閉の印・中身を出すか・近い順の行の数・凡例と注記まで出すか。 */
export type OriginCardLayout = {
  readonly open: boolean
  readonly content: boolean
  readonly rows: number
  readonly full: boolean
}

/** 札の中身（広い画面・携帯で共通）。 */
export function OriginCardBody({
  props,
  layout,
  onToggle,
}: {
  props: OriginCardProps
  layout: OriginCardLayout
  onToggle: () => void
}) {
  const { classes, errorJa, near, actions } = props
  const { content, rows, full } = layout
  const section = (children: ReactNode) => (
    <div className="mt-2 border-t border-slate-100 pt-2">{children}</div>
  )
  return (
    <>
      <Header props={props} open={layout.open} summaryShown={!content} onToggle={onToggle} />
      {content && errorJa !== null && (
        <p className="mt-2 rounded-md bg-red-50 px-1.5 py-1 text-[11px] leading-4 text-red-700">
          {errorJa}
        </p>
      )}
      {content && errorJa === null && (
        <>
          {section(<Conditions props={props} />)}
          {section(
            <OriginList
              {...near}
              rows={rows}
              showMore={full}
              onSelect={actions.onSelectStation}
              onOpenList={actions.onOpenList}
            />,
          )}
          {full &&
            classes !== undefined &&
            section(
              <div
                aria-busy={props.stale}
                className={cn('transition-opacity', props.stale && 'opacity-50')}
              >
                <Legend classes={classes} />
                <Footer classes={classes} />
              </div>,
            )}
        </>
      )}
    </>
  )
}

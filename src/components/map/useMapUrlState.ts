'use client'

/**
 * 選択駅（?grp）・選んだ地点（?pt）と半径（?r）を URL に双方向同期する（nuqs）。
 * 共有リンク・リロードで状態が復元される（地図アプリの必須機能）。
 *
 * ## 履歴（2026-10-02・`docs/261001_fix_user_feedback_ui.md` §5.3）
 *
 * - **駅を選ぶ・閉じるは push**：場所を移る＝移動。ブラウザの「戻る」で前の駅へ戻れる
 *   （地図も飛んで戻る）。以前はすべて replace で、戻るとアプリの外へ出ていた
 * - **半径は replace**：同じ場所での調整。積むと、戻るが調整を 1 つずつ遡るだけになる
 * - **選んでいる駅をもう一度選んでも、何も書かない**：同じ URL の履歴を積まない（`selection.ts`）
 *
 * AI の回答は「1 回の回答で 1 履歴」に合わせて、呼ぶ側が `{ history }` を渡す（`chat/answerHistory.ts`）。
 *
 * ## 地図で選んだ地点（?pt・2026-12・`docs/261128_fix_PLAN_app_description.md` §7.2 ②-2）
 *
 * 地図を右クリック・長押しした場所（`shared/map-point.ts`）。**駅と地点は同時に選ばない**——地図の「いま見ているもの」は 1 つで、
 * AI の「ここ」もそれを指す（駅の文脈と地点の文脈を同時に渡すと、どちらの話か決まらない）。地点を選ぶと駅は外れ、駅を選ぶと
 * （利用者でも AI の答えでも）地点は外れる。書き込みは同じ瞬間に 1 つの履歴にまとまる（nuqs は同じ瞬間の書き込みを束ね、
 * どれか 1 つが push なら push する）ので、「戻る」1 回で前の駅・地点に戻る。
 *
 * ## 住所で探した町丁目（?town・2026-12-09・`docs/261208_PLAN_point_area.md` §9・PR-5）
 *
 * 検索欄で町丁目を選ぶと、その代表点を地点（`?pt`）にし、町丁目のコード（`?town`＝大字町丁目コード 12 桁）も書く——地点のカードと
 * 円が「日吉本町三丁目の代表点」と名乗るため（番地や建物の位置ではないことを言う）。地点を選び直す・外す・駅を選ぶと `?town` も
 * 外れる（町丁目の名前を、ほかの地点に付けたままにしない）。読めない値は「町丁目ではない」と同じ。コードは選んだ町丁目で、
 * 打った言葉ではない（検索の言葉は URL に載せない・`components/search`）。
 *
 * ## 携帯の駅詳細シートを閉じたままにする（?sheet=closed・2026-10-02・§4.4(b)）
 *
 * 携帯では駅詳細がボトムシートで、開くとチャットのシートを覆う。チャットを開いている間に AI が駅を
 * 選んだときは、駅は選ぶ（地図の印・「この駅」の文脈）が、シートは開かない。回答の図は会話の中に出す。
 * 印を URL に置くのは、⤢ でシートを開くのを 1 つの履歴にして、**戻る 1 回でシートだけを閉じる**ため。
 * 利用者が駅を選ぶ（⤢・地図・検索・会話の駅名）と印は消え、シートが開く。広い画面は印を見ない。
 */

import { useCallback, useRef } from 'react'
import {
  createParser,
  parseAsInteger,
  parseAsString,
  parseAsStringLiteral,
  useQueryState,
  type Options,
} from 'nuqs'
import { isRadiusM, type RadiusM } from '@/shared/constants'
import { formatMapPoint, parseMapPoint, roundMapPoint, type MapPoint } from '@/shared/map-point'
import { TOWN_CODE_PATTERN, type Town } from '@/shared/town'
import { samePointValue, selectionWrite, type Selection } from './selection'

const DEFAULT_RADIUS_M: RadiusM = 1000
const SHEET_STATES = ['closed'] as const

const grpParser = parseAsString.withOptions({ history: 'push' })
const radiusParser = parseAsInteger.withDefault(DEFAULT_RADIUS_M)
const sheetParser = parseAsStringLiteral(SHEET_STATES)
/** 地点（`?pt=経度,緯度`）。読めない値は「選んでいない」と同じ。URL の形（小数 5 桁）が同じなら同じ値。 */
const pointParser = createParser({
  parse: parseMapPoint,
  serialize: formatMapPoint,
  eq: (a: MapPoint, b: MapPoint) => samePointValue(a, b),
}).withOptions({ history: 'push' })
/** 町丁目（`?town=大字町丁目コード`）。12 桁の数字でなければ「町丁目ではない」。 */
const townParser = createParser({
  parse: (value: string) => (TOWN_CODE_PATTERN.test(value) ? value : null),
  serialize: (value: string) => value,
}).withOptions({ history: 'push' })

/** 検索で選んだ町丁目（コードと代表点）。 */
export type PickedTown = Pick<Town, 'code' | 'lon' | 'lat'>

export function useMapUrlState() {
  const [grp, setRawGrp] = useQueryState('grp', grpParser)
  const [point, setRawPoint] = useQueryState('pt', pointParser)
  const [town, setRawTown] = useQueryState('town', townParser)
  const [sheet, setSheet] = useQueryState('sheet', sheetParser)
  const [r, setRadiusM] = useQueryState('r', radiusParser)
  // 不正な r（6段以外）は既定に丸める（図はこの半径で開き、替われば合わせる・`metrics/useMetricChoice.ts`）
  const radiusM: RadiusM = isRadiusM(r) ? r : DEFAULT_RADIUS_M
  const sheetClosed = sheet === 'closed'
  // 最後に書いた選択。同じ tick に 2 回選ぶ（2 駅を比べる回答など）とき、描画前の古い値で比べないため。
  const latest = useRef<Selection>({ grp, sheetClosed })
  latest.current = { grp, sheetClosed }
  // 最後に書いた地点（同じ tick に駅と地点を続けて書くときも、描画前の古い値で比べない）。
  const latestPoint = useRef<MapPoint | null>(point)
  latestPoint.current = point
  // 最後に書いた町丁目（地点と同じく、同じ tick の書き込みで古い値と比べない）。
  const latestTown = useRef<string | null>(town)
  latestTown.current = town

  /** 町丁目を外す（地点を選び直す・外す・駅を選ぶとき）。書くのは変わるときだけ。 */
  const clearTown = useCallback(
    (options?: Options): void => {
      if (latestTown.current === null) return
      latestTown.current = null
      void setRawTown(null, options)
    },
    [setRawTown],
  )

  /** 駅を選ぶ・閉じる。変わるものだけを書く（`selection.ts`）。シートの印も消す。駅を選ぶと地点は外れる。 */
  const setGrp = useCallback(
    (next: string | null, options?: Options): void => {
      const write = selectionWrite(latest.current, next)
      latest.current = { grp: next, sheetClosed: false }
      // 印だけが変わる（⤢ でシートを開く）のも 1 つの移動なので、既定は push。
      if (write.clearSheet) void setSheet(null, { history: 'push', ...options })
      if (write.grp) void setRawGrp(next, options)
      if (next !== null && latestPoint.current !== null) {
        latestPoint.current = null
        void setRawPoint(null, options)
        clearTown(options)
      }
    },
    [setRawGrp, setRawPoint, setSheet, clearTown],
  )
  /** AI が選んだ駅の詳細シートを、閉じたままにする（`setGrp` のあと・同じ tick で呼ぶ）。 */
  const keepSheetClosed = useCallback(
    (options?: Options): void => {
      latest.current = { ...latest.current, sheetClosed: true }
      void setSheet('closed', options)
    },
    [setSheet],
  )
  /** 地点を書く（駅と駅詳細のシートの印は外す）。同じ値なら何も書かない。 */
  const writePoint = useCallback(
    (next: MapPoint | null, options?: Options): void => {
      if (samePointValue(latestPoint.current, next)) return
      latestPoint.current = next
      void setRawPoint(next, options)
      if (next === null) return
      if (latest.current.grp !== null) void setRawGrp(null, options)
      if (latest.current.sheetClosed) void setSheet(null, options)
      latest.current = { grp: null, sheetClosed: false }
    },
    [setRawGrp, setRawPoint, setSheet],
  )

  /**
   * 地点を選ぶ・外す。選ぶと駅は外れる（駅詳細も閉じる）。同じ値（URL の形が同じ）をもう一度選んでも何も書かない
   * （同じ URL の履歴を積まない・駅の `selection.ts` と同じ考え）。町丁目の名前は外す（地図で選び直した地点は町丁目の代表点ではない）。
   */
  const setPoint = useCallback(
    (picked: MapPoint | null, options?: Options): void => {
      // URL に書く値（小数 5 桁）と同じものを持つ——再読み込みで読み直した地点と、選んだときの地点を同じにする。
      const next = picked === null ? null : roundMapPoint(picked)
      if (samePointValue(latestPoint.current, next) && latestTown.current === null) return
      writePoint(next, options)
      clearTown(options)
    },
    [writePoint, clearTown],
  )

  /** 検索で選んだ町丁目：代表点を地点にし、町丁目のコードも書く（1 つの履歴）。同じ町丁目なら何も書かない。 */
  const selectTown = useCallback(
    (picked: PickedTown, options?: Options): void => {
      if (latestTown.current === picked.code) return
      writePoint(roundMapPoint({ lon: picked.lon, lat: picked.lat }), options)
      latestTown.current = picked.code
      void setRawTown(picked.code, options)
    },
    [writePoint, setRawTown],
  )

  return {
    grp,
    setGrp,
    point,
    setPoint,
    town,
    selectTown,
    radiusM,
    setRadiusM,
    sheetClosed,
    keepSheetClosed,
  }
}

/**
 * バスが 1 路線だけの場所：場所 1 つ（2026-12-31・`docs/transit_data.md` §10）。
 *
 * 「ここに来るバスは、何路線？」に、その場所の 250m のマスで答える。**日本のどこを押しても、路線の数か「見つからない」が出る**
 * （人の住んでいないマスも、歩いて行ける公共交通があれば DB にある。DB に無いマスは「見つからない」）。
 *
 * 分け方はマスのまん中から測ったもの、駅までの距離は押した所から測ったもの。
 */

import { transitPoint, type TransitPointRow } from '@/db/transit'
import { distanceLabel } from '@/shared/constants'
import { type TransitClassId, type TransitLineRef, type TransitPoint } from '@/shared/transit'
import { meshOf } from './cells'
import { lineRefOf, namedLineJa } from './lines'
import { BOOKED_NOTE_JA, NATIONAL_LINES_NOTE_JA, WALK_NOTE_JA } from './notes'
import { classOf } from './one-line'
import { COUNTING_SOURCES, odptNoticesJa } from './sources'

/** 平日に来る路線（本数の分からない路線は、来るとみる）。 */
function comingOnWeekdays(row: TransitPointRow): TransitPointRow['lines'] {
  return row.lines.filter((line) => line.weekday !== 0)
}

/** 路線の数の言い方。いくつもの系統をまとめた名前があれば「◯ 路線以上」。 */
export function lineCountJa(row: TransitPointRow): string {
  const count = row.cell?.lines ?? 0
  if (count === 0) return '見つからない'
  const bundled = comingOnWeekdays(row).some((line) => line.bundled)
  return bundled ? `${count} 路線以上` : `${count} 路線`
}

/** これより遠い駅は、文に書かない（船か飛行機で行く島など）。 */
const FAR_STATION_M = 100_000

function nearestStationJa(row: TransitPointRow): string[] {
  const [nearest] = row.stations
  return nearest === undefined || nearest.distM > FAR_STATION_M
    ? []
    : [`いちばん近い駅は${nearest.stationName}駅で、直線で ${distanceLabel(nearest.distM)} です。`]
}

/** 1 路線だけのときの、その路線（「1 路線だけです（高知西南交通「足摺線」・平日は片道 9 本）。」）。本数が分からなければ、文を分ける。 */
function onlyLineSentence(lead: string, lines: readonly TransitLineRef[]): string {
  const [line] = lines
  if (line === undefined) return `${lead}。`
  return line.trips.weekday === null
    ? `${lead}（${namedLineJa(line)}）。${line.trips.textJa}。`
    : `${lead}（${namedLineJa(line)}・${line.trips.textJa}）。`
}

type SentenceFacts = {
  /** 「3 路線」「2 路線以上」。 */
  readonly countJa: string
  /** 平日に来る路線。 */
  readonly coming: readonly TransitLineRef[]
  /** 平日には来ない路線（土日だけなど）がある。 */
  readonly otherDays: boolean
}

function railSentence({ countJa, coming }: SentenceFacts): string {
  return coming.length > 0
    ? `駅の近くです。歩いて行けるバス停には、平日に ${countJa}が来ます。`
    : '駅の近くです。歩いて行けるバス停は見つかりません。'
}

function bookedSentence({ coming }: SentenceFacts): string {
  const regular =
    coming.length > 0
      ? onlyLineSentence('駅は遠く、定時のバスは 1 路線です', coming)
      : '駅は遠く、歩いて行けるバス停は見つかりません。'
  return `${regular}1km 以内に、予約制の交通の乗り場か船の港があります。`
}

function noneSentence({ otherDays }: SentenceFacts): string {
  return otherDays
    ? '駅は遠く、平日に来るバスは見つかりません（土日などに走る路線はあります）。'
    : '歩いて行ける駅もバス停も見つかりません。公開データに載っていない交通があるかもしれません。'
}

/** 分け方ごとの 1 文目。 */
const FIRST_SENTENCES: Readonly<Record<TransitClassId, (facts: SentenceFacts) => string>> = {
  rail: railSentence,
  many: ({ countJa }) => `駅は遠く、歩いて行けるバスは ${countJa}です。`,
  booked: bookedSentence,
  one: ({ coming }) => onlyLineSentence('駅は遠く、歩いて行けるバスは 1 路線だけです', coming),
  none: noneSentence,
}

/** 駅の近くと 2 路線以上の場所で、予約制の交通か船もあるとき（`booked` の場所では、1 文目がもう言っている）。 */
function alsoBookedJa(row: TransitPointRow): string[] {
  return row.cell?.booked === true && row.cell.kind !== 'booked'
    ? ['1km 以内に、予約制の交通の乗り場か船の港もあります。']
    : []
}

/** 場所の要点の文。 */
export function pointSentences(row: TransitPointRow, coming: readonly TransitLineRef[]): string[] {
  const facts = {
    countJa: lineCountJa(row),
    coming,
    otherDays: row.lines.length > coming.length,
  }
  const first = FIRST_SENTENCES[row.cell?.kind ?? 'none'](facts)
  return [first, ...alsoBookedJa(row), ...nearestStationJa(row)]
}

function placeOf(row: TransitPointRow): TransitPoint['place'] {
  const home = row.nearestHome
  if (home === null) return null
  return {
    code: home.code,
    nameJa: home.name,
    labelJa: home.label,
    districtJa: home.district,
    here: row.cell?.inhabited === true,
  }
}

function notesOf(row: TransitPointRow): string[] {
  const untimed = row.lines.some((line) => line.source !== 'timetable')
  return [WALK_NOTE_JA, ...(untimed ? [NATIONAL_LINES_NOTE_JA] : []), BOOKED_NOTE_JA]
}

/** DB の行 → 場所 1 つ（純関数）。 */
export function pointOf(lon: number, lat: number, row: TransitPointRow): TransitPoint {
  const coming = comingOnWeekdays(row).map((line) => lineRefOf(line, row.takenOn))
  return {
    timetablesTakenOn: row.takenOn,
    summaryJa: pointSentences(row, coming),
    notesJa: notesOf(row),
    noticesJa: odptNoticesJa(row.takenOn),
    sources: [...COUNTING_SOURCES],
    lon,
    lat,
    mesh: meshOf(row),
    class: classOf(row.cell?.kind ?? 'none'),
    lineCount: row.cell?.lines ?? 0,
    lineCountJa: lineCountJa(row),
    lines: row.lines.map((line) => lineRefOf(line, row.takenOn)),
    bookedNearby: row.cell?.booked === true,
    stations: row.stations.map((station) => ({
      ...station,
      distanceJa: distanceLabel(station.distM),
    })),
    place: placeOf(row),
  }
}

/** 場所 1 つ（DB を読む）。日本の範囲の外は DB が断る。まだデータが入っていなければ null。 */
export async function loadTransitPoint(lon: number, lat: number): Promise<TransitPoint | null> {
  const row = await transitPoint(lon, lat)
  return row === null ? null : pointOf(lon, lat, row)
}

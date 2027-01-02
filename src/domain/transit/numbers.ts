/**
 * バスが 1 路線だけの場所：人の数・割合・本数・日付の書き方（純関数・2026-12-31）。
 *
 * - 人は、足し終えた実数をここで 1 回だけ四捨五入する（丸めてから足すと合計がずれる）
 * - 割合は四捨五入する前の数で出す。0 でないのに「0%」、全部でないのに「100%」とは書かない
 */

import { formatNumber, MISSING } from '@/shared/format'
import { type TransitPeople, type TransitTrips } from '@/shared/transit'

const MAN = 10_000
const PERCENT = 100
/** 平日の日数。 */
export const WEEKDAYS = 5
const HOURS_PER_DAY = 24
/** 割合の数（0〜1）の小数の桁。 */
const SHARE_DECIMALS = 4
/** 「約 1,100 万人」と丸めるときの有効数字の桁。 */
const ABOUT_DIGITS = 2

/** 時刻表のオープンデータが無い路線の、本数の断り。 */
export const UNKNOWN_TRIPS_JA = '本数は、時刻表のオープンデータが見つからないので分かりません'

/** 「3,073 人」。 */
export function peopleJa(people: number): string {
  return `${formatNumber(Math.round(people), 'int')} 人`
}

/** 割合（%）の書き方：「28%」。0 でないのに 0% になるときは「1% 未満」、全部でないのに 100% になるときは「99% 以上」。 */
export function percentJa(percent: number): string {
  const rounded = Math.round(percent)
  if (rounded === 0 && percent > 0) return '1% 未満'
  if (rounded === PERCENT && percent < PERCENT) return '99% 以上'
  return `${rounded}%`
}

/** 割合のあとに言葉を続ける（「31% です」「1% 未満です」・数字と % のあとだけ 1 字あける）。 */
export function afterShare(share: string, words: string): string {
  return share.endsWith('%') ? `${share} ${words}` : `${share}${words}`
}

/** `whole` 人に占める `part` 人の割合の書き方。人の数が 0 人・全員と書けるときは、割合も 0%・100%。 */
export function shareJa(part: number, whole: number): string {
  if (Math.round(whole) === 0) return MISSING
  if (Math.round(part) === 0) return percentJa(0)
  if (Math.round(whole - part) === 0) return percentJa(PERCENT)
  return percentJa((PERCENT * part) / whole)
}

/**
 * `whole` 人に占める `part` 人の割合（0〜1）。**書き方（`shareJa`）と同じ分け方にする**——四捨五入する前の数のままだと、0.6 人のうちの
 * 0.4 人が 67% になり、表に「0%」と出る地区が、割合の高い順の先頭に来た。
 */
function shareNumber(part: number, whole: number): number {
  if (Math.round(part) === 0) return 0
  if (Math.round(whole - part) === 0) return 1
  return Number(Math.min(part / whole, 1).toFixed(SHARE_DECIMALS))
}

/** 人の数の書き方（ぴったり `peopleJa`・おおよそ `aboutPeopleJa`）。 */
export type WritePeople = (people: number) => string

/** 人の数と、`whole` に占める割合。全国の値は `write` におおよその書き方を渡す。 */
export function peopleOf(
  part: number,
  whole: number,
  write: WritePeople = peopleJa,
): TransitPeople {
  return {
    people: Math.round(part),
    peopleJa: write(part),
    share: shareNumber(part, whole),
    shareJa: shareJa(part, whole),
  }
}

/** 万人の数の言い方（「1,100 万人」「1 億 2,000 万人」）。 */
function manPeopleJa(man: number): string {
  const [oku, rest] = [Math.floor(man / MAN), man % MAN]
  const words = [
    ...(oku === 0 ? [] : [`${oku} 億`]),
    ...(rest === 0
      ? []
      : [`${formatNumber(rest, Number.isInteger(rest) ? 'int' : 'decimal1')} 万`]),
  ]
  return `${words.join(' ')}人`
}

/** 大きな数のおおよその言い方（有効数字 2 桁・「約 1,100 万人」）。1 万人に満たなければ丸めない。 */
export function aboutPeopleJa(people: number): string {
  if (people < MAN) return peopleJa(people)
  const step = 10 ** (Math.floor(Math.log10(people)) + 1 - ABOUT_DIGITS)
  return `約 ${manPeopleJa((Math.round(people / step) * step) / MAN)}`
}

/** 「に」「は」のあとに続ける人の数：数字の前は空け、「約」の前は空けない（「場所に 300 人」「場所に約 33 万人」）。 */
export function afterWordJa(people: string): string {
  return people.startsWith('約') ? people : ` ${people}`
}

/** 千人の単位で書かれた数の言い方（「約 32 万 8 千人」「約 8 千人」。0 は「千人未満」）。 */
export function thousandPeopleJa(thousand: number): string {
  if (thousand === 0) return '千人未満'
  const parts = [
    { count: Math.floor(thousand / 10), unit: '万' },
    { count: thousand % 10, unit: '千' },
  ]
  const words = parts
    .filter(({ count }) => count > 0)
    .map(({ count, unit }) => `${formatNumber(count, 'int')} ${unit}`)
  return `約 ${words.join(' ')}人`
}

/** 本数の数（整数はそのまま・曜日で違う路線の平均は小数 1 桁）。 */
export function tripCount(trips: number): string {
  return formatNumber(trips, Number.isInteger(trips) ? 'int' : 'decimal1')
}

/** 平日の本数の読み方：毎日走る（1 日の本数）・週に何日か走る（走る日の本数）・割り切れない（月〜金の合計）。 */
type WeekdayPattern =
  | { readonly kind: 'daily'; readonly trips: number }
  | { readonly kind: 'someDays'; readonly days: number; readonly trips: number }
  | { readonly kind: 'weekly'; readonly trips: number }

/** 週に何日かだけ走る路線は、走る日の本数で言う（「1 日平均 0.4 本」では伝わらない）。 */
function weekdayPattern(weekday: number, daysRunning: number | null): WeekdayPattern {
  if (weekday === 0 || daysRunning === null || daysRunning === 0 || daysRunning >= WEEKDAYS) {
    return { kind: 'daily', trips: weekday }
  }
  const weekly = Math.round(weekday * WEEKDAYS)
  return weekly % daysRunning === 0
    ? { kind: 'someDays', days: daysRunning, trips: weekly / daysRunning }
    : { kind: 'weekly', trips: weekly }
}

function weekdayText(weekday: number, daysRunning: number | null): string {
  if (weekday === 0) return '平日は来ない'
  const pattern = weekdayPattern(weekday, daysRunning)
  switch (pattern.kind) {
    case 'daily':
      return Number.isInteger(pattern.trips)
        ? `平日は片道 ${pattern.trips} 本`
        : `平日は 1 日平均で片道 ${tripCount(pattern.trips)} 本`
    case 'someDays':
      return `平日は週 ${pattern.days} 日だけ走り、その日は片道 ${pattern.trips} 本`
    case 'weekly':
      return `平日は月〜金の合計で片道 ${pattern.trips} 本`
  }
}

/** 平日の本数の短い書き方（表の欄）：「9 本」「週 2 日・8 本」「週に 5 本」「分からない」。 */
export function weekdayShortJa(weekday: number | null, daysRunning: number | null): string {
  if (weekday === null) return '分からない'
  const pattern = weekdayPattern(weekday, daysRunning)
  switch (pattern.kind) {
    case 'daily':
      return `${tripCount(pattern.trips)} 本`
    case 'someDays':
      return `週 ${pattern.days} 日・${pattern.trips} 本`
    case 'weekly':
      return `週に ${pattern.trips} 本`
  }
}

function dayText(day: string, trips: number): string {
  return trips === 0 ? `${day}は来ない` : `${day}は ${tripCount(trips)} 本`
}

function weekendText(saturday: number, sunday: number): string {
  return saturday === sunday
    ? dayText('土日', saturday)
    : `${dayText('土曜', saturday)}・${dayText('日曜', sunday)}`
}

type TripNumbers = Pick<TransitTrips, 'weekday' | 'saturday' | 'sunday'>

/** 平日も土日も、毎日同じ本数か。 */
function sameEveryDay({ weekday, saturday, sunday }: TripNumbers): boolean {
  return weekday === saturday && weekday === sunday
}

/** 本数の文（「平日は片道 9 本・土曜は 9 本・日曜は 8 本」）。`daysRunning` は、平日のうち走る日の数。 */
export function tripsJa(trips: TripNumbers, daysRunning: number | null): string {
  const { weekday, saturday, sunday } = trips
  if (weekday === null) return UNKNOWN_TRIPS_JA
  if (sameEveryDay(trips) && daysRunning === WEEKDAYS) return `平日も土日も片道 ${weekday} 本`
  const weekend = saturday === null || sunday === null ? [] : [weekendText(saturday, sunday)]
  return [weekdayText(weekday, daysRunning), ...weekend].join('・')
}

/** 本数と、その文。 */
export function tripsOf(trips: TripNumbers, daysRunning: number | null): TransitTrips {
  const { weekday, saturday, sunday } = trips
  return {
    weekday,
    saturday,
    sunday,
    weekdayJa: weekdayShortJa(weekday, daysRunning),
    textJa: tripsJa(trips, daysRunning),
  }
}

/** 時刻（HH:MM:SS）→「6:15」。24 時を越えると「翌 1:10」。 */
function clockJa(time: string): string {
  const [hour = 0, minute = 0] = time.split(':').map(Number)
  const shown = `${hour % HOURS_PER_DAY}:${String(minute).padStart(2, '0')}`
  return hour >= HOURS_PER_DAY ? `翌 ${shown}` : shown
}

/** 走る時間帯（「6:15〜20:54」）。 */
export function hoursJa(first: string | null, last: string | null): string | null {
  return first === null || last === null ? null : `${clockJa(first)}〜${clockJa(last)}`
}

/** 日付（YYYY-MM-DD）→「2026 年 5 月」。 */
export function monthJa(date: string): string {
  const [year, month] = date.split('-').map(Number)
  return `${year} 年 ${month} 月`
}

/** 日付（YYYY-MM-DD）→「2026 年 12 月 27 日」。 */
export function dateJa(date: string): string {
  const [year, month, day] = date.split('-').map(Number)
  return `${year} 年 ${month} 月 ${day} 日`
}

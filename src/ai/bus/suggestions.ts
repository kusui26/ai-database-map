/**
 * バスの答えのあとに出す候補（チップ・2027-01-01・PR-4）。どれも決まった質問（`shared/bus-questions.ts`）なので、押すと AI を使わずに、
 * すぐ答えが出る。いま答えたものは出さない。
 */

import { type BusPresetId, busQuestionJa } from '@/shared/bus-questions'
import { type TransitMunicipality } from '@/shared/transit'
import { type BusAsk, type BusView } from './answer'

/** 全国の画面で、例に出すまち（`docs/transit_data.md` §11.1 の例の 1 つ目）。 */
const NATION_EXAMPLE_JA = '土佐清水市'

/** 答えのあとの候補の数（チップが 2 段に収まる程度）。 */
const FOLLOW_UPS = 4

/** ビュー → 同じことを聞く決まった質問。 */
const PRESET_OF_VIEW: Readonly<Record<BusView, BusPresetId>> = {
  districts: 'districts',
  draft: 'draft',
  outlook: 'outlook',
  overview: 'districts',
  official: 'districts',
}

/** 聞かれたことの形（まちは決まっていない）。 */
export type AskedShape = Pick<BusAsk, 'view' | 'query'>

/** まちを聞き返すときの候補：同じ質問（並べ方・日曜の条件も）を、まちの名前を入れて聞く。 */
export function askedOfPlaceJa(ask: AskedShape, placeJa: string): string {
  const [id = 'districts'] = answeredBy(ask)
  return busQuestionJa(id, placeJa)
}

/** いま答えたものに当たる質問（並べ方・日曜の条件つきの一覧も見分ける）。下書きは、同じ地区の一覧でもある。 */
export function answeredBy({ view, query }: AskedShape): readonly BusPresetId[] {
  if (view === 'draft') return ['draft', 'districts']
  if (view !== 'districts') return [PRESET_OF_VIEW[view]]
  if (query.sunday === 'none') return ['noSunday']
  if (query.order === 'trips') return ['fewTrips']
  return [query.order === 'over75' ? 'over75' : 'districts']
}

/** 続けて聞けること（1 路線だけの場所が無いまちでは、地区の質問を出さない）。`placeJa` があれば、まちの名前を入れる。 */
export function followUpsJa(
  answered: readonly BusPresetId[],
  { zeroReason, oneLine }: TransitMunicipality,
  placeJa: string | null,
): string[] {
  if (zeroReason !== null) return [busQuestionJa('method'), busQuestionJa('nation')]
  const timed = oneLine.trips !== null
  const ids: readonly BusPresetId[] = [
    'districts',
    'draft',
    ...(timed ? (['fewTrips', 'noSunday'] as const) : []),
    'over75',
    'outlook',
    'method',
  ]
  return ids
    .filter((id) => !answered.includes(id))
    .slice(0, FOLLOW_UPS)
    .map((id) => busQuestionJa(id, placeJa))
}

/** 全国の画面で、続けて聞けること（いま答えたものは出さない）。まちの例は、一覧の答えが見られる 1 つだけ。 */
export function nationFollowUpsJa(answered: BusPresetId | null = null): string[] {
  const general: readonly BusPresetId[] = ['nation', 'nationSunday', 'method']
  return [
    busQuestionJa('districts', NATION_EXAMPLE_JA),
    ...general.filter((id) => id !== answered).map((id) => busQuestionJa(id)),
  ]
}

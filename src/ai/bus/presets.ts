/**
 * 決まった質問（`shared/bus-questions.ts`）への、AI を使わない答え（2027-01-01・PR-4・`docs/transit_data.md` §12.2）。
 *
 * ボタンと候補（チップ）が送る質問は、聞いていることが決まっているので、AI に読ませずに `answerBus` へ直接渡す。AI の答えと同じ値・同じ文・
 * 同じ表になる。
 */

import { loadTransitNation } from '@/domain/transit/nation'
import { aboutPeopleJa, percentJa } from '@/domain/transit/numbers'
import { type BusPresetId, busPresetOf } from '@/shared/bus-questions'
import { type DistrictQuery, TRANSIT_FUTURE_YEAR, type TransitNation } from '@/shared/transit'
import {
  answerAt,
  answerBus,
  type BusAnswer,
  type BusAsk,
  type BusAsker,
  type BusView,
  generalFollowUps,
} from './answer'
import { type AskedPlace, askedPlaceOf, isPlain } from './asked-place'
import { nationEn } from './english'
import { generalFacts } from './facts'
import { METHOD_ANSWER_JA } from './knowledge'

/** まちについての決まった質問 → 答えの形。 */
type TownPresetId = Exclude<BusPresetId, 'method' | 'nation' | 'nationSunday'>
const TOWN_PRESETS: Readonly<Record<TownPresetId, { view: BusView; query: DistrictQuery }>> = {
  districts: { view: 'districts', query: {} },
  draft: { view: 'draft', query: {} },
  outlook: { view: 'outlook', query: {} },
  fewTrips: { view: 'districts', query: { order: 'trips' } },
  over75: { view: 'districts', query: { order: 'over75' } },
  noSunday: { view: 'districts', query: { sunday: 'none' } },
}

function isTownPreset(id: BusPresetId): id is TownPresetId {
  return id in TOWN_PRESETS
}

/** 全国の値の答え。 */
function nationSentences({ summaryJa, oneLine }: TransitNation): string[] {
  const [people = '', ...trips] = summaryJa
  const { over75 } = oneLine
  return [
    people,
    `うち 75 歳以上は、${over75.peopleJa}（${over75.shareJa}）です。`,
    ...trips,
    'まちの名前を入れて聞くと、そのまちの数が出ます。',
  ]
}

/** 日曜にバスが来ない所の、2010 年との比べ。 */
function sundaySentences({ changes }: TransitNation): string[] {
  const { noSunday, noWeekend } = changes.since2010
  return [
    noSunday.textJa,
    `土日とも 1 本も来ない所に住む人は、${percentJa(noWeekend.beforePercent)} から ${percentJa(noWeekend.afterPercent)} になりました。`,
    '増えたのは割合です。定時のバスだけを見ていて、予約制の交通に替わった所もふくみます。',
  ]
}

/** 1 路線だけの場所に住む人の、全国の 2050 年の推計。 */
function nationOutlookSentences({ oneLine }: TransitNation): string[] {
  const future = oneLine.byYear.find(({ year }) => year === TRANSIT_FUTURE_YEAR)
  if (future === undefined) return []
  return [
    `全国で、バスが 1 路線だけの場所に住む人は、2025 年の${oneLine.peopleJa}から、${TRANSIT_FUTURE_YEAR} 年には${aboutPeopleJa(future.people)}になる推計です。`,
    `うち 75 歳以上は、2025 年の${oneLine.over75.peopleJa}から、${TRANSIT_FUTURE_YEAR} 年には${aboutPeopleJa(future.over75)}になります。`,
    'いまの路線が 1 本も変わらなかったときの数です（路線の先の予定は分かりません）。まちの名前を選ぶと、まちごとの推計が出ます。',
  ]
}

/** 全国と数え方の決まった質問の文。 */
const GENERAL_SENTENCES: Readonly<
  Record<
    Exclude<BusPresetId, Exclude<TownPresetId, 'outlook'>>,
    (nation: TransitNation) => readonly string[]
  >
> = {
  method: () => METHOD_ANSWER_JA,
  nation: nationSentences,
  nationSunday: sundaySentences,
  outlook: nationOutlookSentences,
}

/** 全国と数え方の決まった質問の答え（値がまだ入っていなければ null）。 */
async function generalPreset(
  id: keyof typeof GENERAL_SENTENCES,
  asker: BusAsker,
): Promise<BusAnswer | null> {
  const nation = await loadTransitNation()
  if (nation === null) return null
  const sentencesJa = GENERAL_SENTENCES[id](nation)
  return {
    sentencesJa,
    english: nationEn(nation),
    facts: generalFacts(sentencesJa),
    effect: {
      ...{ kind: 'bus', code: null, districtJa: null, panel: null },
      suggestionsJa: await generalFollowUps(id, asker),
    },
    final: 'always',
  }
}

/** 見分けた質問。`place` は、文に入っていた名前が指す所（入っていなければ null）。 */
export type KnownPreset = {
  readonly id: BusPresetId
  readonly placeJa: string | null
  readonly place: AskedPlace | null
}

/**
 * 決まった質問なら、その種類と、どこのことか。**名前の所が、まちか、そのまちの地区の名前そのものでなければ null**——「島田市と藤枝市で、…」
 * 「島田市の人口は、2050 年にはどうなる？」「日本は、…」は、形だけが同じ別の質問なので、AI が読む。
 */
export async function knownPresetOf(
  question: string,
  openCode: string | null,
): Promise<KnownPreset | null> {
  const preset = busPresetOf(question)
  if (preset === null || preset.placeJa === null) return preset && { ...preset, place: null }
  const place = await askedPlaceOf(preset.placeJa, openCode)
  return isPlain(place) ? { ...preset, place } : null
}

/** 質問が決まったものなら、その答え。違えば null（AI が読む）。 */
export async function presetAnswer(question: string, asker: BusAsker): Promise<BusAnswer | null> {
  const preset = await knownPresetOf(question, asker.openCode)
  if (preset === null) return null
  const { id, place, placeJa } = preset
  if (!isTownPreset(id)) return generalPreset(id, asker)
  // まちを開いていないときの「2050 年にはどうなる？」は、全国のこと
  if (id === 'outlook' && place === null && asker.openCode === null) return generalPreset(id, asker)
  const ask: BusAsk = { ...TOWN_PRESETS[id], placeJa, year: null }
  return place === null ? answerBus(ask, asker) : answerAt(place, ask, asker)
}

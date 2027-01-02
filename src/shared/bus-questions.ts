/**
 * バスの画面のチャットの、決まった質問（2027-01-01・PR-4・`docs/transit_data.md` §12.2）。ボタンと候補（チップ）が送り、サーバが見分ける。
 *
 * **この文どおりの質問には、AI を使わずに、サーバの文と表で答える**——答えは元のデータから直接作るので、速く、数を間違えず、AI の
 * 無料枠も使わない（枠を使い切っても答えられる）。言い方を変えた質問や、条件をつけた質問は、AI が読む。
 *
 * 質問は 2 つの形を持つ：開いているまちについて聞く形（「このまちで、…」）と、まちの名前を入れた形（「島田市で、…」。
 * まちを開いていないとき・ふだんの地図のチャットの候補）。
 */

/** 決まった質問の種類。 */
export const BUS_PRESET_IDS = [
  'districts',
  'draft',
  'outlook',
  'fewTrips',
  'over75',
  'noSunday',
  'method',
  'nation',
  'nationSunday',
] as const
export type BusPresetId = (typeof BUS_PRESET_IDS)[number]

/** まちの名前を入れる所の印。 */
const PLACE = '{place}'

type Preset = {
  /** 開いているまち（か全国）について聞く形。 */
  readonly questionJa: string
  /** まちの名前を入れた形（`{place}` に入れる）。全国と数え方の質問には無い。 */
  readonly placedJa: string | null
}

const PRESETS: Readonly<Record<BusPresetId, Preset>> = {
  districts: {
    questionJa: 'このまちで、バスが 1 路線だけの地区は？',
    placedJa: '{place}で、バスが 1 路線だけの地区は？',
  },
  draft: {
    questionJa: '国の調査の下調べ用に、候補の一覧を作って',
    placedJa: '国の調査の下調べ用に、{place}の候補の一覧を作って',
  },
  outlook: {
    questionJa: '2050 年にはどうなる？',
    placedJa: '{place}は、2050 年にはどうなる？',
  },
  fewTrips: {
    questionJa: '平日の本数が少ない地区は？',
    placedJa: '{place}で、平日の本数が少ない地区は？',
  },
  over75: {
    questionJa: '75 歳以上の割合が高い地区は？',
    placedJa: '{place}で、75 歳以上の割合が高い地区は？',
  },
  noSunday: {
    questionJa: '日曜に 1 本も来ない地区は？',
    placedJa: '{place}で、日曜に 1 本も来ない地区は？',
  },
  method: { questionJa: '「1 路線だけ」は、どうやって数えているの？', placedJa: null },
  nation: { questionJa: '全国では、何人が暮らしている？', placedJa: null },
  nationSunday: { questionJa: '日曜にバスが来ない所は、増えているの？', placedJa: null },
}

/** 決まった質問の文（`placeJa` があれば、その名前を入れた形）。 */
export function busQuestionJa(id: BusPresetId, placeJa: string | null = null): string {
  const { questionJa, placedJa } = PRESETS[id]
  return placeJa === null || placedJa === null ? questionJa : placedJa.replace(PLACE, placeJa)
}

/** 見分けた質問（`placeJa` は、文に入っていたまちの名前）。 */
export type BusPreset = { readonly id: BusPresetId; readonly placeJa: string | null }

/** 比べる形（全角・空白・句読点・かぎかっこの違いを見ない）。 */
function comparable(text: string): string {
  return text.normalize('NFKC').replace(/[\s、。,.?!「」]/g, '')
}

/** まちの名前を入れた形に合えば、その名前。 */
function placeIn(text: string, placedJa: string): string | null {
  const [head = '', tail = ''] = placedJa.split(PLACE).map(comparable)
  const longEnough = text.length > head.length + tail.length
  return longEnough && text.startsWith(head) && text.endsWith(tail)
    ? text.slice(head.length, text.length - tail.length)
    : null
}

/** 決まった質問なら、その種類とまちの名前。違えば null。 */
export function busPresetOf(question: string): BusPreset | null {
  const text = comparable(question)
  const same = BUS_PRESET_IDS.find((id) => comparable(PRESETS[id].questionJa) === text)
  if (same !== undefined) return { id: same, placeJa: null }
  return BUS_PRESET_IDS.reduce<BusPreset | null>((found, id) => {
    const { placedJa } = PRESETS[id]
    if (found !== null || placedJa === null) return found
    const placeJa = placeIn(text, placedJa)
    return placeJa === null ? null : { id, placeJa }
  }, null)
}

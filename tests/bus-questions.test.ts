/**
 * バスの質問の見分け方（2027-01-01・PR-4・`docs/transit_data.md` §12.1・§12.2）。
 *
 * - **決まった質問**（`src/shared/bus-questions.ts`）：ボタンと候補が送る文を、サーバが同じ文と見分ける（全角・空白・句読点の違いは見ない）
 * - **バスの質問か**（`src/ai/bus/{question,receive}.ts`）：見分け方を知らせずに書かせた 303 の質問と、ふだんの地図の評価の質問で確かめる。
 *   ふだんの地図の質問がバスの質問になると、いつもの答えが変わる
 * - 答えの下の候補は、「バス」と書いていなくても、続けて押せばバスの質問になる
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { asksAboutBus } from '@/ai/bus/question'
import { isBusQuestion, type ReceivedSituation } from '@/ai/bus/receive'
import { EVAL_CASES } from '@/ai/eval/cases'
import { BUS_PRESET_IDS, busPresetOf, busQuestionJa } from '@/shared/bus-questions'
import { jobQuestionsJa } from '@/shared/guide'
import {
  BUS_ON_BUS_SCREEN,
  BUS_ON_USUAL_MAP,
  OTHER_ON_BUS_SCREEN,
  OTHER_ON_USUAL_MAP,
} from './fixtures/bus-questions'
import { townRow } from './fixtures/transit'

const db = vi.hoisted(() => ({ transitMunicipalityList: vi.fn(), transitMunicipality: vi.fn() }))
vi.mock('@/db/transit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/db/transit')>()),
  ...db,
}))

const { clearMunicipalityCache } = await import('@/domain/transit/search')

const SHIMADA = {
  ...{ code: '22209', name: '島田市', label: '静岡県島田市', prefecture: '静岡県' },
  ...{ people: 92_000, one: 17_047 },
}

beforeEach(() => {
  clearMunicipalityCache()
  db.transitMunicipalityList.mockReset().mockResolvedValue([SHIMADA])
  db.transitMunicipality
    .mockReset()
    .mockResolvedValue(townRow({ code: '22209', name: '島田市', label: '静岡県島田市' }))
})

/** まちの名前を入れた形の無い質問（全国のこと・数え方）。 */
const WITHOUT_PLACE = ['method', 'nation', 'nationSunday'] as const

describe('決まった質問', () => {
  it('ボタンが送る文は、どれも見分ける', () => {
    for (const id of BUS_PRESET_IDS) {
      expect(busPresetOf(busQuestionJa(id))).toEqual({ id, placeJa: null })
    }
  })

  it('まちの名前を入れた文は、名前も読む（名前を入れる所の無い質問は、そのまま）', () => {
    for (const id of BUS_PRESET_IDS) {
      const without = WITHOUT_PLACE.some((each) => each === id)
      expect(busPresetOf(busQuestionJa(id, '東京都府中市'))).toEqual({
        id,
        placeJa: without ? null : '東京都府中市',
      })
    }
  })

  it('全角・半角・空白・句読点・かぎかっこの違いは見ない', () => {
    const same = [
      'このまちでバスが1路線だけの地区は',
      'このまちで、バスが１路線だけの地区は?',
      '  このまちで、バスが 1 路線だけの地区は？ ',
    ]
    for (const text of same) expect(busPresetOf(text)?.id).toBe('districts')
    expect(busPresetOf('1路線だけはどうやって数えているの?')?.id).toBe('method')
  })

  it('条件を足した質問・言い方を変えた質問は、決まった質問ではない（AI が読む）', () => {
    const others = [
      '平日 5 本以下の地区だけで、候補の一覧を作って',
      '島田市で、日曜に来ない地区は？',
      'バスが 1 路線だけの地区は？',
      'で、バスが 1 路線だけの地区は？',
      '2050 年は？',
      '',
    ]
    for (const text of others) expect(busPresetOf(text)).toBeNull()
  })
})

const onBus = { onBusScreen: true, afterBusAnswer: false }
const onUsual = { onBusScreen: false, afterBusAnswer: false }
/** 見分けが違ったもの（どれが違ったかを、失敗の表示で読めるように並べる）。 */
const mistaken = (texts: readonly string[], situation: typeof onBus, bus: boolean): string[] =>
  texts.filter((text) => asksAboutBus(text, situation) !== bus)

describe('バスの質問か', () => {
  it('バスの画面の質問は、駅のまわりの値や天気を聞いているのでなければ、バスの質問', () => {
    expect(mistaken(BUS_ON_BUS_SCREEN, onBus, true)).toEqual([])
    expect(mistaken(OTHER_ON_BUS_SCREEN, onBus, false)).toEqual([])
  })

  it('ふだんの地図では、バスの路線・本数・交通空白の話だけ', () => {
    expect(mistaken(BUS_ON_USUAL_MAP, onUsual, true)).toEqual([])
    expect(mistaken(OTHER_ON_USUAL_MAP, onUsual, false)).toEqual([])
  })

  it('ふだんの地図の評価の質問と、最初の画面のボタンは、1 つもバスの質問にならない', () => {
    expect(EVAL_CASES.length).toBeGreaterThan(100)
    expect(
      mistaken(
        EVAL_CASES.map(({ query }) => query),
        onUsual,
        false,
      ),
    ).toEqual([])
    const buttons = (['none', 'station', 'point'] as const).flatMap((each) => [
      ...jobQuestionsJa(each),
    ])
    expect(mistaken(buttons, onUsual, false)).toEqual([])
  })

  it('「バス」で始まるだけの言葉・バス停の数・駅の順位は、バスの質問ではない', () => {
    const others = [
      'バスタ新宿のまわりの人口は？',
      'バスケのできる所は？',
      'バストイレ別の物件',
      'この駅のバス停の数は？',
      'バス停の多い駅は？',
      '本数の多い駅は？',
      // バスの言葉（多い・本数・行く）があっても、駅のまわりの値か、バスではないもの
      'この駅のバス停の数は多いほう？',
      'バスの本数が多い駅は？',
      'バスケのコートに行きたい',
    ]
    expect(mistaken(others, onUsual, false)).toEqual([])
  })
})

describe('駅を探す質問・まち全体の人口（バスの回の道具では、答えられない）', () => {
  it('駅を探す質問は、「駅から離れた」「交通の便」「車なし」の言葉があっても、どちらの画面でも、いつもの質問', () => {
    const stations = [
      '東京駅から離れた場所で、地価が安い駅は？',
      '新宿駅から遠くても、人口が増えている駅は？',
      '交通の便がいい駅は？',
      '車なしで暮らせる駅は？',
      '車がなくても暮らせる駅を教えて',
      'バスの便がいい駅ってどこ？',
      '交通の便がいいのはどの駅ですか',
      '公共交通が便利な駅ランキング',
    ]
    expect(mistaken(stations, onUsual, false)).toEqual([])
    expect(mistaken(stations, onBus, false)).toEqual([])
  })

  it('駅の言葉があっても、場所や人を聞いていれば、バスの質問', () => {
    const places = [
      '駅から離れた所に住んでいる人は何人？',
      '駅から遠くて、バスが 1 路線しか来ない地区は？',
      '車がないと暮らせない地域の人口は？',
    ]
    expect(mistaken(places, onUsual, true)).toEqual([])
    expect(mistaken(places, onBus, true)).toEqual([])
  })

  it('バスの画面では、ほかの話（病院など）の言葉があっても、バスのことを聞いていれば、バスの質問', () => {
    const buses = ['病院へ行くバスは、1 日に何本ある？', '学校の前に来るバスは何路線？']
    expect(mistaken(buses, onBus, true)).toEqual([])
    expect(mistaken(['近くに病院はある？'], onBus, false)).toEqual([])
  })

  it('ふだんの地図では、バスと言わずにほかの値（地価・家賃…）を聞いていれば、いつもの質問', () => {
    const values = ['駅から離れた場所の地価は？', '交通の便がよくて、家賃の安い町は？']
    expect(mistaken(values, onUsual, false)).toEqual([])
    expect(mistaken(['バスの便がいい町の地価は？'], onUsual, true)).toEqual([])
  })

  it('まち全体の人口のこれからは、いつもの質問。1 路線だけの地区の人口は、バスの質問', () => {
    const whole = [
      '島田市の人口は、2050 年にはどうなる？',
      'このまちの人口は将来どうなる？',
      '人口は 2040 年にどれくらい？',
      '横浜市港北区の総人口は、今後どうなるの',
    ]
    expect(mistaken(whole, onBus, false)).toEqual([])
    const ofDistricts = [
      '1 路線だけの地区の人口は、2050 年にはどうなる？',
      '1 路線だけの町の人口は、2050 年にはどうなる？',
      'この地区の人口は、2050 年にはどうなる？',
      'バスが 1 路線だけの所の人口は、将来どうなる？',
    ]
    expect(mistaken(ofDistricts, onBus, true)).toEqual([])
  })
})

const user = (text: string) => ({ role: 'user', text })
const assistant = { role: 'assistant', text: '…' }
const BUS_FIRST = user('島田市で、バスが 1 路線だけの地区は？')
const USUAL: ReceivedSituation = {}
const BUS_SCREEN: ReceivedSituation = { bus: { municipality: '39209' } }

describe('会話の続き', () => {
  it('答えの下の候補は、ふだんの地図でも、バスの質問として続く', async () => {
    for (const id of BUS_PRESET_IDS) {
      const chip = user(busQuestionJa(id, '島田市'))
      expect(await isBusQuestion([BUS_FIRST, assistant, chip], USUAL), chip.text).toBe(true)
    }
  })

  it('同じ文でも、バスの答えのあとでなければ、いつもの質問', async () => {
    expect(await isBusQuestion([user('島田市は、2050 年にはどうなる？')], USUAL)).toBe(false)
    const after = [BUS_FIRST, assistant, user('東京駅の人口推移を教えて'), assistant]
    expect(await isBusQuestion([...after, user('島田市は、2050 年にはどうなる？')], USUAL)).toBe(
      false,
    )
  })

  it('形だけが候補と同じ、別の質問（まちの人口）は、バスの答えのあとでも、いつもの質問', async () => {
    const after = (text: string) => isBusQuestion([BUS_FIRST, assistant, user(text)], USUAL)
    expect(await after('島田市の人口は、2050 年にはどうなる？')).toBe(false)
    expect(await after('島田市の地価は、2050 年にはどうなる？')).toBe(false)
    expect(await after('島田市中浜は、2050 年にはどうなる？')).toBe(true)
  })

  it('長い発話（送られてくる会話は、長さを選べる）で、見分けに時間をかけない', async () => {
    // 「駅から遠い…人」のように、あとの言葉を探して最後まで読む見分け方では、長い文ほど時間がかかる
    const long = user('駅から遠い'.repeat(16_000))
    const many = Array.from({ length: 200 }, () => long)
    const startedAt = performance.now()
    await isBusQuestion([...many, user('この駅の人口は？')], USUAL)
    expect(performance.now() - startedAt).toBeLessThan(500)
  })

  it('まちの一覧を読めなければ、候補と同じ形でも、いつもの質問にする（答えを返せるほうへ）', async () => {
    db.transitMunicipalityList.mockRejectedValue(new Error('読めない'))
    const text = '島田市は、2050 年にはどうなる？'
    expect(await isBusQuestion([BUS_FIRST, assistant, user(text)], USUAL)).toBe(false)
  })

  it('「じゃあ日曜は？」のような短い続きも、バスの答えのあとだけ', async () => {
    expect(await isBusQuestion([BUS_FIRST, assistant, user('じゃあ日曜は？')], USUAL)).toBe(true)
    expect(await isBusQuestion([user('じゃあ日曜は？')], USUAL)).toBe(false)
    expect(await isBusQuestion([BUS_FIRST, assistant, user('じゃあ地価は？')], USUAL)).toBe(false)
  })

  it('市区町村の名前だけの続き（「浜松市は？」）も、同じことを聞いている。駅にも読める名前・お礼は、いつもの質問', async () => {
    const follows = (text: string) => isBusQuestion([BUS_FIRST, assistant, user(text)], USUAL)
    for (const text of ['浜松市は？', '横浜市港北区だと？', '土佐清水市の場合は']) {
      expect(await follows(text), text).toBe(true)
      expect(await isBusQuestion([user(text)], USUAL), text).toBe(false)
    }
    for (const text of ['渋谷は？', 'ありがとう', '港北区の地価は？']) {
      expect(await follows(text), text).toBe(false)
    }
  })

  it('バスの画面でも、駅か地点を選んでいるあいだは、バスの言葉のある質問だけ', async () => {
    const people = [user('75 歳以上は何人？')]
    expect(await isBusQuestion(people, BUS_SCREEN)).toBe(true)
    expect(await isBusQuestion(people, { ...BUS_SCREEN, selectedGrp: '横浜#0' })).toBe(false)
    expect(await isBusQuestion(people, { ...BUS_SCREEN, selectedPoint: [139.6, 35.5] })).toBe(false)
    const lines = [user('ここに来るバスは何路線？')]
    expect(await isBusQuestion(lines, { ...BUS_SCREEN, selectedGrp: '横浜#0' })).toBe(true)
  })

  it('AI の発話は見ない（答えの中の「バス」で、次の質問が変わらない）', async () => {
    const answer = { role: 'assistant', text: 'バスの本数は、このアプリでは…' }
    expect(
      await isBusQuestion([user('東京駅の人口は？'), answer, user('じゃあ品川は？')], USUAL),
    ).toBe(false)
  })
})

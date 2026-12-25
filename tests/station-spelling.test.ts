/**
 * 「霞が関」と書いても「霞ヶ関」の駅が見つかる（2026-12-25・`docs/261001_fix_user_feedback_ui.md` §6.9.2）。
 *
 * 駅名は原典の書き方のまま持つ（霞ヶ関・自由が丘・泉ケ丘）。照合の鍵は「ヶ」と「ケ」だけを揃えていたので、「が」で書くと起点の駅も
 * 市区町村も見つからなかった。ここで固定するのは：
 *
 * - 「ヶ」の書き方（ヶ・ヵ・ケ・が・ガ）のどれで書いても、同じ駅・市区町村に当たる。揃える字は、駅名の検索（SQL の `fold_ke`）と同じ
 * - 書き方だけが違う別の駅（全国に 3 組）を取り違えない：書いたとおりの名前の駅で答えが出るなら、いつもそれ（以前と同じ）。対象の場所に
 *   届くのがもう 1 駅だけのときだけ、そちらを使う。書いたのと違う名前の駅に決めたとき・もう 1 駅のつもりに見えるときは、答えにも書かせる
 * - 質問の中の駅名（「霞が関駅の人口は？」）も、同じ駅の名前と見る
 */

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildAdminIndex } from '@/ai/area-summary/admin-index'
import { isSpelledAs, placeKey, stationKeys, withKeFolded } from '@/ai/area/keys'
import { haveSameName, type OriginResult, resolveOrigin, resolveOriginFor } from '@/ai/area/origin'
import { resolveMunicipality } from '@/ai/area/municipality'
import { buildAreaIndex } from '@/ai/area/place-index'
import { originTargetOf } from '@/ai/area/reach'
import { resolveAlertPlace } from '@/ai/hazard/alert-place'
import { caveatStationGrps, namesStation, showsPointArea } from '@/ai/selected-point'
import { nearbyStationsOf } from '@/shared/nearby-stations'
import { type Viewport } from '@/shared/viewport'
import { SPELLING_STATIONS } from './fixtures/spelling-catalog'

const INDEX = buildAreaIndex(SPELLING_STATIONS)
/** 「ヶ」の書き方。 */
const SPELLINGS = ['ヶ', 'ヵ', 'ケ', 'が', 'ガ'] as const

/** 名前の「ヶ」を、5 通りの書き方のそれぞれに替える。 */
function spelledWays(name: string): string[] {
  return SPELLINGS.map((char) => name.replace(/[ヶヵケがガ]/g, char))
}

/** 決めた駅の grp（聞き返したら、候補の grp の並び）。 */
function grpsOf(result: OriginResult): readonly string[] {
  if (result.ok) return [result.station.grp]
  return (result.problem.candidates ?? []).flatMap((candidate) =>
    'station' in candidate ? [candidate.station] : [],
  )
}

/** 説明（聞き返したら、その文）。 */
function textOf(result: OriginResult): string {
  return result.ok ? result.notes.join('') : result.problem.problem
}

function viewAt(lon: number, lat: number): Viewport {
  return { west: lon - 0.01, south: lat - 0.01, east: lon + 0.01, north: lat + 0.01 }
}

const JIYUGAOKA_TOKYO_VIEW = viewAt(139.668415, 35.60713)
const JIYUGAOKA_NAGOYA_VIEW = viewAt(136.96709, 35.17622)
const KASUMIGASEKI_VIEW = viewAt(139.752247, 35.673123)

describe('照合の鍵', () => {
  it.each([...spelledWays('霞ヶ関'), '霞ｹ関', '霞が関', '　霞 が 関 '])(
    '「%s」は、どれも同じ鍵になる',
    (written) => {
      expect(placeKey(written)).toBe('霞ケ関')
      expect(stationKeys(`${written}駅`)).toEqual(['霞ケ関', '霞ケ関駅'])
    },
  )

  it('名前に 2 つあれば 2 つとも揃え、ほかの字は揃えない（か・カ・け・ゲ・ノ・ッ）', () => {
    expect(placeKey('関が原ヶ丘')).toBe('関ケ原ケ丘')
    expect(placeKey('かカけゲノッ')).toBe('かカけゲノッ')
  })

  it('揃える字は、駅名の検索（SQL の fold_ke を定義する、いちばん新しい migration）と同じ', () => {
    const folder = join(process.cwd(), 'supabase/migrations')
    const definitions = readdirSync(folder)
      .sort()
      .map((name) => readFileSync(join(folder, name), 'utf8'))
      .filter((sql) => /create (or replace )?function public\.fold_ke\(/.test(sql))
    const [, from = '', to = ''] =
      definitions.at(-1)?.match(/pg_catalog\.translate\(txt, '([^']+)', '([^']+)'\)/) ?? []
    const everyChar = Array.from({ length: 0x3100 - 0x3000 }, (_, i) =>
      String.fromCodePoint(0x3000 + i),
    )
    const folded = everyChar.filter((char) => withKeFolded(char) !== char)
    expect(new Set(from)).toEqual(new Set(folded))
    expect(to).toBe('ケ'.repeat(from.length))
  })

  it('「が」と「ヶ」の書き分けまで同じか（大きい「ケ」と小さい「ヶ」は区別しない・末尾の「駅」は除く）', () => {
    expect(isSpelledAs('自由が丘', '自由が丘')).toBe(true)
    expect(isSpelledAs('自由が丘駅', '自由が丘')).toBe(true)
    expect(isSpelledAs('自由ヶ丘', '自由が丘')).toBe(false)
    expect(isSpelledAs('ひばりケ丘', 'ひばりヶ丘')).toBe(true)
    expect(isSpelledAs('ひばりが丘', 'ひばりヶ丘')).toBe(false)
    expect(isSpelledAs('一ケ谷二ケ谷', '一ヶ谷二ヶ谷')).toBe(true)
  })
})

describe('起点の駅（書き方の違いだけでは、答えが変わらない）', () => {
  it.each(['雑司が谷', '都電雑司ヶ谷', '泉ケ丘', '茅ヶ崎', '新鎌ヶ谷'])(
    '%s は、どの書き方でも黙ってその駅に決まる',
    (name) => {
      for (const written of [...spelledWays(name), ...spelledWays(`${name}駅`)]) {
        const station = INDEX.stationsByGrp.get(`${name}#0`)
        const expected = { ok: true, station, notes: [], others: [] }
        expect(resolveOriginFor(written, null, null, INDEX), written).toEqual(expected)
        expect(resolveOrigin(written, [], null, INDEX), written).toEqual(expected)
      }
    },
  )

  it('「霞が関」は「霞ヶ関」と同じ：対象の場所が無ければ、千代田区と川越市のどちらかを聞く', () => {
    const asked = resolveOriginFor('霞が関', null, null, INDEX)
    expect(asked).toMatchObject({ ok: false, problem: { input: '霞が関' } })
    expect(textOf(asked)).toBe(
      '起点の「霞が関」という駅は 2 か所にあります（霞ヶ関（東京都千代田区）・霞ヶ関（埼玉県川越市））。どの駅か利用者に聞くか、candidates の station（grp）で呼び直してください。',
    )
    expect(grpsOf(asked)).toEqual(['霞ヶ関#0', '霞ヶ関#1'])
  })

  it('地図の範囲で決めたときの説明も、「霞ヶ関」と書いたときと同じ', () => {
    const said = textOf(resolveOriginFor('霞ヶ関', null, KASUMIGASEKI_VIEW, INDEX))
    expect(said).toBe(
      '起点の「霞ヶ関」は、地図の表示範囲にある 霞ヶ関（東京都千代田区） にしました（ほかの候補：霞ヶ関（埼玉県川越市））。',
    )
    const written = resolveOriginFor('霞が関', null, KASUMIGASEKI_VIEW, INDEX)
    expect(grpsOf(written)).toEqual(['霞ヶ関#0'])
    expect(textOf(written)).toBe(said.replace('起点の「霞ヶ関」', '起点の「霞が関」'))
  })

  it('「霞が関」× 東京都 20km → 千代田区の霞ヶ関（説明に、書いたとおりの言い方と、決めた駅の名前）', () => {
    const target = originTargetOf({ prefectures: ['東京都'], municipality: null }, 20_000, INDEX)
    const result = resolveOriginFor('霞が関', target, null, INDEX)
    expect(grpsOf(result)).toEqual(['霞ヶ関#0'])
    expect(textOf(result)).toBe(
      '起点の「霞が関」は 霞ヶ関（東京都千代田区） として扱いました（ほかに 霞ヶ関（埼玉県川越市） があります）。' +
        '答えに、次の文をそのまま添えてください：「起点は霞ヶ関（東京都千代田区）です（同じ名前の駅：霞ヶ関（埼玉県川越市））。」',
    )
  })

  it('見つからない駅の「近い名前」も、書き方に関わらず挙げる（「雑司ヶ」→ 雑司が谷・都電雑司ヶ谷）', () => {
    for (const written of spelledWays('雑司が')) {
      const result = resolveOriginFor(written, null, null, INDEX)
      expect(result, written).toMatchObject({
        ok: false,
        problem: { didYouMean: ['雑司が谷（東京都豊島区）', '都電雑司ヶ谷（東京都豊島区）'] },
      })
    }
  })
})

describe('書き方だけが違う別の駅（全国に 3 組）', () => {
  const targetOf = (prefecture: string, km: number) =>
    originTargetOf({ prefectures: [prefecture], municipality: null }, km * 1000, INDEX)
  const TOKYO_JA = '自由が丘（東京都目黒区）'
  const NAGOYA_JA = '自由ヶ丘（愛知県名古屋市千種区）'
  /** 答えに書かせる文。 */
  const tellJa = (chosenJa: string, otherJa: string) =>
    `答えに、次の文をそのまま添えてください：「起点は${chosenJa}です（名前の似た駅：${otherJa}）。」`

  it.each([
    ['自由が丘', '自由が丘#0'],
    ['ひばりヶ丘', 'ひばりヶ丘#0'],
    // 大きい「ケ」で書いても、小さい「ヶ」の駅
    ['ひばりケ丘', 'ひばりヶ丘#0'],
    ['三国ヶ丘', '三国ヶ丘#0'],
  ])('書いたとおりの駅が、乗降もいちばん多い：%s → 黙って %s', (written, grp) => {
    for (const result of [
      resolveOriginFor(written, null, null, INDEX),
      resolveOrigin(written, [], null, INDEX),
    ]) {
      expect(grpsOf(result)).toEqual([grp])
      expect(textOf(result)).toBe('')
    }
  })

  it.each([
    ['自由ヶ丘', '自由ヶ丘#0', NAGOYA_JA, TOKYO_JA],
    ['自由ケ丘駅', '自由ヶ丘#0', NAGOYA_JA, TOKYO_JA],
    [
      'ひばりが丘',
      'ひばりが丘#0',
      'ひばりが丘（北海道札幌市厚別区）',
      'ひばりヶ丘（東京都西東京市）',
    ],
    ['三国が丘', '三国が丘#0', '三国が丘（福岡県小郡市）', '三国ヶ丘（大阪府堺市堺区）'],
  ])(
    'もう 1 駅のほうが乗降が多い：%s → 書いたとおりの %s にし、もう 1 駅を答えにも書かせる',
    (written, grp, chosenJa, otherJa) => {
      for (const result of [
        resolveOriginFor(written, null, null, INDEX),
        resolveOrigin(written, [], null, INDEX),
      ]) {
        expect(grpsOf(result)).toEqual([grp])
        expect(textOf(result)).toBe(
          `起点の「${written}」は ${chosenJa} として扱いました（ほかに ${otherJa} があります）。${tellJa(chosenJa, otherJa)}`,
        )
      }
    },
  )

  it('どちらの駅の書き方でもなければ（自由ガ丘）、同じ名前の駅と同じ：地図で決めるか、聞き返す', () => {
    const asked = resolveOriginFor('自由ガ丘', null, null, INDEX)
    expect(asked.ok).toBe(false)
    expect(grpsOf(asked)).toEqual(['自由が丘#0', '自由ヶ丘#0'])
    const seen = resolveOriginFor('自由ガ丘', null, JIYUGAOKA_NAGOYA_VIEW, INDEX)
    expect(grpsOf(seen)).toEqual(['自由ヶ丘#0'])
    expect(textOf(seen)).toContain(tellJa(NAGOYA_JA, TOKYO_JA))
  })

  it.each([
    ['自由ヶ丘', '名古屋', JIYUGAOKA_NAGOYA_VIEW, '自由ヶ丘#0', ''],
    ['自由ヶ丘', '東京', JIYUGAOKA_TOKYO_VIEW, '自由ヶ丘#0', tellJa(NAGOYA_JA, TOKYO_JA)],
    ['自由ヶ丘', '霞ヶ関', KASUMIGASEKI_VIEW, '自由ヶ丘#0', tellJa(NAGOYA_JA, TOKYO_JA)],
    ['自由が丘', '東京', JIYUGAOKA_TOKYO_VIEW, '自由が丘#0', ''],
    ['自由が丘', '名古屋', JIYUGAOKA_NAGOYA_VIEW, '自由が丘#0', tellJa(TOKYO_JA, NAGOYA_JA)],
    ['自由が丘', '霞ヶ関', KASUMIGASEKI_VIEW, '自由が丘#0', ''],
  ])(
    '地図は、書いたとおりの名前より弱い：%s を %s の地図で → %s（もう 1 駅のつもりに見えれば、そう言う）',
    (written, _where, view, grp, tellingJa) => {
      const result = resolveOriginFor(written, null, view, INDEX)
      expect(grpsOf(result)).toEqual([grp])
      expect(textOf(result).endsWith(tellingJa)).toBe(true)
      expect(textOf(result) === '').toBe(tellingJa === '')
    },
  )

  it.each([
    ['東京都', '自由が丘#0', '自由が丘', TOKYO_JA, ['自由ヶ丘', '自由ケ丘', '自由ヵ丘'], NAGOYA_JA],
    ['愛知県', '自由ヶ丘#0', '自由ヶ丘', NAGOYA_JA, ['自由が丘'], TOKYO_JA],
  ])(
    '%s から 5km で届くのは 1 駅 → 書き方に関わらず %s（書いたのと違う名前なら、答えにも書かせる）',
    (prefecture, grp, sameName, chosenJa, otherNames, otherJa) => {
      const target = targetOf(prefecture, 5)
      for (const written of spelledWays('自由が丘')) {
        expect(grpsOf(resolveOriginFor(written, target, null, INDEX)), written).toEqual([grp])
      }
      expect(textOf(resolveOriginFor(sameName, target, null, INDEX))).toBe('')
      for (const written of otherNames) {
        expect(textOf(resolveOriginFor(written, target, null, INDEX)), written).toBe(
          `起点の「${written}」は ${chosenJa} として扱いました（ほかに ${otherJa} があります）。${tellJa(chosenJa, otherJa)}`,
        )
      }
    },
  )

  it.each([
    // 東京の自由が丘は、東栄まで 188.6km（頼まれた距離の 2 倍まで）
    ['愛知県', 100],
    // 東京の自由が丘も届く（駿河小山まで 66.7km）
    ['静岡県', 80],
    // どちらも届かない（66.7km と 67.6km）。0 件の説明は、書いたとおりの駅から言う
    ['静岡県', 50],
  ])(
    '書いたとおりの名前の駅がありうるなら、名前の似た駅は見ない（%s %ikm × 自由ヶ丘）',
    (prefecture, km) => {
      const result = resolveOriginFor('自由ヶ丘', targetOf(prefecture, km), null, INDEX)
      expect(grpsOf(result)).toEqual(['自由ヶ丘#0'])
      expect(textOf(result)).toBe('')
    },
  )

  it('どちらも届かず、書いたとおりの駅はずっと遠いなら、名前の似た近い駅で説明する（千葉県 30km × ひばりが丘）', () => {
    const result = resolveOriginFor('ひばりが丘', targetOf('千葉県', 30), null, INDEX)
    expect(grpsOf(result)).toEqual(['ひばりヶ丘#0'])
    expect(textOf(result)).toContain(
      tellJa('ひばりヶ丘（東京都西東京市）', 'ひばりが丘（北海道札幌市厚別区）'),
    )
  })

  it('書いたとおりの名前の駅が届かず、手がかりが割れたら聞き返す（愛知県 100km × 自由が丘）', () => {
    for (const written of ['自由が丘', '自由ガ丘']) {
      const result = resolveOriginFor(written, targetOf('愛知県', 100), null, INDEX)
      expect(result.ok, written).toBe(false)
      expect(grpsOf(result), written).toEqual(['自由が丘#0', '自由ヶ丘#0'])
    }
  })

  it('起点そのものの都道府県（エリアの要約）があれば、その県の駅', () => {
    for (const [written, prefecture, grp] of [
      ['ひばりが丘', '東京都', 'ひばりヶ丘#0'],
      ['ひばりヶ丘', '北海道', 'ひばりが丘#0'],
    ] as const) {
      const result = resolveOrigin(written, [prefecture], null, INDEX)
      expect(grpsOf(result), written).toEqual([grp])
      expect(textOf(result), written).toBe('')
    }
  })

  it('同じ名前の駅だけなら「同じ名前の駅」、名前の似た駅が 1 つでも混じれば「名前の似た駅」', () => {
    const [kasumi, kasumiTobu, jiyugaoka] = ['霞ヶ関#0', '霞ヶ関#1', '自由が丘#0'].flatMap(
      (grp) => INDEX.stationsByGrp.get(grp) ?? [],
    )
    if (kasumi === undefined || kasumiTobu === undefined || jiyugaoka === undefined) {
      throw new Error('駅が無い')
    }
    expect(haveSameName(kasumi, [kasumiTobu])).toBe(true)
    expect(haveSameName(kasumi, [kasumiTobu, jiyugaoka])).toBe(false)
  })

  it('警報の場所も、書いたとおりの名前の駅。もう 1 駅のつもりに見えれば、その駅の名前も書く', () => {
    const indexes = { admin: buildAdminIndex([], SPELLING_STATIONS), stations: INDEX }
    expect(resolveAlertPlace('自由が丘駅', null, indexes)).toMatchObject({
      kind: 'station',
      placeJa: '自由が丘駅',
      notes: [],
    })
    expect(resolveAlertPlace('自由ヶ丘駅', JIYUGAOKA_TOKYO_VIEW, indexes)).toMatchObject({
      placeJa: '自由ヶ丘駅',
      notes: [`駅「自由ヶ丘駅」は ${NAGOYA_JA} として調べました（名前の似た駅：${TOKYO_JA}）。`],
    })
    expect(resolveAlertPlace('霞が関', KASUMIGASEKI_VIEW, indexes)).toMatchObject({
      placeJa: '霞ヶ関駅',
      notes: [
        '駅「霞が関」は 霞ヶ関（東京都千代田区） として調べました（同じ名前の駅がほかにもあります）。',
      ],
    })
  })
})

describe('市区町村', () => {
  it.each([
    ['茅が崎市', '茅ヶ崎市'],
    ['神奈川県茅ケ崎市', '茅ヶ崎市'],
    ['鎌が谷市', '鎌ケ谷市'],
    ['つがる市', 'つがる市'],
    ['東かがわ市', '東かがわ市'],
    ['ときがわ町', 'ときがわ町'],
  ])('「%s」→ %s（書き方の違いは、読み替えの説明にしない）', (written, value) => {
    expect(resolveMunicipality(written, [], null, INDEX)).toMatchObject({
      ok: true,
      place: { value },
      notes: [],
    })
  })

  it('末尾を補ったときは、今までどおり読み替えを書く（「茅が崎」→ 茅ヶ崎市）', () => {
    expect(resolveMunicipality('茅が崎', [], null, INDEX)).toMatchObject({
      ok: true,
      notes: ['市区町村「茅が崎」は 茅ヶ崎市（神奈川県） として扱いました。'],
    })
  })

  it('見つからない名前の「近い名前」も、書き方に関わらず挙げる', () => {
    for (const [written, nearJa] of [
      ['がわ', ['東かがわ市（香川県）', 'ときがわ町（埼玉県）']],
      ['茅が', ['茅ヶ崎市（神奈川県）']],
    ] as const) {
      expect(resolveMunicipality(written, [], null, INDEX), written).toMatchObject({
        ok: false,
        problem: { didYouMean: nearJa },
      })
    }
  })
})

describe('質問の中の駅名（地図で地点を選んでいる回）', () => {
  const NAMES = SPELLING_STATIONS.map((station) => station.name)

  it('「霞が関駅」は霞ヶ関駅の名前と見る（駅を名前で聞く回には、選んだ地点を見せない）', () => {
    for (const written of spelledWays('霞ヶ関')) {
      expect(namesStation(`${written}駅の人口推移を教えて`, NAMES), written).toBe(true)
      expect(showsPointArea(`${written}駅の人口推移を教えて`, NAMES), written).toBe(false)
    }
    expect(showsPointArea('この場所の周りの人口は？', NAMES)).toBe(true)
  })

  it('近くの駅の名前を言っていれば、書き方に関わらず断らない', () => {
    const nearby = nearbyStationsOf([
      { grp: '霞ヶ関#0', stationName: '霞ヶ関', prefecture: '東京都', distM: 300 },
      { grp: '虎ノ門#0', stationName: '虎ノ門', prefecture: '東京都', distM: 600 },
    ])
    for (const written of spelledWays('霞ヶ関')) {
      expect([...caveatStationGrps(nearby, `${written}の人口は？`)], written).toEqual(['虎ノ門#0'])
    }
  })
})

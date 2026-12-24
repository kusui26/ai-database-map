/**
 * src/ai/area/origin.ts・reach.ts：対象の場所を絞る条件に添えた起点（「横浜市の駅を、東京駅から 40km 以内で」）を、どの駅に
 * 決めるか（2026-12-25・`docs/261001_fix_user_feedback_ui.md` §6.9.1）。
 *
 * ここで固定するのは：
 *
 * - 起点は、対象の都道府県・市区町村の外でもよい。対象の場所は、同じ名前の起点を決める手がかりにだけ使う
 * - **頼まれた距離で届く同じ名前の駅は、決めた駅・説明・聞き返しの候補のどれかに必ず出る**（黙って落とさない）
 * - 返した候補の grp で、同じ条件のまま必ず呼び直せる
 *
 * 駅は本物の値（`fixtures/origin-catalog.ts`）。表に書いた聞き方は、起点からいちばん近い駅を写したので、全国の駅で決めたときと同じになる。
 */

import { describe, expect, it } from 'vitest'
import { buildAreaIndex } from '@/ai/area/place-index'
import { type AreaInputResolution, resolveAreaInput } from '@/ai/area/resolve'
import { distanceM } from '@/shared/geo'
import { type Viewport } from '@/shared/viewport'
import { ORIGIN_STATIONS } from './fixtures/origin-catalog'

const INDEX = buildAreaIndex(ORIGIN_STATIONS)

/** 「さいたま市」なら市区町村、「埼玉県」なら都道府県で、`station` から `km` 以内と頼む。 */
function ask(
  place: string,
  station: string,
  km: number,
  viewport: Viewport | null = null,
): Promise<AreaInputResolution> {
  const isPrefecture = /[都道府県]$/.test(place)
  return resolveAreaInput(
    { ...(isPrefecture ? {} : { municipality: place }), near: { station, withinM: km * 1000 } },
    { prefectures: isPrefecture ? [place] : [], viewport },
    { index: async () => INDEX },
  )
}

/** 決めた駅の grp（聞き返したら、候補の grp の並び）。 */
function grpsOf(result: AreaInputResolution): readonly string[] {
  if (result.ok) return [result.area.near?.grp ?? '']
  return result.problems.flatMap(({ candidates = [] }) =>
    candidates.flatMap((candidate) => ('station' in candidate ? [candidate.station] : [])),
  )
}

/** 説明（聞き返したら、その文）。 */
function textOf(result: AreaInputResolution): string {
  return result.ok ? result.notes.join('') : result.problems.map((each) => each.problem).join('')
}

describe('ほかにありうる駅が無ければ、黙って決める', () => {
  it.each([
    // 松山市の大手町は 670km 先なので、川口市の話ではない
    ['川口市', '大手町', 20, '大手町#1'],
    // 頼まれた距離では届かない（南浦和まで 20.1km）。0 件になる理由は、道具が距離つきで言う
    ['さいたま市', '大手町', 10, '大手町#1'],
    // 千代田区の霞ヶ関から埼玉県までは 14.2km。5km 以内と頼む人の霞ヶ関ではない
    ['埼玉県', '霞ヶ関', 5, '霞ヶ関#1'],
    // 頼まれた距離では届かない（小野まで 5.0km）。乗降の多い名古屋の伏見は 99.7km 先
    ['京都市山科区', '伏見', 3, '伏見#0'],
    ['京都市山科区', '伏見', 5, '伏見#0'],
  ])('%s × %s %ikm → %s', async (place, station, km, grp) => {
    const result = await ask(place, station, km)
    expect(result.ok).toBe(true)
    expect(grpsOf(result)).toEqual([grp])
    expect(textOf(result)).toBe('')
  })
})

describe('はっきり決まるなら決めて、ほかの駅を書く', () => {
  it.each([
    ['同じ県にあり、届き、乗降もいちばん多い', '東京都', '霞ヶ関', 20, '霞ヶ関#0', '埼玉県川越市'],
    ['京都と奈良の九条も届くが、県の中は大阪だけ', '大阪府', '九条', 20, '九条#2', '京都府京都市'],
    ['前橋市の赤坂（257 人）も届くが、桁違い', '埼玉県', '赤坂', 20, '赤坂#1', '群馬県前橋市'],
    ['どちらも届かない（30.2km と 27.5km）', '八王子市', '霞ヶ関', 20, '霞ヶ関#0', '埼玉県川越市'],
    ['どちらも届かない（12.2km と 22.0km）', '神奈川県', '赤坂', 11, '赤坂#1', '山梨県都留市'],
    // 京都の九条は 23.3km 先（頼まれた距離の 2 倍より遠い）。同じ県なので、ほかの駅として挙げる
    ['奈良の九条だけが近い', '木津川市', '九条', 10, '九条#1', '京都府京都市'],
    // 赤平市の平岸は 71.5km 先で、1 日 28 人。同じ北海道でも、どちらの平岸かは聞かない
    ['同じ県の、遠い平岸', '札幌市', '平岸', 3, '平岸#0', '北海道赤平市'],
    // 届く中野は、1 日 2 人のわたらせ渓谷鐵道だけ。東京の中野（58.7km 先・40.6 万人）のつもりかもしれない
    ['県の外の、小さい中野', '栃木県', '中野', 20, '中野#0', '東京都中野区'],
  ])('%s：%s × %s %ikm → %s', async (_whyJa, place, station, km, grp, otherJa) => {
    const result = await ask(place, station, km)
    expect(result.ok).toBe(true)
    expect(grpsOf(result)).toEqual([grp])
    expect(textOf(result)).toMatch(new RegExp(`（ほかに .*${otherJa}.* があります）`))
  })

  it('説明は、決めた駅とほかの駅・答えに書く文の順', async () => {
    const result = await ask('東京都', '霞ヶ関', 20)
    expect(result).toMatchObject({
      notes: [
        '起点の「霞ヶ関」は 霞ヶ関（東京都千代田区） として扱いました（ほかに 霞ヶ関（埼玉県川越市） があります）。',
        '答えに、次の文をそのまま添えてください：「起点は霞ヶ関（東京都千代田区）です（同じ名前の駅：霞ヶ関（埼玉県川越市））。」',
      ],
    })
  })
})

describe('手がかりが割れたら、推測で選ばずに聞く', () => {
  it.each([
    // 以前は「同じ県だから」と、黙って川越市の霞ヶ関から測っていた（千代田区の霞ヶ関も 20.9km で届く）
    ['さいたま市', '霞ヶ関', 30, ['霞ヶ関#0', '霞ヶ関#1']],
    // 距離だけで選ぶと、千代田区（30.2km）がわずかに届かず、川越市に替わってしまう
    ['八王子市', '霞ヶ関', 30, ['霞ヶ関#0', '霞ヶ関#1']],
    // 20km でも 30km でも同じ（距離を広げただけで、起点が別の駅に替わらない）
    ['川口市', '霞ヶ関', 20, ['霞ヶ関#0', '霞ヶ関#1']],
    ['川口市', '霞ヶ関', 30, ['霞ヶ関#0', '霞ヶ関#1']],
    // 届くのは川越市だけでも、ずっと乗降の多い千代田区が 14.2km まで来ている
    ['埼玉県', '霞ヶ関', 10, ['霞ヶ関#0', '霞ヶ関#1']],
    // 届くのは都留市（1 日 564 人）だけでも、港区の赤坂から 31.3km
    ['相模原市', '赤坂', 30, ['赤坂#1', '赤坂#2']],
    ['木津川市', '九条', 40, ['九条#2', '九条#0', '九条#1']],
    // 同じ市の阪神と JR。JR だけが届く（4.1km と 5.2km）ときも、黙って JR にしない
    ['大阪府', '尼崎', 10, ['尼崎#1', '尼崎#0']],
    ['伊丹市', '尼崎', 5, ['尼崎#1', '尼崎#0']],
  ])('%s × %s %ikm → 候補 %j', async (place, station, km, grps) => {
    const result = await ask(place, station, km)
    expect(result.ok).toBe(false)
    expect(grpsOf(result)).toEqual(grps)
  })

  it('聞き返す文は、候補を場所で並べる。場所まで同じ駅は会社で書き分ける', async () => {
    expect(textOf(await ask('さいたま市', '霞ヶ関', 30))).toBe(
      '起点の「霞ヶ関」は 1 つに決まりません（霞ヶ関（東京都千代田区）・霞ヶ関（埼玉県川越市））。どの駅か利用者に聞くか、candidates の station（grp）で呼び直してください。',
    )
    const twins = await ask('大阪府', '尼崎', 10)
    expect(textOf(twins)).toContain(
      '（尼崎（西日本旅客鉄道・兵庫県尼崎市）・尼崎（阪神電気鉄道・兵庫県尼崎市））',
    )
    // 会社が市の駅は「市営」と書く（「長田（神戸市・兵庫県神戸市長田区）」では、場所と紛れる）
    expect(textOf(await ask('神戸市須磨区', '長田', 5))).toContain(
      '（長田（神戸市営・兵庫県神戸市長田区）・長田（神戸電鉄・兵庫県神戸市長田区））',
    )
    expect(twins).toMatchObject({
      problems: [
        { candidates: [{ name: '尼崎（西日本旅客鉄道）' }, { name: '尼崎（阪神電気鉄道）' }] },
      ],
    })
  })
})

describe('聞く前に、地図の表示範囲で決める', () => {
  const viewAt = (lon: number, lat: number): Viewport => ({
    west: lon - 0.01,
    south: lat - 0.01,
    east: lon + 0.01,
    north: lat + 0.01,
  })

  it.each([
    ['川越市', viewAt(139.44392, 35.92543), '霞ヶ関#1', '霞ヶ関（埼玉県川越市）'],
    ['千代田区', viewAt(139.75225, 35.67312), '霞ヶ関#0', '霞ヶ関（東京都千代田区）'],
  ])('%s を見ていれば、その霞ヶ関にして、そう書く', async (_where, viewport, grp, placeJa) => {
    const result = await ask('さいたま市', '霞ヶ関', 30, viewport)
    expect(grpsOf(result)).toEqual([grp])
    expect(textOf(result)).toContain(`地図の表示範囲にある ${placeJa} にしました（ほかの候補：`)
    expect(textOf(result)).toContain(`「起点は${placeJa}です（同じ名前の駅：`)
  })

  it('地図で 1 つに決まらなければ、地図の外のありうる駅も挙げて聞く（木津川市 × 九条 40km で、京都と奈良の地図）', async () => {
    const kyotoNara: Viewport = { west: 135.6, south: 34.6, east: 135.9, north: 35.05 }
    const result = await ask('木津川市', '九条', 40, kyotoNara)
    expect(result.ok).toBe(false)
    expect(grpsOf(result)).toEqual(['九条#2', '九条#0', '九条#1'])
  })

  it('はっきり決まるときは、地図で変えない（東京都 × 霞ヶ関は、川越市を見ていても千代田区）', async () => {
    const result = await ask('東京都', '霞ヶ関', 20, viewAt(139.44392, 35.92543))
    expect(grpsOf(result)).toEqual(['霞ヶ関#0'])
  })

  it('場所まで同じ駅は、説明も会社で書き分ける', async () => {
    const result = await ask('大阪府', '尼崎', 10, viewAt(135.4329, 34.73167))
    expect(result).toMatchObject({
      notes: [
        '起点の「尼崎」は、地図の表示範囲にある 尼崎（西日本旅客鉄道・兵庫県尼崎市） にしました（ほかの候補：尼崎（阪神電気鉄道・兵庫県尼崎市））。',
        '答えに、次の文をそのまま添えてください：「起点は尼崎（西日本旅客鉄道・兵庫県尼崎市）です（同じ名前の駅：尼崎（阪神電気鉄道・兵庫県尼崎市））。」',
      ],
    })
  })
})

describe('どの聞き方でも守ること（駅名 × 場所 × 距離の総当たり）', () => {
  const NAMES = ['霞ヶ関', '赤坂', '大手町', '九条', '尼崎', '伏見', '平岸', '中野', '長田']
  const PLACES = [
    ...new Set(ORIGIN_STATIONS.map(({ prefecture }) => prefecture)),
    ...['さいたま市', '川口市', '八王子市', '東村山市', '相模原市', '木津川市', '伊丹市', '尼崎市'],
  ]
  const RADII_KM = [3, 5, 10, 15, 20, 30, 40, 100]
  const ASKED = NAMES.flatMap((name) =>
    PLACES.flatMap((place) => RADII_KM.map((km) => ({ name, place, km }))),
  )
  /** 対象の場所の駅に、頼まれた距離で届く同じ名前の駅（ここだけの測り方で数える）。 */
  const reachingOf = (name: string, place: string, km: number) => {
    const targets = ORIGIN_STATIONS.filter(({ prefecture, municipality }) =>
      `${prefecture} ${municipality ?? ''}`.split(' ').some((part) => part.startsWith(place)),
    )
    return ORIGIN_STATIONS.filter(
      (origin) =>
        origin.name === name &&
        targets.some((to) => distanceM(origin.lon, origin.lat, to.lon, to.lat) <= km * 1000),
    )
  }

  const VIEWS: readonly (readonly [string, Viewport | null])[] = [
    ['地図なし', null],
    ['首都圏の地図', { west: 139.3, south: 35.5, east: 139.9, north: 36.0 }],
    ['関西の地図', { west: 135.1, south: 34.6, east: 135.85, north: 35.05 }],
  ]

  it.each(VIEWS)(
    '届く同じ名前の駅は、決めた駅・説明・聞き返しの候補のどれかに必ず出る（%s）',
    async (_label, viewport) => {
      const seen = await Promise.all(
        ASKED.map(async ({ name, place, km }) => {
          const result = await ask(place, name, km, viewport)
          const missing = reachingOf(name, place, km).filter(
            ({ grp, prefecture, municipality }) =>
              !grpsOf(result).includes(grp) &&
              !textOf(result).includes(`${prefecture}${municipality ?? ''}`),
          )
          return { asked: `${place} × ${name} ${km}km`, missing: missing.map(({ grp }) => grp) }
        }),
      )
      expect(seen.filter(({ missing }) => missing.length > 0)).toEqual([])
    },
  )

  it('返した候補の grp なら、同じ条件のまま必ずその駅に決まる', async () => {
    const results = await Promise.all(
      ASKED.map(async (each) => ({ ...each, result: await ask(each.place, each.name, each.km) })),
    )
    const undecided = results.filter(({ result }) => !result.ok)
    // 聞き返す聞き方が無いと、この確かめは空になる
    expect(undecided.length).toBeGreaterThan(50)
    for (const { place, km, result } of undecided) {
      for (const grp of grpsOf(result)) {
        const retried = await ask(place, grp, km)
        expect(retried.ok, `${place} × ${grp} ${km}km`).toBe(true)
        expect(grpsOf(retried)).toEqual([grp])
      }
    }
  })
})

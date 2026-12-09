/**
 * 地図で選んだ地点を AI に渡す回（`src/ai/selected-point.ts`・`system-prompt.ts` の `pointContextPrompt`・
 * `docs/261128_fix_PLAN_app_description.md` §7.2 ②-2・PR-4）。
 *
 * 見ること：
 * - 断り方は住所の断り（②-1）と同じ形——**条件を付けず**「いつもどおりに値を答え、値を言う最初の文に括弧で必ず添える」。
 *   夕方の Gemini は、条件つきの断り方（「◯◯なら」）を逃げ道にして断りを落とした（2026-12-06・`address-question.ts`）
 * - 断る駅は**地点の近くの駅**で、質問がその駅の名前を言っていないものだけ（別の駅・名前で聞いた駅には括弧を付けない）
 * - プロンプトの節：地点の経度緯度・呼び名・近い駅（カードと同じ駅・同じ言い方）・「ここ」の解き方・災害は経度緯度で・人口は断る
 * - いつものプロンプト（`buildSystemPrompt`）は変えない（地点を選んでいない回は 1 文字も変わらない）
 */

import { describe, expect, it } from 'vitest'
import {
  caveatStationGrps,
  namesStation,
  POINT_CAVEAT_JA,
  POINT_GUIDE_LEAD_JA,
  POINT_NOTE_JA,
  pointNoteFor,
  showsPointArea,
  targetsCaveatStation,
  withPointNote,
} from '@/ai/selected-point'
import { ADDRESS_GUIDE_LEAD_JA, ADDRESS_NOTE_JA, withAddressNote } from '@/ai/address-question'
import { withResultNote } from '@/ai/result-note'
import {
  ADDRESS_AREA_LINE_JA,
  addressQuestionPrompt,
  buildSystemPrompt,
  POINT_AREA_LINE_JA,
  pointContextPrompt,
  townContextPrompt,
} from '@/ai/system-prompt'
import { MAP_POINT_LABEL_JA } from '@/shared/map-point'
import { townPointLabelJa } from '@/shared/town'
import { type NearbyStation } from '@/shared/nearby-stations'

const STATIONS: readonly NearbyStation[] = [
  { grp: '日吉#1', stationName: '日吉', prefecture: '神奈川県', distM: 612, distanceJa: '612m' },
  {
    grp: '日吉本町#0',
    stationName: '日吉本町',
    prefecture: '神奈川県',
    distM: 835,
    distanceJa: '835m',
  },
  { grp: '綱島#0', stationName: '綱島', prefecture: '神奈川県', distM: 1820, distanceJa: '1.8km' },
]
const POINT = { lon: 139.642, lat: 35.55 }

describe('断り方（pointNote・答え方の先頭）', () => {
  it('条件を付けない：いつもどおりに値を答え、値を言う最初の文に括弧で必ず添える', () => {
    expect(POINT_NOTE_JA).toContain('いつもどおりに値を答え')
    expect(POINT_NOTE_JA).toContain('値を言う最初の文に')
    expect(POINT_NOTE_JA).toContain('括弧で必ず添える')
    expect(POINT_GUIDE_LEAD_JA).toContain('括弧で必ず添える')
    for (const text of [POINT_NOTE_JA, POINT_GUIDE_LEAD_JA]) {
      expect(text).not.toContain('なら')
      expect(text).not.toContain('書かない')
    }
  })

  it('括弧は住所の断りと同じ形（地点の呼び名・駅から N km の範囲の値）', () => {
    expect(POINT_CAVEAT_JA).toBe(
      `「（${MAP_POINT_LABEL_JA}の値ではなく、◯◯駅から N km の範囲の値です）」`,
    )
    expect(POINT_NOTE_JA).toContain(POINT_CAVEAT_JA)
    expect(POINT_GUIDE_LEAD_JA).toContain(POINT_CAVEAT_JA)
    expect(ADDRESS_NOTE_JA).toContain(
      '「（住所の地点の値ではなく、◯◯駅から N km の範囲の値です）」',
    )
  })

  it('結果に pointNote を足し、答え方（answerGuide）があればその先頭に置く', () => {
    expect(withPointNote({ grp: '日吉#1', answerGuide: '答え方：性格→位置' })).toEqual({
      grp: '日吉#1',
      answerGuide: `${POINT_GUIDE_LEAD_JA}答え方：性格→位置`,
      pointNote: POINT_NOTE_JA,
    })
  })

  it('答え方の無い結果に答え方を足さない・文字でない答え方は触らない', () => {
    expect(withPointNote({ grp: '日吉#1' })).toEqual({ grp: '日吉#1', pointNote: POINT_NOTE_JA })
    expect(withPointNote({ answerGuide: 3 })).toEqual({ answerGuide: 3, pointNote: POINT_NOTE_JA })
  })

  it('失敗の結果・オブジェクトでない結果はそのまま', () => {
    const failed = { error: '駅が見つかりません' }
    expect(withPointNote(failed)).toBe(failed)
    expect(withPointNote('文字')).toBe('文字')
    expect(withPointNote(null)).toBeNull()
    const list = [1, 2]
    expect(withPointNote(list)).toBe(list)
  })

  it('住所の断りも同じ包み方のまま（PR-3 と同じ結果）', () => {
    expect(withAddressNote({ answerGuide: 'A' })).toEqual({
      answerGuide: `${ADDRESS_GUIDE_LEAD_JA}A`,
      addressNote: ADDRESS_NOTE_JA,
    })
    expect(withResultNote({ x: 1 }, { key: 'k', noteJa: 'n', guideLeadJa: 'l' })).toEqual({
      x: 1,
      k: 'n',
    })
  })
})

describe('町丁目の代表点の呼び名（2026-12-09・261208 §9・PR-5）', () => {
  const placeJa = townPointLabelJa({ nameJa: '日吉本町三丁目' })

  it('括弧と答え方の先頭の呼び名は「日吉本町三丁目の代表点」。「地図で選んでいる」とは言わない（住所を書いた回もある）', () => {
    const note = pointNoteFor(placeJa)
    expect(note.key).toBe('pointNote')
    expect(note.noteJa).toContain(
      '「（日吉本町三丁目の代表点の値ではなく、◯◯駅から N km の範囲の値です）」',
    )
    expect(
      note.noteJa.startsWith(
        '利用者が聞いている場所は、駅ではない地点（日吉本町三丁目の代表点）。',
      ),
    ).toBe(true)
    expect(note.noteJa).not.toContain('地図で')
    expect(note.noteJa).not.toContain(MAP_POINT_LABEL_JA)
    expect(note.guideLeadJa.startsWith('日吉本町三丁目の代表点の問い：')).toBe(true)
    expect(withPointNote({ grp: '日吉本町#0', answerGuide: 'A' }, placeJa)).toEqual({
      grp: '日吉本町#0',
      answerGuide: `${note.guideLeadJa}A`,
      pointNote: note.noteJa,
    })
  })

  it('呼び名を渡さなければ前のまま（地図で選んだ地点の文は 1 文字も変えない）', () => {
    expect(pointNoteFor(MAP_POINT_LABEL_JA)).toEqual({
      key: 'pointNote',
      noteJa: POINT_NOTE_JA,
      guideLeadJa: POINT_GUIDE_LEAD_JA,
    })
    expect(
      POINT_NOTE_JA.startsWith(
        `利用者は地図で、駅ではない地点（${MAP_POINT_LABEL_JA}）を選んでいる。`,
      ),
    ).toBe(true)
  })
})

describe('問いの住所の回の断る駅（「駅名＋駅」と書いたときだけ名前で聞いたとみる・2026-12-09）', () => {
  const ADDRESS = '横浜市港北区日吉本町3丁目の周りの人口は？'

  it('住所の町の名前に駅の名前が入っても（「日吉本町3丁目」に「日吉」「日吉本町」）、近くの駅をすべて断る', () => {
    expect([...caveatStationGrps(STATIONS, ADDRESS, true)]).toEqual([
      '日吉#1',
      '日吉本町#0',
      '綱島#0',
    ])
    // 地図で選んだ地点の決まり（駅名だけで名前で聞いたとみる）なら、日吉と日吉本町を断らない
    expect([...caveatStationGrps(STATIONS, ADDRESS)]).toEqual(['綱島#0'])
  })

  it('「日吉本町駅」と書けば、その駅だけ名前で聞いたとみる（「日吉駅」とは書いていない）', () => {
    expect([...caveatStationGrps(STATIONS, '日吉本町3丁目と日吉本町駅の人口は？', true)]).toEqual([
      '日吉#1',
      '綱島#0',
    ])
  })
})

describe('断る駅（地点の近くの駅のうち、質問が名前を言っていない駅）', () => {
  it('場所を省いた問いは、近くの駅すべて', () => {
    expect([...caveatStationGrps(STATIONS, 'この場所の周りの人口は？')]).toEqual([
      '日吉#1',
      '日吉本町#0',
      '綱島#0',
    ])
  })

  it('駅の名前で聞いた駅は断らない（駅そのものの問い）', () => {
    expect([...caveatStationGrps(STATIONS, '綱島駅の人口は？')]).toEqual(['日吉#1', '日吉本町#0'])
    // 「日吉本町」は「日吉」も含む——どちらも名前で言ったと見る（断らない側に倒しても、値は駅の名前つきで答える）
    expect([...caveatStationGrps(STATIONS, '日吉本町駅の地価は？')]).toEqual(['綱島#0'])
  })

  it('全角・半角は同じに見る（駅名の数字は半角・質問は全角で打たれうる）', () => {
    const haneda: readonly NearbyStation[] = [
      {
        grp: '羽田空港第3ターミナル#0',
        stationName: '羽田空港第3ターミナル',
        prefecture: '東京都',
        distM: 1800,
        distanceJa: '1.8km',
      },
    ]
    expect(caveatStationGrps(haneda, '羽田空港第３ターミナル駅の人口は？').size).toBe(0)
    expect(caveatStationGrps(haneda, 'この場所の人口は？').size).toBe(1)
  })

  it('近くの駅が無ければ空（断る駅が無い＝道具の結果は変えない）', () => {
    expect(caveatStationGrps([], 'この場所の人口は？').size).toBe(0)
  })

  it('道具の入力が断る駅を指しているか（grp で見る）', () => {
    const grps = new Set(['日吉#1'])
    expect(targetsCaveatStation({ grp: '日吉#1', radiusM: 1000 }, grps)).toBe(true)
    expect(targetsCaveatStation({ grp: '東京#0' }, grps)).toBe(false)
    expect(targetsCaveatStation({ lon: 139.642, lat: 35.55 }, grps)).toBe(false)
    expect(targetsCaveatStation({ grp: 1 }, grps)).toBe(false)
    expect(targetsCaveatStation(null, grps)).toBe(false)
    expect(targetsCaveatStation(['日吉#1'], grps)).toBe(false)
  })
})

describe('プロンプトの節（pointContextPrompt）', () => {
  const prompt = pointContextPrompt(POINT, STATIONS)

  it('地点の経度緯度と呼び名、近い駅（近い順・距離・grp）を書く', () => {
    expect(prompt).toContain('# 現在の地図の状態（重要）')
    expect(prompt).toContain('経度 139.642・緯度 35.55')
    expect(prompt).toContain(`呼び名「${MAP_POINT_LABEL_JA}」`)
    expect(prompt).toContain(
      '近い駅は、近い順に 日吉（神奈川県・612m・grp="日吉#1"）、日吉本町（神奈川県・835m・grp="日吉本町#0"）、綱島（神奈川県・1.8km・grp="綱島#0"）（直線距離）。',
    )
  })

  it('「ここ」「この場所」はこの地点。別の駅名・一般の質問には縛られない', () => {
    expect(prompt).toContain('「ここ」「この場所」「この地点」')
    expect(prompt).toContain('**この地点**を指します')
    expect(prompt).toContain('別の駅名・地名を言ったらそちらを')
  })

  it('災害は地点の経度緯度で引く（駅の grp を渡すと駅の地点の値になる）', () => {
    expect(prompt).toContain(
      `getHazardAtPoint・findEvacuationSites・findEscapeDirection に lon=139.642・lat=35.55・placeJa="${MAP_POINT_LABEL_JA}" を直接渡す`,
    )
    expect(prompt).toContain('駅の grp を渡すと、駅の地点の値になる')
  })

  it('既定（地点の周りの値を見せない回）は、人口・地価の答え方を書かない（断り方は道具の結果の pointNote が担う）', () => {
    // 節に書いた版は、地点を選んだまま「東京駅の人口推移」を聞くと駅周辺のプロフィールへ流れた（4 回中 4 回・2026-12-07）。
    expect(prompt).not.toContain('人口')
    expect(prompt).not.toContain('地価')
    expect(prompt).not.toContain(POINT_CAVEAT_JA)
    expect(prompt).not.toContain('getStationProfile')
    expect(prompt).not.toContain('getStationDetail')
  })

  it('近くの駅が分からない（DB が読めない）ときは駅を挙げず、地点と災害の引き方は残す', () => {
    const bare = pointContextPrompt(POINT, [])
    expect(bare).not.toContain('近い駅は、近い順に')
    expect(bare).toContain('経度 139.642・緯度 35.55')
    expect(bare).toContain('lon=139.642・lat=35.55')
  })

  it('住所を聞き返させない・住所という言葉を出さない（地点は住所ではない）', () => {
    expect(prompt).not.toContain('住所')
  })

  it('いつものプロンプトには地点の節が無い（地点を選んでいない回は変わらない）', () => {
    const base = buildSystemPrompt()
    expect(base).not.toContain(MAP_POINT_LABEL_JA)
    expect(base).not.toContain('# 現在の地図の状態')
  })
})

describe('地点の周りの値の 1 行（エリアの要約の「選んだ地点」を見せる回だけ・2026-12-09・261208 §7.1）', () => {
  const shown = pointContextPrompt(POINT, STATIONS, true)

  it('見せる回は、災害の行のあとに getAreaSummary の here の使い方を 1 行足す（前の節はそのまま）', () => {
    expect(shown).toBe(`${pointContextPrompt(POINT, STATIONS)}\n${POINT_AREA_LINE_JA}`)
    expect(POINT_AREA_LINE_JA).toContain('getAreaSummary に areas:[{here:true}] を渡す')
    expect(POINT_AREA_LINE_JA).toContain('半径を言われたら withinM も')
    // 型（here の説明）だけでは高齢化率が駅の詳細へ流れた（3 回中 3 回）。値の名前を書いて 3 回中 3 回
    expect(POINT_AREA_LINE_JA).toContain('人口・年齢（高齢化率など）・将来の人口')
  })

  it('1 行にも、断り方・駅の道具の名前・地価は書かない（地点で数えない値を思わせない）', () => {
    expect(POINT_AREA_LINE_JA).not.toContain(POINT_CAVEAT_JA)
    expect(POINT_AREA_LINE_JA).not.toMatch(/getStation(Detail|Profile)/)
    expect(POINT_AREA_LINE_JA).not.toContain('地価')
    expect(POINT_AREA_LINE_JA).not.toContain('住所')
  })
})

describe('「選んだ地点」を見せる問いか（showsPointArea・2026-12-09）', () => {
  const NAMES = ['東京', '日吉', '日吉本町', '綱島', '新横浜', '西11丁目']

  it.each([
    ['この場所の周りの人口は？'],
    ['この場所から2km圏内の人口は？'],
    ['ここの高齢化率は？'],
    ['この地点の将来の人口は？'],
    ['2050年はどうなる？'],
    ['この場所に近い駅は？'],
    ['この場所の周りと港北区全体の人口を比べて'],
    // 地点を言っていれば、駅の名前があっても見せる（地点と駅の比べ）
    ['この場所と日吉駅の周りの人口を比べて'],
    // 「駅」の付かない駅名は駅を名前で聞いたとは見ない（地名と区別できない）
    ['日吉の周りの人口は？'],
  ])('見せる：%s', (question) => {
    expect(showsPointArea(question, NAMES)).toBe(true)
  })

  it.each([
    ['東京駅の人口推移を教えて'],
    ['日吉駅の周りの人口は？'],
    ['新横浜駅と綱島駅を比べて'],
    // 全角の数字で打たれた駅名も同じに見る
    ['西１１丁目駅の人口は？'],
  ])('見せない（駅を名前で聞き、地点を言っていない）：%s', (question) => {
    expect(showsPointArea(question, NAMES)).toBe(false)
  })

  it('駅を名前で指すのは「駅名＋駅」だけ（駅名が近くの言葉の一部でも、「駅」が続かなければ見ない）', () => {
    expect(namesStation('東京駅の人口推移', NAMES)).toBe(true)
    expect(namesStation('東京都の人口推移', NAMES)).toBe(false)
    expect(namesStation('この場所に近い駅は？', NAMES)).toBe(false)
  })

  it('全駅の名前を読めない（空）ときは、名前で聞いていないとみなして見せる', () => {
    expect(showsPointArea('東京駅の人口推移を教えて', [])).toBe(true)
  })
})

describe('町丁目の代表点の節（townContextPrompt・2026-12-09・261208 §9・PR-5）', () => {
  const TOWN = { nameJa: '日吉本町三丁目', municipalityJa: '横浜市港北区' }
  const REP = { lon: 139.6375, lat: 35.54986 }

  describe('問いの住所が決まった回（question）', () => {
    const prompt = townContextPrompt(TOWN, REP, STATIONS, 'question', true)

    it('住所の節：町丁目（市区町村つき）・代表点の経度緯度と呼び名・番地の位置ではない・近い駅', () => {
      expect(prompt.startsWith('\n# 質問の住所（重要）\n')).toBe(true)
      expect(prompt).toContain('町丁目「横浜市港北区日吉本町三丁目」と分かりました')
      expect(prompt).toContain('経度 139.6375・緯度 35.54986・呼び名「日吉本町三丁目の代表点」')
      expect(prompt).toContain('番地の位置ではありません')
      expect(prompt).toContain('近い駅は、近い順に 日吉（')
    })

    it('周りの値は here（住所の周りの値の 1 行はいつも）・災害は代表点の経度緯度と呼び名で・住所を聞き返さない', () => {
      expect(prompt).toContain(ADDRESS_AREA_LINE_JA)
      // 問いの市区町村を here と同じエリアに書かない（書くと 1 回断られてから here だけで呼び直した・3 回中 3 回・2026-12-09）。
      // 比べるなら areas を分ける（here と municipality の 2 つ）のは前のまま
      expect(ADDRESS_AREA_LINE_JA).toContain('areas:[{here:true}]')
      expect(ADDRESS_AREA_LINE_JA).toContain('同じエリアに municipality を書かない')
      expect(prompt).toContain('lon=139.6375・lat=35.54986・placeJa="日吉本町三丁目の代表点"')
      expect(prompt).toContain('代表点の値で、町丁目の中でも場所で違う')
      expect(prompt).toContain('住所を聞き返さない')
      expect(townContextPrompt(TOWN, REP, STATIONS, 'question', false)).toBe(prompt)
    })

    it('住所の断り方（駅の値への読み替えを断る）は入れない——円の名前が「代表点から」と言う', () => {
      expect(prompt).not.toContain('住所の地点の値ではなく')
      expect(prompt).not.toContain(addressQuestionPrompt().trim().split('\n')[0] ?? 'x')
      expect(prompt).not.toContain(MAP_POINT_LABEL_JA)
    })
  })

  describe('検索欄で町丁目を選んだ回（search）', () => {
    it('地点の節と同じ見出し・決まり（「ここ」はこの代表点）。呼び名は「日吉本町三丁目の代表点」', () => {
      const prompt = townContextPrompt(TOWN, REP, STATIONS, 'search', false)
      expect(prompt.startsWith('\n# 現在の地図の状態（重要）\n')).toBe(true)
      expect(prompt).toContain('住所の検索で町丁目「横浜市港北区日吉本町三丁目」を選んでいます')
      expect(prompt).toContain('**この代表点**を指します')
      expect(prompt).toContain('placeJa="日吉本町三丁目の代表点"')
      expect(prompt).not.toContain(MAP_POINT_LABEL_JA)
      expect(prompt).not.toContain(POINT_AREA_LINE_JA)
    })

    it('周りの値の 1 行は、見せる回だけ（地点の回と同じ決まり）', () => {
      expect(townContextPrompt(TOWN, REP, STATIONS, 'search', true)).toContain(POINT_AREA_LINE_JA)
    })
  })

  it('近くの駅が分からない（DB が読めない）ときは駅を挙げない', () => {
    const prompt = townContextPrompt(TOWN, REP, [], 'question', true)
    expect(prompt).not.toContain('近い順に')
    expect(prompt).toContain('lon=139.6375・lat=35.54986')
  })

  it('いつものプロンプトには町丁目の節が無い', () => {
    expect(buildSystemPrompt()).not.toContain('# 質問の住所')
    expect(buildSystemPrompt()).not.toContain('代表点')
  })
})

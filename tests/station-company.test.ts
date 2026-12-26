/**
 * 駅の検索の言葉から、会社名を読み分ける（`src/ai/routes/station-company.ts`・2026-12-25・
 * `docs/261001_fix_user_feedback_ui.md` §6.9.4）。
 *
 * 登録名は「東京」「大阪梅田」で会社名が入っていないので、「JR東京」「阪急梅田」と打っても駅が見つからなかった。会社の言い方は、会社・路線の
 * 指定と同じ索引で読む。ここで固定するのは：
 *
 * - 会社名は、頭（「JR東京」）・空けた後ろ（「梅田 阪急」）・括弧の中（「尼崎(阪神)」）のどこにあっても読む。残りは打ったとおりの字のまま
 * - 頭の会社名の読み方が 2 つあるときは、駅名を長く読む順に全部（「JR東海大学前」＝JR の東海大学前・JR東海の大学前）
 * - ふだんの言い方も：「阪急電車」「京都市営」「JRの新宿」、合併した会社（京成＝新京成も）、かなの会社名（「はんきゅう」）
 * - 会社名が無い・会社名だけ・市と都の名前（「名古屋市役所」「東京都庁」）は、会社名つきと読まない
 */

import { describe, expect, it } from 'vitest'
import { JR_OPERATORS, OPERATOR_ALIASES, STATION_COMPANY_WORDS } from '@/ai/routes/aliases'
import { buildNameIndex } from '@/ai/routes/match'
import { companyReadings, spokenCompanyReadings } from '@/ai/routes/station-company'
import { INDEX, LEGAL_ROUTES, LINES, OPERATORS } from './fixtures/line-catalog'

/** 読み方を「会社｜駅名」で並べる。 */
function readings(q: string): string[] {
  return companyReadings(q, INDEX).map(({ company, station }) => `${company}｜${station}`)
}

function operatorsOf(q: string): readonly string[] {
  return companyReadings(q, INDEX)[0]?.operators ?? []
}

describe('頭に付いた会社名', () => {
  it.each([
    ['JR東京', 'JR｜東京'],
    ['JR東京駅', 'JR｜東京駅'],
    ['ＪＲ東京', 'ＪＲ｜東京'],
    ['jr 東京', 'jr｜東京'],
    ['JR　東京駅', 'JR｜東京駅'],
    ['JR・東京', 'JR｜東京'],
    [' JR東京 ', 'JR｜東京'],
    ['阪急梅田', '阪急｜梅田'],
    ['阪急電鉄梅田', '阪急電鉄｜梅田'],
    ['メトロ銀座', 'メトロ｜銀座'],
    ['東京メトロ銀座', '東京メトロ｜銀座'],
    ['都営新宿', '都営｜新宿'],
    ['Osaka Metro 梅田', 'Osaka Metro｜梅田'],
    ['小田急町田', '小田急｜町田'],
    ['名鉄名古屋', '名鉄｜名古屋'],
  ])('「%s」→ %s', (q, expected) => {
    expect(readings(q)).toContain(expected)
  })

  it('会社は S12 の会社名で返す（「JR」は、一覧にある JR の全社）', () => {
    const jr = JR_OPERATORS.filter((name) => OPERATORS.some((operator) => operator.name === name))
    expect(operatorsOf('JR東京')).toEqual(jr)
    expect(operatorsOf('阪急梅田')).toEqual(['阪急電鉄'])
    expect(operatorsOf('東京メトロ銀座')).toEqual(['東京地下鉄'])
  })

  it('その会社の言い方の鍵を、全部添える（「京急電鉄 川崎」でも、駅名の「京急川崎」に会社名が入っていると分かる）', () => {
    const reading = companyReadings('京急電鉄 川崎', INDEX).at(-1)
    expect(reading).toMatchObject({ company: '京急電鉄', station: '川崎' })
    expect(reading?.nameKeys).toEqual(expect.arrayContaining(['京急', '京急電鉄', '京浜急行']))
    // 6 社の「JR」も（JR西日本の駅の「JR長瀬」に、会社名が入っていると分かるように）。ほかの会社の言い方は入れない
    const jrEast = companyReadings('JR東日本 新宿', INDEX).at(-1)
    expect(jrEast?.nameKeys).toEqual(expect.arrayContaining(['jr', 'jr東日本']))
    expect(jrEast?.nameKeys).not.toContain('jr東海')
  })

  it('その会社の言い方の読みも添える（「京急かわさき」を、京急川崎の読み〔けいきゅうかわさき〕としても探すため）', () => {
    expect(companyReadings('京急かわさき', INDEX)[0]?.spokenNames).toEqual(['けいきゅう'])
    expect(companyReadings('JR東日本 おおみや', INDEX).at(-1)?.spokenNames).toEqual([
      'じぇいあーる',
    ])
    expect(companyReadings('能勢電鉄 たき', INDEX)).toEqual([]) // 一覧に無い会社
  })

  it('会社名のすぐあとの「線」「電車」は、駅名に入れない（「京王線新宿」「阪急電車 梅田」）', () => {
    expect(readings('京王線新宿')).toEqual(['京王｜新宿'])
    expect(readings('小田急線 町田駅')).toEqual(['小田急｜町田駅'])
    expect(readings('阪急電車 梅田')).toEqual(['阪急｜梅田'])
    expect(readings('梅田 阪急電車')).toEqual(['阪急電車｜梅田'])
  })

  it('駅の検索だけで使う言い方にも、「線」「電車」が付く（「富士急行線 大月」「三島(伊豆箱根線)」「梅田 地下鉄線」）', () => {
    expect(operatorsOf('富士急行線 大月')).toEqual(['富士山麓電気鉄道'])
    expect(operatorsOf('大月 富士急行線')).toEqual(['富士山麓電気鉄道'])
    expect(readings('三島(伊豆箱根線)')).toEqual(['伊豆箱根線｜三島'])
    expect(operatorsOf('梅田 地下鉄線')).toContain('大阪市高速電気軌道')
  })

  it('「山陽線」は JR の路線で、山陽電鉄ではない（「山陽 明石」は山陽電鉄）', () => {
    const jr = ['西日本旅客鉄道', '九州旅客鉄道']
    expect(operatorsOf('姫路 山陽線')).toEqual(jr)
    // 「山陽」＋「線」とも読むと、かなの「山陽線 ひめじ」が、同じ名前とみる山陽姫路（山陽電鉄）だけになる
    expect(companyReadings('山陽線姫路', INDEX).map(({ operators }) => operators)).toEqual([jr])
    expect(operatorsOf('山陽 明石')).toEqual(['山陽電気鉄道'])
  })

  it('「JRの新宿」は、「の」を外した形でも読む（「JRのしろ」＝能代もあるので、外さない形が先）', () => {
    expect(readings('JRの新宿駅')).toEqual(['JR｜の新宿駅', 'JR｜新宿駅'])
  })

  it('街の地下鉄は、「市営地下鉄」「市営」「市地下鉄」「地下鉄」のどれでも', () => {
    const forms = ['京都市営地下鉄四条', '京都市営四条', '京都市地下鉄四条', '京都地下鉄四条']
    forms.forEach((q) =>
      expect(companyReadings(q, INDEX).at(-1)).toMatchObject({
        operators: ['京都市'],
        station: '四条',
      }),
    )
  })

  it('データの年のあとで合併した会社も、その会社の駅として探す（京成八柱＝データでは新京成・南海和泉中央＝泉北高速）', () => {
    const merged = ['京成電鉄', '新京成電鉄', '南海電気鉄道'].map((name) => ({
      name,
      stationCount: 10,
      prefectures: [],
    }))
    const index = buildNameIndex({
      lines: LINES,
      operators: [...OPERATORS, ...merged],
      legalRoutes: LEGAL_ROUTES,
    })
    expect(companyReadings('京成電鉄八柱', index)[0]?.operators).toEqual(['京成電鉄', '新京成電鉄'])
    expect(companyReadings('新京成電鉄八柱', index)[0]?.operators).toEqual(['新京成電鉄'])
    const nankai = companyReadings('南海電気鉄道和泉中央', index)[0]
    expect(nankai?.operators).toEqual(['南海電気鉄道', '泉北高速鉄道'])
  })

  it('残りは、打ったとおりの字のまま（照合の鍵の「丸ノ内」にしない）', () => {
    expect(readings('メトロ霞が関')).toEqual(['メトロ｜霞が関'])
    expect(readings('名鉄 丸の内')).toEqual(['名鉄｜丸の内'])
  })

  it('読み方が 2 つあれば、駅名を長く読む順に両方', () => {
    expect(readings('JR東海大学前')).toEqual(['JR｜東海大学前', 'JR東海｜大学前'])
    expect(readings('JR東日本東京')).toEqual(['JR｜東日本東京', 'JR東日本｜東京'])
  })
})

describe('後ろの会社名', () => {
  it.each([
    ['尼崎(阪急)', '阪急｜尼崎'],
    ['尼崎（JR）', 'JR｜尼崎'],
    ['渋谷駅 (東急)', '東急｜渋谷駅'],
    ['梅田 阪急', '阪急｜梅田'],
    ['新宿駅　京王線', '京王線｜新宿駅'],
  ])('「%s」→ %s', (q, expected) => {
    expect(readings(q)).toEqual([expected])
  })

  it('括弧の中や後ろが会社でなければ、読まない（「府中(東京都)」「東京 日本橋」）', () => {
    expect(readings('府中(東京都)')).toEqual([])
    expect(readings('東京 日本橋')).toEqual([])
    expect(readings('西鉄福岡（天神）')).toEqual([]) // 一覧に西鉄が無い
  })
})

describe('駅の検索だけで使う会社の言い方', () => {
  it('「メトロ」は、東京と大阪のどちらも（会社の指定では、東京メトロだけ）。同じ読み方を 2 回返さない', () => {
    expect(readings('メトロ梅田')).toEqual(['メトロ｜梅田'])
    expect(operatorsOf('メトロ梅田')).toEqual(['東京地下鉄', '大阪市高速電気軌道'])
  })

  it('会社の指定と両方にある言い方は、少なくとも同じ会社を指す', () => {
    const both = Object.keys(STATION_COMPANY_WORDS).filter((word) => word in OPERATOR_ALIASES)
    expect(both).toContain('メトロ')
    both.forEach((word) =>
      expect(STATION_COMPANY_WORDS[word], word).toEqual(
        expect.arrayContaining([...(OPERATOR_ALIASES[word] ?? [])]),
      ),
    )
  })

  it('市がやっていない会社の路面電車も、「市電」で読む（広島・岡山）', () => {
    expect(operatorsOf('市電 紙屋町')).toEqual(expect.arrayContaining(['広島電鉄', '岡山電気軌道']))
  })

  it('「地下鉄」「市営地下鉄」は、その全社', () => {
    expect(readings('地下鉄銀座')).toEqual(['地下鉄｜銀座'])
    expect(operatorsOf('地下鉄銀座')).toEqual(
      expect.arrayContaining(['東京地下鉄', '東京都', '大阪市高速電気軌道', '福岡市']),
    )
    expect(operatorsOf('市営地下鉄 三宮')).not.toContain('東京地下鉄')
    expect(operatorsOf('市営地下鉄 三宮')).toContain('神戸市')
  })

  it('「モノレール」「市電」も', () => {
    expect(readings('モノレール浜松町')).toEqual(['モノレール｜浜松町'])
    expect(readings('市電 谷山')).toEqual(['市電｜谷山'])
  })
})

describe('会社名もかなで打った言葉', () => {
  const spoken = (q: string): string[] =>
    spokenCompanyReadings(q, INDEX).map(({ company, station }) => `${company}｜${station}`)

  it('会社名の読みで分ける（「はんきゅううめだ」「とうきょうめとろぎんざ」「じぇいあーるとうきょう」）', () => {
    expect(spoken('はんきゅううめだ')).toEqual(['はんきゅう｜うめだ'])
    expect(spoken('とうきょうめとろぎんざ')).toEqual(['とうきょうめとろ｜ぎんざ'])
    expect(spoken('ちかてつ さっぽろ')).toEqual(['ちかてつ｜さっぽろ'])
    expect(spokenCompanyReadings('はんきゅううめだ', INDEX)[0]?.operators).toEqual(['阪急電鉄'])
  })

  it('ふつうの読み分け（companyReadings）では使わない。会社名だけ・会社名でない言葉も分けない', () => {
    expect(readings('はんきゅううめだ')).toEqual([])
    expect(spoken('はんきゅう')).toEqual([])
    expect(spoken('しんじゅく')).toEqual([])
  })
})

describe('会社名つきと読まない', () => {
  it.each(['東京', '新宿三丁目', 'しんじゅく', '', ' ', '（', '駅'])(
    '会社名が無い：「%s」',
    (q) => {
      expect(readings(q)).toEqual([])
    },
  )

  it.each(['JR', 'JR駅', 'JR驛', 'JR ', '京王線', '小田急', '地下鉄'])(
    '会社名だけ：「%s」',
    (q) => {
      expect(readings(q)).toEqual([])
    },
  )

  it('市と都の名前は、住所や施設の頭なので、会社名として読まない（S12 の会社名は「京都市」「東京都」）', () => {
    expect(OPERATORS.map(({ name }) => name)).toEqual(expect.arrayContaining(['京都市', '東京都']))
    expect(readings('京都市役所前')).toEqual([])
    expect(readings('東京都庁')).toEqual([])
    expect(readings('新宿(東京都)')).toEqual([])
    expect(readings('四条 京都市')).toEqual([])
  })
})

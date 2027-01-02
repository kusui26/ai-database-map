/**
 * まちの名前を 1 つに決める（`src/domain/transit/place.ts`・2027-01-01・PR-4）。
 *
 * チャットでは候補を選んでもらえないので、1 つに決めるか、合計を言うか、聞き返すかを、ここで決める。**推測で 1 つを選ばない**
 * （府中市は東京都にも広島県にもある）。文の中から探すときは、「市」などの付いた名前だけを読む（「島田さん」を島田市にしない）。
 */

import { describe, expect, it } from 'vitest'
import { type TransitMunicipalityListRow } from '@/db/transit'
import {
  callNameOf,
  namedPlaceIn,
  prefectureIn,
  placeNameIn,
  placeNamesIn,
  resolveAskedPlace,
  resolveTransitPlace,
  type TransitPlace,
} from '@/domain/transit/place'

let nextCode = 10_000
function town(prefecture: string, name: string, people = 1_000, one = 100) {
  nextCode += 1
  const code = String(nextCode)
  return { code, name, label: `${prefecture}${name}`, prefecture, people, one }
}

const ROWS: readonly TransitMunicipalityListRow[] = [
  town('北海道', '札幌市北区'),
  town('宮城県', '塩竈市'),
  town('東京都', '新宿区'),
  town('東京都', '北区', 300, 3),
  town('東京都', '府中市'),
  town('東京都', '西東京市'),
  town('神奈川県', '横浜市神奈川区', 2_000, 20),
  town('神奈川県', '横浜市港北区', 3_000, 30.4),
  town('神奈川県', '横浜市南区'),
  town('神奈川県', '相模原市南区'),
  town('静岡県', '静岡市清水区'),
  town('静岡県', '島田市'),
  town('静岡県', '藤枝市'),
  town('静岡県', '川根本町'),
  town('静岡県', '清水町'),
  town('埼玉県', '小川町'),
  town('長崎県', '諫早市'),
  town('熊本県', '玉東町'),
  town('滋賀県', '大津市'),
  town('三重県', '津市'),
  town('大阪府', '大阪市北区'),
  town('広島県', '府中市'),
  town('広島県', '府中町'),
  town('高知県', '高知市'),
  town('高知県', '土佐清水市'),
  town('高知県', '中土佐町'),
  town('高知県', '檮原町'),
  town('高知県', '四万十市'),
  town('高知県', '四万十町'),
]

/** 決まった先（「1 つ：…」「合計：…」「どれ：…・…」「無い」）。 */
function resolved(asked: string): string {
  return written(resolveTransitPlace(asked, ROWS))
}

function written(place: TransitPlace): string {
  switch (place.kind) {
    case 'one':
      return `1 つ：${place.row.label}${place.restJa === null ? '' : `＋${place.restJa}`}`
    case 'area':
      return `合計：${place.area.nameJa}（${place.area.municipalities.length}）`
    case 'many':
      return `どれ：${place.rows.map(({ label }) => label).join('・')}`
    case 'several':
      return `並べた：${place.rows.map(({ label }) => label).join('・')}`
    case 'near':
      return `似た名前：${place.rows.map(({ label }) => label).join('・')}`
    case 'none':
      return '無い'
  }
}

describe('名前 → まち', () => {
  it.each([
    ['土佐清水市', '1 つ：高知県土佐清水市'],
    ['土佐清水', '1 つ：高知県土佐清水市'],
    ['高知県土佐清水市', '1 つ：高知県土佐清水市'],
    ['東京都府中市', '1 つ：東京都府中市'],
    ['港北区', '1 つ：神奈川県横浜市港北区'],
    ['横浜市の港北区', '1 つ：神奈川県横浜市港北区'],
    ['津市', '1 つ：三重県津市'],
    ['清水町', '1 つ：静岡県清水町'],
    ['四万十町', '1 つ：高知県四万十町'],
  ])('%s → %s', (asked, expected) => {
    expect(resolved(asked)).toBe(expected)
  })

  it.each([
    ['府中市', 'どれ：東京都府中市・広島県府中市'],
    ['北区', 'どれ：北海道札幌市北区・東京都北区・大阪府大阪市北区'],
    ['南区', 'どれ：神奈川県横浜市南区・神奈川県相模原市南区'],
    ['四万十', 'どれ：高知県四万十市・高知県四万十町'],
  ])('同じ名前がいくつもあれば、選ばずに並べる：%s', (asked, expected) => {
    expect(resolved(asked)).toBe(expected)
  })

  it.each([
    ['横浜市', '合計：横浜市（3）'],
    ['横浜', '合計：横浜市（3）'],
    ['高知県', '合計：高知県（6）'],
    ['神奈川県', '合計：神奈川県（4）'],
    // 横浜市神奈川区より、神奈川県を先に
    ['神奈川', '合計：神奈川県（4）'],
    // 高知県より、高知市を先に
    ['高知', '1 つ：高知県高知市'],
    ['東京23区', '合計：東京 23 区（2）'],
    ['２３区', '合計：東京 23 区（2）'],
    ['東京都特別区部', '合計：東京 23 区（2）'],
  ])('政令指定都市・都道府県・23 区は合計にする：%s → %s', (asked, expected) => {
    expect(resolved(asked)).toBe(expected)
  })

  it('合計は、四捨五入する前の数を足す', () => {
    const place = resolveTransitPlace('横浜市', ROWS)
    expect(place.kind === 'area' ? [place.area.people, place.area.one] : null).toEqual([
      6_000, 150.4,
    ])
  })

  it('まちの名前に続く言葉は、地区の名前として返す', () => {
    expect(resolved('土佐清水市中浜')).toBe('1 つ：高知県土佐清水市＋中浜')
    expect(resolved('高知県土佐清水市 中浜')).toBe('1 つ：高知県土佐清水市＋中浜')
  })

  it('名前の一部だけが当たるまちは、1 つでも、そのまちとは決めない（「東町」は、玉東町のことではない）', () => {
    expect(resolved('東町')).toBe('似た名前：熊本県玉東町')
    expect(resolved('川根')).toBe('似た名前：静岡県川根本町')
    // 「〜郡」の付いた名前は、そのまちの名前そのもの
    expect(resolved('高知県高岡郡檮原町')).toBe('1 つ：高知県檮原町')
    expect(resolved('高岡郡檮原町')).toBe('1 つ：高知県檮原町')
  })

  it.each([
    ['島田市内', '1 つ：静岡県島田市'],
    ['島田市の中', '1 つ：静岡県島田市'],
    ['静岡県島田市全体', '1 つ：静岡県島田市'],
    ['横浜市内', '合計：横浜市（3）'],
    ['高知県の全体', '合計：高知県（6）'],
    // 「中」は地区の名前のことがある（15 のまちにある）
    ['島田市中', '1 つ：静岡県島田市＋中'],
  ])('まちの全部を言う終わりは、名前に入れない：%s → %s', (asked, expected) => {
    expect(resolved(asked)).toBe(expected)
  })

  it('まちを 2 つ並べた言葉は、2 つ目を地区の名前にしない', () => {
    expect(resolved('島田市と藤枝市')).toBe('並べた：静岡県島田市・静岡県藤枝市')
    expect(resolved('島田市・藤枝市・津市')).toBe('並べた：静岡県島田市・静岡県藤枝市・三重県津市')
    expect(resolved('島田市、府中市')).toBe('並べた：静岡県島田市・東京都府中市・広島県府中市')
    // 「と」で始まる、まちではない言葉は、そのまま返す（地区の名前かもしれない）
    expect(resolved('島田市とびら町')).toBe('1 つ：静岡県島田市＋とびら町')
  })

  it('字の違い（檮原・梼原・塩竈・塩釜）でも見つかる', () => {
    expect(resolved('梼原町')).toBe('1 つ：高知県檮原町')
    expect(resolved('塩釜市')).toBe('1 つ：宮城県塩竈市')
  })

  it('知らない名前・まちの名前ではない言葉・空は、見つからない', () => {
    for (const asked of ['ほげ市', 'このまち', '日本', 'うちの近所', '', '  ']) {
      expect(resolved(asked), asked).toBe('無い')
    }
  })
})

describe('まちを開いているとき', () => {
  const openTown = (label: string, districtsJa: readonly string[]) => {
    const row = ROWS.find((each) => each.label === label)
    if (row === undefined) throw new Error(`見本に無い: ${label}`)
    return { row, districtsJa }
  }
  const SHIMADA = openTown('静岡県島田市', ['東町', '川根町笹間上', '大字金谷', '中河五丁目'])
  const ISAHAYA = openTown('長崎県諫早市', ['小川町', '高来町'])
  const asked = (name: string, open: ReturnType<typeof openTown> | null) =>
    written(resolveAskedPlace(name, ROWS, open))

  it('そのまちの地区の名前なら、よその同じ名前・似た名前のまちより先に、そのまちの地区', () => {
    expect(asked('東町', SHIMADA)).toBe('1 つ：静岡県島田市＋東町')
    expect(asked('小川町', ISAHAYA)).toBe('1 つ：長崎県諫早市＋小川町')
    // 開いていなければ、まちの名前として読む
    expect(asked('小川町', null)).toBe('1 つ：埼玉県小川町')
    expect(asked('小川町', SHIMADA)).toBe('1 つ：埼玉県小川町')
  })

  it('よそのまちは、都道府県を付ければ聞ける。名前そのものなら、地区の一部より先', () => {
    expect(asked('埼玉県小川町', ISAHAYA)).toBe('1 つ：埼玉県小川町')
    expect(asked('高知', openTown('静岡県島田市', ['東高知町']))).toBe('1 つ：高知県高知市')
  })

  it('丁目を省いた地区の名前も、よそのまち（豊島区）より先', () => {
    const rows = [...ROWS, town('東京都', '豊島区')]
    const row = ROWS.find(({ label }) => label === '東京都北区')
    if (row === undefined) throw new Error('見本に無い')
    const open = { row, districtsJa: ['豊島五丁目'] }
    expect(written(resolveAskedPlace('豊島', rows, open))).toBe('1 つ：東京都北区＋豊島')
    expect(written(resolveAskedPlace('豊島区', rows, open))).toBe('1 つ：東京都豊島区')
  })

  it('地区の一部・書き方の違い（大字・丁目の数字・丁目の省略）でも、そのまちの地区', () => {
    expect(asked('川根', SHIMADA)).toBe('1 つ：静岡県島田市＋川根')
    expect(asked('金谷', SHIMADA)).toBe('1 つ：静岡県島田市＋金谷')
    expect(asked('中河５丁目', SHIMADA)).toBe('1 つ：静岡県島田市＋中河5丁目')
    expect(asked('中河', SHIMADA)).toBe('1 つ：静岡県島田市＋中河')
  })

  it('1 字の言葉（山・東）は、その名前の地区があるときだけ、地区のこと', () => {
    expect(asked('東', SHIMADA)).not.toContain('島田市＋東')
    expect(asked('上', openTown('静岡県島田市', ['上', '上町']))).toBe('1 つ：静岡県島田市＋上')
  })

  it('そのまち自身の名前・「このまち」は、そのまちの全体', () => {
    const fuchu = openTown('広島県府中市', ['府中町'])
    for (const name of ['府中市', '府中', '広島県府中市', 'このまち', 'この市', 'ここ']) {
      expect(asked(name, fuchu), name).toBe('1 つ：広島県府中市')
    }
    expect(asked('このまち', null)).toBe('無い')
    // 区を開いているとき、市の名前は市の合計
    const ward = openTown('神奈川県横浜市港北区', ['日吉'])
    expect(asked('港北区', ward)).toBe('1 つ：神奈川県横浜市港北区')
    expect(asked('横浜市', ward)).toBe('合計：横浜市（3）')
  })

  it('どちらにも当たらなければ、開いていないときと同じ', () => {
    expect(asked('ほげ町', SHIMADA)).toBe('無い')
    expect(asked('藤枝市', SHIMADA)).toBe('1 つ：静岡県藤枝市')
    expect(asked('島田市東町', SHIMADA)).toBe('1 つ：静岡県島田市＋東町')
  })
})

describe('呼び方', () => {
  const callOf = (label: string): string => {
    const row = ROWS.find((each) => each.label === label)
    if (row === undefined) throw new Error(`見本に無い: ${label}`)
    return callNameOf(row, ROWS)
  }

  it('同じ名前のまちがほかにあるときだけ、都道府県を付ける', () => {
    expect(callOf('高知県土佐清水市')).toBe('土佐清水市')
    expect(callOf('広島県府中市')).toBe('広島県府中市')
    // 東京都北区と同じ名前の区が、札幌市と大阪市にもある
    expect(callOf('東京都北区')).toBe('東京都北区')
  })

  it('呼び方で聞き直せば、同じ 1 つのまちに決まる', () => {
    for (const row of ROWS) {
      const place = resolveTransitPlace(callNameOf(row, ROWS), ROWS)
      expect(place.kind === 'one' ? place.row.code : place.kind, row.label).toBe(row.code)
    }
  })
})

describe('文の中の名前', () => {
  it('いちばん長い名前を読む', () => {
    expect(placeNameIn('東京都府中市で、バスが 1 路線だけの地区は？', ROWS)).toBe('東京都府中市')
    expect(placeNameIn('大津市はどう？', ROWS)).toBe('大津市')
    expect(placeNameIn('横浜市港北区の一覧', ROWS)).toBe('横浜市港北区')
  })

  it('いくつでも読む。長い名前の一部は、別のまちとして数えない', () => {
    expect(placeNamesIn('横浜市港北区と土佐清水市を比べて', ROWS)).toEqual([
      '横浜市港北区',
      '土佐清水市',
    ])
    expect(placeNamesIn('静岡県島田市の候補', ROWS)).toEqual(['静岡県島田市'])
    expect(placeNamesIn('静岡県の島田市の候補', ROWS)).toEqual(['静岡県島田市'])
    expect(placeNamesIn('大津市と津市', ROWS)).toEqual(['大津市', '津市'])
    expect(placeNamesIn('このまちの一覧', ROWS)).toEqual([])
  })

  it('ひらがなで始まる名前は、前の言葉の続きなら読まない（「1 万人くらいの町」は、いの町ではない）', () => {
    const rows = [...ROWS, town('高知県', 'いの町')]
    for (const text of ['人口1万人くらいの町は？', '同じぐらいの町', 'きれいの町']) {
      expect(placeNamesIn(text, rows), text).toEqual([])
    }
    for (const text of [
      'いの町は？',
      '高知のいの町は？',
      '隣はいの町です',
      '高知県いの町',
      '「いの町」',
    ]) {
      expect(placeNamesIn(text, rows).at(-1), text).toContain('いの町')
    }
  })

  it('人の名前や、「市」の付かない言葉は読まない', () => {
    for (const text of ['島田さんの町は？', 'この市町村は？', '清水の舞台', '国の一覧表は？']) {
      expect(placeNameIn(text, ROWS), text).toBeNull()
    }
  })

  it('文の中の都道府県を、短い名前でも読む。人の名前や、ほかの名前の一部は読まない', () => {
    const shizuoka = ROWS.filter(({ prefecture }) => prefecture === '静岡県')
    const rows = [...shizuoka, ...shizuoka.map((each) => ({ ...each, prefecture: '京都府' }))]
    expect(prefectureIn('うちは静岡なんですが、どこを見ればいい？', rows)).toBe('静岡県')
    expect(prefectureIn('静岡県はどう？', rows)).toBe('静岡県')
    expect(prefectureIn('京都だと？', rows)).toBe('京都府')
    for (const text of ['静岡さんの町は？', '静岡市は？', '東京都は？', 'どこの県が多い？']) {
      expect(prefectureIn(text, rows), text).toBeNull()
    }
  })

  it('名前だけのような短い質問では、「市」を省いた名前も読む', () => {
    expect(namedPlaceIn('横浜は？', ROWS)).toBe('横浜')
    expect(namedPlaceIn('島田だと？', ROWS)).toBe('島田')
    expect(namedPlaceIn('島田さんの家の近くのバスは何本来ますか', ROWS)).toBeNull()
    expect(namedPlaceIn('日曜は？', ROWS)).toBeNull()
    // 終わりの文だけが、名前だけの質問
    expect(namedPlaceIn('県別にしたらどこが上位ですか。横浜は？', ROWS)).toBe('横浜')
    expect(namedPlaceIn('ここは分かった。日曜は？', ROWS)).toBeNull()
    expect(namedPlaceIn('川根は？', ROWS)).toBeNull()
  })
})

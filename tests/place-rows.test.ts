/**
 * 検索欄の一覧の行（2026-12-25・`docs/261001_fix_user_feedback_ui.md` §6.9.3）。Enter で開くのは、いちばん上の行——ふだんの地図では、駅が
 * あれば駅、無ければ町丁目。バスの画面（2026-12-31）では、市区町村も出る。実際に打って Enter を押す確かめは
 * `tests/ui.place-search.smoke.py` と `tests/ui.bus.smoke.py`。
 */

import { describe, expect, it } from 'vitest'
import {
  groupsInOrder,
  isMunicipalityValue,
  NO_ROWS,
  type PlaceRows,
  rowValue,
  settledMunicipalities,
} from '@/components/search/placeRows'
import { isListKey } from '@/components/search/useHeldEnter'
import { namedMunicipalities } from '@/components/search/useMunicipalities'
import { municipalitiesMatching, type NamedMunicipality } from '@/domain/transit/municipality-match'
import { type StationSummary } from '@/shared/api'
import { type Town } from '@/shared/town'
import { type TransitPlaces } from '@/shared/transit-map'

function station(grp: string): StationSummary {
  return {
    grp,
    stationName: grp,
    label: grp,
    prefecture: '千葉県',
    lon: 140,
    lat: 35.7,
    paxLatest: null,
  }
}

function town(code: string): Town {
  return {
    code,
    nameJa: '本町一丁目',
    municipalityJa: '船橋市',
    prefectureJa: '千葉県',
    lon: 140,
    lat: 35.7,
  }
}

const FUNABASHI = station('船橋#0')
const NISHI_FUNABASHI = station('西船橋#0')
const HONCHO = town('122040010001')

describe('一覧を操作するキー（行を開く Enter・閉じる Escape）', () => {
  const ENTER = { key: 'Enter', keyCode: 13, nativeEvent: { isComposing: false } }
  const ESCAPE = { key: 'Escape', keyCode: 27, nativeEvent: { isComposing: false } }

  it('ふつうに押したキーだけ。かな漢字変換の確定・取り消し（どちらの知らせ方でも）と、ほかのキーは違う', () => {
    expect(isListKey('Enter', ENTER)).toBe(true)
    expect(isListKey('Escape', ESCAPE)).toBe(true)
    expect(isListKey('Enter', { ...ENTER, nativeEvent: { isComposing: true } })).toBe(false)
    expect(isListKey('Escape', { ...ESCAPE, nativeEvent: { isComposing: true } })).toBe(false)
    expect(isListKey('Enter', { ...ENTER, keyCode: 229 })).toBe(false)
    expect(isListKey('Escape', { ...ESCAPE, keyCode: 229 })).toBe(false)
    expect(isListKey('Enter', ESCAPE)).toBe(false)
    expect(isListKey('Enter', { ...ENTER, key: 'a', keyCode: 65 })).toBe(false)
  })
})

/** 一覧の見え方：見出しと、行の値。 */
const shown = (query: string, rows: PlaceRows, municipalities: readonly NamedMunicipality[] = []) =>
  groupsInOrder(query, rows, municipalities).map((group) => ({
    headingJa: group.headingJa,
    values: group.rows.map(rowValue),
  }))

describe('ふだんの地図の一覧', () => {
  it('駅のあとに町丁目が続く（先頭は、答えの先頭の駅）', () => {
    const rows = { stations: [FUNABASHI, NISHI_FUNABASHI], towns: [HONCHO] }
    expect(shown('船橋', rows)).toEqual([
      { headingJa: '駅', values: ['station:船橋#0', 'station:西船橋#0'] },
      { headingJa: '住所（町丁目）', values: ['town:122040010001'] },
    ])
  })

  it('打った言葉ぴったりの駅があっても、駅は 1 つのまとまり（市区町村を出さないので、分けない）', () => {
    const rows = { stations: [station('船橋'), station('西船橋')], towns: [] }
    expect(shown('船橋', rows)).toEqual([
      { headingJa: '駅', values: ['station:船橋', 'station:西船橋'] },
    ])
  })

  it('駅が無ければ、先頭の町丁目から。どちらも無ければ、まとまりも無い', () => {
    const towns = [HONCHO, town('122040010002')]
    expect(shown('本町', { stations: [], towns })).toEqual([
      { headingJa: '住所（町丁目）', values: ['town:122040010001', 'town:122040010002'] },
    ])
    expect(shown('船橋', NO_ROWS)).toEqual([])
  })
})

describe('バスの画面の、市区町村の行（2026-12-31）', () => {
  const places: TransitPlaces = {
    takenOn: '2026-12-27',
    municipalities: {
      '22209': ['静岡県', '島田市', 138.17, 34.83, 92],
      '14109': ['神奈川県', '横浜市港北区', 139.64, 35.55, 369],
      '02406': ['青森県', '横浜町', 141.25, 41.08, 4],
      '13101': ['東京都', '千代田区', 139.75, 35.69, 67],
    },
    closedStations: [],
  }
  const all = namedMunicipalities(places)
  /** 打った言葉と、駅の答え → 一覧（まちは、手元の一覧から引く）。 */
  const listed = (query: string, stations: readonly StationSummary[]) =>
    shown(query, { stations, towns: [HONCHO] }, municipalitiesMatching(query, all))
  const TOWNS = { headingJa: '住所（町丁目）', values: ['town:122040010001'] }

  it('市区町村の名前を打てば、駅より上（省いても・区だけでも）', () => {
    for (const query of ['島田', '島田市', ' 島田 ', '静岡県島田市'])
      expect(listed(query, [station('島田')])).toEqual([
        { headingJa: '市区町村（バスの地図）', values: ['municipality:22209'] },
        { headingJa: '駅', values: ['station:島田'] },
        TOWNS,
      ])
    expect(listed('港北', [station('港北')])[0]?.values).toEqual(['municipality:14109'])
  })

  it('打った言葉が駅の名前そのもので、まちの名前の途中が当たっただけなら、その駅だけを上に置く（「東京」で千代田区を開かない）', () => {
    const tokyo = [station('東京'), station('東京テレポート')]
    // 打った言葉は、空白や全角をそろえてから比べる
    for (const query of ['東京', ' 東京　'])
      expect(listed(query, tokyo)).toEqual([
        { headingJa: '駅', values: ['station:東京'] },
        { headingJa: '市区町村（バスの地図）', values: ['municipality:13101'] },
        { headingJa: 'ほかの駅', values: ['station:東京テレポート'] },
        TOWNS,
      ])
    // 「横浜」は 18 の区をまとめた市の名前（どの区かは言っていない）。青森県の横浜町は、横浜市の区のあと
    expect(listed('横浜', [station('横浜')])).toEqual([
      { headingJa: '駅', values: ['station:横浜'] },
      {
        headingJa: '市区町村（バスの地図）',
        values: ['municipality:14109', 'municipality:02406'],
      },
      TOWNS,
    ])
  })

  it('同じ名前の駅が無ければ、まちが上（「横浜市」「東」）', () => {
    expect(listed('横浜市', [station('横浜')])[0]?.values).toEqual(['municipality:14109'])
    expect(listed('東', [station('東京')]).map(({ headingJa }) => headingJa)).toEqual([
      '市区町村（バスの地図）',
      '駅',
      '住所（町丁目）',
    ])
  })

  it('当たるまちが無ければ、ふだんの地図と同じ', () => {
    expect(listed('亀有', [station('亀有')])).toEqual([
      { headingJa: '駅', values: ['station:亀有'] },
      TOWNS,
    ])
  })

  it('駅の答えを待っているあいだは、いちばん上に決まっているまちだけを出す（あとから下へ動かさない）', () => {
    const waiting = (query: string) =>
      settledMunicipalities(query, municipalitiesMatching(query, all), true).map(({ code }) => code)
    expect(waiting('島田')).toEqual(['22209'])
    expect(waiting('横浜')).toEqual([])
    expect(waiting('東京')).toEqual([])
    expect(waiting('亀有')).toEqual([])
    const yokohama = municipalitiesMatching('横浜', all)
    expect(settledMunicipalities('横浜', yokohama, false)).toEqual(yokohama)
  })

  it('行の値は、市区町村・駅・町丁目で重ならない。市区町村のものだけを見分ける', () => {
    const code = '122040010001'
    const [municipality] = all
    if (municipality === undefined) throw new Error('見本のまちが無い')
    const values = [
      rowValue({ kind: 'municipality', municipality: { ...municipality, code } }),
      rowValue({ kind: 'station', station: station(code) }),
      rowValue({ kind: 'town', town: town(code) }),
    ]
    expect(new Set(values).size).toBe(3)
    expect(values.map(isMunicipalityValue)).toEqual([true, false, false])
  })

  it('手元の一覧を、共通 API と同じ比べ方で引く（「市」を省く・区だけ・都道府県つき）', () => {
    const found = (query: string) => municipalitiesMatching(query, all).map(({ code }) => code)
    expect(found('島田')).toEqual(['22209'])
    expect(found('静岡県島田市')).toEqual(['22209'])
    expect(found('港北区')).toEqual(['14109'])
    expect(found('横浜')).toEqual(['14109', '02406'])
    expect(found('亀有')).toEqual([])
    expect(found('')).toEqual([])
  })
})

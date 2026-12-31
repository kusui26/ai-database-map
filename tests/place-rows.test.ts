/**
 * 検索欄の一覧の行（2026-12-25・`docs/261001_fix_user_feedback_ui.md` §6.9.3）。Enter で開くのは、いちばん上の行——駅があれば駅、
 * 無ければ町丁目。実際に打って Enter を押す確かめは `tests/ui.place-search.smoke.py`。
 */

import { describe, expect, it } from 'vitest'
import {
  firstRow,
  municipalityRow,
  NO_ROWS,
  stationRow,
  townRow,
} from '@/components/search/placeRows'
import { isListKey } from '@/components/search/useHeldEnter'
import { namedMunicipalities } from '@/components/search/useMunicipalities'
import { municipalitiesMatching } from '@/domain/transit/municipality-match'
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

describe('いちばん上の行', () => {
  it('駅と町丁目があれば、先頭の駅', () => {
    const rows = { stations: [FUNABASHI, NISHI_FUNABASHI], towns: [HONCHO] }
    expect(firstRow(rows)).toBe('station:船橋#0')
  })

  it('駅が無ければ、先頭の町丁目。どちらも無ければ空', () => {
    expect(firstRow({ stations: [], towns: [HONCHO, town('122040010002')] })).toBe(
      'town:122040010001',
    )
    expect(firstRow(NO_ROWS)).toBe('')
  })

  it('行の値は、駅と町丁目で重ならない', () => {
    expect(stationRow(station('1'))).not.toBe(townRow(town('1')))
  })
})

describe('バスの画面の、市区町村の行（2026-12-31）', () => {
  const places: TransitPlaces = {
    takenOn: '2026-12-27',
    municipalities: {
      '22209': ['静岡県', '島田市', 138.17, 34.83, 92],
      '14109': ['神奈川県', '横浜市港北区', 139.64, 35.55, 369],
    },
    closedStations: [],
  }

  it('市区町村があれば、駅より上。無ければ、いままでどおり駅が先頭', () => {
    const rows = { stations: [FUNABASHI], towns: [HONCHO] }
    expect(firstRow(rows, [{ code: '22209' }])).toBe(municipalityRow({ code: '22209' }))
    expect(firstRow(rows, [])).toBe(stationRow(FUNABASHI))
    expect(firstRow(rows)).toBe(stationRow(FUNABASHI))
  })

  it('市区町村・駅・町丁目の行の値は、どれも別（同じ番号でも取り違えない）', () => {
    const code = '122040010001'
    const values = [municipalityRow({ code }), stationRow(station(code)), townRow(town(code))]
    expect(new Set(values).size).toBe(3)
  })

  it('手元の一覧を、共通 API と同じ比べ方で引く（「市」を省く・区だけ・都道府県つき）', () => {
    const all = namedMunicipalities(places)
    const found = (query: string) => municipalitiesMatching(query, all).map(({ code }) => code)
    expect(found('島田')).toEqual(['22209'])
    expect(found('静岡県島田市')).toEqual(['22209'])
    expect(found('港北区')).toEqual(['14109'])
    expect(found('横浜')).toEqual(['14109'])
    expect(found('亀有')).toEqual([])
    expect(found('')).toEqual([])
  })
})

/**
 * 避難場所の一覧の注記「この一覧に◯◯の場所は入っていません」を、本当に 1 つも無いときだけ出す（2026-12-25・
 * `docs/260824_flood.md` §10.3）。
 *
 * 横浜市保土ケ谷区で聞くと、区内の避難場所を並べながら「横浜市 保土ケ谷区の場所は入っていません」と書いていた。気象庁の表の区の名前に
 * 空白があり、住所（「神奈川県横浜市保土ケ谷区…」）に含まれないため、政令市の区ではいつも出ていた。ここで固定するのは：
 *
 * - 登録は市区町村ごと（政令市は区ではなく市）。同じ市の場所が半径の中に 1 つでもあれば、注記を出さない
 * - 名前の一部が重なる隣の市（大阪市と東大阪市）・隣の町だけのときは、注記を出す
 * - 半径の中の**全部**で見る（調べる 300 件や、表に出す 5 件ではなく）。半径の外の場所は数えない
 *
 * 住所は国土地理院の一覧（2026-12-25 取得）のまま。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  HAZARD_AREA_UNKNOWN,
  outOfMunicipalityNotesJa,
  type EvacuationCandidate,
} from '@/domain/hazard/evacuation'
import { type EvacuationDisasterKey } from '@/shared/evacuation'
import { jmaAreaTable, jmaMunicipality } from '@/shared/jma'

const readings = vi.hoisted(() => ({ meshReadings: vi.fn(), areaTileReadings: vi.fn() }))
vi.mock('@/lib/hazard/readings', () => readings)

const { evacuationSitesAt } = await import('@/lib/hazard/evacuation-source')

function at(addressJa: string): EvacuationCandidate {
  return {
    nameJa: '場所',
    addressJa,
    lon: 139.6,
    lat: 35.4,
    remarksJa: null,
    disastersJa: ['洪水'],
    hazardArea: HAZARD_AREA_UNKNOWN,
    elevationM: null,
  }
}

/** 市区町村コードと、半径の中の住所 → 注記。 */
function notesOf(
  code: string,
  addresses: readonly string[],
  disaster: EvacuationDisasterKey = 'flood',
): readonly string[] {
  return outOfMunicipalityNotesJa(jmaMunicipality(code) ?? null, disaster, addresses.map(at))
}

describe('注記を出さない（その市区町村の場所がある）', () => {
  it.each([
    ['横浜市保土ケ谷区（区の名前に空白がある）', '14106', '神奈川県横浜市保土ケ谷区釜台町22-1'],
    // 住所の「塚」は、気象庁の表と違う文字（U+FA10）
    ['横浜市戸塚区（字の形が違う）', '14110', '神奈川県横浜市戸塚区下倉田町950'],
    ['仙台市青葉区（あるのは同じ市の宮城野区だけ）', '04101', '宮城県仙台市宮城野区栄3-12-1'],
    ['愛知県豊田市（都道府県のあとに全角の空白）', '23211', '愛知県　豊田市幸海町下御堂下切14-1'],
    ['宮城県利府町（都道府県を 2 回書いた住所）', '04406', '宮城県宮城県利府町加瀬字亀島地内外'],
    ['京都府精華町（郡を入れて書いた住所）', '26366', '京都府相楽郡精華町下狛神ノ木8'],
    ['東京都千代田区（区がそのまま市区町村）', '13101', '東京都千代田区外神田1-1-1'],
  ])('%s', (_whyJa, code, addressJa) => {
    expect(notesOf(code, ['東京都足立区千住1-1', addressJa])).toEqual([])
  })

  it('気象庁の表の全部の市区町村で、住所にその名前があれば出さない（区の名前の空白に左右されない）', () => {
    const wrong = Object.entries(jmaAreaTable.municipalities).filter(
      ([code, { prefectureJa, nameJa }]) =>
        notesOf(code, [`${prefectureJa}${nameJa.replace(/\s/g, '')}1-1`]).length > 0,
    )
    expect(wrong).toEqual([])
  })
})

describe('注記を出す（その市区町村の場所が 1 つも無い）', () => {
  it('隣の町の場所だけ（熱海市の土砂災害）→ 熱海市の場所は入っていないと書く', () => {
    expect(notesOf('22205', ['神奈川県湯河原町吉浜1300'], 'landslide')).toEqual([
      'この一覧に**熱海市の場所は入っていません**（崖崩れ・土石流・地滑り向けの登録が国土地理院のデータに無い可能性があります）。熱海市のハザードマップ・避難情報を必ず確認してください。',
    ])
  })

  it('名前の一部が重なる隣の市だけ（大阪市と東大阪市）→ 市の名前で書く（区と空白は書かない）', () => {
    expect(
      notesOf('27118', ['大阪府東大阪市旭町2-4', '大阪府東大阪市衣摺2-4'], 'landslide'),
    ).toEqual([
      expect.stringMatching(/^この一覧に\*\*大阪市の場所は入っていません\*\*（.*）。大阪市の/),
    ])
  })

  it('東京 23 区は、区の名前で書く（葛飾区は登録が 1 件も無い）', () => {
    expect(notesOf('13122', ['千葉県松戸市旭町1-150', '埼玉県八潮市大字西袋625-1'])).toEqual([
      expect.stringContaining('**葛飾区の場所は入っていません**'),
    ])
  })

  it('半径の中に 1 つも無くても出す。市区町村が分からなければ出さない', () => {
    expect(notesOf('14106', [])).toEqual([
      expect.stringContaining('**横浜市の場所は入っていません**'),
    ])
    expect(outOfMunicipalityNotesJa(null, 'flood', [])).toEqual([])
  })
})

describe('一覧の応答（逆ジオコーダとタイルは差し替え）', () => {
  /** 横浜市保土ケ谷区のあたり。取得の結果はプロセスの中に残るので、テストごとに災害の種別（＝タイル）を替える。 */
  const ORIGIN = { lon: 139.6, lat: 35.45 }
  const ORIGIN_TILE = '/10/909/404.geojson'
  const METRES_PER_LAT_DEGREE = 111_000

  type Place = { readonly name: string; readonly address: string; readonly northM: number }

  function feature({ name, address, northM }: Place) {
    const lat = ORIGIN.lat + northM / METRES_PER_LAT_DEGREE
    return {
      geometry: { type: 'Point', coordinates: [ORIGIN.lon, lat] },
      properties: { name, address, remarks: '', disaster1: 1, disaster2: 1, disaster4: 1 },
    }
  }

  /** `code` が無ければ、逆ジオコーダは失敗する。 */
  function stubUpstream(places: readonly Place[], code: string | null): void {
    const json = (body: unknown): Response =>
      new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = String(input)
        if (url.includes('LonLatToAddress')) {
          if (code === null) throw new TypeError('つながらない')
          return json({ results: { muniCd: code } })
        }
        // 半径の円は何枚かのタイルにかかる。起点の載る 1 枚だけに入れる（ほかは、その範囲に場所が無い）
        return json({ features: url.endsWith(ORIGIN_TILE) ? places.map(feature) : [] })
      }),
    )
  }

  const OWN: Place = { name: '自区', address: '神奈川県横浜市保土ケ谷区岩井町307', northM: 400 }
  const NEIGHBOUR: Place = { name: '隣市', address: '神奈川県川崎市幸区南幸町1-1', northM: 200 }
  const missing = (notes: readonly string[]) =>
    notes.filter((note) => note.includes('入っていません'))

  beforeEach(() => {
    readings.meshReadings.mockResolvedValue({ mesh: [], elevationM: null, noteJa: null })
    readings.areaTileReadings.mockResolvedValue({
      readings: [],
      absentButCovered: false,
      noteJa: null,
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('区内の場所を並べながら「入っていません」と書かない（横浜市保土ケ谷区）', async () => {
    stubUpstream([OWN, NEIGHBOUR], '14106')
    const result = await evacuationSitesAt({ ...ORIGIN, disaster: 'flood' })
    expect(result.sites.map((site) => site.nameJa)).toEqual(['隣市', '自区'])
    expect(missing(result.notesJa)).toEqual([])
  })

  it('調べるのは近い 300 件でも、半径の中に区内の場所があれば書かない。半径の外にしか無ければ書く', async () => {
    const crowd = Array.from({ length: 300 }, (_, i): Place => ({ ...NEIGHBOUR, name: `隣市${i}` }))
    stubUpstream([...crowd, { ...OWN, northM: 1500 }], '14106')
    const near = await evacuationSitesAt({ ...ORIGIN, disaster: 'landslide', radiusM: 2000 })
    expect(near.notesJa).toContainEqual(
      expect.stringContaining('近い 300 件だけを調べました（1 件'),
    )
    expect(readings.meshReadings).toHaveBeenCalledTimes(300)
    expect(missing(near.notesJa)).toEqual([])
    const narrow = await evacuationSitesAt({ ...ORIGIN, disaster: 'landslide', radiusM: 1000 })
    expect(missing(narrow.notesJa)).toEqual([
      expect.stringContaining('**横浜市の場所は入っていません**'),
    ])
  })

  it('市区町村を引けないときは、入っているともいないとも書かない', async () => {
    stubUpstream([NEIGHBOUR], null)
    const result = await evacuationSitesAt({ lon: 139.601, lat: 35.451, disaster: 'earthquake' })
    expect(result.sites).toHaveLength(1)
    expect(missing(result.notesJa)).toEqual([])
  })
})

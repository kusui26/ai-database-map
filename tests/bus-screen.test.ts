/**
 * バスの画面（`/bus`）の札を、描いた HTML で確かめる（2026-12-31・PR-3）。動き・地図・携帯は `tests/ui.bus.smoke.py`。
 *
 * - 数と文は共通 API のもの。大きな数のそばに、分母（人口の何 %）と「廃止の予定という意味ではありません」がある
 * - 0 人のまちは大きな「0 人」を出さず、わけの文にする。バス停のデータがほとんど無いまちは、数より先に言う
 * - 国の一覧表の行は、届けのあるまちだけ。公共交通オープンデータの断りは、畳んだ外にも 1 行ある
 * - 言葉の決まり：乗っている人・廃止・「足が無い」と読める言葉を、画面にも書かない
 */

import { readdirSync, readFileSync } from 'node:fs'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { BusSkeleton } from '@/components/transit/BusSkeleton'
import { DistrictSection } from '@/components/transit/DistrictSection'
import { DistrictTable, onlyOperatorOf } from '@/components/transit/DistrictTable'
import { MunicipalityMapLegend, NationMapLegend } from '@/components/transit/MapLegend'
import { MunicipalityBody } from '@/components/transit/MunicipalityCard'
import { MunicipalityHeader } from '@/components/transit/MunicipalityHeader'
import { EXAMPLE_MUNICIPALITIES } from '@/components/transit/MunicipalitySearch'
import {
  BUS_QUESTION_JA,
  NationFigures,
  NOT_ABOLITION_JA,
} from '@/components/transit/NationFigures'
import { busScreenOf, type OpenThings } from '@/components/transit/useBusScreen'
import { municipalityOf } from '@/domain/transit/municipality'
import { nationOf } from '@/domain/transit/nation'
import { CONTACT_EMAIL } from '@/shared/contact'
import { TRANSIT_CLASSES } from '@/shared/transit'
import { SHARE_STEPS, TRANSIT_PLACES_PATH, transitPlacesSchema } from '@/shared/transit-map'
import { overviewRow, townDistrict, townLine, townRow } from './fixtures/transit'

/** 札の文字（タグを外し、続く空白を 1 つにする）。 */
function textOf(element: ReactElement): string {
  return renderToStaticMarkup(element)
    .replaceAll(/<[^>]+>/g, ' ')
    .replaceAll('&quot;', '"')
    .replaceAll(/\s+/g, ' ')
}

const body = (row = townRow()) =>
  createElement(MunicipalityBody, {
    municipality: municipalityOf(row),
    onShowMap: () => undefined,
  })

/** 0 人のまち（駅の近くと、バス停の見つからない場所だけ）。 */
const zeroRow = (zero: 'served' | 'other', rail: number, none: number) =>
  townRow({
    zero,
    byClass: { rail, many: 0, booked: 0, one: 0, none },
    people: rail + none,
    oneByYear: townRow().oneByYear.map((year) => ({ ...year, people: 0, people75: 0 })),
    districts: [],
  })

describe('全国の札', () => {
  const nation = nationOf(overviewRow())

  it('問い → 数 → 分母と断り、の順に並ぶ', () => {
    const text = textOf(createElement(NationFigures, { nation, errorJa: null }))
    const order = [...BUS_QUESTION_JA, '約 1,100 万人', '人口の 9%', NOT_ABOLITION_JA]
    const places = order.map((part) => text.indexOf(part))
    expect(places.every((place) => place >= 0)).toBe(true)
    expect(places).toEqual([...places].sort((a, b) => a - b))
  })

  it('数が届くまでも、読めなかったときも、問いは出す。届かない数を 0 と書かない', () => {
    const waiting = textOf(createElement(NationFigures, { nation: undefined, errorJa: null }))
    const failed = textOf(
      createElement(NationFigures, { nation: undefined, errorJa: '取得できませんでした' }),
    )
    expect(waiting).toContain(BUS_QUESTION_JA[1])
    expect(waiting).toContain('数えています…')
    expect(failed).toContain('取得できませんでした')
    expect(failed).not.toContain('数えています')
    expect(`${waiting}${failed}`).not.toMatch(/\d+ 人/)
  })

  it('はじめの HTML（サーバで描く形）にも、問いと数が入る。読めなかったときも落ちない', () => {
    expect(textOf(createElement(BusSkeleton, { nation }))).toContain('約 1,100 万人')
    expect(textOf(createElement(BusSkeleton, { nation: null }))).toContain(BUS_QUESTION_JA[0])
  })
})

describe('まちの札', () => {
  it('1 路線だけの人・人口の割合・75 歳以上・2050 年・断り', () => {
    const text = textOf(body())
    expect(text).toContain('バスが 1 路線だけの場所に住む人')
    expect(text).toContain('1,303 人')
    expect(text).toContain('人口の 12%')
    expect(text).toContain('うち 75 歳以上は 31% 。2050 年の推計は 652 人 。')
    expect(text).toContain(NOT_ABOLITION_JA)
  })

  it('見出し：まちの名前・都道府県・人口・来る路線の数。待っているあいだと、開けなかったときは、そう言う', () => {
    const header = (over: Partial<Parameters<typeof MunicipalityHeader>[0]>) =>
      textOf(
        createElement(MunicipalityHeader, {
          municipality: undefined,
          failed: false,
          searching: false,
          onSearch: () => undefined,
          onClose: () => undefined,
          ...over,
        }),
      )
    const town = municipalityOf(townRow())
    expect(header({ municipality: town })).toContain(
      `高知県・人口 10,962 人（2025 年推計）・バス全 ${town.lines.length} 路線`,
    )
    expect(header({})).toContain('読み込み中…')
    expect(header({ failed: true })).toContain('まちを開けませんでした')
    const noBus = municipalityOf(townRow({ lines: [], districts: [] }))
    expect(header({ municipality: noBus })).toContain('バスの路線は見つからない')
  })

  it('時刻表の無い路線があるときだけ、2022 年度の国のデータだと言う', () => {
    const note = '時刻表の無い路線は、2022 年度の国のデータで数えています。'
    const [line, district] = [townLine(), townDistrict({ lineId: townLine().id })]
    const national = townLine({ id: 'ffffffffff', source: 'national' })
    const row = (lines: (typeof line)[]) => townRow({ lines, timedLines: 1, districts: [district] })
    expect(textOf(body(row([line, national])))).toContain(note)
    expect(textOf(body(row([line])))).not.toContain(note)
  })

  it('内訳は、地図に出ている分け方だけ（無いものを「0 人」と書かない）。交通カバー率を添える', () => {
    const { one } = townRow().cells
    const all = { rail: one, many: one, booked: one, one, none: one }
    const text = textOf(body(townRow({ cells: all })))
    for (const { labelJa } of TRANSIT_CLASSES) expect(text).toContain(labelJa)
    expect(text).toMatch(/住む人は 60% （交通カバー率）/)
    const some = textOf(body(townRow({ cells: { ...all, booked: [] } })))
    expect(some).not.toContain('予約制の乗り物か定期船がある')
    expect(some).toContain('歩いて行けるバス停が見つからない')
  })

  it.each([
    ['served', zeroRow('served', 9_900, 100), '駅か、2 路線以上のバスまで歩けます'],
    ['other', zeroRow('other', 1_000, 9_000), '歩いて行けるバス停が見つからない場所に'],
  ] as const)('0 人のまち（%s）：大きな数を出さず、わけを言う', (_zero, row, reason) => {
    const text = textOf(body(row))
    expect(text).toContain('バスが 1 路線だけの場所は見つかりませんでした。')
    expect(text).toContain(reason)
    expect(text).not.toContain('バスが 1 路線だけの場所に住む人')
    expect(text).not.toContain('バスが 1 路線だけの地区')
  })

  it('バス停のデータがほとんど無いまちは、数より先に言う', () => {
    const text = textOf(body(townRow({ fewStops: true })))
    const notice = text.indexOf('このまちのバス停がほとんどありません')
    expect(notice).toBeGreaterThanOrEqual(0)
    expect(notice).toBeLessThan(text.indexOf('人口の'))
  })

  it('国の一覧表の行は、どちらかの地区があるまちだけ（0 と届けたまちには出さない）', () => {
    const official = townRow().official
    if (official === null) throw new Error('見本に国の一覧表の行が無い')
    const listed = townRow({ official: { ...official, gapAreas: 0, watchAreas: 1 } })
    const zero = townRow({ official: { ...official, gapAreas: 0, watchAreas: 0 } })
    expect(textOf(body(listed))).toContain('リストアップ一覧表（2026 年 5 月 15 日集計）では')
    expect(textOf(body(zero))).not.toContain('日集計）では')
  })

  it('公共交通オープンデータの断りは畳んだ外にも 1 行。全文と問い合わせ先のリンクは、開いた中にある', () => {
    const html = renderToStaticMarkup(body())
    const [outside = '', inside = ''] = html.split('<details')
    expect(outside).toContain('公共交通オープンデータセンターなどから取得')
    expect(outside).toContain('正確・完全とは限りません')
    expect(inside).toContain('公共交通事業者への直接の問合せは行わないでください')
    expect(inside).toContain(`href="mailto:${CONTACT_EMAIL}"`)
    expect(inside.split(CONTACT_EMAIL).length - 1).toBe(2) // リンク先と、見える文字
  })
})

describe('地区の一覧', () => {
  const [a, b] = [townLine(), townLine({ id: 'ffffffffff', operator: '宿毛市', name: '環状線' })]
  const townOf = (lines: readonly (typeof a)[]) =>
    municipalityOf(
      townRow({
        lines: [...new Set(lines)],
        districts: lines.map((line, index) =>
          townDistrict({ lineId: line.id, district: `地区${index}`, people: 100 - index }),
        ),
      }),
    )
  const rowsOf = (lines: readonly (typeof a)[]) => townOf(lines).districts
  const table = (lines: readonly (typeof a)[], order: 'people' | 'trips' = 'people') =>
    renderToStaticMarkup(
      createElement(DistrictTable, {
        districts: rowsOf(lines),
        withOperator: onlyOperatorOf(rowsOf(lines)) === null,
        order,
        onOrder: () => undefined,
        selected: '地区0',
        onSelect: () => undefined,
      }),
    )

  it('会社が 1 つだけなら行に書かず（見出しに出す）、2 つ以上なら行ごとに書く', () => {
    expect(onlyOperatorOf(rowsOf([a]))).toBe(a.operator)
    expect(table([a])).not.toContain(`>${a.operator}<`)
    expect(onlyOperatorOf(rowsOf([a, b]))).toBeNull()
    expect(table([a, b])).toContain('>宿毛市<')
  })

  it('はじめの 8 地区がどれも同じ会社でも、隠れている地区に別の会社があれば、行ごとに会社の名前を書く', () => {
    const section = (lines: readonly (typeof a)[]) =>
      textOf(
        createElement(DistrictSection, { municipality: townOf(lines), onShowMap: () => undefined }),
      )
    const eight = Array.from({ length: 8 }, () => a)
    const mixed = section([...eight, b])
    expect(mixed).toContain('9 地区をすべて見る')
    expect(mixed).not.toContain('運行はどれも')
    expect(mixed.split(a.operator).length - 1).toBeGreaterThanOrEqual(8)
    const same = section([...eight, a])
    expect(same).toContain(`運行はどれも${a.operator}`)
  })

  it('並べ替えの向きを、読み上げにも伝える（本数だけは少ない順）', () => {
    expect(table([a]).match(/aria-sort="[a-z]+"/g)).toEqual([
      'aria-sort="descending"',
      'aria-sort="none"',
      'aria-sort="none"',
    ])
    expect(table([a], 'trips')).toContain('aria-sort="ascending"')
  })
})

describe('札を出すか', () => {
  const alone: OpenThings = {
    active: true,
    stationOrPoint: false,
    coloring: false,
    chatOpen: false,
    isDesktop: true,
  }
  const screen = (over: Partial<OpenThings>) => busScreenOf({ ...alone, ...over })

  it('バスの画面だけを開いているとき。ふだんの地図では、何が開いていても出さない', () => {
    expect(screen({})).toEqual({ selecting: false, resting: false, cardShown: true })
    const usual = { active: false, stationOrPoint: true, coloring: true }
    expect(screen(usual)).toEqual({ selecting: false, resting: false, cardShown: false })
  })

  it('駅か地点を選ぶと、札だけ隠す（地図は休まない）', () => {
    const found = screen({ stationOrPoint: true })
    expect(found).toEqual({ selecting: true, resting: false, cardShown: false })
  })

  it('駅の色分けを出すと、バスの地図ごと休む', () => {
    expect(screen({ coloring: true })).toEqual({
      selecting: false,
      resting: true,
      cardShown: false,
    })
  })

  it('チャットは、広い画面では並べて出し、携帯では札を隠す', () => {
    expect(screen({ chatOpen: true }).cardShown).toBe(true)
    expect(screen({ chatOpen: true, isDesktop: false }).cardShown).toBe(false)
    expect(screen({ isDesktop: false }).cardShown).toBe(true)
  })
})

describe('携帯の、地図の上の凡例', () => {
  it('全国は塗り分けの 4 段、まちは 5 つの分け方の短い名前', () => {
    const nation = textOf(createElement(NationMapLegend))
    for (const { labelJa } of SHARE_STEPS) expect(nation).toContain(labelJa)
    const town = textOf(createElement(MunicipalityMapLegend))
    for (const { shortJa } of TRANSIT_CLASSES) expect(town).toContain(shortJa)
  })
})

describe('例のまち', () => {
  it('コードと名前が合っている', () => {
    const places = transitPlacesSchema.parse(
      JSON.parse(readFileSync(`public${TRANSIT_PLACES_PATH}`, 'utf8')),
    )
    const names = EXAMPLE_MUNICIPALITIES.map(({ code }) => places.municipalities[code]?.[1])
    expect(names).toEqual(EXAMPLE_MUNICIPALITIES.map(({ nameJa }) => nameJa))
  })
})

describe('言葉の決まり（画面に書いた文）', () => {
  const folder = 'src/components/transit'
  const files = [
    'src/app/bus/page.tsx',
    'src/components/map/transitPointer.ts',
    ...readdirSync(folder).map((name) => `${folder}/${name}`),
  ]
  /** コメントを除いた、プログラムの中の文字。 */
  const written = files
    .map((path) => readFileSync(path, 'utf8'))
    .join('\n')
    .replaceAll(/\/\*[\s\S]*?\*\//g, '')
    .replaceAll(/^\s*\/\/.*$/gm, '')

  it.each([
    '利用者',
    '乗客',
    '頼っ',
    '足が無い',
    '困る',
    '廃止のおそれ',
    '交通弱者',
    '日本初',
    'このバス、だれの足',
  ])('「%s」と書かない', (word) => {
    expect(written).not.toContain(word)
  })

  it('「廃止」は、「廃止の予定という意味ではありません」だけ', () => {
    const after = written.split('廃止').slice(1)
    expect(after.length).toBeGreaterThan(0)
    expect(after.every((rest) => rest.startsWith('の予定という意味ではありません'))).toBe(true)
  })
})

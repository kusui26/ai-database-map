/**
 * 地図で選んだ地点（右クリック・長押し・2026-12・`docs/261128_fix_PLAN_app_description.md` §7.2 ②-2・PR-4）の純関数。
 *
 * 見ること：
 * - URL の形（`?pt=経度,緯度`・小数 5 桁）：壊れた値・範囲の外・書き方の違い（指数・前後の空白）は「選んでいない」と同じ
 * - 近くの駅：近い順（DB の平面の近さで取った候補を、測った距離で並べ直す）・3 駅・距離の言い方
 * - 長押し：指 1 本・500ms・10px の境目。2 本目の指・動き・取り消しのあとは長押しにならない
 * - 寄せる余白：携帯の地点のカードは地図の下を覆う（広い画面は右の枠＝駅詳細と同じ）。ピンが見えているかの境目
 * - 同じ地点（URL の値が同じ）を選び直しても書かない。チャットの送信に地点を載せる（駅があれば駅だけ）
 */

import { describe, expect, it } from 'vitest'
import {
  formatMapPoint,
  MAP_POINT_DECIMALS,
  mapPointFromTuple,
  mapPointToTuple,
  parseMapPoint,
  roundMapPoint,
  SAME_POINT_M,
  samePlace,
} from '@/shared/map-point'
import { distanceM } from '@/shared/geo'
import {
  NEARBY_STATION_COUNT,
  nearbyStationsOf,
  nearestFirst,
  type NearbyCandidate,
} from '@/shared/nearby-stations'
import {
  LONG_PRESS_MS,
  pressMove,
  pressStart,
  PRESS_TOLERANCE_PX,
} from '@/components/map/longPress'
import {
  BASE_PAD_PX,
  flyPadding,
  PIN_HEIGHT_PX,
  POINT_SHEET_HEIGHT_RATIO,
  pointInView,
  VIEW_EDGE_PX,
  type OpenPanels,
} from '@/components/map/padding'
import { samePointValue } from '@/components/map/selection'
import { chatBody } from '@/components/chat/sendContext'
import { PANEL_WIDTH_PX } from '@/shared/constants'

describe('地点の URL の形（?pt=経度,緯度）', () => {
  it('小数 5 桁に丸めて書き、読み戻すと同じ地点', () => {
    const picked = { lon: 139.6420349, lat: 35.5500412 }
    expect(formatMapPoint(picked)).toBe('139.64203,35.55004')
    expect(parseMapPoint(formatMapPoint(picked))).toEqual(roundMapPoint(picked))
    expect(MAP_POINT_DECIMALS).toBe(5)
  })

  it('浮動小数の端数を残さない・負の経度緯度も書ける', () => {
    expect(formatMapPoint({ lon: 0.1 + 0.2, lat: -33.86882 })).toBe('0.3,-33.86882')
    expect(parseMapPoint('-122.41942,37.77493')).toEqual({ lon: -122.41942, lat: 37.77493 })
  })

  it.each([
    ['', '空'],
    ['139.6', '1 つだけ'],
    ['139.6,35.5,10', '3 つ'],
    ['139.6,', '2 つ目が空'],
    ['abc,35.5', '数でない'],
    ['1e2,35.5', '指数の書き方'],
    [' 139.6,35.5', '前に空白'],
    ['139.6, 35.5', '途中に空白'],
    ['+139.6,35.5', '＋の符号'],
    ['.5,35.5', '整数部が無い'],
    ['139.,35.5', '小数部が無い'],
    ['Infinity,35.5', '無限'],
    ['NaN,35.5', '数でない（NaN）'],
    ['181,35.5', '経度が範囲の外'],
    ['139.6,90.01', '緯度が範囲の外'],
    ['139.6;35.5', '区切りが違う'],
  ])('読めない値は「選んでいない」と同じ：%s（%s）', (text) => {
    expect(parseMapPoint(text)).toBeNull()
  })

  it('範囲の端（経度 ±180・緯度 ±90）は読める', () => {
    expect(parseMapPoint('180,90')).toEqual({ lon: 180, lat: 90 })
    expect(parseMapPoint('-180,-90')).toEqual({ lon: -180, lat: -90 })
  })

  it('送る形 [経度, 緯度] は丸めたもの。2 値でなければ・範囲の外なら null', () => {
    expect(mapPointToTuple({ lon: 139.6420349, lat: 35.5500412 })).toEqual([139.64203, 35.55004])
    expect(mapPointFromTuple([139.6420349, 35.5500412])).toEqual({ lon: 139.64203, lat: 35.55004 })
    expect(mapPointFromTuple([139.6])).toBeNull()
    expect(mapPointFromTuple([139.6, 35.5, 1])).toBeNull()
    expect(mapPointFromTuple([200, 35.5])).toBeNull()
    expect(mapPointFromTuple([Number.NaN, 35.5])).toBeNull()
  })

  it(`同じ場所（${SAME_POINT_M}m 以内）か：どちらかが無ければ false`, () => {
    const point = { lon: 139.852, lat: 35.762 }
    const near = { lon: 139.852, lat: 35.7621 } // 約 11m 北
    const far = { lon: 139.852, lat: 35.7622 } // 約 22m 北
    expect(distanceM(point.lon, point.lat, near.lon, near.lat)).toBeLessThan(SAME_POINT_M)
    expect(samePlace(point, near)).toBe(true)
    expect(samePlace(point, far)).toBe(false)
    expect(samePlace(point, null)).toBe(false)
    expect(samePlace(null, null)).toBe(false)
  })

  it('同じ地点を選び直したか（URL の値で比べる・約 1m）：同じ値なら書かない', () => {
    const point = { lon: 139.852, lat: 35.762 }
    expect(samePointValue(point, { lon: 139.852000004, lat: 35.762 })).toBe(true)
    expect(samePointValue(point, { lon: 139.85201, lat: 35.762 })).toBe(false)
    expect(samePointValue(null, null)).toBe(true)
    expect(samePointValue(point, null)).toBe(false)
    expect(samePointValue(null, point)).toBe(false)
  })
})

describe('近くの駅（地点のカードと AI で同じ駅・同じ順）', () => {
  const candidate = (grp: string, distM?: number): NearbyCandidate => ({
    grp,
    stationName: grp.split('#')[0] ?? grp,
    prefecture: '神奈川県',
    ...(distM === undefined ? {} : { distM }),
  })

  it('測った距離で近い順に並べ直す（DB の平面の近さの順と入れ替わることがある）', () => {
    const fromDb = [
      candidate('綱島#0', 1820),
      candidate('日吉#1', 612),
      candidate('日吉本町#0', 835),
    ]
    expect(nearestFirst(fromDb).map((station) => station.grp)).toEqual([
      '日吉#1',
      '日吉本町#0',
      '綱島#0',
    ])
    // 元の配列は変えない
    expect(fromDb.map((station) => station.grp)).toEqual(['綱島#0', '日吉#1', '日吉本町#0'])
  })

  it('距離の無い駅は最後・同じ距離は元の順', () => {
    const stations = [
      candidate('A#0'),
      candidate('B#0', 500),
      candidate('C#0', 500),
      candidate('D#0', 100),
    ]
    expect(nearestFirst(stations).map((station) => station.grp)).toEqual([
      'D#0',
      'B#0',
      'C#0',
      'A#0',
    ])
  })

  it(`挙げるのは ${NEARBY_STATION_COUNT} 駅。距離の分からない駅は挙げない。距離は避難先・近傍の順位と同じ言い方`, () => {
    const stations = nearbyStationsOf([
      candidate('綱島#0', 1820),
      candidate('不明#0'),
      candidate('日吉#1', 612.4),
      candidate('元住吉#0', 2050),
      candidate('日吉本町#0', 835),
    ])
    expect(stations.map((station) => [station.grp, station.distanceJa])).toEqual([
      ['日吉#1', '612m'],
      ['日吉本町#0', '835m'],
      ['綱島#0', '1.8km'],
    ])
    expect(NEARBY_STATION_COUNT).toBe(3)
  })

  it('駅が少なければ、ある駅だけ（0 駅なら空）', () => {
    expect(nearbyStationsOf([candidate('日吉#1', 612)])).toHaveLength(1)
    expect(nearbyStationsOf([])).toEqual([])
  })
})

describe('長押しの判定（携帯）', () => {
  it('指 1 本のときだけ押し始め。2 本以上（つまんで拡大）は長押しにならない', () => {
    expect(pressStart(1, 100, 200)).toEqual({ x: 100, y: 200 })
    expect(pressStart(2, 100, 200)).toBeNull()
    expect(pressStart(0, 100, 200)).toBeNull()
  })

  it(`${PRESS_TOLERANCE_PX}px までの揺れは押したまま。それを超えたら取り消し`, () => {
    const press = pressStart(1, 100, 200)
    expect(pressMove(press, 1, 100 + PRESS_TOLERANCE_PX, 200)).toBe(press)
    expect(pressMove(press, 1, 106, 208)).toBe(press) // 斜めに 10px
    expect(pressMove(press, 1, 100 + PRESS_TOLERANCE_PX + 0.5, 200)).toBeNull()
    expect(pressMove(press, 1, 108, 207)).toBeNull() // 斜めに 10.6px
  })

  it('途中で 2 本目の指が触れたら・もう取り消していたら、長押しにならない', () => {
    const press = pressStart(1, 100, 200)
    expect(pressMove(press, 2, 100, 200)).toBeNull()
    expect(pressMove(null, 1, 100, 200)).toBeNull()
  })

  it('長押しの時間は携帯の OS の長押しと同じくらい（0.5 秒）。揺れの幅は地図のドラッグが始まる幅（3px）より広い', () => {
    expect(LONG_PRESS_MS).toBe(500)
    expect(PRESS_TOLERANCE_PX).toBeGreaterThan(3)
  })
})

describe('寄せる余白と、ピンが見えているか', () => {
  const PHONE: OpenPanels = {
    isDesktop: false,
    chatOpen: false,
    drawerOpen: true,
    areaColumnOpen: false,
    bottomSheetOpen: true,
  }

  it('携帯の地点のカードは、地図の高さの上限ぶん下を避ける（広い画面では効かない）', () => {
    const sheet = Math.round(844 * POINT_SHEET_HEIGHT_RATIO)
    expect(flyPadding(PHONE, 390, 844)).toEqual({
      top: BASE_PAD_PX,
      bottom: BASE_PAD_PX + sheet,
      left: BASE_PAD_PX,
      right: BASE_PAD_PX,
    })
    expect(flyPadding({ ...PHONE, bottomSheetOpen: false }, 390, 844).bottom).toBe(BASE_PAD_PX)
    expect(flyPadding({ ...PHONE, isDesktop: true }, 1440, 900).bottom).toBe(BASE_PAD_PX)
  })

  it('広い画面の地点のカードは、駅詳細と同じ右の枠（右にパネル幅を避ける）', () => {
    const desktop = { ...PHONE, isDesktop: true, bottomSheetOpen: false }
    expect(flyPadding(desktop, 1440, 900).right).toBe(BASE_PAD_PX + PANEL_WIDTH_PX)
  })

  it('高さを渡さない呼び方（以前の呼び方）は、下を避けない', () => {
    expect(flyPadding(PHONE, 390).bottom).toBe(BASE_PAD_PX)
  })

  it(`左右と下はパネル（カード）の縁から ${VIEW_EDGE_PX}px まで見えている。上は余白とピンの高さが要る（ヘッダに隠れる）`, () => {
    // 携帯（390×844）：カードは下 380px（45%）。余白は上 64・下 64＋380・左右 64。
    const padding = { top: 64, bottom: 444, left: 64, right: 64 }
    const top = 64 + PIN_HEIGHT_PX
    expect(pointInView(195, top, 390, 844, padding)).toBe(true)
    expect(pointInView(195, top - 1, 390, 844, padding)).toBe(false)
    const cardTop = 844 - 380
    expect(pointInView(195, cardTop - VIEW_EDGE_PX, 390, 844, padding)).toBe(true)
    expect(pointInView(195, cardTop - VIEW_EDGE_PX + 1, 390, 844, padding)).toBe(false) // カードのすぐ上
    expect(pointInView(VIEW_EDGE_PX, 300, 390, 844, padding)).toBe(true)
    expect(pointInView(VIEW_EDGE_PX - 1, 300, 390, 844, padding)).toBe(false)
    expect(pointInView(390 - VIEW_EDGE_PX, 300, 390, 844, padding)).toBe(true)
    expect(pointInView(390 - VIEW_EDGE_PX + 1, 300, 390, 844, padding)).toBe(false)
  })

  it('1024px でチャットとカードを開いていても、間の見えている点では動かさない（カードの裏だけ寄せる）', () => {
    const open: OpenPanels = {
      isDesktop: true,
      chatOpen: true,
      drawerOpen: true,
      areaColumnOpen: false,
    }
    const padding = flyPadding(open, 1024, 800)
    // チャットの右端は 12＋420＝432px、カードの左端は 1024−12−420＝592px。
    expect(pointInView(560, 400, 1024, 800, padding)).toBe(true)
    expect(pointInView(450, 400, 1024, 800, padding)).toBe(true)
    expect(pointInView(600, 400, 1024, 800, padding)).toBe(false) // カードの裏
    expect(pointInView(420, 400, 1024, 800, padding)).toBe(false) // チャットの裏
  })
})

describe('チャットの送信に地点を載せる（selectedPoint）', () => {
  const POINT = { lon: 139.6420349, lat: 35.5500412 }

  it('地点だけを選んでいれば [経度, 緯度]（小数 5 桁）と地図の半径を送る（半径は AI が地点の周りを数える円の既定・261208 §7.1）', () => {
    expect(chatBody(null, 1000, null, POINT)).toEqual({
      body: { selectedPoint: [139.64203, 35.55004], radiusM: 1000 },
    })
    expect(chatBody(null, 2000, null, POINT)).toEqual({
      body: { selectedPoint: [139.64203, 35.55004], radiusM: 2000 },
    })
  })

  it('駅を選んでいれば駅だけ（駅と地点は同時に選ばない・両方あっても「ここ」を決められるように）', () => {
    expect(chatBody('日吉#1', 1000, null, POINT)).toEqual({
      body: { selectedGrp: '日吉#1', radiusM: 1000 },
    })
  })

  it('検索欄で選んだ町丁目なら、地点と一緒に町丁目のコードを送る（サーバが代表点と照らす・2026-12-09・PR-5）', () => {
    expect(chatBody(null, 1000, null, POINT, '141090030003')).toEqual({
      body: { selectedPoint: [139.64203, 35.55004], radiusM: 1000, selectedTown: '141090030003' },
    })
  })

  it('町丁目のコードだけ（地点が無い）・駅を選んでいる回は、町丁目を送らない', () => {
    expect(chatBody(null, 1000, null, null, '141090030003')).toBeUndefined()
    expect(chatBody('日吉#1', 1000, null, POINT, '141090030003')).toEqual({
      body: { selectedGrp: '日吉#1', radiusM: 1000 },
    })
  })

  it('バスの画面を開いているときだけ、そのことと、開いているまちを送る（2027-01-01・PR-4）', () => {
    const bus = { municipality: '39209' }
    expect(chatBody(null, 1000, null, null, null, bus)).toEqual({ body: { bus } })
    expect(chatBody(null, 1000, null, null, null, { municipality: null })).toEqual({
      body: { bus: { municipality: null } },
    })
    // 駅や地点を選んでいれば、それも一緒に（「ここ」がどこかは、サーバが決める）
    expect(chatBody('日吉#1', 1000, null, null, null, bus)).toEqual({
      body: { selectedGrp: '日吉#1', radiusM: 1000, bus },
    })
    expect(chatBody('日吉#1', 1000, null, null, null, null)).toEqual({
      body: { selectedGrp: '日吉#1', radiusM: 1000 },
    })
  })

  it('地点を渡さない呼び方（以前の呼び方）・地点が無いときは、以前の送信と同じ', () => {
    expect(chatBody(null, 1000, null)).toBeUndefined()
    expect(chatBody(null, 1000, null, null)).toBeUndefined()
    expect(chatBody('日吉#1', 2000, null)).toEqual({
      body: { selectedGrp: '日吉#1', radiusM: 2000 },
    })
  })
})

/**
 * 地図への頼みごと（移動・ハイライト・指した地点・行き先）を捨てる（`mapStore.clearMapRequests`・2026-12-31・PR-3）。
 *
 * ふだんの地図（`/`）とバスの画面（`/bus`）は、別の地図を作って同じストアを読む。捨てないと、チャットが光らせた駅や現在地への移動を、
 * 開き直した地図がもう一度行い、まちの札と違う場所が映る。
 */

import { beforeEach, describe, expect, it } from 'vitest'
import { useMapStore } from '@/stores/mapStore'

const initial = useMapStore.getState()

beforeEach(() => useMapStore.setState(initial, true))

describe('地図への頼みごとを捨てる', () => {
  it('移動・ハイライト・指した地点・行き先が、どれも無くなる', () => {
    const store = useMapStore.getState()
    store.requestFlyTo({ lon: 139.6, lat: 35.4, zoom: 14 })
    store.setHighlightedGrps(['横浜#0'])
    store.setMarkedPoint({ lon: 139.6, lat: 35.4, labelJa: '現在地' })
    store.setHighlightedPoints([{ lon: 139.6, lat: 35.4, labelJa: '避難先' }])
    store.clearMapRequests()
    const { flyTo, highlightedGrps, markedPoint, highlightedPoints } = useMapStore.getState()
    expect({ flyTo, highlightedGrps, markedPoint, highlightedPoints }).toEqual({
      flyTo: initial.flyTo,
      highlightedGrps: initial.highlightedGrps,
      markedPoint: initial.markedPoint,
      highlightedPoints: initial.highlightedPoints,
    })
  })

  it('ほかの状態（バスの地図・見ている場所）は、そのまま', () => {
    const store = useMapStore.getState()
    store.setCenter({ lon: 133, lat: 33 })
    store.setTransitView({ kind: 'nation' })
    store.clearMapRequests()
    expect(useMapStore.getState().center).toEqual({ lon: 133, lat: 33 })
    expect(useMapStore.getState().transitView).toEqual({ kind: 'nation' })
  })
})

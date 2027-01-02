'use client'

/**
 * チャットの表の地区を押したら、バスの地図をその地区へ寄せる（2027-01-01・PR-4）。開いているのが別のまちなら、そのまちを開いてから寄せる
 * （開き終わってから寄せるのは `TransitHost`・頼みは `mapStore.transitFocusRequest`）。携帯では、チャットを半分に下げて地図を見せる。
 * バスの画面でなければ null（押せない）。
 */

import { useLowerSheet } from '@/components/chat/useLowerSheet'
import { useMapStore } from '@/stores/mapStore'
import { useBusUrlState } from './useBusUrlState'

export function useDistrictFocus(
  code: string,
): ((district: { readonly nameJa: string }) => void) | null {
  const { active, openMunicipality } = useBusUrlState()
  const requestFocus = useMapStore((state) => state.requestTransitFocus)
  const lowerSheet = useLowerSheet()
  if (!active) return null
  return ({ nameJa }) => {
    openMunicipality(code)
    requestFocus({ code, districtJa: nameJa })
    lowerSheet()
  }
}

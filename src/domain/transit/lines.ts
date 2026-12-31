/**
 * バスが 1 路線だけの場所：路線の部品（根拠・断り・本数の文・純関数・2026-12-31）。
 *
 * 「この路線はいまも走っているのか」を、値のそばで名乗る：時刻表（取った日）・国のデータ（2022 年度）の路線で、いまも走っていると
 * 案内で確かめたもの（確かめた日）・国のデータのまま（そのあとに無くなっているかもしれない）。
 */

import { type TransitLineRefRow } from '@/db/transit'
import { type TransitBasisId, type TransitLineRef } from '@/shared/transit'
import { dateJa, tripsOf } from './numbers'

/** 根拠の短い名前。 */
export const BASIS_LABELS_JA: Readonly<Record<TransitBasisId, string>> = {
  timetable: '時刻表',
  checked: '国のデータの路線で、いまも走っていると確かめたもの',
  national: '国のデータ（2022 年度）のまま',
}

type LineBasis = Pick<TransitLineRefRow, 'source' | 'checkedOn'>

export function basisOf(line: LineBasis): TransitBasisId {
  if (line.source === 'timetable') return 'timetable'
  return line.checkedOn === null ? 'national' : 'checked'
}

/** 根拠を書いた文。`takenOn` は時刻表を取った日。 */
export function basisJa(line: LineBasis, takenOn: string): string {
  if (line.source === 'timetable') return `時刻表（${dateJa(takenOn)}に取得）`
  const origin = line.source === 'rail_bus' ? '列車の代わりのバス' : '国のデータ（2022 年度）の路線'
  return line.checkedOn === null
    ? origin
    : `${origin}（${dateJa(line.checkedOn)}に、いまも走っていると確かめた）`
}

/** 文の中に書く路線の名前の長さの上限（字）。表と `nameJa` には全部を出す。 */
const SHORT_NAME_CHARS = 30

/**
 * 文の中に書く路線の名前。長い名前（いちばん長いもので 181 字）は、別名を並べたもの（「A／B」）なら先頭だけに、1 つの長い名前なら
 * 途中までにする。
 */
export function shortLineNameJa(name: string): string {
  if (name.length <= SHORT_NAME_CHARS) return name
  const [first = name] = name.split('／')
  return first !== name && first.length <= SHORT_NAME_CHARS
    ? `${first}ほか`
    : `${name.slice(0, SHORT_NAME_CHARS - 1)}…`
}

/** 文の中に書く路線（「高知西南交通「足摺線」」）。 */
export function namedLineJa(line: Pick<TransitLineRef, 'operatorJa' | 'nameJa'>): string {
  return `${line.operatorJa}「${shortLineNameJa(line.nameJa)}」`
}

/** 1 路線とは言い切れないものの断り。 */
function noteOf(line: Pick<TransitLineRefRow, 'source' | 'bundled'>): string | null {
  if (line.source === 'rail_bus') return 'とまっている列車の代わりのバス'
  return line.bundled ? 'いくつもの系統を 1 つの名前にまとめたもの（2 路線以上とみなす）' : null
}

/** DB の行 → 路線 1 つの部品。 */
export function lineRefOf(
  line: TransitLineRefRow & { readonly days: number | null },
  takenOn: string,
): TransitLineRef {
  return {
    id: line.id,
    operatorJa: line.operator,
    nameJa: line.name,
    basis: basisOf(line),
    basisJa: basisJa(line, takenOn),
    noteJa: noteOf(line),
    trips: tripsOf(line, line.days),
  }
}
